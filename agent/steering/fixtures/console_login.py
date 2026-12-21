#!/usr/bin/env python3
"""Sign the shared verification browser in to console.example.test (tenant) or
ops.example.test (operator), through CDP virtual authenticators.

Why this exists: every page behind the console is a template to a signed-out tab
(/your-pc -> /login), so an agent that wants to screenshot a real signed-in page
had to borrow a person. The console admits passkeys only, so a headless sign-in
needs a credential the browser holds in software. This script is that path: it
streams ONE passkey out of Bitwarden, hands it to a CDP virtual authenticator on
the running browser, drives the sign-in button, confirms a signed-in page, and
removes the authenticator again.

Usage:
  console_login.py login              the verification tenant (alias verify)
  console_login.py login --tenant X   a named tenant: the session is checked to BE it
  console_login.py login --ops        the operator account (ops.example.test)
  console_login.py login --keep --press REGEX
                                      keep the passkey attached and press a control that
                                      needs it (the console's Restart card), in one process
  console_login.py resync [--at-least N]
                                      raise the stored sign counter above what this machine has
                                      signed, no ceremony (see the counter note below)
  console_login.py status [--ops]     print what the browser's session is, no writes
  console_login.py clear [--ops]      retired on the SHARED browser (:9333), see below;
                                      on your own lane port it clears this origin's cookies

--keep AND --press: THE SAME PROCESS, OR NO CEREMONY AT ALL. A virtual authenticator
belongs to the CDP session that added it (below, "Live-verified mechanics"), and this
tool used to remove it and close the tab the instant the session was signed in -- so an
agent could sign in and then had no passkey left to answer a SECOND ceremony on the
console, which is every press the console has (Restart my console, and the passkey
prompts beside it). Measured on pier 2026-12-20 11:56Z (lane pier-roll-0176): the
Restart press fetched /your-pc/restart/options, the prompt never settled, the card's
status line stayed empty, the button stayed live and the machine was not restarted --
the one request is the options fetch, because the assertion is what posts. So --keep
attaches the passkey whether or not a sign-in ceremony is needed, holds it for the
presses this run names, and removes it at the end; --press takes a REGEX matched
case-insensitively against a visible control's text (cdp.press's own contract: a real
mouse press, hit-tested, so it carries user activation). Each press then reports two
facts apart: whether the control was pressed, and whether the passkey actually answered
(the authenticator's own sign counter, which is the same record the store write-back
trusts). What the page ANSWERED is a third fact, and it is read from the console's own
outcome regions only -- #ops-status, or a status region inside (or beside) the pressed
control's own form or card -- so the push-notification island's "Notifications are off for
this device" can never be printed as the outcome of an act (2026-12-20); a press that
changed none of those regions is reported as "no outcome shown". Exit 7 = no visible
control matched the regex; exit 8 = the press fired and the passkey did not answer, so the
ceremony -- not the press -- is what failed.

A COUNTER IS READ FROM THE SERVER AND WRITTEN BACK THROUGH IT (lane signup-e2e-red,
2026-12-20). `bw get item` is served from a LOCAL copy of the vault, and that copy can be a revision
behind: measured on pier's own console passkey, `bw get` answered counter 27 while the server held 28,
so the run seeded 27 + 1 = 28 -- a number the console had already accepted that morning -- and was
refused 401 clone_detected twice ("your account already has a later use of it, which is what a copy of
the passkey looks like"). Nothing had been cloned: the store was READ stale. The write-back could not
correct it either, because `bw edit` carries the revisionDate the local copy holds and the vault refused
every write for as long as the copy was stale ("The client copy of this cipher is out of date. Resync the
client and try again.") -- a refusal this file's writer swallowed, so each run printed the counter it had
just signed as if it had been stored, and the next run read the same stale number and signed it again.
So a login item's counter is read AFTER a `bw sync`, written under soft_authn's store lock with ONE
sync-and-retry on that refusal, and a write that does not land is printed as NOT stored, in the vault's
own words. `resync` raises the stored counter above everything this machine knows it signed, for the
other case -- a relying party that has already accepted a number no record here holds; it is
deliberately NOT part of a sign-in, because a second assertion per run is a second counter the console
sees for no reason.

WHOSE SESSION IT IS (lane tutto-home, 2026-12-18). A live session is not the same
fact as the session you wanted: the console's pages are templates to whoever is
signed in, so "tenant session already live" over ANOTHER tenant's session is a
green line about a page that is not yours. This is exactly what happened on the
shared browser at 10:03Z - a lane read tutto's card reading the page as the
verification tenant, and the tool said the session was already live. So the tool
now reads the console's own identity strip (templates/base.html's "Signed in as
<name> (<alias>)", which is resolved from the session row and never from the
request) and compares it with the tenant asked for: login REFUSES on a mismatch
and names both, status prints it, and the only place the tool signs anybody out
is a LANE browser, where the profile is that lane's.

Env: CDP_PORT (9333), CDP_LANE (console-login), BW_ITEM / BW_ITEM_OPS (item names,
see below), CONSOLE_LOGIN_TENANT (the tenant login checks for, default "verify"),
CONSOLE_LOGIN_TIMEOUT (25).

clear REFUSES on the shared browser (CDP_PORT 9333). It clears this ORIGIN's
cookies, and the origin is shared: on 2026-12-14 at 11:19Z one lane's clear wiped
console.example.test's session and IndexedDB for every lane at once and killed
another lane's armed passkey tab mid-ceremony — a tab that takes minutes of
Bitwarden and CDP work to rebuild. A cold start is a per-lane need, so it costs a
per-lane browser: agent-browser.sh start --port auto (9334..9400, its own
profile), then CDP_PORT=<that port> console_login.py clear, and stop it after.

Credentials (Bitwarden, read through the bw shim; never printed, never written to
a file):
  tenant   'example verification tenant console passkey'
  operator 'ops.example.test (widgets/test-operator-passkey)'
... and any soft_authn SECURE NOTE, by name: 'agent passkey <rpId> <user>' is one item per
credential, which is where every passkey this tooling registers itself lands - the test tenants'
console passkeys included ('agent passkey console.example.test run4'). Both shapes are
read (a login item's fido2Credentials, or a note's credential set filtered by the target's rpId);
a note's JWK becomes the PKCS#8 DER CDP wants (pkcs8_from_jwk), and its counter is written back
through soft_authn.bw_save, the one writer that snapshots the item and re-reads it.
A login item carries one fido2 credential (credentialId, keyValue, rpId, userHandle, counter,
discoverable). A run streams it into
WebAuthn.addCredential, seeds the sign counter strictly above the store's, and
writes the counter the authenticator reached back into the item AFTER EVERY
CEREMONY, successful or not — the relying party refuses a replayed counter, so the
store is the one record of it, and a run that leaves the store behind the
authenticator makes the NEXT run look like a cloned authenticator. Measured
2026-12-14 16:35Z, on the verification tenant: a failed sign-in that returned
before the write-back left the store at 10 while the virtual authenticator had
reached 100002, and the tenant's next page load logged "passkey sign-count
regression" + "passkey clone warning" for a credential no person had touched.

Live-verified mechanics (2026-12-13, Helium 0.23.1.1 / Chrome 159, agent browser
on :9333, headless wayland output):
  * WebAuthn.* is a PAGE-target domain: WebAuthn.enable on the browser target is
    "'WebAuthn.enable' wasn't found". Everything below goes on the page session.
  * A virtual authenticator belongs to the session that added it: a second
    session's WebAuthn.getCredentials answers "The Virtual Authenticator
    Environment has not been enabled for this session". So one process adds,
    signs and removes.
  * The ceremony needs the page to be the WINDOW's active tab. In a background
    tab the click runs, /login/options is fetched and the promise never settles
    (no error, no credential); after Target.activateTarget the same click signs
    in on the first try. cdp.py's background-first rule protects the OWNER's
    window; the agent browser (agent-browser.sh) is a headed Helium on a private
    headless wayland output — "a focused page" is its own contract — so
    activating a tab here cannot reach a screen a person is looking at.
    Demoting a ceremony tab to background mid-flight is the one way to hang it.
  * Cookies live in the BROWSER CONTEXT, and cdp.py's default lane context is a
    fresh one (Target.createBrowserContext). A sign-in inside it is invisible to
    every other tab, which is why this script signs in in the DEFAULT context:
    the session then belongs to the profile, and any later tab opened with
    `cdp.py newtab URL --shared` (or the default context) is signed in.
  * The console's signup is not needed here: /login is discoverable-login
    (usernameless), one click, one assertion.
"""
import argparse
import base64
import json
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
# The lane that owns the page this tool opens is its own name, unless the lane that ran it named
# one first: cdp.py REFUSES a page no lane names, and 2026-12-19 (lane bake-0161b) is why.
os.environ.setdefault("CDP_LANE", "console-login")
import cdp  # noqa: E402  (same-directory CDP driver)
import soft_authn  # noqa: E402  (the one place a Bitwarden fido2 record is decoded)

