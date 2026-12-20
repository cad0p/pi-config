#!/usr/bin/env python3
"""pc_agent_tsh_cert.py - a 12-hour Teleport certificate for one agent home, no local authenticator.

Sibling of pc-agent-tsh-login (which calls it). It does exactly what a human does at the door,
with the one ceremony moved into the shared headless browser:

  1. POST /webapi/mfa/login/begin {"passwordless": true} on the slice door; the answer is a
     discoverable WebAuthn challenge (rpId teleport.<alias>.<domain>, userVerification required).
  2. sign that challenge with the agent passkey - the Bitwarden soft-authenticator item
     "pc agent soft authenticator (test slices)", driven by pc-host verification-browser/soft_authn.py
     in one throwaway tab of the shared headless browser (127.0.0.1:9333). No window, no local
     authenticator, no Touch ID: the ceremony is a plain JS credentials.get in that tab.
  3. POST /webapi/mfa/login/finish with the assertion, the SSH + TLS public keys and ttl 12h.
     Passwordless is a FIRST FACTOR, so Teleport honours the TTL (capped by the role
     max_session_ttl) - unlike a headless approval, which lib/auth/methods.go forces to 1 minute.
  4. write the result as a tsh identity file (a tsh -i file: key, SSH cert, TLS cert, both CAs),
     an OpenSSH known_hosts with the host CAs, and an ssh_config whose ProxyCommand runs
     "tsh -i <identity> proxy ssh" - so plain ssh works for the whole 12 hours.

Shapes verified against the Teleport 18.11 source the door runs (v18.11.10):
  * lib/client/weblogin.go SSHAgentPasswordlessLogin (begin/finish, AuthenticateSSHUserRequest),
  * lib/web/apiserver.go mfaLoginBegin/mfaLoginFinish,
  * lib/auth/methods.go AuthenticateSSHUser - certReq.TTL is forced to time.Minute ONLY when a
    headless authentication id is present,
  * lib/auth/webauthn/login_passwordless.go - PasswordlessFlow (userHandle identifies the user),
  * lib/auth/webauthntypes/webauthn.go - the assertion JSON is camelCase and base64url (unpadded),
  * api/identityfile - the identity file is concatenated PEM + known-hosts lines, the SSH CA
    lines MUST carry their hosts ("@cert-authority <hosts> <key> type=host").

Nothing here prints a private key, a certificate body or the passkey.
"""

import base64, json, os, subprocess, sys, tempfile, urllib.error, urllib.request

NL = chr(10)


def die(msg, code=2):
    sys.stderr.write("pc-agent-tsh-login: " + msg + NL)
    raise SystemExit(code)


def b64std(raw):
    return base64.b64encode(raw).decode()


def b64u_to_bytes(text):
    t = (text or "").replace("-", "+").replace("_", "/")
    return base64.b64decode(t + "=" * (-len(t) % 4))


# ------------------------------------------------------------------ the door

class Door:
    def __init__(self, proxy):
        self.proxy = proxy
        self.base = "https://" + proxy

    def post(self, path, body):
        req = urllib.request.Request(self.base + path, data=json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, json.loads(r.read().decode() or "{}")
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.loads(e.read().decode() or "{}")
            except Exception:
                return e.code, {}
        except Exception as e:
            die("cannot reach " + self.base + ": " + str(e)[:200], 4)


# ------------------------------------------------------------------ soft authenticator

SOFT_AUTHN_CANDIDATES = (
    "$HOME/.pc/soft-authn",
    "$HOME/.local/share/pc-dev/pc-host/tools/verification-browser",
    "$HOME/personal/github/pc-host-dev/tools/verification-browser",
    "$HOME/open-source/github/pc-host/tools/verification-browser",
)

# THE SESSION'S OWN CLONES, before the fixed paths (2026-12-20). The ruling that
# moves the day session into pc-tenant-dev and every lane into <repo>-dev/ or a
# day/<slug> tree makes "the pc-host clone beside this session" the answer a
# checkout already knows: a day tree and a dev primary both carry
# tools/verification-browser. Named `-dev` first is what the fixed list assumed;
# reading the checkout is what a lane standing in pc-host-day-<slug> needs. Every
# fixed candidate below still applies, so nothing that worked stops working.
SOFT_AUTHN_CLONE_VARS = ("PC_HOST_DIR", "PC_HOST_DEV_DIR")


def session_clone_candidates():
    """pc-host checkouts this session is standing in or beside, nearest first."""
    found = []
    for name in SOFT_AUTHN_CLONE_VARS:
        given = os.environ.get(name, "")
        if given:
            found.append(os.path.join(given, "tools", "verification-browser"))
    try:
        top = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=os.getcwd(),
                             capture_output=True, text=True, timeout=5).stdout.strip()
    except Exception:
        top = ""
    if top:
        found.append(os.path.join(top, "tools", "verification-browser"))
        area = os.path.dirname(top)
        found.append(os.path.join(area, "pc-host-dev", "tools", "verification-browser"))
        found.append(os.path.join(area, "pc-host", "tools", "verification-browser"))
    return found


