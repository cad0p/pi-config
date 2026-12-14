// SPDX-License-Identifier: MIT
// tsh-guard tests — no agent may change the shared Teleport client state
// (~/.tsh). Matrix per the owner's brief (2026-11-08): every block form
// (plain, --proxy first, env wrapper, sudo -u, timeout, bash -c, && chain)
// plus the read/allow forms.
//
// The shared home is <home>/.tsh (the fixture home, ./test-home.ts); the
// write/edit surface is matched through the absolute path, ~ and $HOME forms.

// FIRST: build the fixture HOME before any guard module is evaluated.
import "./test-home.ts";

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { AGENT_DIR, cleanupTestHome, HOME, TSH_HOME } from "./test-home.ts";

after(cleanupTestHome);

const LOGIN = "tsh-login-owner-only";
const LOGOUT = "no-shared-tsh-logout";
const WRITE = "no-shared-tsh-profile-write";
const EDIT = "no-shared-tsh-profile-edit";
const BASH_WRITE = "no-shared-tsh-bash-write";
const PROXY = "tsh-needs-proxy";
const DISCOVERY = "tsh-discovery-all-clusters";
const WRONG_CLUSTER = "tsh-node-wrong-cluster";
const OPT_IN = "tsh-interactive-optin";
const HOME_CLUSTER = "tsh-home-wrong-cluster";

// The two day-mode homes on the operator Mac, derived from the fixture HOME
// (./test-home.ts): each serves ONE cluster, which is why a command carrying
// one of them to the other cluster's node has no certificate to dial with.
const CTL_HOME = join(HOME, ".local/state/tsh-control/.tsh");
const DAY_HOME = join(HOME, ".local/state/tsh-day-fallback/.tsh");

const SHARED = TSH_HOME;
const PROXY_HOST = "teleport-admin.piercloud.net:443";
// The second cluster (incident 2026-11-22): pc-control and pc-control-mail
// live here, not behind the admin proxy.
const CONTROL_HOST = "teleport-control.piercloud.net:443";