# The tenant a tenant-console login is FOR, unless the caller names one. It is
# the alias the console's identity strip carries in parentheses, and it is the
# one fact that makes "the session is live" a claim about THIS tenant.
DEFAULT_TENANT = os.environ.get("CONSOLE_LOGIN_TENANT", "verify")

TENANT = {
    "name": "tenant",
    "alias": DEFAULT_TENANT,
    "origin": "https://console.example.test",
    "login_path": "/login",
    "button": "#login-start",
    "signed_in": "/your-pc",
    "item": "example verification tenant console passkey",
    "rp_id": "console.example.test",
}
OPS = {
    "name": "ops",
    "origin": "https://ops.example.test",
    "login_path": "/login",
    "button": "#ops-login-start",
    "signed_in": "/",
    "item": "ops.example.test (widgets/test-operator-passkey)",
    "rp_id": "ops.example.test",
}
TIMEOUT = int(os.environ.get("CONSOLE_LOGIN_TIMEOUT", "25"))

# THE TWO ANSWERS A KEPT PRESS HAS, apart from the sign-in's. "The control was pressed"
# and "the passkey answered" are different facts and a caller acts differently on each:
# a control that is not on the page is a page that changed, a ceremony that never
# settled is a credential or a prompt that could not be answered (the 11:56Z failure).
EXIT_NO_CONTROL = 7
EXIT_NO_CEREMONY = 8


# ---------------------------------------------------------------- Bitwarden

def _bw(args, data=None):
    r = subprocess.run(["bw"] + args, capture_output=True, text=True, input=data)
    if r.returncode != 0:
        raise SystemExit("bw %s failed rc=%d: %s" % (args[0], r.returncode, r.stderr.strip()[:200]))
    return r.stdout


ITEM_ID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def _item(name, rp_id, alias=""):
    """The item NAME (or item id) names and the ONE credential in it that answers rp_id.

    Bitwarden holds a passkey in TWO shapes and this loader reads both:

      * a LOGIN item's `login.fido2Credentials` - the shape the verification tenant's console
        passkey and the operator's have: credentialId, keyValue, rpId, userHandle, counter,
        discoverable;
      * a soft_authn SECURE NOTE: one item per credential, `agent passkey <rpId> <user>`, whose
        notes are the credential set soft_authn.py writes and the software authenticator runs on.
        Every passkey this tooling registers itself lands there - the test tenants' console
        passkeys included. On 2026-12-17 a lane that had to sign in as run4's owner read
        "item 'agent passkey console.example.test run4' carries no fido2 credential" off a
        note that held exactly that credential (the account's slice-owning console passkey, created
        06:49Z the same day): this loader looked at the first shape only, so the one documented
        name for that account was a name this tool could not use (lane cdp-tools-g).

    A note MAY hold more than one record (the aggregate note does, and so does a tenant's note once
    the slice's own relying party shares the credential), so rp_id picks: exactly one answer, or a
    refusal that says what the item holds. The record comes back with rpId set to the rp_id ASKED
    FOR - a credential may answer several relying parties (soft-authenticator.js's rpIds) and CDP
    holds one rpId per credential, so it is the page's RP that must be written, not the first one.
    """
    rows = json.loads(_bw(["list", "items", "--search", name]))
    if ITEM_ID.match(name):
        exact = [i for i in rows if i.get("id") == name] or [{"id": name, "name": name}]
    else:
        exact = [i for i in rows if (i.get("name") or "") == name]
    if not exact:
        # A NAME THE SEARCH DOES NOT ANSWER MAY BE AN ID: resolve_item() answers with one, and
        # bw get item <id> is how an id is read. A string that is neither keeps the refusal it had.
        try:
            exact = [json.loads(_bw(["get", "item", name]))]
        except SystemExit:
            raise SystemExit("no Bitwarden item named %r (%d fuzzy matches); create it first"
                             % (name, len(rows)))
    item = json.loads(_bw(["get", "item", _one_item(exact, alias)["id"]]))
    fido = ((item.get("login") or {}).get("fido2Credentials") or [])
    if fido:
        if len(fido) > 1:
            raise SystemExit("item %r carries %d fido2 credentials: which one is a guess, so this "
                             "refuses" % (name, len(fido)))
        item = _synced_login_item(item)
        fido = ((item.get("login") or {}).get("fido2Credentials") or [])
        return _record_from_fido(item, fido[0], rp_id)
    state = soft_authn.note_state(item.get("notes") or "")
    if state is None:
        raise SystemExit("item %r carries no fido2 credential and no soft_authn credential set: "
                         "its notes are neither a login item's fido2Credentials nor a note this "
                         "tooling writes. Look at it before using it as a passkey" % name)
    answers = [c for c in state.get("credentials") or []
               if rp_id == c.get("rpId") or rp_id in (c.get("rpIds") or [])]
    if len(answers) != 1:
        raise SystemExit(
            "item %r holds %d credential(s) and %d of them answer %r (%s). Name the one you mean, "
            "or use the aggregate note's per-credential item: 'agent passkey <rpId> <user>' is "
            "one item per credential" % (
                name, len(state.get("credentials") or []), len(answers), rp_id,
                ", ".join(sorted({str(c.get("rpId")) for c in state.get("credentials") or []}))
                or "none"))
    return _record_from_note(item, answers[0], rp_id)


BW_WRAPPER = re.compile(r"^bw \S+ failed rc=\d+: ")


def _why(exc):
    """The vault's own sentence for a refusal, without _bw's "bw edit failed rc=1: " wrapper.

    The wrapper is mechanism; a line that ends in "NOT stored" has to end in the vault's words, because
    WHICH refusal it was is the whole thing a reader acts on (a stale copy is curable with a sync, a
    server that will not take the item is not)."""
    return BW_WRAPPER.sub("", soft_authn._one_line(str(exc)))


def _one_item(candidates, alias=""):
    """THE NAME THAT NAMES ONE ITEM, or a refusal that names what it found.

    2026-12-20: TWO login items are called 'console.example.test' -- one for tenant `pier` (counter
    28) and one for `tutto` (counter 11) -- and this loader took `exact[0]`. Which of the two keys
    signed was the vault's search order, i.e. a coin flip between two DIFFERENT private keys, and the
    counter was then written back to whichever one had been read. A tenant alias narrows it; a name
    that still names two items is a refusal, never a guess.
    """
    if len(candidates) == 1:
        return candidates[0]
    if alias:
        asked = [i for i in candidates if _item_user(i) == alias]
        if len(asked) == 1:
            return asked[0]
    raise SystemExit(
        "%d Bitwarden items answer this name and no tenant alias picks one:\n%s\n"
        "Name the item by id (--bw-item <id>) or pass --tenant <alias>: a name that names two keys "
        "is a guess about which passkey signs" % (len(candidates), "\n".join(
            "  id=%s user=%r name=%r" % (i.get("id"), _item_user(i), i.get("name")) for i in candidates)))


def _account_for_rp(item, rp_id):
    """The account whose credential this item holds FOR rp_id, or '' when it holds none.

    A login item's account is login.username; a note's is the userName of its record for that rpId.
    Narrowed by rpId on purpose: an item may hold credentials for several relying parties, and the
    account of the one this tool is about to sign with is the only one that matters."""
    login = item.get("login") or {}
    for fido in login.get("fido2Credentials") or []:
        if fido.get("rpId") == rp_id or rp_id in (fido.get("rpIds") or []):
            return str(login.get("username") or "")
    state = soft_authn.note_state(item.get("notes") or "") or {}
    for cred in state.get("credentials") or []:
        if rp_id == cred.get("rpId") or rp_id in (cred.get("rpIds") or []):
            return str(cred.get("userName") or "")
    return ""