def soft_authn_dir():
    given = os.environ.get("PC_SOFT_AUTHN", "")
    ordered = ((given,) if given else ()) + tuple(session_clone_candidates()) + SOFT_AUTHN_CANDIDATES
    for cand in ordered:
        path = os.path.expandvars(cand)
        if path and os.path.exists(os.path.join(path, "soft_authn.py")):
            return path
    die("no soft authenticator found (soft_authn.py). Set PC_SOFT_AUTHN to the directory that holds",
        "it - pc-host tools/verification-browser - or install one; the agent passkey lives in the",
        "Bitwarden item that file drives.", 6)


SIGN_JS = """(async () => {
  const unb64 = (s) => {
    let t = "";
    for (const ch of s) t += ch === "-" ? "+" : ch === "_" ? "/" : ch;
    while (t.length % 4) t += "=";
    return Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
  };
  const b64u = (b) => {
    let t = "";
    for (const ch of btoa(String.fromCharCode(...new Uint8Array(b)))) t += ch === "+" ? "-" : ch === "/" ? "_" : ch;
    while (t.endsWith("=")) t = t.slice(0, -1);
    return t;
  };
  const cred = await navigator.credentials.get({ publicKey: {
    challenge: unb64(__CHALLENGE__),
    timeout: 300000,
    rpId: __RPID__,
    userVerification: "required",
  }});
  return JSON.stringify({
    id: cred.id,
    type: cred.type,
    rawId: b64u(cred.rawId),
    clientDataJSON: b64u(cred.response.clientDataJSON),
    authenticatorData: b64u(cred.response.authenticatorData),
    signature: b64u(cred.response.signature),
    userHandle: cred.response.userHandle ? b64u(cred.response.userHandle) : null,
  });
})()"""


def sign(challenge_b64, rp_id, verbose):
    sys.path.insert(0, soft_authn_dir())
    try:
        import soft_authn as sa
    except Exception as e:
        die("the soft authenticator would not load: " + str(e)[:200], 6)
    os.environ.setdefault("CDP_LANE", "tsh-login")
    os.environ.setdefault("CDP_PORT", "9333")
    origin = "https://" + rp_id
    url = origin + "/web/login"
    log = (lambda m: sys.stderr.write("pc-agent-tsh-login: " + m + NL)) if verbose else (lambda m: None)
    # No reuse: a ceremony is answered by the page script against ITS OWN origin
    # (soft-authenticator.js resolveRpId refuses an rpId that is not location.hostname), and a
    # ceremony needs no session - it is one bare credentials.get. Reusing "any allowed tab" is what
    # broke the login for an alias whose door was not already open: measured 2026-12-14 on the
    # shared :9333, where a leftover console.piercloud.net tab was picked for
    # teleport.test.piercloud.net and the ceremony threw "SecurityError: rpId ... is not this
    # origin". So this always opens its own tab on the exact origin (and closes it after).
    allow = tuple(sorted(set(sa.DEFAULT_ALLOW) | {origin}))
    try:
        auth = sa.Authenticator(url, allow, reuse=False, activate=False, hold=False, log=log)
    except SystemExit:
        raise
    except Exception as e:
        die("the shared headless browser did not answer on " + os.environ.get("CDP_PORT", "9333") +
            " (start it with pc-host tools/verification-browser/agent-browser.sh start --port 9333): "
            + str(e)[:200], 6)
    js = SIGN_JS.replace("__CHALLENGE__", json.dumps(challenge_b64)).replace("__RPID__", json.dumps(rp_id))
    try:
        out = auth.s.eval(js, await_promise=True)
    except Exception as e:
        die("the passkey ceremony failed: " + str(e)[:300], 4)
    finally:
        try:
            auth.drain()
        except Exception:
            pass
        try:
            auth.close(keep=False)
        except Exception:
            pass
    return json.loads(out)


# ------------------------------------------------------------------ keys