describe("tsh-guard", () => {
	const harness = loadHarness({ config });

	// ---- rule 1: tsh-login-owner-only ----

	it("blocks plain tsh login", async () => {
		await expectBlocks(harness, { command: "tsh login" }, { rule: LOGIN });
	});
	it("blocks tsh login --user=…", async () => {
		await expectBlocks(harness, { command: "tsh login --user=pier" }, { rule: LOGIN });
	});
	it("blocks tsh --proxy=… login (proxy first)", async () => {
		await expectBlocks(harness, { command: `tsh --proxy=${PROXY_HOST} login` }, { rule: LOGIN });
	});
	it("blocks tsh --proxy … login (separate flag value)", async () => {
		await expectBlocks(harness, { command: `tsh --proxy ${PROXY_HOST} login` }, { rule: LOGIN });
	});
	it("blocks tsh login inside a && chain", async () => {
		await expectBlocks(harness, { command: "cd /data/tmp && tsh login" }, { rule: LOGIN });
	});
	it("blocks an env-wrapper prefix (FOO=1 tsh login)", async () => {
		await expectBlocks(harness, { command: "FOO=1 tsh login" }, { rule: LOGIN });
	});
	it("blocks env FOO=1 tsh login (env command wrapper)", async () => {
		await expectBlocks(harness, { command: "env FOO=1 tsh login" }, { rule: LOGIN });
	});
	it("blocks sudo -u pier tsh login", async () => {
		await expectBlocks(harness, { command: "sudo -u pier tsh login" }, { rule: LOGIN });
	});
	it("blocks timeout 30 tsh login", async () => {
		await expectBlocks(harness, { command: "timeout 30 tsh login" }, { rule: LOGIN });
	});
	it("blocks bash -c 'tsh login'", async () => {
		await expectBlocks(harness, { command: "bash -c 'tsh login'" }, { rule: LOGIN });
	});
	it("blocks TELEPORT_HOME=~/.tsh tsh login (shared home spelled as ~)", async () => {
		await expectBlocks(harness, { command: "TELEPORT_HOME=~/.tsh tsh login" }, { rule: LOGIN });
	});
	it("blocks TELEPORT_HOME=$HOME/.tsh tsh login", async () => {
		await expectBlocks(harness, { command: "TELEPORT_HOME=$HOME/.tsh tsh login" }, { rule: LOGIN });
	});
	it("blocks an exported shared TELEPORT_HOME", async () => {
		await expectBlocks(harness, { command: "export TELEPORT_HOME=~/.tsh && tsh login" }, { rule: LOGIN });
	});
	it("blocks an unresolvable TELEPORT_HOME (fail-closed)", async () => {
		await expectBlocks(harness, { command: "TELEPORT_HOME=$ISOLATED tsh login" }, { rule: LOGIN });
	});

	// ---- rule 2: no-shared-tsh-logout ----

	it("blocks plain tsh logout", async () => {
		await expectBlocks(harness, { command: "tsh logout" }, { rule: LOGOUT });
	});
	it("blocks tsh --proxy=… logout", async () => {
		await expectBlocks(harness, { command: `tsh --proxy=${PROXY_HOST} logout` }, { rule: LOGOUT });
	});
	it("blocks sudo -u pier tsh logout", async () => {
		await expectBlocks(harness, { command: "sudo -u pier tsh logout" }, { rule: LOGOUT });
	});
	it("blocks timeout 30 tsh logout", async () => {
		await expectBlocks(harness, { command: "timeout 30 tsh logout" }, { rule: LOGOUT });
	});

	// ---- rule 1 (2026-12-10): an isolated home is no longer an allow ----

	it("blocks an isolated TELEPORT_HOME login (a login anywhere is a prompt)", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=/data/tmp/tshhome-574/.tsh tsh login --proxy=${PROXY_HOST}`,
		}, { rule: LOGIN });
	});
	it("blocks a plain isolated TELEPORT_HOME login", async () => {
		await expectBlocks(harness, { command: "TELEPORT_HOME=/data/tmp/x tsh login" }, { rule: LOGIN });
	});
	it("blocks an in-chain exported isolated TELEPORT_HOME login", async () => {
		await expectBlocks(harness, { command: "export TELEPORT_HOME=/data/tmp/x && tsh login" }, { rule: LOGIN });
	});

	// ---- rule 1 (2026-12-14): the agent headless login is the ONE allow ----
	//
	// Owner ruling 2026-12-14: agents operate Teleport like a human does, and
	// a HEADLESS login is the one shape that runs no authenticator on this
	// machine (it prints https://<proxy>/web/headless/<id> and the approval is
	// a passkey assertion in the browser). The allow is narrow: the agents'
	// own home AND headless mode AND a proxy pin AND no PC_TSH_INTERACTIVE.
	// Every other combination below is still the popup.

	const AGENT_ROOT = join(HOME, ".local/state/tsh-agent");
	const AGENT_HOME = join(AGENT_ROOT, "tutto/.tsh");
	const SLICE_PROXY = "teleport.tutto.piercloud.net:443";
	const HEADLESS = `tsh login --headless --browser=none --proxy=${SLICE_PROXY} --user=tenant`;

	it("allows the agent headless login in the agent home", async () => {
		await expectAllows(harness, { command: `TELEPORT_HOME=${AGENT_HOME} ${HEADLESS}` });
	});
	it("allows it spelled with ~ in the home", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_HOME=~/.local/state/tsh-agent/tutto/.tsh ${HEADLESS}`,
		});
	});
	it("allows --auth=headless instead of --headless", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_HOME=${AGENT_HOME} tsh login --auth=headless --browser=none --proxy=${SLICE_PROXY} --user=tenant`,
		});
	});
	it("allows TELEPORT_HEADLESS=1 in the prefix", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_HOME=${AGENT_HOME} TELEPORT_HEADLESS=1 tsh login --browser=none --proxy=${SLICE_PROXY} --user=tenant`,
		});
	});
	it("allows an exported agent home and a separate --proxy value", async () => {
		await expectAllows(harness, {
			command: `export TELEPORT_HOME=${AGENT_HOME} && tsh login --headless --browser=none --proxy ${SLICE_PROXY} --user=tenant`,
		});
	});
	it("allows the same login with a TELEPORT_PROXY pin instead of --proxy", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_HOME=${AGENT_HOME} TELEPORT_PROXY=${SLICE_PROXY} tsh login --headless --browser=none --user=tenant`,
		});
	});

	it("blocks a headless agent login with no --browser=none (it could open the desktop browser)", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${AGENT_HOME} tsh login --headless --proxy=${SLICE_PROXY} --user=tenant`,
		}, { rule: LOGIN });
	});
	it("blocks --browser=firefox (any other value opens something)", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${AGENT_HOME} tsh login --headless --browser=firefox --proxy=${SLICE_PROXY}`,
		}, { rule: LOGIN });
	});

	it("blocks the agent home WITHOUT --headless (that is the passwordless popup)", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${AGENT_HOME} tsh login --proxy=${SLICE_PROXY} --user=tenant`,
		}, { rule: LOGIN });
	});
	it("blocks the agent home with --auth=passwordless", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${AGENT_HOME} tsh login --headless --browser=none --auth=passwordless --proxy=${SLICE_PROXY}`,
		}, { rule: LOGIN });
	});
	it("blocks the agent home with --auth=local", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${AGENT_HOME} tsh login --auth=local --proxy=${SLICE_PROXY} --user=tenant`,
		}, { rule: LOGIN });
	});
	it("blocks a headless login in the shared home", async () => {
		await expectBlocks(harness, { command: HEADLESS }, { rule: LOGIN });
	});
	it("blocks a headless login in the shared home spelled as ~/.tsh", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=~/.tsh ${HEADLESS}`,
		}, { rule: LOGIN });
	});
	it("blocks a headless login in another isolated home", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=/data/tmp/tshhome-574/.tsh ${HEADLESS}`,
		}, { rule: LOGIN });
	});
	it("blocks a headless login in a look-alike sibling of the agent root", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${AGENT_ROOT}x/tutto/.tsh ${HEADLESS}`,
		}, { rule: LOGIN });
	});
	it("blocks a headless login with no proxy pin (an empty home would prompt)", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${AGENT_HOME} tsh login --headless --browser=none --user=tenant`,
		}, { rule: LOGIN });
	});
	it("blocks an unresolvable agent home (fail-closed)", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${"$"}AGENT tsh login --headless --proxy=${SLICE_PROXY}`,
		}, { rule: LOGIN });
	});
	it("blocks PC_TSH_INTERACTIVE next to an otherwise allowed headless login", async () => {
		// Rule 1 fires first, and the allow is off: the owner's opt-in is
		// never part of an agent login, headless or not (rule 7 refuses the
		// variable on its own for every other tsh ref).
		await expectBlocks(harness, {
			command: `PC_TSH_INTERACTIVE=1 TELEPORT_HOME=${AGENT_HOME} ${HEADLESS}`,
		}, { rule: LOGIN });
	});
	it("blocks timeout 30 tsh login in the agent home without --headless", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${AGENT_HOME} timeout 30 tsh login --proxy=${SLICE_PROXY}`,
		}, { rule: LOGIN });
	});

	// ---- rule 2 allows: an isolated logout stays legal ----

	it("allows an isolated TELEPORT_HOME logout", async () => {
		await expectAllows(harness, { command: "TELEPORT_HOME=/data/tmp/x tsh logout" });
	});

	// ---- rule 3: write/edit tools on paths under the shared home ----

	it("blocks write of the shared home's current-profile", async () => {
		await expectBlocks(harness, {
			write: { path: `${SHARED}/current-profile`, content: "other\n" },
		}, { rule: WRITE });
	});
	it("blocks write of ~/.tsh/…", async () => {
		await expectBlocks(harness, {
			write: { path: "~/.tsh/current-profile", content: "x" },
		}, { rule: WRITE });
	});
	it("blocks write of $HOME/.tsh/…", async () => {
		await expectBlocks(harness, {
			write: { path: "$HOME/.tsh/config.yaml", content: "x" },
		}, { rule: WRITE });
	});
	it("blocks edit of a per-proxy yaml under the shared home", async () => {
		await expectBlocks(harness, {
			edit: { path: `${SHARED}/teleport-admin.piercloud.net.yaml`, edits: [] },
		}, { rule: EDIT });
	});
	it("blocks edit of ~/.tsh/keys/…", async () => {
		await expectBlocks(harness, {
			edit: { path: "~/.tsh/keys/k", edits: [] },
		}, { rule: EDIT });
	});
	it("allows write under /data/tmp", async () => {
		await expectAllows(harness, { write: { path: "/data/tmp/x/current-profile", content: "x" } });
	});

	// ---- rule 3: bash writers into the shared home ----

	it("blocks cp INTO the shared home", async () => {
		await expectBlocks(harness, {
			command: "cp /data/tmp/current-profile ~/.tsh/current-profile",
		}, { rule: BASH_WRITE });
	});
	it("blocks cp -t <shared dir>", async () => {
		await expectBlocks(harness, {
			command: "cp -t ~/.tsh/keys k1 k2",
		}, { rule: BASH_WRITE });
	});
	it("blocks mv OUT of the shared home (removes the key from the home)", async () => {
		await expectBlocks(harness, {
			command: "mv ~/.tsh/keys/k /data/tmp/k",
		}, { rule: BASH_WRITE });
	});
	it("blocks rm -rf ~/.tsh/keys", async () => {
		await expectBlocks(harness, { command: "rm -rf ~/.tsh/keys" }, { rule: BASH_WRITE });
	});
	it("blocks rm -f ~/.tsh/current-profile", async () => {
		await expectBlocks(harness, { command: "rm -f ~/.tsh/current-profile" }, { rule: BASH_WRITE });
	});
	it("blocks tee into the shared home", async () => {
		await expectBlocks(harness, {
			command: "echo pier | tee ~/.tsh/current-profile",
		}, { rule: BASH_WRITE });
	});
	it("blocks sed -i on a shared-home file", async () => {
		await expectBlocks(harness, {
			command: "sed -i s/pier/other/ ~/.tsh/current-profile",
		}, { rule: BASH_WRITE });
	});
	it("blocks a relative write with an effective cwd inside the home", async () => {
		await expectBlocks(harness, {
			command: "cd ~/.tsh && rm current-profile",
		}, { rule: BASH_WRITE });
	});
	it("blocks a relative .tsh delete from the home dir", async () => {
		await expectBlocks(harness, {
			command: "cd " + HOME + " && rm -rf .tsh",
		}, { rule: BASH_WRITE });
	});
	it("blocks cp into the home inside a bash -c wrapper", async () => {
		await expectBlocks(harness, {
			command: "bash -c 'cp /data/tmp/x ~/.tsh/current-profile'",
		}, { rule: BASH_WRITE });
	});
	it("blocks cp into the home via sudo", async () => {
		await expectBlocks(harness, {
			command: "sudo -u pier cp /data/tmp/x ~/.tsh/current-profile",
		}, { rule: BASH_WRITE });
	});

	// ---- rule 3 allows: reads from the shared home ----

	it("allows cat ~/.tsh/current-profile", async () => {
		await expectAllows(harness, { command: "cat ~/.tsh/current-profile" });
	});
	it("allows ls -la ~/.tsh", async () => {
		await expectAllows(harness, { command: "ls -la ~/.tsh" });
	});
	it("allows cp -a ~/.tsh /data/tmp/x (copy OUT)", async () => {
		await expectAllows(harness, { command: "cp -a ~/.tsh /data/tmp/x" });
	});
	it("allows a non-in-place sed read of the profile", async () => {
		await expectAllows(harness, { command: "sed -n 1p ~/.tsh/current-profile" });
	});
	it("allows cp from the home into /data/tmp", async () => {
		await expectAllows(harness, {
			command: "cp ~/.tsh/keys/k /data/tmp/k",
		});
	});

	// ---- rule 4: tsh-needs-proxy ----

	it("blocks tsh ssh without a proxy pin", async () => {
		await expectBlocks(harness, {
			command: "tsh ssh deploy@pc-host-01 true",
		}, { rule: PROXY });
	});
	it("blocks tsh scp without a pin", async () => {
		await expectBlocks(harness, { command: "tsh scp f host:/tmp" }, { rule: PROXY });
	});
	// ls moved to tsh-discovery-all-clusters (rule 4 stays for the other
	// profile reads: ssh/scp/proxy/db/kube). 'status' left the read set
	// entirely (owner ruling 2026-11-23): it is read-only and already
	// prints every profile in the home, so it needs no pin.
	it("blocks tsh ls without a pin", async () => {
		await expectBlocks(harness, { command: "tsh ls" }, { rule: DISCOVERY });
	});
	it("allows tsh status without a pin", async () => {
		await expectAllows(harness, { command: "tsh status" });
	});
	it("blocks tsh proxy ssh without a pin", async () => {
		await expectBlocks(harness, { command: "tsh proxy ssh host true" }, { rule: PROXY });
	});
	it("blocks tsh db connect without a pin", async () => {
		await expectBlocks(harness, { command: "tsh db connect pg" }, { rule: PROXY });
	});
	it("blocks tsh kube ls without a pin", async () => {
		await expectBlocks(harness, { command: "tsh kube ls" }, { rule: PROXY });
	});
	it("blocks tsh --user=… ssh (flag, but no proxy)", async () => {
		await expectBlocks(harness, {
			command: "tsh --user=pier ssh host true",
		}, { rule: PROXY });
	});
	// The command was 'tsh status' until 2026-11-22 — status now belongs to
	// tsh-discovery-all-clusters, so the chain coverage uses ssh.
	it("blocks tsh ssh in a && chain", async () => {
		await expectBlocks(harness, { command: "cd /data/tmp && tsh ssh host true" }, { rule: PROXY });
	});
	it("blocks timeout 30 tsh ssh without a pin", async () => {
		await expectBlocks(harness, { command: "timeout 30 tsh ssh host true" }, { rule: PROXY });
	});
	it("blocks sudo -u pier tsh ssh without a pin", async () => {
		await expectBlocks(harness, { command: "sudo -u pier tsh ssh host true" }, { rule: PROXY });
	});
	it("blocks bash -c 'tsh ssh …' without a pin", async () => {
		await expectBlocks(harness, { command: "bash -c 'tsh ssh host true'" }, { rule: PROXY });
	});
	it("blocks an unresolvable TELEPORT_HOME without a pin (fail-closed)", async () => {
		await expectBlocks(harness, {
			command: "TELEPORT_HOME=$ISOLATED tsh ssh host true",
		}, { rule: PROXY });
	});

	it("allows tsh --proxy=… ssh", async () => {
		await expectAllows(harness, {
			command: `tsh --proxy=${PROXY_HOST} ssh deploy@pc-host-01 true`,
		});
	});
	it("allows tsh --proxy … ssh (separate value)", async () => {
		await expectAllows(harness, {
			command: `tsh --proxy ${PROXY_HOST} ssh deploy@pc-host-01 true`,
		});
	});
	it("allows a TELEPORT_PROXY prefix", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_PROXY=${PROXY_HOST} tsh ssh deploy@pc-host-01 true`,
		});
	});
	it("allows an in-chain exported TELEPORT_PROXY", async () => {
		await expectAllows(harness, {
			command: `export TELEPORT_PROXY=${PROXY_HOST} && tsh ssh deploy@pc-host-01 true`,
		});
	});
	it("allows an isolated TELEPORT_HOME without a pin", async () => {
		await expectAllows(harness, {
			command: "TELEPORT_HOME=/data/tmp/tshhome-574/.tsh tsh ssh host true",
		});
	});
	// Was blocked between 2026-11-22 and 2026-11-23 (a padded reading of
	// the incident). status hides no cluster — it prints them all.
	it("allows tsh --proxy=… status", async () => {
		await expectAllows(harness, { command: `tsh --proxy=${PROXY_HOST} status` });
	});
	it("allows tsh version", async () => {
		await expectAllows(harness, { command: "tsh version" });
	});
	it("allows a plain ssh (not tsh)", async () => {
		await expectAllows(harness, { command: "ssh host true" });
	});

	// ---- known gaps (see tsh-guard.ts header) ----

	// Redirect targets are not exposed to predicates (input.command is the
	// flattened ref text), so '>' into the shared home is invisible — the
	// same gap dev-shm-guard pins. 'tee' is covered above.
	it("KNOWN GAP: allows a redirect into ~/.tsh", async () => {
		await expectAllows(harness, { command: "echo other > ~/.tsh/current-profile" });
	});
	// 'timeout' is not a walker wrapper: the wrapped argv is visible for
	// the tsh subcommand predicates, but a wrapped cp is not a cp ref.
	it("KNOWN GAP: allows a cp wrapped in timeout", async () => {
		await expectAllows(harness, {
			command: "timeout 30 cp /data/tmp/x ~/.tsh/current-profile",
		});
	});
});

// ---------------------------------------------------------------------
// Cross-cluster discovery (incident 2026-11-22, H4-BOARD ~L1989-1993)
// ---------------------------------------------------------------------
describe("tsh-guard — cross-cluster discovery", () => {
	const harness = loadHarness({ config });

	// ---- tsh-discovery-all-clusters: a bare ls (no --all/-R) is refused ----
	// Owner ruling 2026-11-23: no wrapper. The refusal teaches the native
	// all-clusters form, 'tsh ls --all' (alias -R).

	it("blocks bare tsh ls (current-profile decides the cluster)", async () => {
		await expectBlocks(harness, { command: "tsh ls" }, {
			rule: DISCOVERY,
			reason: /tsh ls --all/,
		});
	});
	it("does not point at a wrapper (the message is the native form)", async () => {
		await expectBlocks(harness, { command: "tsh ls" }, {
			rule: DISCOVERY,
			reason: /tsh ls lists one cluster's nodes; use tsh ls --all \(or -R\) to list every cluster you are logged into\. Machines: admin cluster = pc-host-01, pc-admin; control cluster = pc-control, pc-control-mail\.$/,
		});
	});
	it("blocks tsh ls --proxy=teleport-admin… (the incident command)", async () => {
		await expectBlocks(harness, {
			command: "tsh ls --proxy=teleport-admin.piercloud.net",
		}, { rule: DISCOVERY });
	});
	it("names the machines of both clusters in the reason", async () => {
		await expectBlocks(harness, { command: "tsh ls" }, {
			rule: DISCOVERY,
			reason: /admin cluster = pc-host-01, pc-admin; control cluster = pc-control, pc-control-mail/,
		});
	});
	it("blocks a pinned tsh ls on the second cluster too", async () => {
		await expectBlocks(harness, {
			command: `tsh ls --proxy=${CONTROL_HOST}`,
		}, { rule: DISCOVERY });
	});
	// 'status' left the refused set 2026-11-23: it is read-only and already
	// prints EVERY profile in the home (it cannot hide a cluster).
	it("allows tsh status (read-only, prints every profile)", async () => {
		await expectAllows(harness, { command: "tsh status" });
	});
	// Rule 4 covers the NODE view only. 'tsh clusters' lists leaf/proxy
	// names, not nodes, so it is left alone.
	it("allows tsh clusters (no node view; rule 4 is about nodes)", async () => {
		await expectAllows(harness, { command: "tsh clusters" });
	});
	it("blocks timeout 30 tsh ls --proxy=…", async () => {
		await expectBlocks(harness, {
			command: `timeout 30 tsh ls --proxy=${CONTROL_HOST}`,
		}, { rule: DISCOVERY });
	});
	it("blocks tsh ls inside a && chain", async () => {
		await expectBlocks(harness, {
			command: `cd /data/tmp && tsh ls --proxy=${PROXY_HOST}`,
		}, { rule: DISCOVERY });
	});
	it("blocks bash -c 'tsh ls'", async () => {
		await expectBlocks(harness, { command: "bash -c 'tsh ls'" }, { rule: DISCOVERY });
	});
	it("blocks an unresolvable TELEPORT_HOME ls (fail-closed: counts as shared)", async () => {
		await expectBlocks(harness, { command: "TELEPORT_HOME=$ISOLATED tsh ls" }, {
			rule: DISCOVERY,
		});
	});
	it("blocks tsh --proxy=… ls --format=json", async () => {
		await expectBlocks(harness, {
			command: `tsh --proxy=${PROXY_HOST} ls --format=json`,
		}, { rule: DISCOVERY });
	});

	// ---- allows: the native all-clusters forms, isolated home, non-ls verbs ----

	it("allows tsh ls --all (every cluster, no pin needed)", async () => {
		await expectAllows(harness, { command: "tsh ls --all" });
	});
	it("allows tsh ls -R (the --all alias)", async () => {
		await expectAllows(harness, { command: "tsh ls -R" });
	});
	it("allows tsh ls --all with a pin (still every cluster)", async () => {
		await expectAllows(harness, {
			command: `tsh --proxy=${PROXY_HOST} ls --all`,
		});
	});
	it("allows tsh ls --all under timeout", async () => {
		await expectAllows(harness, { command: "timeout 30 tsh ls --all" });
	});
	it("allows tsh ls on an isolated TELEPORT_HOME", async () => {
		await expectAllows(harness, { command: "TELEPORT_HOME=/data/tmp/x/.tsh tsh ls" });
	});
	it("allows a pinned tsh status on an isolated TELEPORT_HOME", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_HOME=/data/tmp/x/.tsh tsh --proxy=${CONTROL_HOST} status`,
		});
	});
	it("allows a bare list of the teleport home", async () => {
		await expectAllows(harness, { command: "ls ~/.tsh" });
	});
	// Owner ruling 2026-11-23: tsh already has the all-clusters view, so
	// the discovery wrapper is gone — file, docs and guard references.
	it("has no discovery wrapper left (native tsh ls --all instead)", () => {
		assert.equal(
			existsSync(join(AGENT_DIR, "agent", "bin", "tsh-discover")),
			false,
			"~/.pi/agent/bin/tsh-discover still exists",
		);
		for (const file of ["tsh-guard.ts", "index.ts"]) {
			const text = readFileSync(new URL(file, import.meta.url), "utf8");
			// \b so the rule's own name (tsh-discovery-all-clusters) is not a hit.
			assert.doesNotMatch(text, /\btsh-discover\b/, `${file} still names the wrapper`);
		}
	});

	// ---- tsh-node-wrong-cluster: a node in the other cluster ----

	it("blocks pc-control behind the admin proxy (the incident pair)", async () => {
		await expectBlocks(harness, {
			command: `tsh --proxy=${PROXY_HOST} ssh --user=pier deploy@pc-control`,
		}, { rule: WRONG_CLUSTER });
	});
	it("names the right proxy and the node in the reason", async () => {
		await expectBlocks(harness, {
			command: `tsh --proxy=${PROXY_HOST} ssh deploy@pc-control`,
		}, { rule: WRONG_CLUSTER, reason: /teleport-control\.piercloud\.net:443/ });
	});
	it("blocks pc-host-01 behind the control proxy", async () => {
		await expectBlocks(harness, {
			command: `tsh --proxy=${CONTROL_HOST} ssh pier@pc-host-01`,
		}, { rule: WRONG_CLUSTER });
	});
	it("blocks pc-control-mail behind the admin proxy", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_PROXY=${PROXY_HOST} tsh ssh deploy@pc-control-mail`,
		}, { rule: WRONG_CLUSTER });
	});
	it("blocks an scp whose node side is in the other cluster", async () => {
		await expectBlocks(harness, {
			command: `tsh --proxy=${CONTROL_HOST} scp deploy@pc-host-01:/etc/motd /data/tmp/motd`,
		}, { rule: WRONG_CLUSTER });
	});
	it("blocks sudo -u pier tsh ssh (wrapped, still placed)", async () => {
		await expectBlocks(harness, {
			command: `sudo -u pier tsh --proxy=${PROXY_HOST} ssh deploy@pc-control`,
		}, { rule: WRONG_CLUSTER });
	});

	// ---- allows: right pin, unknown node, unknown pin, isolated home ----

	it("allows pc-control behind the control proxy", async () => {
		await expectAllows(harness, {
			command: `tsh --proxy=${CONTROL_HOST} ssh --user=pier deploy@pc-control`,
		});
	});
	it("allows pc-control-mail behind the control proxy", async () => {
		await expectAllows(harness, {
			command: `tsh --proxy=${CONTROL_HOST} ssh deploy@pc-control-mail`,
		});
	});
	it("allows pc-host-01 behind the admin proxy", async () => {
		await expectAllows(harness, {
			command: `tsh --proxy=${PROXY_HOST} ssh deploy@pc-host-01 true`,
		});
	});
	// False-refusal guards: the rule judges the TARGET operand only, and it
	// accepts every spelling of a compute-cluster pin.
	it("allows the right pin when the OTHER cluster's node is only in the command", async () => {
		await expectAllows(harness, {
			command: `tsh --proxy=${CONTROL_HOST} ssh deploy@pc-control 'tsh ls --proxy=${PROXY_HOST}'`,
		});
	});
	it("allows a correct pin spelled as a URL", async () => {
		await expectAllows(harness, {
			command: "tsh --proxy=https://teleport-control.piercloud.net/ ssh deploy@pc-control true",
		});
	});
	it("allows an scp to a correct-cluster node from a local file", async () => {
		await expectAllows(harness, {
			command: `tsh --proxy=${CONTROL_HOST} scp /data/tmp/motd deploy@pc-control:/tmp/motd`,
		});
	});
	it("allows an unknown node name (the map is incomplete by design)", async () => {
		await expectAllows(harness, {
			command: `tsh --proxy=${PROXY_HOST} ssh deploy@some-future-node true`,
		});
	});
	it("allows an unknown proxy pin (map cannot judge another cluster)", async () => {
		await expectAllows(harness, {
			command: "tsh --proxy=teleport-leaf.piercloud.net:443 ssh deploy@pc-control true",
		});
	});
	it("allows a wrong-cluster node on an isolated TELEPORT_HOME", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_HOME=/data/tmp/x/.tsh tsh --proxy=${PROXY_HOST} ssh deploy@pc-control true`,
		});
	});
	it("blocks an unpinned wrong-cluster node with tsh-needs-proxy", async () => {
		await expectBlocks(harness, {
			command: "tsh ssh --user=pier deploy@pc-control",
		}, { rule: PROXY });
	});

	// ---- rule 7: the owner-only login opt-in ----

	it("blocks PC_TSH_INTERACTIVE=1 on an ssh ref", async () => {
		await expectBlocks(harness, {
			command: "PC_TSH_INTERACTIVE=1 ssh deploy@pc-host-01 true",
		}, { rule: OPT_IN });
	});
	it("blocks an exported PC_TSH_INTERACTIVE=1", async () => {
		await expectBlocks(harness, {
			command: "export PC_TSH_INTERACTIVE=1 && ssh deploy@pc-host-01 true",
		}, { rule: OPT_IN });
	});
	it("blocks PC_TSH_INTERACTIVE=1 tsh login (both rails, no rule pinned)", async () => {
		await expectBlocks(harness, { command: "PC_TSH_INTERACTIVE=1 tsh login" });
	});
	it("blocks PC_TSH_INTERACTIVE=1 tsh login in a TTY wrapper shape", async () => {
		await expectBlocks(harness, {
			command: "PC_TSH_INTERACTIVE=1 timeout 60 tsh login",
		});
	});
	it("allows an ssh with no opt-in", async () => {
		await expectAllows(harness, { command: "ssh deploy@pc-host-01 true" });
	});
	it("allows an unrelated variable that merely starts with PC_TSH", async () => {
		await expectAllows(harness, { command: "PC_TSH_LOGIN_TTL=60 tsh status" });
	});

	// ---- rule 8: one day home, the other cluster's node ----

	it("blocks the 18:04Z shape: tsh-control home + ssh to pc-host-01", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${CTL_HOME} ssh deploy@pc-host-01 true`,
		}, { rule: HOME_CLUSTER });
	});
	it("blocks an exported tsh-control home + ssh to pc-host-01", async () => {
		await expectBlocks(harness, {
			command: `export TELEPORT_HOME=${CTL_HOME} && ssh deploy@pc-host-01 true`,
		}, { rule: HOME_CLUSTER });
	});
	it("blocks a tsh-control home + ssh to pc-host-02", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${CTL_HOME} ssh -o BatchMode=yes deploy@pc-host-02 true`,
		}, { rule: HOME_CLUSTER });
	});
	it("blocks a tsh-control home + scp to pc-host-02", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${CTL_HOME} scp ./x.tgz deploy@pc-host-02:/tmp/`,
		}, { rule: HOME_CLUSTER });
	});
	it("blocks a tsh-control home + rsync to pc-host-01", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${CTL_HOME} rsync -a -e ssh ./x.tgz deploy@pc-host-01:/tmp/`,
		}, { rule: HOME_CLUSTER });
	});
	it("blocks a day-fallback home + ssh to pc-control", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${DAY_HOME} ssh deploy@pc-control true`,
		}, { rule: HOME_CLUSTER });
	});
	it("blocks a day-fallback home + ssh to pc-control-mail", async () => {
		await expectBlocks(harness, {
			command: `TELEPORT_HOME=${DAY_HOME} ssh deploy@pc-control-mail true`,
		}, { rule: HOME_CLUSTER });
	});
	it("allows a day-fallback home + ssh to pc-host-01 (the right home)", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_HOME=${DAY_HOME} ssh deploy@pc-host-01 true`,
		});
	});
	it("allows a tsh-control home + ssh to pc-control (the right home)", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_HOME=${CTL_HOME} ssh deploy@pc-control true`,
		});
	});
	it("allows the shared home + ssh to pc-host-01 (it holds all clusters)", async () => {
		await expectAllows(harness, { command: "ssh deploy@pc-host-01 true" });
	});
	it("allows a scratch home + ssh to pc-host-01 (not one of the day homes)", async () => {
		await expectAllows(harness, {
			command: "TELEPORT_HOME=/data/tmp/x/.tsh ssh deploy@pc-host-01 true",
		});
	});
	it("allows a tsh-control home + ssh to a non-cluster host", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_HOME=${CTL_HOME} ssh alarm true`,
		});
	});
	it("allows a tsh-control home + a raw ssh with no target node", async () => {
		await expectAllows(harness, {
			command: `TELEPORT_HOME=${CTL_HOME} ssh -V`,
		});
	});
});