def resolve_item(target, alias, given=""):
    """The item this sign-in is for, by id or name: the caller's, else the TENANT'S OWN.

    THE ALIAS IS THE KEY, NOT A TIE-BREAK (2026-12-20, measured by the user-walk). "login --tenant
    pier" with no --bw-item signed in as VERIFY: the caller named no item, that fell back to the
    target's default ("example verification tenant console passkey"), and the alias never entered the
    decision - so the run spent an assertion on the verification tenant's passkey and was refused an
    assertion later, because the page said verify. Every console passkey item names its account
    (measured: pier, tutto, test, verify), so the alias CAN choose the item - and an item chosen by
    ID cannot be the wrong one twice.

      1. a name the caller gave (--bw-item, BW_ITEM), which _item tie-breaks by the same alias;
      2. exactly one item whose credential for this rpId belongs to the alias, returned BY ID;
      3. the target's default - which must name the alias too, or this refuses: a sign-in as somebody
         else is not a version of this one.
    """
    if given:
        return given
    rows = json.loads(_bw(["list", "items"]))
    hits = [i for i in rows if alias and _account_for_rp(i, target["rp_id"]) == alias]
    if len(hits) == 1:
        if (hits[0].get("name") or "") != target["item"]:
            print("%s: this tenant's console passkey is the item %r (id %s), not this target's "
                  "default %r" % (alias, hits[0].get("name"), hits[0].get("id"), target["item"]))
        return hits[0].get("id")
    if len(hits) > 1:
        raise SystemExit(
            "%d Bitwarden items hold %r's console passkey: %s. Name the one you mean with "
            "--bw-item <id>: two candidates are a guess about which private key signs" % (
                len(hits), alias,
                ", ".join("%r (id %s)" % (i.get("name"), i.get("id")) for i in hits)))
    default = target["item"]
    accounts = sorted({_account_for_rp(i, target["rp_id"]) for i in rows
                       if (i.get("name") or "") == default} - {""})
    if alias and accounts and alias not in accounts:
        census = ", ".join(sorted({"%s (%s)" % (_account_for_rp(i, target["rp_id"]) or "?",
                                                i.get("name"))
                                   for i in rows if _account_for_rp(i, target["rp_id"])}))
        raise SystemExit(
            "no Bitwarden item holds a console passkey for tenant %r, and this target's default "
            "item %r belongs to %s. Name the item that does with --bw-item <id or name>; what the "
            "vault holds for this rpId is: %s" % (alias, default, ", ".join(accounts), census))
    return default


def _item_user(item):
    """The account an item holds a credential for: a login item's username, else the note's first
    credential's userName ('' when the item does not say)."""
    login = item.get("login") or {}
    if login.get("username"):
        return str(login["username"])
    state = soft_authn.note_state(item.get("notes") or "") or {}
    for cred in state.get("credentials") or []:
        if cred.get("userName"):
            return str(cred["userName"])
    return ""


def sync_vault():
    """Bring this client's copy of the vault up to the server's: True when it synced.

    A bw READ IS SERVED FROM A LOCAL COPY, AND THE COPY CAN BE BEHIND. Measured 2026-12-20 on pier's
    console passkey: `bw get item` answered counter 27 while `bw sync` then answered 28 -- so every
    run seeded 28, a number the console had accepted at 00:08Z that day, and was refused as a copy of
    the passkey. The seed is the one number in this file that may not be a stale read.
    """
    try:
        _bw(["sync"])
        return True
    except SystemExit as exc:
        print("note: the vault could not be synced (%s), so the counter read below is this client's "
              "copy and may be behind the item the relying party counts" % _why(exc), file=sys.stderr)
        return False


def _synced_login_item(item):
    """A LOGIN item as the SERVER holds it, with a line when the local copy was behind.

    The read this returns is the one the seed is built from, so it may not come from a copy the vault
    has already superseded (see sync_vault). A note item is left alone: soft_authn.bw_load is its
    reader and its own writers are the ones that keep it current."""
    before = ((item.get("login") or {}).get("fido2Credentials") or [{}])[0].get("counter")
    if not sync_vault():
        return item
    try:
        fresh = json.loads(_bw(["get", "item", item["id"]]))
    except SystemExit:
        return item
    if not ((fresh.get("login") or {}).get("fido2Credentials") or []):
        return item
    after = fresh["login"]["fido2Credentials"][0].get("counter")
    if str(before) != str(after):
        print("the vault's own copy was behind: it said the counter is %s and the server says %s "
              "(a bw read is served from a local copy, and a seed built on the stale one is the "
              "number the console refuses as a replay)" % (before, after))
    return fresh


def _record_from_fido(item, fido, rp_id):
    """One login item's fido2 record, in this file's own shape (the key already DER)."""
    key = b64u_dec(fido["keyValue"])
    if key[:1] != b"\x30":
        raise SystemExit("stored private key is not DER")
    return {"item": item, "note": False, "credId": soft_authn.bw_credential_id(fido),
            "privateKey": key, "rpId": rp_id,
            "rpIds": [fido["rpId"]] + [r for r in (fido.get("rpIds") or []) if r != fido["rpId"]],
            "userHandle": soft_authn.bw_user_handle(fido),
            "signCount": int(fido.get("counter") or 0),
            "discoverable": str(fido.get("discoverable")).lower() == "true"}


def _record_from_note(item, rec, rp_id):
    """One note record, in this file's own shape. soft_authn stores the JWK the software
    authenticator registered with; CDP wants the same key as PKCS#8 DER (pkcs8_from_jwk). A note
    record is always RESIDENT: soft-authenticator.js registers resident keys (credProps.rk = true)."""
    jwk = rec.get("privateKeyJwk")
    if not isinstance(jwk, dict) or not jwk.get("d"):
        raise SystemExit("note item %r holds a credential with no private key: it could sign "
                         "nothing, and a JWK is the only shape this tooling writes" % item["id"])
    return {"item": item, "note": True, "credId": soft_authn.unb64u(rec["credId"]),
            "privateKey": pkcs8_from_jwk(jwk), "rpId": rp_id,
            "rpIds": [rec.get("rpId")] + list(rec.get("rpIds") or []),
            "userHandle": soft_authn.unb64u(rec.get("userHandle") or ""),
            "signCount": int(rec.get("signCount") or 0), "discoverable": True}


def b64u_dec(s):
    s = (s or "").replace("-", "+").replace("_", "/")
    return base64.b64decode(s + "=" * (-len(s) % 4))


def b64u(b):
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


# ---------------------------------------------------------------- the JWK a note holds -> DER

# The two OIDs a P-256 key's PKCS#8 names, as DER OBJECT IDENTIFIER *contents* (the tag and the
# length are _der's job): 1.2.840.10045.2.1 ecPublicKey, 1.2.840.10045.3.1.7 prime256v1.
OID_EC_PUBLIC_KEY = bytes.fromhex("2a8648ce3d0201")
OID_PRIME256V1 = bytes.fromhex("2a8648ce3d030107")