def make_key(home):
    "One P-256 key pair for both SSH and TLS(two consumers, one key), as tsh does it."
    key = os.path.join(home, "id_ecdsa")
    if not os.path.exists(key):
        subprocess.run(["ssh-keygen", "-q", "-t", "ecdsa", "-b", "256", "-N", "", "-C", "pc-agent-tsh-login",
                        "-f", key], check=True)
        os.chmod(key, 0o600)
    ssh_pub = open(key + ".pub").read().strip()
    with tempfile.TemporaryDirectory() as td:
        copy = os.path.join(td, "k")
        subprocess.run(["cp", key, copy], check=True)
        subprocess.run(["ssh-keygen", "-q", "-p", "-m", "PEM", "-N", "", "-P", "", "-f", copy],
                       check=True, capture_output=True)
        tls_pub = subprocess.run(["openssl", "pkey", "-in", copy, "-pubout"], check=True,
                                 capture_output=True, text=True).stdout
    return key, ssh_pub, tls_pub


# ------------------------------------------------------------------ materialize

def tsh_bin():
    return os.environ.get("PC_AGENT_TSH_BIN") or os.path.expanduser("~/.local/bin/tsh")


def list_nodes(home, tsh, proxy):
    env = dict(os.environ, TELEPORT_HOME=os.path.join(home, ".tsh"))
    try:
        out = subprocess.run([tsh, "-i", os.path.join(home, "identity"), "--proxy=" + proxy, "ls"],
                             capture_output=True, text=True, env=env, timeout=60).stdout
    except Exception:
        return []
    names = []
    for line in out.splitlines()[1:]:
        parts = line.split()
        if not parts or parts[0].lower() == "hostname" or set(parts[0]) <= set("-"):
            continue
        names.append(parts[0])
    return names


def write(path, text, mode):
    with open(path, "w") as f:
        f.write(text)
    os.chmod(path, mode)


def materialize(home, resp, proxy, nodes=()):
    proxy_host = proxy.split(":")[0]
    hs = (resp.get("host_signers") or [{}])[0]
    cluster = hs.get("domain_name") or proxy_host
    tsh = tsh_bin()
    ssh_key = open(os.path.join(home, "id_ecdsa")).read()
    cert = base64.b64decode(resp["cert"]).decode()
    tls = base64.b64decode(resp["tls_cert"]).decode() if resp.get("tls_cert") else ""
    ssh_cas = [base64.b64decode(k).decode().strip() for k in (hs.get("checking_keys") or [])]
    tls_cas = [base64.b64decode(k).decode() for k in (hs.get("tls_certs") or [])]
    if not ssh_cas:
        die("the door returned no host CA; refusing to write a half identity", 4)

    write(os.path.join(home, "id_ecdsa-cert.pub"), cert.strip() + NL, 0o644)
    if tls:
        write(os.path.join(home, "tls.crt"), tls, 0o600)
    nodes = list(nodes)
    hosts = [proxy_host, cluster, "*." + cluster] + nodes
    host_list = ",".join(hosts)

    parts = [ssh_key.rstrip(NL), cert.strip()]
    if tls:
        parts.append(tls.strip())
    for ca in ssh_cas:
        parts.append("@cert-authority " + host_list + " " + ca + " type=host")
    for ca in tls_cas:
        parts.append(ca.strip())
    write(os.path.join(home, "identity"), NL.join(parts) + NL, 0o600)

    write(os.path.join(home, "known_hosts"),
          "".join("@cert-authority " + host_list + " " + ca + " type=host" + NL for ca in ssh_cas), 0o644)

    common = ["    UserKnownHostsFile " + home + "/known_hosts",
              "    IdentityFile " + home + "/id_ecdsa",
              "    CertificateFile " + home + "/id_ecdsa-cert.pub"]
    proxy_cmd = ("    ProxyCommand " + tsh + " -i " + home + "/identity --proxy=" + proxy +
                 " proxy ssh --cluster=" + cluster + " %r@%h:%p")
    lines = ["# pc-agent-tsh-login: teleport " + proxy_host + ", cluster " + cluster,
             "# valid until the certificate expires; re-run pc-agent-tsh-login <alias> to renew.",
             "Host *." + cluster + " " + proxy_host + " " + cluster]
    lines.extend(common)
    lines.extend(["", "Host *." + cluster + " !" + proxy_host])
    lines.extend(common)
    lines.extend(["    Port 3022", proxy_cmd])
    for node in nodes:
        lines.extend(["", "Host " + node + " " + node + "." + cluster])
        lines.extend(common)
        lines.extend(["    Port 3022", proxy_cmd])
    lines.extend(["", "Host " + proxy_host])
    lines.extend(common)
    lines.append("")
    write(os.path.join(home, "ssh_config"), NL.join(lines), 0o600)
    return cluster, nodes, cert.strip()


# ------------------------------------------------------------------ commands