def _der(tag, body):
    """One DER TLV: the tag, its length (short or long form), then the body."""
    n = len(body)
    if n < 0x80:
        return bytes([tag, n]) + body
    wide = n.to_bytes((n.bit_length() + 7) // 8, "big")
    return bytes([tag, 0x80 | len(wide)]) + wide + body


def pkcs8_from_jwk(jwk):
    """PKCS#8 DER for the P-256 private key a soft_authn note stores as a WebCrypto JWK.

    CDP's WebAuthn.addCredential takes the private key as DER (`privateKey`), and a note carries
    the JWK the software authenticator registered with: same scalar, different container. Written
    here rather than with a library because this host has no `cryptography` module (the same reason
    soft_authn.py carries its own P-256):

      PrivateKeyInfo ::= SEQUENCE { INTEGER 0,
                                    SEQUENCE { OID ecPublicKey, OID prime256v1 },
                                    OCTET STRING ECPrivateKey }
      ECPrivateKey   ::= SEQUENCE { INTEGER 1, OCTET STRING privateKey,
                                    [0] parameters (OID prime256v1),
                                    [1] publicKey (BIT STRING, 0x04 || X || Y) }

    d, x and y are FIXED-WIDTH in a P-256 JWK (32 bytes each, base64url), and the DER of a key with
    a leading zero byte must keep all 32 - a scalar or a coordinate that lost a byte is a different
    key (soft_authn.bw_bytes' lesson on the credential id, 2026-12-14). Longer-than-P-256 key
    material is refused instead of being written into a P-256 container.
    """
    d = b64u_dec(jwk["d"])
    x = b64u_dec(jwk["x"])
    y = b64u_dec(jwk["y"])
    for name, raw in (("d", d), ("x", x), ("y", y)):
        if len(raw) != 32:
            raise SystemExit("a P-256 JWK's %s is 32 bytes and this one is %d: writing it into a "
                             "P-256 container would make a key nothing can verify" % (name, len(raw)))
    ec = _der(0x30,
              _der(0x02, b"\x01")
              + _der(0x04, d)
              + _der(0xa0, _der(0x06, OID_PRIME256V1))
              + _der(0xa1, _der(0x03, b"\x00" + b"\x04" + x + y)))
    return _der(0x30,
                _der(0x02, b"\x00")
                + _der(0x30, _der(0x06, OID_EC_PUBLIC_KEY) + _der(0x06, OID_PRIME256V1))
                + _der(0x04, ec))


def credential_from(rec, seed_above):
    """Map one vault record (_item's shape) onto CDP's credential object.

    seed_above is the count this machine last SIGNED for the credential (soft_authn's counter
    ledger, 2026-12-20). The vault's copy can be behind it - the write-back a ceremony triggers is a
    separate write, and a lane's own SIGTERM lands inside it - and seeding from the vault alone makes
    this tool sign a number the relying party has already accepted, which it refuses as a copy of the
    passkey (console 401 clone_detected). 0 for a caller that means the item's own count.

    The credential id and the user handle of a LOGIN item go through soft_authn.bw_bytes, which
    knows the two shapes Bitwarden writes: "b64.<base64url>", and a plain GUID whose 16 raw bytes
    are what the relying party registered. base64url-decoding the GUID instead yields 27 bytes and
    made four good vault items read as stale on 2026-12-14 (the DB row was 16 bytes the whole
    time). A note's fields are already decoded raw. Either way the sign counter starts strictly
    above what the store holds: the relying party refuses a replayed counter."""
    counter = max(int(rec.get("signCount") or 0), seed_above) + 1
    return {
        "credentialId": base64.b64encode(rec["credId"]).decode(),
        "isResidentCredential": rec["discoverable"],
        "rpId": rec["rpId"],
        "privateKey": base64.b64encode(rec["privateKey"]).decode(),
        "userHandle": base64.b64encode(rec["userHandle"]).decode(),
        "signCount": counter,
    }, counter


def seed_for(rec):
    """The count this tool must seed ABOVE: the higher of the item's own and this machine's ledger.

    A counter is the one thing a relying party will refuse forever once it repeats, and the vault's
    copy is written AFTER a ceremony - by a write a lane's own SIGTERM can cut short (2026-12-20).
    soft_authn's ledger is the count this machine has actually signed, so the seed is the higher of
    the two and Chrome's virtual authenticator starts strictly above both."""
    return max(int(rec.get("signCount") or 0),
               soft_authn.counters_read().get(soft_authn.b64u(rec["credId"]), 0))


def live_counter(tab, aid):
    """The sign counter the virtual authenticator has reached, or 0 when it cannot say.

    0 is "nothing to write": a credential the authenticator no longer holds (a removed
    authenticator, a closed tab) has no counter, and storing a zero would move the store
    BACKWARDS — the one direction that breaks the next sign-in."""
    live = tab.send("WebAuthn.getCredentials", {"authenticatorId": aid}).get("credentials", [])
    return int(live[0].get("signCount") or 0) if live else 0


def ledger_note(rec, count):
    """Record on soft_authn's counter ledger the highest count this credential can have signed.

    THE LEDGER IS WHY A LOST WRITE IS NOT A REPLAYED COUNTER. soft_authn keeps it for its own
    ceremonies; this tool's LOGIN items had no entry at all (measured 2026-12-20: pier's console
    credential was absent from the ledger's 30 rows), so the vault's copy was the only record and a
    write the vault refused left nothing behind. Called BEFORE the ceremony with the SEED -- the
    authenticator can sign nothing lower, so the reserve is a floor even if this run is killed -- and
    at every write-back with the count the authenticator actually reached.
    """
    try:
        soft_authn.counters_note({"credentials": [
            {"credId": soft_authn.b64u(rec["credId"]), "signCount": int(count)}]})
    except Exception as exc:  # noqa: BLE001 - a ledger write may never stop a sign-in
        print("note: the counter ledger could not be written (%s)" % exc, file=sys.stderr)


def store_counter(rec, counter):
    """Write the sign counter this run left the credential at back into the item: (stored, why not).

    Two shapes, two writers, and neither is this file's when the item is a NOTE: a soft_authn note
    belongs to soft_authn.py, whose bw_save is the only writer that snapshots the item
    (age-encrypted, decrypted back and compared) before the change, refuses a write that would drop
    a credential, and re-reads the item afterwards. A note edited here with bw's own `edit` would
    be a second writer of that file with none of the three - and the 2026-12-14 loss (a seven-
    credential note overwritten by a one-credential push) is what those three exist to prevent.

    NOTHING HERE IS SILENT ANY MORE (2026-12-20). The second element is the reason a write did not
    land, in the vault's own sentence, because a counter that is printed as stored while the item
    still holds the old one is exactly the run that makes the next one sign a replayed number."""
    counter = int(counter)
    ledger_note(rec, counter)
    if int(rec.get("signCount") or 0) == counter:
        return False, ""          # the read already said this: nothing to write, nothing to say
    if rec["note"]:
        state = soft_authn.bw_load()
        hit = [c for c in state["credentials"]
               if c.get("credId") == soft_authn.b64u(rec["credId"])]
        if len(hit) != 1:
            return False, "the vault moved under this run: no counter write, never a guess"
        hit[0]["signCount"] = counter
        try:
            return soft_authn.bw_save(state) != "unchanged", ""
        except SystemExit as exc:
            return False, _why(exc)
    return _write_login_counter(rec["item"]["id"], counter)


def store_line(stored, why):
    """What a counter print says after the number: stored, nothing to store, or NOT STORED and why.

    The third case is the one this line exists for: before 2026-12-20 a refused write-back printed
    the bare number, which reads as "the store holds this" to every caller and to every log reader."""
    if stored:
        return " (stored in Bitwarden)"
    if why:
        return " (NOT stored: %s)" % why
    return ""


def _write_login_counter(item_id, counter):
    """One LOGIN item's counter, written through the vault's own revision check: (stored, why not).

    THE REFUSAL THIS ANSWERS (measured 2026-12-20). `bw edit` sends the revisionDate the CLIENT's copy
    holds; when the server's copy is a revision ahead, the vault refuses -- "The client copy of this
    cipher is out of date. Resync the client and try again." -- and this writer had no sync and no
    retry, so on pier's console passkey EVERY write-back of that afternoon was refused and turned
    into a bare `return False`. The run printed the counter it had just signed, the item stayed where
    it was, and the next run read the same stale number and signed it again: a counter that can never
    advance. A stale copy is the one refusal answered with a sync and one retry; everything else is
    reported, never retried, because a second write of a counter that may not be the highest is the
    failure this whole file exists to prevent.

    The store lock is soft_authn's (flock over the whole store): a counter write is a read-modify-
    write, and two of them on one item is what the 2026-12-19 vault refusal was."""
    with soft_authn.store_lock():
        for attempt in (1, 2):
            try:
                item = json.loads(_bw(["get", "item", item_id]))
            except SystemExit as exc:
                return False, "the item could not be read (%s)" % _why(exc)
            fido = ((item.get("login") or {}).get("fido2Credentials") or [])
            if not fido:
                return False, "the item no longer carries a fido2 credential"
            if int(fido[0].get("counter") or 0) == counter:
                return False, ""      # another writer landed it between our read and our write
            fido[0]["counter"] = str(counter)
            enc = subprocess.run(["bw", "encode"], input=json.dumps(item), capture_output=True, text=True)
            if enc.returncode != 0:
                return False, "bw encode rc=%d" % enc.returncode
            try:
                _bw(["edit", "item", item_id, enc.stdout.strip()])
                return True, ""
            except SystemExit as exc:
                if attempt == 1 and soft_authn._stale(exc):
                    print("the vault's copy of the item was stale (%s): syncing and retrying the "
                          "write-back once" % _why(exc))
                    if not sync_vault():
                        return False, "the vault refused the write and could not be synced"
                    continue
                return False, _why(exc)
        return False, "the write-back did not land"


# ---------------------------------------------------------------- page driving

STATE = r"""(() => {
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  return {
    url: location.href, path: location.pathname, title: document.title.slice(0, 80),
    heading: (document.querySelector('h1') || {}).innerText || '',
    buttons: [...document.querySelectorAll('button,[role=button]')].filter(vis)
      .map(b => (b.innerText || '').trim()).filter(Boolean).slice(0, 10),
    signed_out: !!document.querySelector('button#login-start,button#ops-login-start'),
    // The console's own identity strip (templates/base.html: "Signed in as
    // <display name> (<alias>)", resolved from the session row). It is the only
    // thing on the page that says WHOSE session this is, and it is absent on a
    // signed-out page - which is a fact, never an empty answer to be read as one.
    signed_in_as: ((document.querySelector('header.site nav span.muted') || {}).innerText || '').trim(),
  };
})()"""


def page_state(tab):
    return tab.eval(STATE)


# The alias the identity strip ends with: "Signed in as Testo Tutto (tutto)".
IDENTITY_ALIAS = re.compile(r"\(([^()]*)\)\s*$")


def console_identity(state):
    """(alias, the strip's own words) for the page this state was read from.

    The strip is "Signed in as <display name> (<alias>)" and a page rendered
    without a session carries none, so ("", "") means "this page did not tell
    me whose session this is" - not "no session". Never guessed from a cookie,
    a path or a title: the strip is the console's own resolution of the session
    row, and it is the only one of the three that knows."""
    text = str(state.get("signed_in_as") or "").strip()
    if not text:
        return "", ""
    who = text[len("Signed in as "):].strip() if text.startswith("Signed in as ") else text
    match = IDENTITY_ALIAS.search(who)
    return (match.group(1).strip() if match else ""), who


def session_verdict(state, target):
    """What THIS page says: ("signed-in", who) | ("signed-out", "") | ("unknown", "").

    THREE ANSWERS, NOT TWO, AND THE THIRD IS THE ONE THAT BIT (2026-12-20, measured by the user-walk).
    A session used to be "we are not on the sign-in page and the sign-in button is absent", so a page
    that had neither drawn its button nor its identity strip counted as LIVE - and a run that had just
    cleared the browser reported "tenant session already live: .../login?next=%2Fyour-pc (nothing to
    do)" and signed nothing. Absence of a button is not evidence of a session; the console's own
    identity strip is (templates/base.html renders it inside {{if .SignedInAs}}, so a page without a
    session CANNOT carry one, and every signed-in console page carries it - the ops console's strip is
    the operator's name without the "Signed in as" prefix, which is why who, not the alias, is the
    evidence).

      * the sign-in page (the login path, under it, or a URL carrying the console's own next= marker)
        is signed-out, whatever the page has finished drawing;
      * the identity strip is signed-in, and names who;
      * the sign-in button is signed-out;
      * anything else is UNKNOWN: a page still painting. A caller re-reads it once and then treats
        unknown as signed-out - signing in over a session the console already has costs one assertion,
        and doing nothing over a session that is not there costs the whole run.
    """
    path = str(state.get("path") or "")
    login_path = str(target["login_path"]).rstrip("/")
    if (path == login_path or path.startswith(login_path + "/")
            or "next=" in str(state.get("url") or "")):
        return "signed-out", ""
    alias, who = console_identity(state)
    if who:
        return "signed-in", (alias or who)
    if state.get("signed_out"):
        return "signed-out", ""
    return "unknown", ""


def is_signed_in(state, target):
    """Signed in = the console's own page says so (see session_verdict), never less."""
    return session_verdict(state, target)[0] == "signed-in"


def settle_session(tab, target, seconds=1.5):
    """page_state, re-read once when the page has not finished saying either thing.

    A tab that was opened and painted before the console's island ran is UNKNOWN for a moment; reading
    it once is how a page that is about to draw its strip is not mistaken for a signed-out one."""
    state = page_state(tab)
    if session_verdict(state, target)[0] != "unknown":
        return state
    time.sleep(seconds)
    return page_state(tab)


def open_default_tab(url, wait=4):
    """A tab in the browser's DEFAULT context: its cookies are the profile's."""
    tid = cdp.create_tab(url, background=True, own_context=False)
    time.sleep(wait)
    target = next((t for t in cdp.targets() if t["id"] == tid), None)
    if target is None:
        raise SystemExit("the tab for %s disappeared" % url)
    return tid, cdp.Tab(target)


# ---------------------------------------------------------------- what a press answered

# WHERE A PRESS'S ANSWER CAN APPEAR, read off widgets's own markup (2026-12-20:
# internal/web/static/console.js, internal/web/static/action.js, internal/web/static/restart.js and
# internal/web/templates/console_*.html, your_pc_restart.html, push_island.html):
#
#   #ops-status           console.js status() writes EVERY sentence the console's island has to say
#                         into this one node, and console_login/console_queue/console_purge/
#                         console_register/console_tenant/console_stepup/console_recovery_passkey
#                         all serve it (<p id="ops-status" role="status" aria-live="polite">);
#   [data-island-status]  console.js statusNear() creates this line BESIDE the control that was
#                         pressed, so a sentence is never said to nobody;
#   [data-action-status]  action.js statusOf() writes a card's outcome into a node INSIDE the card
#                         the pressed control belongs to;
#   the card's own line   your_pc_restart.html serves #your-restart-status (role=status) inside
#                         #your-restart, and restart.js writes it.
#
# WHAT IS DELIBERATELY NOT IN THAT LIST. The push-notification island's #push-state is a
# role="status" node (templates/push_island.html) and console_base.html renders the page notice as
# role="status" too, so both sit in the same document as #ops-status and come FIRST in it. Reading
# "every role=status on the page" therefore answered a queue press with "Notifications are off for
# this device" (2026-12-20): a line about the device, quoted as the outcome of an act, which reads
# to any caller as the console's answer. So a press is judged by a region that BELONGS TO IT --
# #ops-status, or a region inside (or beside) the pressed control's own form/card -- and a press
# that changed none of them is answered with "no outcome shown", never with whatever else is on
# screen.
OUTCOME_PARTS = ("ops", "form", "beside", "card")

# cdp.press's own control set (cdp.press's default), used here so the region read is the region of
# the control the press will actually land on.
CONTROL_SELECTOR = "button, a.button"

OUTCOME_ARM = r"""(() => {
  const re = new RegExp(%(pattern)s, 'i');
  const vis = (b) => b && !b.disabled && b.offsetParent !== null;
  const els = Array.from(document.querySelectorAll(%(selector)s)).filter(vis);
  const el = els.find((x) => re.test(((x.innerText || x.getAttribute('aria-label') || '') || '').trim()));
  const read = (n) => ((n.innerText || n.textContent || '') + '').trim().replace(/\s+/g, ' ').slice(0, 400);
  // A SENTENCE LIVES IN AN ELEMENT THAT HOLDS TEXT. console_purge.html carries a textarea with
  // aria-live that the page paints the passkey ASSERTION into: an assertion is a capability, not a
  // sentence about the act, so elements that hold a VALUE are never read here.
  const sentence = (n) => !!n && (/^(P|DIV|SPAN|OUTPUT|LI|SMALL|SECTION|TD|DD)$/i.test(n.tagName)
                                 || n.hasAttribute('data-action-status')
                                 || n.getAttribute('data-island-status') === '1');
  const found = [];
  const add = (node, part) => {
    if (!sentence(node) || found.some((f) => f.node === node)) return;
    found.push({node: node, part: part, id: node.id || ''});
  };
  if (el) {
    add(document.getElementById('ops-status'), 'ops');
    // THE CONTROL'S FORM AND ITS CARD, EITHER WAY ROUND: the card's own status line sits inside the
    // card even when the control that writes it is in a form within the card.
    [['form', el.closest('form')],
     ['card', el.closest('section, article, .card, fieldset, [role=group]')]].forEach((pair) => {
      const part = pair[0], host = pair[1];
      if (!host) return;
      Array.from(host.querySelectorAll('[role=status], [aria-live], [data-action-status], [data-island-status]'))
        .forEach((n) => add(n, part));
      // statusNear() puts its line BESIDE the host, not inside it.
      const beside = host.nextElementSibling;
      if (beside && beside.getAttribute && beside.getAttribute('data-island-status') === '1') add(beside, 'beside');
    });
    const own = el.nextElementSibling;
    if (own && own.getAttribute && own.getAttribute('data-island-status') === '1') add(own, 'beside');
    // A LINE statusNear() CREATES AFTER THIS POINT IS NOT READ, and does not need to be: it calls
    // status() first, so the sentence is in #ops-status too, and guessing at a node that did not
    // exist when the press was armed is how a reader ends up quoting the next script's line.
  }
  window.__pcPressOutcome = found.map((f, i) => ({key: 'c' + i, part: f.part, id: f.id, node: f.node}));
  return {found: !!el, candidates: found.map((f, i) => ({key: 'c' + i, part: f.part, id: f.id,
                                                         text: read(f.node)}))};
})()"""

OUTCOME_READ = r"""(() => {
  const read = (n) => ((n.innerText || n.textContent || '') + '').trim().replace(/\s+/g, ' ').slice(0, 400);
  const scope = window.__pcPressOutcome;
  if (!scope) {
    // THE DOCUMENT THAT WAS PRESSED IS GONE (a form POST, a redirect): its regions went with it, and
    // the one page-level region the console still owns is #ops-status. Anything else on the new page
    // belongs to no press.
    const ops = document.getElementById('ops-status');
    return {here: false, title: (document.title || '').slice(0, 80), candidates: [],
            ops: ops ? read(ops) : ''};
  }
  return {here: true, title: (document.title || '').slice(0, 80), ops: '',
          candidates: scope.map((entry) => {
            let node = entry.node;
            if (!node || !node.isConnected) node = entry.id ? document.getElementById(entry.id) : null;
            return {key: entry.key, part: entry.part, id: entry.id,
                    text: node ? read(node) : '', gone: !node};
          })};
})()"""


def outcome_regions(candidates):
    """The regions THIS press may be judged by, out of the candidates the page listed.

    The page lists what it has and says what part each region plays; the RULE is here so it can be
    read and tested without a browser, and so that a page which mis-classifies a region degrades to
    "no outcome shown" rather than to quoting it."""
    return [c for c in (candidates or []) if c.get("part") in OUTCOME_PARTS]


def outcome_lines(scope, after):
    """What the page says about the press just made: the outcome regions whose WORDS CHANGED.

    A region that says the same thing before and after the press is not this press's answer - that is
    the whole of the 2026-12-20 false green (the queue page's notification island said its line
    before the Find press and after it, and was printed as the outcome). Nor is a region the press
    does not own: see OUTCOME_PARTS."""
    after = after or {}
    got = {str(c.get("key")): c for c in (after.get("candidates") or [])}
    said = []
    for old in outcome_regions(scope):
        new = got.get(str(old.get("key"))) or {}
        text = str(new.get("text") or "").strip()
        if not text or new.get("gone") or text == str(old.get("text") or "").strip():
            continue
        said.append(text[:200])
    if not after.get("here", True):
        # The pressed document is gone; #ops-status on the one that replaced it is this press's answer
        # only when it says something the page it left did not already say.
        fresh = str(after.get("ops") or "").strip()
        before_ops = [str(o.get("text") or "").strip() for o in outcome_regions(scope) if o.get("part") == "ops"]
        if fresh and fresh not in before_ops:
            said.append(fresh[:200])
    return said


def arm_outcomes(tab, pattern):
    """The regions a press of PATTERN may be judged by, with their words BEFORE it.

    An empty list is a page that could not say where its own answer goes, or a page with no control
    matching yet; either way the press is then answered with "no outcome shown"."""
    try:
        page = tab.eval(OUTCOME_ARM % {"pattern": json.dumps(pattern),
                                       "selector": json.dumps(CONTROL_SELECTOR)})
    except Exception:  # noqa: BLE001 - a page that cannot answer says nothing, never something else
        return []
    return (page or {}).get("candidates") or []


def say_outcome(scope, tab):
    """Print what the page says about the press: the regions it owns AND changed, or that none did.

    Nothing here judges the sentence - the console's words are the console's - and nothing here reads
    a region the press does not own (see OUTCOME_PARTS)."""
    try:
        after = tab.eval(OUTCOME_READ) or {}
    except Exception:  # noqa: BLE001 - a page that cannot answer says nothing, never something else
        after = {}
    said = outcome_lines(scope, after)
    if said:
        for line in said:
            print("  the page says: %s" % line)
        return
    if not after.get("here", True):
        print("  the page says: no outcome shown (the press left the page: %s)"
              % (after.get("title") or "a new one"))
        return
    print("  the page says: no outcome shown (no #ops-status and no status region belonging to the "
          "pressed control changed after the press)")


def press_controls(tab, aid, presses):
    """Press the controls the caller named with this run's passkey. 0, or the code that says why not.

    ONE PROCESS, BECAUSE THE CREDENTIAL LIVES IN ONE SESSION. A virtual authenticator
    belongs to the CDP session that added it, so the passkey that signed in is only
    answerable while this run still holds the tab -- which is why the presses are here
    and not a second command a caller could run afterwards.

    TWO FACTS, SAID APART, because a caller acts differently on each:

      * THE CONTROL WAS PRESSED. cdp.press is a real mouse press at the control's own
        point, hit-tested and retried when something covers it (the 2026-12-14 lesson:
        a blind press lands on a modal's overlay and closes it silently). No visible
        control matching the regex, or one that stays covered, is EXIT_NO_CONTROL.
      * THE PASSKEY ANSWERED. The authenticator's own sign counter is read before and
        after: a counter that moved is proof an assertion was made, and it is the same
        record the store write-back already trusts (see the module note's measured
        clone warning). A press whose counter did not move is EXIT_NO_CEREMONY: the
        ceremony -- the prompt, the credential, the page's own script -- is what failed,
        not the press, and saying "pressed" there is how a lane reports a restart it
        never asked for.

    What the page SAYS afterwards is printed and never judged: the console's verdict is
    the card's own sentence, and this tool invents none. WHICH sentence is a rule and not a guess
    (see OUTCOME_PARTS): the regions that belong to the pressed control, and only the ones whose
    words changed - the page's unrelated status lines (the push-notification island's, the page
    notice) are never quoted as the outcome of an act, and a press that changed none of its own
    regions is reported as "no outcome shown".
    """
    for pattern in presses:
        before = live_counter(tab, aid)
        # THE REGIONS THIS PRESS MAY BE JUDGED BY ARE TAKEN BEFORE IT, with the words they carry: a
        # region that says the same thing afterwards is not this press's answer (see OUTCOME_PARTS).
        scope = arm_outcomes(tab, pattern)
        spot = cdp.press(tab, pattern, CONTROL_SELECTOR)
        if spot is None:
            # THE PAGE'S OWN TITLE, NOT ITS ADDRESS: a lane's console URL can carry a
            # sign-in callback's ?code= (docs/invariants/browser-tool-print-carries-no-live-
            # capability.md), and "which page was this" does not need one.
            st = page_state(tab)
            print("REFUSED: no visible control matches %r on %s"
                  % (pattern, st.get("title") or st.get("path") or "the page"))
            return EXIT_NO_CONTROL
        if not spot.get("fired"):
            print("REFUSED: the control %r is covered by something else, so nothing was pressed"
                  % (spot.get("text") or pattern,))
            return EXIT_NO_CONTROL
        print("pressed %r" % spot.get("text"))
        deadline = time.time() + TIMEOUT
        count = before
        while time.time() < deadline:
            time.sleep(0.5)
            count = live_counter(tab, aid)
            if count and count != before:
                break
        if not count or count == before:
            print("NOT answered: the passkey did not assert (%d), so the press asked for a "
                  "ceremony this run could not answer" % before)
            say_outcome(scope, tab)
            return EXIT_NO_CEREMONY
        print("the passkey asserted (sign counter %d -> %d)" % (before, count))
        # The assertion is the credential's half; the console's own line is the console's.
        # Give the page a moment to draw it, then print what THIS press answered - the regions it
        # owns and changed, or the fact that none changed.
        time.sleep(1.5)
        say_outcome(scope, tab)
    return 0


def check_session(target):
    """True when the profile already holds a live session for this target.

    The page is read through settle_session: a tab that has painted but not yet said either thing (no
    identity strip and no sign-in button) is re-read once rather than read as a session."""
    tid, tab = open_default_tab(target["origin"] + target["signed_in"])
    try:
        st = settle_session(tab, target)
        return is_signed_in(st, target), st
    finally:
        tab.close()


def sign_in(target, item_name, activate=True, presses=None, alias=""):
    """Sign this browser in, and (with presses) keep the passkey for what comes next.

    presses is a list of regexes; see press_controls for what a press is and what it
    reports. It does not change the sign-in's own rules: an existing session is not
    re-asserted, and the identity it is checked to BE is still the caller's.

    alias narrows a Bitwarden item name that names more than one item (see _one_item).
    """
    presses = presses or []
    rec = _item(item_name, target["rp_id"], alias=alias)
    cred, seed = credential_from(rec, seed_for(rec))
    # THE SEED IS ON THIS MACHINE'S LEDGER BEFORE THE AUTHENTICATOR CAN SPEND IT: the authenticator
    # signs nothing below this number, so the reserve is a floor under every count this run can
    # reach - and it is written before the ceremony, so a run killed mid-ceremony leaves the next
    # one seeding above what this one could have signed.
    ledger_note(rec, seed)
    tid, tab = open_default_tab(target["origin"] + target["login_path"], wait=5)
    aid = None
    try:
        st = settle_session(tab, target)
        live = is_signed_in(st, target)
        if live and not presses:
            print("already signed in:", st["url"])
            return 0, None
        tab.send("Runtime.enable")
        tab.send("WebAuthn.enable", {"enableUI": False})
        aid = tab.send("WebAuthn.addVirtualAuthenticator", {"options": {
            "protocol": "ctap2", "transport": "internal",
            "hasResidentKey": True, "hasUserVerification": True, "isUserVerified": True,
            "automaticPresenceSimulation": True,
            "defaultBackupEligibility": True, "defaultBackupState": True,
        }})["authenticatorId"]
        tab.send("WebAuthn.addCredential", {"authenticatorId": aid, "credential": cred})
        print("authenticator ready (rpId=%s, resident=%s, counter seeded at %d)"
              % (cred["rpId"], cred["isResidentCredential"], seed))
        if live:
            # THE SESSION IS ALREADY THIS PAGE'S, AND THE CEREMONY IS STILL OWED: the
            # passkey is what a press needs, and a live session says nothing about it.
            # No sign-in is re-asserted (a second assertion per run is a second counter
            # the relying party sees for no reason), so the presses run from here.
            print("already signed in:", st["url"], "- keeping the passkey for this run's press")
            if presses and press_controls(tab, aid, presses):
                return EXIT_NO_CEREMONY, st
            return 0, st
        if activate:
            # Load-bearing: a background tab's ceremony never settles (see the
            # module note). The verification browser has no owner-visible window.
            cdp._browser_call("Target.activateTarget", {"targetId": tid})
            time.sleep(0.5)
        clicked = tab.eval("(() => { const b = document.querySelector(%s); if (!b) return false; b.click(); return true; })()"
                           % json.dumps(target["button"]))
        if not clicked:
            print("REFUSED: %s has no %s button (page: %s)" % (target["login_path"], target["button"], st["url"]))
            return 1, None
        deadline = time.time() + TIMEOUT
        state = st
        while time.time() < deadline:
            time.sleep(1)
            state = page_state(tab)
            if is_signed_in(state, target):
                break
        # THE COUNTER IS WRITTEN BACK BEFORE ANY VERDICT ON THE SIGN-IN, and again in
        # the finally below: the assertion happened whether or not the page accepted
        # it, the authenticator has already advanced, and the store is the only record
        # the next run seeds from.
        count = live_counter(tab, aid)
        stored, why = store_counter(rec, count) if count else (False, "")
        if not is_signed_in(state, target):
            print("NOT signed in: still on %s (%s)" % (state["url"], state["heading"][:60]))
            print("sign counter now %d%s" % (count, store_line(stored, why)))
            return 1, None
        print("signed in: %s | %s" % (state["url"], state["title"]))
        print("sign counter now %d%s" % (count, store_line(stored, why)))
        # THE PASSKEY IS KEPT FOR WHAT THE CALLER CAME TO PRESS (--keep --press). It is
        # the same authenticator, so the counter the presses reach goes back to the store
        # in the finally below exactly as the sign-in's does.
        if presses:
            rc = press_controls(tab, aid, presses)
            if rc:
                return rc, state
        return 0, state
    finally:
        if aid:
            # Whatever happened — a refused ceremony, a dead socket, a ^C — the counter
            # the authenticator reached goes back to the store before it is removed.
            try:
                count = live_counter(tab, aid)
                if count:
                    stored, why = store_counter(rec, count)
                    if count and not stored and why:
                        print("sign counter now %d%s" % (count, store_line(stored, why)),
                              file=sys.stderr)
            except Exception:  # noqa: BLE001 — a lost write is worse than a lost log line
                pass
            try:
                tab.send("WebAuthn.removeVirtualAuthenticator", {"authenticatorId": aid})
            except Exception:  # noqa: BLE001 — the authenticator dies with the session anyway
                pass
        tab.close(keep=True)


def confirm(target, state):
    """Open the signed-in page in a FRESH default-context tab: the session is the profile's.

    Two facts, printed apart, because they are not the same fact: the SESSION can
    be live while the page asked for is not served yet. A tenant whose signup is
    in flight is redirected by the router to its own step (tenantLanding), and
    reporting that as "signed in" on /your-pc would be a green line for a page
    the reader did not get. The session is the script's job; the landing is the
    product's, and it is named, never claimed.
    """
    tid, tab = open_default_tab(target["origin"] + target["signed_in"])
    try:
        st = page_state(tab)
        ok = is_signed_in(st, target)
        print("%s: %s | %s" % ("SIGNED-IN" if ok else "SIGNED-OUT", st["url"], st["title"]))
        if ok and st["path"] != target["signed_in"]:
            print("note: %s answers %s (the product's own routing, not a sign-in failure)"
                  % (target["signed_in"], st["path"]))
        return ok, st
    finally:
        tab.close(keep=True)


def wanted_tenant(args, target):
    """The alias this login is FOR: --tenant, else the target's own, else none."""
    if getattr(args, "tenant", ""):
        return args.tenant.strip()
    return (target.get("alias") or "").strip()


def report_wrong_tenant(target, want, have, who):
    """Say WHOSE session this is, and the one way out that does not cost another
    lane its session. Returns the exit code.

    The shared browser (:9333) is every lane's profile, so this never signs
    anybody out of it: the console has ONE session per browser, not one per lane,
    and clearing it is what signed every lane out on 2026-12-14. A lane that needs
    a different tenant gets a browser of its own, where the switch is its own."""
    if int(cdp.PORT) == SHARED_PORT:
        sys.stderr.write(
            "REFUSED: this browser's console session is %s, not %s.\n"
            "\n"
            "The session is live, so nothing here would have signed anybody in - the\n"
            "pages would simply have been read as %s. It is not yours to sign out of: the\n"
            "shared browser at :%d has ONE console session, and clearing it signs every\n"
            "lane out of %s (2026-12-14, below).\n"
            "\n"
            "Read %s's pages on a browser of your own:\n"
            "  tools/verification-browser/agent-browser.sh start --port auto   # 9334..9400, own profile\n"
            "  CDP_PORT=<that port> %s login --tenant %s [--bw-item '<%s's console passkey item>']\n"
            "  tools/verification-browser/agent-browser.sh stop --port <that port>\n"
            % (who or have, want, have, SHARED_PORT, target["origin"], want,
               os.path.basename(sys.argv[0]), want, want))
        return 1
    print("%s session already live, but it is %s, not %s: signing out on this lane browser"
          % (target["name"], who or have, want))
    rc = clear_origin(target)
    if rc != 0:
        return rc
    return 0


def cmd_login(args):
    target = OPS if args.ops else TENANT
    # NO TARGET DEFAULT HERE: the tenant's own item is resolved once a sign-in is actually needed, by
    # the alias (resolve_item), so a live session costs no vault read and "--tenant pier" cannot fall
    # back to the verification tenant's passkey.
    item = args.bw_item or (os.environ.get("BW_ITEM_OPS") if args.ops else os.environ.get("BW_ITEM")) or ""
    want = wanted_tenant(args, target)
    presses = list(getattr(args, "press", None) or [])
    ok, st = check_session(target)
    if ok:
        have, who = console_identity(st)
        if want and have and have != want:
            rc = report_wrong_tenant(target, want, have, who)
            if rc:
                return rc
            ok, st = check_session(target)
            if ok:
                have, who = console_identity(st)
                if want and have and have != want:
                    sys.stderr.write("REFUSED: the session is still %s, not %s\n" % (who or have, want))
                    return 1
        elif want and not have and not presses:
            # The page carries no identity strip, so the one fact this tool may
            # NOT state is that the session is the tenant asked for.
            print("%s session already live: %s" % (target["name"], st["url"]))
            print("note: the page names no account, so it is not checked to be %s" % want)
            return 0
        # A LIVE SESSION IS STILL NO PASSKEY (--keep --press): the presses need the
        # credential, so this arm falls through to sign_in, which attaches it and
        # asserts nothing (the session already is the page's).
        if not presses:
            print("%s session already live: %s (nothing to do)" % (target["name"], st["url"]))
            return 0
    item = resolve_item(target, want, item)
    rc, state = sign_in(target, item, presses=presses, alias=want)
    if rc != 0:
        return rc
    ok, confirmed = confirm(target, state)
    if ok and want:
        have, who = console_identity(confirmed)
        if have and have != want:
            sys.stderr.write("REFUSED: signed in as %s, not %s\n" % (who or have, want))
            return 1
    return 0 if ok else 1


# SHARED_PORT is the browser every lane shares (tools/verification-browser/README.md,
# agent-browser.sh's contract). A lane that wants its own profile starts its own
# browser on a port out of the allocator, so the shared one must never be wiped:
# clearing cookies here is not "my lane's state", it is everyone's.
SHARED_PORT = 9333


def refuse_on_shared_port(cmd):
    """Refuse a whole-origin wipe on the shared browser, naming the way out.

    Returns the exit code to use, or 0 when this is a lane port and the caller may
    proceed."""
    if int(cdp.PORT) != SHARED_PORT:
        return 0
    sys.stderr.write(
        "%s refuses on the shared browser at :%d.\n"
        "\n"
        "It clears this ORIGIN's cookies and IndexedDB, and the origin is shared by every\n"
        "lane: on 2026-12-14 one lane's clear signed every lane out of\n"
        "console.example.test and killed another lane's armed passkey tab mid-ceremony.\n"
        "\n"
        "A cold start is yours to get, on a browser that is yours:\n"
        "  tools/verification-browser/agent-browser.sh start --port auto   # 9334..9400, own profile\n"
        "  CDP_PORT=<that port> %s\n"
        "  tools/verification-browser/agent-browser.sh stop --port <that port>\n"
        % (cmd, SHARED_PORT, cmd))
    return 2


def cmd_clear(args):
    """Sign THIS LANE's browser out of this target: a cold start for the next login.

    Refused on the shared browser: see refuse_on_shared_port."""
    rc = refuse_on_shared_port("console_login.py clear%s" % (" --ops" if args.ops else ""))
    if rc:
        return rc
    return clear_origin(OPS if args.ops else TENANT)


def clear_origin(target):
    """Wipe this origin's cookies on the browser at CDP_PORT. The caller is the
    one that knows whether it may (refuse_on_shared_port is that answer)."""
    tid, tab = open_default_tab(target["origin"] + "/", wait=3)
    try:
        before = page_state(tab)
        tab.send("Storage.clearDataForOrigin", {
            "origin": target["origin"], "storageTypes": "cookies"})
        time.sleep(1)
        tab.send("Page.navigate", {"url": target["origin"] + target["signed_in"]})
        time.sleep(3)
        after = page_state(tab)
        print("%s cookies cleared; %s -> %s" % (target["origin"], before["path"], after["path"]))
        print("now %s" % ("signed-out" if after["signed_out"] else "STILL SIGNED IN"))
        return 0 if after["signed_out"] else 1
    finally:
        tab.close(keep=True)


def cmd_status(args):
    target = OPS if args.ops else TENANT
    want = wanted_tenant(args, target)
    ok, st = check_session(target)
    print("%s %s: %s | %s" % (target["name"], "signed-in" if ok else "signed-out", st["url"], st["title"]))
    print("  heading: %s" % st["heading"][:100])
    print("  sign-in button on page: %s" % st["signed_out"])
    have, who = console_identity(st)
    print("  signed in as: %s" % (who or "(the page names no account)"))
    if ok and want:
        print("  wanted: %s" % want)
        if have and have != want:
            print("  MISMATCH: this session is %s, not %s" % (have, want))
            return 1
    return 0 if ok else 1


def cmd_resync(args):
    """Raise the store's counter above everything this machine knows it signed. NO CEREMONY.

    THE HEAL A REFUSED COUNTER NEEDS. A console that answers clone_detected has accepted a count at or
    above the one this machine just signed, and the store's copy is behind it: this raises the item
    (and soft_authn's ledger) to one above the highest count either record holds, so the next sign-in
    seeds above the number the relying party already has. It never lowers anything - a store that is
    AHEAD of both records is left exactly as it is - and it signs nothing, so it costs the console no
    assertion at all.

    It runs on a SYNCED vault and refuses without one: a resync computed from a stale local copy is
    the same stale seed that got here (2026-12-20)."""
    target = OPS if args.ops else TENANT
    item = args.bw_item or (os.environ.get("BW_ITEM_OPS") if args.ops else os.environ.get("BW_ITEM")) \
        or ""
    want = wanted_tenant(args, target)
    item = resolve_item(target, want, item)
    if not sync_vault():
        print("REFUSED: the vault could not be synced, so there is no authoritative counter to raise "
              "the store above")
        return 1
    rec = _item(item, target["rp_id"], alias=want)
    cid = soft_authn.b64u(rec["credId"])
    stored_now = int(rec.get("signCount") or 0)
    on_ledger = int(soft_authn.counters_read().get(cid, 0))
    floor = max(stored_now, on_ledger, int(getattr(args, "at_least", 0) or 0))
    print("%s: the store holds %d, this machine's ledger holds %d, --at-least %d -> the floor is %d"
          % (item, stored_now, on_ledger, int(getattr(args, "at_least", 0) or 0), floor))
    if stored_now >= floor:
        print("nothing to do: the store is already above everything this machine signed (%d)" % stored_now)
        return 0
    raised = floor + 1
    ok, why = store_counter(rec, raised)
    if not ok:
        print("REFUSED: the store did not take %d%s" % (raised, " (%s)" % why if why else ""))
        return 1
    print("the store now holds %d: the next sign-in seeds at %d, above anything the relying party "
          "has accepted from this machine" % (raised, raised + 1))
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    # The target flags are on the subcommands AND on the group, so both
    # `console_login.py --ops login` and `console_login.py login --ops` work: the
    # flags are read in the spelling a caller writes.
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--ops", action="store_true",
                        help="operator console (ops.example.test) instead of the tenant one")
    common.add_argument("--bw-item", default="",
                        help="Bitwarden item name (defaults per target, or BW_ITEM/BW_ITEM_OPS)")
    common.add_argument("--tenant", default="",
                        help="the tenant alias the session must BE (default: the target's own, "
                             "CONSOLE_LOGIN_TENANT, else verify)")
    common.add_argument("--keep", action="store_true",
                        help="keep the passkey attached after the sign-in, for the presses "
                             "--press names: a virtual authenticator belongs to the CDP "
                             "session that added it, so one process must do both")
    common.add_argument("--press", action="append", metavar="REGEX", default=None,
                        help="with --keep: press the visible control whose text matches this "
                             "regex (repeatable, in the order given). The press reports the control, "
                             "the passkey's own counter, and what #ops-status (or a status region the "
                             "pressed control owns) says after it - or 'no outcome shown'")
    ap.add_argument("--ops", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--bw-item", default="", help=argparse.SUPPRESS)
    ap.add_argument("--tenant", default="", help=argparse.SUPPRESS)
    ap.add_argument("--keep", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--press", action="append", metavar="REGEX", default=None, help=argparse.SUPPRESS)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("login", parents=[common], help="ensure a signed-in session")
    sub.add_parser("status", parents=[common], help="print the session state, change nothing")
    sub.add_parser("clear", parents=[common],
                   help="clear this origin's cookies on a LANE browser (refused on the shared :9333; "
                        "start your own with agent-browser.sh start --port auto)")
    resync = sub.add_parser("resync", parents=[common],
                            help="raise the stored sign counter above what this machine has signed, "
                                 "in one store write and no ceremony (a console that answers "
                                 "clone_detected has accepted a count the store is behind)")
    resync.add_argument("--at-least", type=int, default=0, metavar="N",
                        help="also raise the store above N: the count a refused sign-in printed")
    args = ap.parse_args()
    # THE THREE REFUSALS THAT KEEP --keep FROM BEING A WORD THAT MEANS NOTHING: alone it
    # holds a passkey for no press, without it a press runs with the authenticator
    # already removed, and on another verb there is no sign-in to keep it across.
    if args.press and not args.keep:
        ap.error("--press needs --keep: the passkey is removed before a press without it")
    if args.keep and not args.press:
        ap.error("--keep needs at least one --press: it is what the passkey is kept for")
    if args.keep and args.cmd != "login":
        ap.error("--keep belongs to login: it keeps the passkey the sign-in loaded")
    return {"login": cmd_login, "status": cmd_status, "clear": cmd_clear,
            "resync": cmd_resync}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