def cert_summary(cert_path):
    """(valid window, key id, logins) from the certificate itself - never the certificate body."""
    try:
        out = subprocess.run(["ssh-keygen", "-L", "-f", cert_path], capture_output=True, text=True).stdout
    except Exception:
        return "", "", []
    valid, keyid, principals, mode = "", "", [], None
    for line in out.splitlines():
        s = line.strip()
        if s.startswith("Valid:"):
            valid = s[len("Valid:"):].strip()
        elif s.startswith("Key ID:"):
            keyid = s[len("Key ID:"):].strip()
        elif s == "Principals:":
            mode = "principals"
        elif s.startswith("Critical Options") or s.startswith("Extensions"):
            mode = None
        elif mode == "principals" and s:
            principals.append(s)
    return valid, keyid, [p for p in principals if not p.startswith("-")]


def cert_valid(cert_path):
    return cert_summary(cert_path)[0]


def cmd_status(home, proxy):
    cert = os.path.join(home, "id_ecdsa-cert.pub")
    identity = os.path.join(home, "identity")
    if not os.path.exists(identity):
        print("no login in " + home + " - run pc-agent-tsh-login <alias>")
        return 1
    valid, keyid, logins = cert_summary(cert)
    print("home:        " + home)
    print("door:        " + proxy)
    print("cert valid:  " + (valid or "(unreadable)"))
    print("key id:      " + (keyid or "(unreadable)"))
    print("logins:      " + (", ".join(logins) if logins else "(none)"))
    nodes = list_nodes(home, tsh_bin(), proxy)
    print("nodes:       " + (", ".join(nodes) if nodes else "(none listed)"))
    if nodes:
        print("use:         ssh -F " + home + "/ssh_config <login>@" + nodes[0] + " <cmd>")
    return 0


def cmd_login(home, proxy, ttl_hours, verbose):
    key, ssh_pub, tls_pub = make_key(home)
    door = Door(proxy)
    st, body = door.post("/webapi/mfa/login/begin", {"passwordless": True})
    if st != 200 or "webauthn_challenge" not in (body or {}):
        die("the door refused a passwordless challenge (%s): %s" % (st, json.dumps(body)[:300]), 4)
    pk = body["webauthn_challenge"]["publicKey"]
    sys.stderr.write("pc-agent-tsh-login: challenge from " + pk["rpId"] + ", approving in the shared headless browser" + NL)
    assertion = sign(pk["challenge"], pk["rpId"], verbose)
    if not assertion.get("userHandle"):
        die("the passkey returned no user handle; passwordless login cannot identify the user", 4)
    request = {
        "user": "",
        "webauthn_challenge_response": {
            "id": assertion["id"],
            "rawId": assertion["rawId"],
            "type": assertion["type"],
            "response": {
                "clientDataJSON": assertion["clientDataJSON"],
                "authenticatorData": assertion["authenticatorData"],
                "signature": assertion["signature"],
                "userHandle": assertion["userHandle"],
            },
        },
        "ssh_pub_key": b64std(ssh_pub.encode()),
        "tls_pub_key": b64std(tls_pub.encode()),
        "ttl": int(ttl_hours * 3600 * 1000000000),
    }
    st, resp = door.post("/webapi/mfa/login/finish", request)
    if st != 200 or not resp.get("cert"):
        msg = (resp.get("error") or {}).get("message") or json.dumps(resp)[:300]
        die("the door refused the login (%s): %s" % (st, msg), 4)
    cluster, nodes, cert = materialize(home, resp, proxy)
    # Second pass: the node names are only listable once the identity is on disk.
    listed = list_nodes(home, tsh_bin(), proxy)
    if listed:
        cluster, nodes, cert = materialize(home, resp, proxy, nodes=listed)
    valid = cert_valid(os.path.join(home, "id_ecdsa-cert.pub"))
    print("user:        " + str(resp.get("username")))
    print("cluster:     " + cluster)
    print("cert valid:  " + (valid or "(unreadable)"))
    print("identity:    " + os.path.join(home, "identity"))
    print("ssh config:  " + os.path.join(home, "ssh_config"))
    if nodes:
        print("use:         ssh -F " + home + "/ssh_config <login>@" + nodes[0] + " <cmd>")
    else:
        print("use:         ssh -F " + home + "/ssh_config <login>@<node> <cmd>   (no nodes listed yet)")
    return 0


def main(argv):
    import argparse
    p = argparse.ArgumentParser(description="agent Teleport certificate (passwordless, full TTL)")
    p.add_argument("--home", required=True)
    p.add_argument("--proxy", required=True)
    p.add_argument("--ttl-hours", type=float, default=12)
    p.add_argument("--status", action="store_true")
    p.add_argument("--verbose", action="store_true")
    a = p.parse_args(argv)
    os.makedirs(a.home, exist_ok=True)
    os.chmod(a.home, 0o700)
    if a.status:
        return cmd_status(a.home, a.proxy)
    return cmd_login(a.home, a.proxy, a.ttl_hours, a.verbose)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
