import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import { tshLoginGuardPlugin, tshLoginRules } from "./tsh-login-guard.ts";

/** The entry point under test: agent/scripts/tsh, the file ~/.local/bin/tsh links to. */
const ENTRY_POINT = fileURLToPath(new URL("../scripts/tsh", import.meta.url));

/**
 * The rail routes on the match-all arm (`command: { any: true }`), so it needs
 * no CLI descriptor and this focused harness loads with only this rail in it —
 * which is also why it cannot collide with a plugin that declares `tsh`.
 */
const harness = loadHarness({
	config: { plugins: [tshLoginGuardPlugin], rules: tshLoginRules },
});

const CWD = "/home/u/repo";

describe("no-agent-tsh-login: the act it refuses", () => {
	it("blocks a bare login", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tsh login" });
	});
	it("blocks a login behind a global flag", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tsh --proxy=teleport-admin.example.net:443 login" });
	});
	it("blocks the 2026-12-16 incident shape (an isolated home, headless allow)", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command:
				"TELEPORT_HOME=$HOME/.local/state/tsh-control/.tsh tsh login --headless --browser=none --proxy=teleport-control.example.net --user=pier",
		});
	});
	it("blocks an export earlier in the chain", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command: "export TELEPORT_HOME=/x/.tsh && tsh login --proxy=a.example.net",
		});
	});
	it("blocks through env", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "env tsh login --proxy=a.example.net" });
	});
	it("blocks through sudo", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "sudo tsh login --proxy=a.example.net" });
	});
	it("blocks a bounded login (timeout)", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "timeout 120 tsh login --proxy=a.example.net" });
	});
	it("blocks a shell string", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "bash -c 'tsh login --proxy=a.example.net'" });
	});
});

/**
 * The 2026-12-16 near-miss: a lane read the refusal, found only "ask the
 * orchestrator, which asks the owner", and concluded a slice's Teleport was out
 * of reach — while `pc-agent-tsh-login <alias>` had been installed two days
 * earlier. The wrapper must be the FIRST thing the block reason says, ahead of
 * the owner's fallback and ahead of the desktop prompt it exists to avoid.
 */
describe("no-agent-tsh-login: the sentence the refusal leads with", () => {
	it("names pc-agent-tsh-login before the owner and before the prompt", () => {
		const reason = tshLoginRules.map((rule) => rule.reason).join("\n");
		const wrapper = reason.indexOf("pc-agent-tsh-login <alias>");
		assert.ok(wrapper >= 0, "the refusal must name the sanctioned agent login");
		const optIn = reason.indexOf("PC_TSH_ALLOW_LOGIN");
		assert.ok(optIn >= 0, "the refusal must still state the owner's opt-in");
		assert.ok(
			wrapper < optIn,
			"the wrapper is named before the owner's opt-in, which is a login to another cluster",
		);
		const prompt = reason.indexOf("authenticator");
		assert.ok(
			prompt < 0 || wrapper < prompt,
			"the wrapper is named before the desktop prompt it replaces",
		);
	});
});

describe("no-agent-tsh-login: what stays allowed", () => {
	it("allows status and version", async () => {
		await expectAllows(harness, { cwd: CWD, command: "tsh status" });
		await expectAllows(harness, { cwd: CWD, command: "tsh version" });
	});
	it("allows discovery", async () => {
		await expectAllows(harness, { cwd: CWD, command: "tsh ls --all" });
	});
	it("allows ssh / proxy against the default home", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "tsh proxy ssh --proxy=teleport-admin.example.net --user=pier deploy@node-02",
		});
		await expectAllows(harness, {
			cwd: CWD,
			command: "tsh ssh --proxy=teleport-admin.example.net:443 --user=pier deploy@node-02 true",
		});
	});
	it("allows an isolated home for a non-login command (the folder is not the harm)", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "TELEPORT_HOME=$HOME/.local/state/tsh-other/.tsh tsh status",
		});
	});
	it("allows a deliberate login (the owner's opt-in, in the same command)", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "PC_TSH_ALLOW_LOGIN=1 tsh login --proxy=teleport-admin.example.net",
		});
	});
	it("allows a deliberate login inside a shell string", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "bash -c 'PC_TSH_ALLOW_LOGIN=1 tsh login --proxy=a.example.net'",
		});
	});
	it("allows a deliberate login after an export", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "export PC_TSH_ALLOW_LOGIN=1 && tsh login --proxy=a.example.net",
		});
	});
	it("does not mistake 'login' for a tsh subcommand", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "tsh ssh --proxy=a.example.net deploy@node-02 'journalctl -u login'",
		});
	});
	it("leaves unrelated commands alone", async () => {
		await expectAllows(harness, { cwd: CWD, command: "git status" });
		await expectAllows(harness, { cwd: CWD, command: "ssh node-02 true" });
	});
});


/**
 * THE ONE LOGIN AN AGENT MAY RUN (2026-12-18, owner's ruling): his own headless
 * WebAuthn ceremony. `tsh --headless login --proxy=… --user=… --browser=none`
 * prints one URL, he taps his passkey on it, and Teleport mints a ONE-MINUTE
 * mfa-verified certificate — nothing on this machine authenticates and no
 * window opens. The blocks below are the clauses being load-bearing one at a
 * time: name another proxy, another user, or drop --browser=none, and the same
 * command is either someone else's login or a window on his desktop.
 */
describe("no-agent-tsh-login: the owner's headless ceremony", () => {
	const SHAPE = "tsh --headless login --proxy=teleport-admin.piercloud.net --user=pc-admin-recovery --browser=none";

	it("allows the one shape", async () => {
		await expectAllows(harness, { cwd: CWD, command: SHAPE });
	});
	it("allows the --auth=headless spelling, the :443 pin and the space form", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command:
				"tsh --auth=headless login --proxy=teleport-admin.piercloud.net:443 --user=pc-admin-recovery --browser none",
		});
	});
	it("blocks it without the headless flag (a plain login wearing the flags)", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command: "tsh login --proxy=teleport-admin.piercloud.net --user=pc-admin-recovery --browser=none",
		});
	});
	it("blocks another proxy, and no proxy at all", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command: "tsh --headless login --proxy=teleport-control.example.net --user=pc-admin-recovery --browser=none",
		});
		await expectBlocks(harness, {
			cwd: CWD,
			command: "tsh --headless login --user=pc-admin-recovery --browser=none",
		});
	});
	it("blocks another user, and no user at all", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command: "tsh --headless login --proxy=teleport-admin.piercloud.net --user=pier --browser=none",
		});
		await expectBlocks(harness, {
			cwd: CWD,
			command: "tsh --headless login --proxy=teleport-admin.piercloud.net --browser=none",
		});
	});
	it("blocks every other connector", async () => {
		for (const auth of ["--auth=local", "--auth=passwordless", "--auth=github"]) {
			await expectBlocks(harness, { cwd: CWD, command: SHAPE + " " + auth });
		}
	});
	it("blocks a missing browser pin or a browser that would open a window", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command: "tsh --headless login --proxy=teleport-admin.piercloud.net --user=pc-admin-recovery",
		});
		await expectBlocks(harness, { cwd: CWD, command: SHAPE.replace("--browser=none", "--browser=firefox") });
	});
	it("blocks an identity file, a local assertion and a request id", async () => {
		for (const extra of ["--identity=/x/id", "-i /x/id", "--mfa-mode=browser", "--request-id=abc", "--no-headless"]) {
			await expectBlocks(harness, { cwd: CWD, command: SHAPE + " " + extra });
		}
	});
	it("names the failing clause and the value it read", async () => {
		const nearMiss = tshLoginRules.find((rule) => rule.name === "no-agent-tsh-headless-not-pinned");
		assert.ok(nearMiss, "the near-miss rule must exist");
		const ctx = {
			input: {
				tool: "bash",
				basename: "tsh",
				args: [
					{ value: "--headless" },
					{ value: "--proxy=teleport-admin.piercloud.net" },
					{ value: "--user=pier" },
					{ value: "--browser=none" },
				],
			},
		};
		const reason = String(
			await (typeof nearMiss!.reason === "function" ? nearMiss!.reason(ctx) : nearMiss!.reason),
		);
		assert.match(reason, /--user=pier/, "the refusal quotes the user it read");
		assert.match(reason, /pc-admin-recovery/, "and the one it will accept");
		assert.match(reason, /ONE-MINUTE/, "and says how long the certificate lives");
	});
});

/**
 * THE OTHER HALF OF THE RULING: the entry point itself (agent/scripts/tsh,
 * installed as ~/.local/bin/tsh), run as a program against fixture homes and a
 * stub client. The steering arm above judges an agent's bash ref; this one
 * judges the binary, which is where every caller lands — a tool's own script, a
 * ~/.ssh/config ProxyCommand, an absolute path — so the assertion is the rule
 * the owner cares about: no shape lets a surprise login reach the client, and
 * the human path (2026-12-14: the passkey in the shared headless browser, then
 * plain ssh for the certificate's lifetime) keeps working.
 *
 * The stub client makes 'did the client run, and with what argv' observable: a
 * refusal has no stub line, an allow carries the stub's own words.
 */

interface EntryFixture {
	dir: string;
	stub: string;
	/** the owner's shape: a home with keys/<proxy>/<user>-ssh/<user>-cert.pub */
	opHome: string;
	/** the agent's shape: an identity file with its <name>-cert.pub beside it */
	agentHome: string;
	/** the same shape, expired */
	expiredHome: string;
	/** no profile at all */
	emptyHome: string;
}

function buildEntryFixture(): EntryFixture {
	const dir = mkdtempSync(join(tmpdir(), 'tsh-entry-'));
	const gen = (...args: string[]): void => {
		const r = spawnSync('ssh-keygen', ['-q', '-N', '', ...args], { cwd: dir, encoding: 'utf8' });
		assert.equal(r.status, 0, 'ssh-keygen ' + args.join(' ') + ': ' + r.stderr);
	};
	gen('-t', 'ed25519', '-C', 'ca', '-f', 'ca');
	gen('-t', 'ecdsa', '-C', 'agent', '-f', 'agent-key');
	// A live certificate for the account 'deploy' (Key ID), SSH logins root,deploy.
	gen('-s', 'ca', '-I', 'deploy', '-n', 'root,deploy', '-V', '+2h', 'agent-key.pub');
	// ssh-keygen writes <key>-cert.pub, so keep the live one before signing again.
	copyFileSync(join(dir, 'agent-key-cert.pub'), join(dir, 'live-cert.pub'));
	// The same certificate, expired: ssh-keygen takes an explicit window.
	gen('-s', 'ca', '-I', 'deploy', '-n', 'root,deploy', '-V', '20260101000000Z:20260102000000Z', 'agent-key.pub');
	copyFileSync(join(dir, 'agent-key-cert.pub'), join(dir, 'expired-cert.pub'));

	const stub = join(dir, 'stub-real');
	writeFileSync(stub, '#!/bin/sh\nprintf "STUB %s\\n" "$*"\nexit 0\n');
	chmodSync(stub, 0o755);

	const opHome = join(dir, 'op-home');
	mkdirSync(join(opHome, 'keys', 'teleport-control.example.net', 'deploy-ssh'), { recursive: true });
	copyFileSync(
		join(dir, 'live-cert.pub'),
		join(opHome, 'keys', 'teleport-control.example.net', 'deploy-ssh', 'deploy-cert.pub'),
	);
	writeFileSync(join(opHome, 'teleport-control.example.net.yaml'), 'user: deploy\n');

	const agentHome = join(dir, 'agent-home');
	mkdirSync(agentHome, { recursive: true });
	copyFileSync(join(dir, 'agent-key'), join(agentHome, 'identity'));
	copyFileSync(join(dir, 'live-cert.pub'), join(agentHome, 'id_ecdsa-cert.pub'));

	const expiredHome = join(dir, 'expired-home');
	mkdirSync(expiredHome, { recursive: true });
	copyFileSync(join(dir, 'agent-key'), join(expiredHome, 'identity'));
	copyFileSync(join(dir, 'expired-cert.pub'), join(expiredHome, 'id_ecdsa-cert.pub'));

	const emptyHome = join(dir, 'empty-home');
	mkdirSync(emptyHome, { recursive: true });

	return { dir, stub, opHome, agentHome, expiredHome, emptyHome };
}

/** ssh-keygen is on every machine that runs this config; skip loudly if not. */
const entrySkip =
	spawnSync('ssh-keygen', ['-?'], { encoding: 'utf8' }).error === undefined
		? false
		: 'ssh-keygen is not installed';
const entryFixture = entrySkip ? undefined : buildEntryFixture();

interface EntryRun {
	status: number | null;
	stdout: string;
	stderr: string;
	client: string | null;
}

function runEntry(args: string[], env: Record<string, string> = {}): EntryRun {
	const f = entryFixture!;
	const result = spawnSync(ENTRY_POINT, args, {
		encoding: 'utf8',
		// HOME is the fixture root, so the wrapper's own default home (~/.tsh),
		// its CA pin file and its refusal log are never this machine's.
		env: {
			PATH: process.env['PATH'] ?? '/usr/bin:/bin',
			HOME: f.dir,
			PC_TSH_REAL: f.stub,
			PC_TSH_PIN_FILE: join(f.dir, 'ca-pins'),
			PC_TSH_GUARD_LOG: join(f.dir, 'refusals.log'),
			// A MACHINE THAT RECOGNISES THE OWNER'S HEADLESS CEREMONY NAMES IT. The entry point
			// takes both names from the environment and has NO DEFAULT on purpose: a machine
			// that names none recognises no headless ceremony and refuses one like any other
			// login (39e35de6 moved them out of the script; a runner sets neither, which is how
			// these cases went red on 2026-12-23). The refusal for a machine that names nothing
			// is pinned in the describe below.
			PC_TSH_HEADLESS_PROXY: 'teleport-admin.piercloud.net',
			PC_TSH_HEADLESS_USER: 'pc-admin-recovery',
			...env,
		},
	});
	const stdout = result.stdout ?? '';
	const line = /^STUB (.*)$/m.exec(stdout);
	return { status: result.status, stdout, stderr: result.stderr ?? '', client: line ? (line[1] ?? null) : null };
}

describe('the entry point: no surprise login reaches the client', { skip: entrySkip }, () => {
	it('refuses a bare login without the owner opt-in', () => {
		const r = runEntry(['login', '--proxy=teleport-control.example.net']);
		assert.equal(r.status, 78);
		assert.equal(r.client, null, 'the client is what would prompt; it must never run');
		assert.match(r.stderr, /refused a tsh login/);
		assert.match(r.stderr, /PC_TSH_ALLOW_LOGIN=1/);
	});

	it('runs a login the same command declared deliberate', () => {
		const r = runEntry(['login', '--proxy=teleport-control.example.net'], { PC_TSH_ALLOW_LOGIN: '1' });
		assert.equal(r.status, 0);
		assert.match(r.client ?? '', /^login /);
		assert.match(r.client ?? '', /--ttl=10080/, 'the 7-day TTL is still injected');
	});

	it('refuses ssh on a home with no profile for the proxy, without probing', () => {
		const r = runEntry(['--proxy=teleport-admin.example.net:443', 'ssh', 'deploy@node-02', 'true'], {
			TELEPORT_HOME: entryFixture!.emptyHome,
		});
		assert.equal(r.status, 78);
		assert.equal(r.client, null);
		assert.match(r.stderr, /no valid teleport-admin\.example\.net login/);
	});

	it('refuses proxy ssh on an agent home that names no identity', () => {
		const r = runEntry(['--proxy=teleport-tutto.example.net:443', 'proxy', 'ssh', 'root@node:3022'], {
			TELEPORT_HOME: join(entryFixture!.agentHome, '.tsh'),
		});
		assert.equal(r.status, 78);
		assert.equal(r.client, null);
	});

	it('refuses an expired identity, naming the agent sanctioned login', () => {
		const r = runEntry([
			'-i',
			join(entryFixture!.expiredHome, 'identity'),
			'--proxy=teleport-tutto.example.net:443',
			'proxy',
			'ssh',
			'root@node:3022',
		]);
		assert.equal(r.status, 78);
		assert.equal(r.client, null);
		assert.match(r.stderr, /carries no valid certificate for teleport-tutto\.example\.net/);
		assert.match(r.stderr, /pc-agent-tsh-login/, 'the refusal must teach the sanctioned login');
	});

	it('refuses an identity file that does not exist', () => {
		const r = runEntry([
			'-i',
			join(entryFixture!.dir, 'nowhere', 'identity'),
			'--proxy=teleport-tutto.example.net:443',
			'proxy',
			'ssh',
			'root@node:3022',
		]);
		assert.equal(r.status, 78);
		assert.equal(r.client, null);
	});

	it('refuses an identity minted for another account', () => {
		const r = runEntry([
			'--identity',
			join(entryFixture!.agentHome, 'identity'),
			'--proxy=teleport-tutto.example.net:443',
			'--user=pier',
			'proxy',
			'ssh',
			'root@node:3022',
		]);
		assert.equal(r.status, 78);
		assert.equal(r.client, null);
	});
});

describe('the entry point: the human path keeps working', { skip: entrySkip }, () => {
	it('runs the owner ssh on a home that already holds a valid login', () => {
		const r = runEntry(['--proxy=teleport-control.example.net:443', 'ssh', 'deploy@front-01', 'true'], {
			TELEPORT_HOME: entryFixture!.opHome,
		});
		assert.equal(r.status, 0);
		assert.equal(r.client, '--proxy=teleport-control.example.net:443 ssh deploy@front-01 true');
	});

	it('runs the ProxyCommand shape the agent login writes: tsh -i <identity> ... proxy ssh', () => {
		const args = [
			'-i',
			join(entryFixture!.agentHome, 'identity'),
			'--proxy=teleport-tutto.example.net:443',
			'proxy',
			'ssh',
			'--cluster=teleport-tutto.example.net',
			'root@node:3022',
		];
		const r = runEntry(args);
		assert.equal(r.status, 0, 'an identity file carries the certificate: it cannot prompt');
		assert.equal(r.client, args.join(' '));
	});

	it('runs the node listing the agent login helper makes: tsh -i <identity> --proxy ... ls', () => {
		const r = runEntry(
			['-i', join(entryFixture!.agentHome, 'identity'), '--proxy=teleport-tutto.example.net:443', 'ls'],
			{ TELEPORT_HOME: join(entryFixture!.agentHome, '.tsh') },
		);
		assert.equal(r.status, 0);
		assert.match(r.client ?? '', /^-i .*identity --proxy=teleport-tutto\.example\.net:443 ls$/);
	});

	it('reads the identity from the long form as well', () => {
		const r = runEntry([
			'--identity=' + join(entryFixture!.agentHome, 'identity'),
			'--proxy=teleport-tutto.example.net:443',
			'proxy',
			'ssh',
			'root@node:3022',
		]);
		assert.equal(r.status, 0);
	});

	it('pins the gap: a bare ls in an agent home is not the identity shape and is refused', () => {
		// The ProxyCommand and the node listing both name the identity, so the
		// sanctioned path never depends on this. Pinned so the identity carve-out
		// cannot silently widen into 'any command in that home'.
		const r = runEntry(['--proxy=teleport-tutto.example.net:443', 'ls'], {
			TELEPORT_HOME: join(entryFixture!.agentHome, '.tsh'),
		});
		assert.equal(r.status, 78);
		assert.equal(r.client, null);
	});

	it('never gates status/version, which do not authenticate', () => {
		for (const sub of ['status', 'version']) {
			const r = runEntry([sub]);
			assert.equal(r.status, 0, sub);
			assert.equal(r.client, sub, sub + ' passes through untouched');
		}
	});
});

/**
 * The headless ceremony at the entry point: the binary every caller lands on.
 * The stub client makes "did the client run, and with what argv" observable —
 * a refusal has no stub line, an allow carries the stub's own words.
 */
describe('the entry point: the owner headless ceremony', { skip: entrySkip }, () => {
	const f = entryFixture!;
	const shape = [
		'--headless',
		'login',
		'--proxy=teleport-admin.piercloud.net:443',
		'--user=pc-admin-recovery',
		'--browser=none',
	];

	it('runs the owner headless ceremony without the opt-in', () => {
		const r = runEntry(shape);
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.client ?? '', /^--headless login /, 'the client must receive the headless login');
	});

	it('refuses another user, another proxy and a browser', () => {
		for (const args of [
			['--headless', 'login', '--proxy=teleport-admin.piercloud.net:443', '--user=pier', '--browser=none'],
			['--headless', 'login', '--proxy=teleport-control.example.net', '--user=pc-admin-recovery', '--browser=none'],
			['--headless', 'login', '--proxy=teleport-admin.piercloud.net:443', '--user=pc-admin-recovery', '--browser=firefox'],
			['login', '--proxy=teleport-admin.piercloud.net:443', '--user=pc-admin-recovery', '--browser=none'],
			['--headless', 'login', '--proxy=teleport-admin.piercloud.net:443', '--user=pc-admin-recovery', '--browser=none', '--auth=passwordless'],
			['--headless', 'login', '--proxy=teleport-admin.piercloud.net:443', '--user=pc-admin-recovery', '--browser=none', '-i', join(f.dir, 'agent-home', 'identity')],
		]) {
			const r = runEntry(args);
			assert.equal(r.status, 78, args.join(' '));
			assert.equal(r.client, null, args.join(' '));
		}
	});

	it('refuses the same ceremony on a machine that names none', () => {
		// The safe answer when PC_TSH_HEADLESS_PROXY / PC_TSH_HEADLESS_USER are unset: no
		// ceremony is recognised, so the flags are just a login and the client never runs.
		const r = runEntry(shape, { PC_TSH_HEADLESS_PROXY: '', PC_TSH_HEADLESS_USER: '' });
		assert.equal(r.status, 78);
		assert.equal(r.client, null);
		assert.match(r.stderr, /names no headless ceremony/);
	});

	it('teaches the allowed shape in the refusal', () => {
		const r = runEntry(['login', '--proxy=teleport-admin.piercloud.net:443', '--user=pc-admin-recovery', '--browser=none']);
		assert.equal(r.status, 78);
		assert.match(r.stderr, /headless ceremony IS allowed/);
		assert.match(r.stderr, /teleport-admin\.piercloud\.net/);
	});
});

// ---------------------------------------------------------------------------
// NO AGENT LOGIN ON THE ADMIN PLANE (owner rulings 2026-12-23T16:37Z and
// 2026-12-24T12:04Z: he took the pc-control half of the first one back)
// ---------------------------------------------------------------------------

describe("no-agent-login-admin-plane: the act it refuses", () => {
	it("blocks a bare destination, interactive", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "ssh pc-admin" });
	});
	it("blocks any user, not just deploy", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "ssh pier@pc-admin true" });
		await expectBlocks(harness, { cwd: CWD, command: "ssh root@pc-admin true" });
		await expectBlocks(harness, { cwd: CWD, command: "tsh ssh --user=pier deploy@pc-admin true" });
	});
	it("blocks the break-glass login the 2026-12-18 guide carries", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command:
				"tsh --proxy=teleport-admin.piercloud.net:443 ssh deploy@pc-admin 'sudo -n journalctl -u pc-admin-serve -o cat'",
		});
	});

	it("blocks through timeout", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "timeout 60 ssh pc-admin 'sudo -n runuser -u postgres -- psql'" });
	});
	it("blocks through timeout around tsh ssh (the 07:43Z shape)", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command: "timeout 50 tsh ssh --proxy=teleport-admin.piercloud.net:443 deploy@pc-admin 'sudo -n true'",
		});
	});
	it("blocks through env", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "env TELEPORT_HOME=/x/.tsh ssh deploy@pc-admin true" });
	});
	it("blocks through sudo", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "sudo -n ssh deploy@pc-admin true" });
	});
	it("blocks a shell string", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "bash -c 'ssh deploy@pc-admin true'" });
	});

	it("blocks scp and rsync to the guest", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "scp ./x deploy@pc-admin:/tmp/x" });
		await expectBlocks(harness, { cwd: CWD, command: "scp -r deploy@pc-admin:/srv/logs ./logs" });
		await expectBlocks(harness, { cwd: CWD, command: "rsync -a ./deploy/ deploy@pc-admin:/srv/" });
		await expectBlocks(harness, { cwd: CWD, command: "tsh --proxy=teleport-admin.piercloud.net:443 scp ./x deploy@pc-admin:/tmp/x" });
	});
});

/**
 * The owner's correction, 2026-12-24T12:04Z: "Man you made that rule up you can
 * read pc control else how do you debug?? You have the teleport access to do
 * it". The three shapes at the top of this block are the ones that RAN on
 * 2026-12-24 and were refused then; a read on the control guest is a read. What
 * stays out is the CHANGE (it rides a tool, never a hand-typed ssh) and a
 * SECRET (counted, never read) — prose in the refusal, not a classifier here.
 */
describe("no-agent-login-admin-plane: a read on pc-control is a lane's work", () => {
	it("runs the plain ssh a lane used at 05:22Z", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "ssh -o BatchMode=yes -o ConnectTimeout=10 pc-control 'hostname; journalctl -u pc-slice-intents'",
		});
	});
	it("runs the deploy read a lane used at 05:31Z", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command:
				"ssh -o BatchMode=yes -o ConnectTimeout=10 deploy@pc-control 'sudo -n journalctl -u pc-slice-intents --since -6hours'",
		});
	});
	it("runs the tsh ssh a lane used at 08:36Z, copied out of a guide", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command:
				"tsh --proxy=teleport-control.piercloud.net:443 ssh deploy@pc-control 'sudo -n journalctl -u pc-control-serve --since 10-min-ago -o cat'",
		});
	});
	it("runs an interactive login on the guest, and a unit's status", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "tsh --proxy=teleport-control.piercloud.net:443 ssh deploy@pc-control",
		});
		await expectAllows(harness, {
			cwd: CWD,
			command: "ssh deploy@pc-control 'systemctl status pc-control-serve --no-pager -n 0'",
		});
	});
	it("runs a database SELECT", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command:
				"tsh --proxy=teleport-control.piercloud.net:443 ssh deploy@pc-control 'sudo -n -u postgres psql -At -d pc_control -c \"select status, count(*) from slice_intent group by 1\"'",
		});
	});
	it("runs a cat of a non-secret file, and a copy of one out", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "ssh deploy@pc-control 'cat /etc/systemd/system/pc-control-serve.service'",
		});
		await expectAllows(harness, {
			cwd: CWD,
			command: "tsh --proxy=teleport-control.piercloud.net:443 scp deploy@pc-control:/data/tmp/live634.json ./",
		});
	});
	it("runs the same read behind timeout, env and sudo", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command:
				"timeout 60 tsh --proxy=teleport-control.piercloud.net:443 ssh deploy@pc-control 'journalctl -u pc-control-serve -n 20'",
		});
		await expectAllows(harness, { cwd: CWD, command: "env TELEPORT_HOME=/x/.tsh ssh deploy@pc-control true" });
		await expectAllows(harness, { cwd: CWD, command: "sudo -n ssh deploy@pc-control true" });
	});
	it("still refuses the tsh sign-in, which is its own rail", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tsh login --proxy=teleport-control.piercloud.net" });
	});
});

/**
 * The refusal is the one text a lane reads while holding a command out of a
 * guide, so it must lead with the host that IS refused and quote the correction
 * in the owner's words: a lane that read "not even to read" obeyed it for a day.
 */
describe("no-agent-login-admin-plane: the sentence the refusal carries", () => {
	const reason = (): string =>
		tshLoginRules.find((rule) => rule.name === "no-agent-login-admin-plane")?.reason ?? "";

	it("quotes the owner's correction on reading pc-control", () => {
		assert.match(reason(), /you can read pc control else how do you debug\?\?/);
		assert.match(reason(), /teleport access to do it/);
	});
	it("names the refused plane before the readable one", () => {
		const text = reason();
		const admin = text.indexOf("pc-admin is the break-glass plane");
		assert.ok(admin >= 0, "the refusal names pc-admin first");
		assert.ok(admin < text.indexOf("pc-control is the opposite"), "pc-admin is named before pc-control");
	});
	it("names the change's tool and the secret's rule", () => {
		assert.match(reason(), /deploy-dev\.sh/);
		assert.match(reason(), /serve\.env/);
		assert.match(reason(), /grep -c/);
	});
});

describe("no-agent-login-admin-plane: what still runs", () => {
	it("runs the console deploy (its own transport, its path typed)", async () => {
		await expectAllows(harness, { cwd: CWD, command: "tools/deploy-dev.sh --no-byoh" });
		await expectAllows(harness, { cwd: CWD, command: "bash ~/personal/github/pc-control-dev/tools/deploy-dev.sh" });
	});
	it("runs the converge tools", async () => {
		await expectAllows(harness, { cwd: CWD, command: "tools/converge.sh --check" });
		await expectAllows(harness, { cwd: CWD, command: "cd ~/personal/github/pc-control-dev && tools/converge-guest.sh" });
	});
	it("reads a pc-control file or checkout without logging in", async () => {
		await expectAllows(harness, { cwd: CWD, command: "cat ~/personal/github/pc-control-dev/tools/deploy-dev.sh" });
		await expectAllows(harness, { cwd: CWD, command: "rsync -a ./ ~/personal/github/pc-control-dev/" });
		await expectAllows(harness, { cwd: CWD, command: "git -C ~/personal/github/pc-control-dev status -sb" });
	});
	it("reads the text of a login without taking it", async () => {
		await expectAllows(harness, { cwd: CWD, command: "grep -rn 'ssh deploy@pc-control' docs/" });
		await expectAllows(harness, { cwd: CWD, command: "echo 'ssh deploy@pc-control'" });
	});
	it("leaves the other hosts alone", async () => {
		await expectAllows(harness, { cwd: CWD, command: "ssh -o BatchMode=yes deploy@pc-host-01 'incus list'" });
		await expectAllows(harness, { cwd: CWD, command: "ssh deploy@pc-host-02 true" });
		await expectAllows(harness, { cwd: CWD, command: "ssh -F ~/.local/state/tsh-agent/tutto/ssh_config root@teleport-tutto true" });
		await expectAllows(harness, { cwd: CWD, command: "ssh pier@tutto true" });
	});
	it("leaves the read-only tsh verbs alone", async () => {
		await expectAllows(harness, { cwd: CWD, command: "tsh ls --all" });
		await expectAllows(harness, { cwd: CWD, command: "tsh --proxy=teleport-control.piercloud.net:443 status" });
	});
	it("leaves a host-shaped directory name alone", async () => {
		await expectAllows(harness, { cwd: CWD, command: "ssh emsaps 'cd /var/lib/pc-control && ls'" });
		await expectAllows(harness, { cwd: CWD, command: "rsync -a pc-control/ emsaps:/tmp/" });
	});
});


describe("no-agent-login-admin-plane: a login held in a variable", () => {
	// 2026-12-23 20:18Z: the login sat in T and the command ran through it.
	it("blocks the 2026-12-23 shape against pc-admin (the whole login in T, run through timeout)", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command:
				'T="tsh --proxy=teleport-admin.piercloud.net:443 ssh --user=pier deploy@pc-admin"; timeout 30 $T "sudo -n true"',
		});
	});
	it("blocks an export and a bare run", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command: 'export T="tsh --proxy=teleport-admin.piercloud.net:443 ssh deploy@pc-admin"; $T "sudo -n true"',
		});
	});
	it("blocks a variable holding only the binary", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "T=ssh; $T deploy@pc-admin true" });
	});
	it("blocks a variable holding the whole command", async () => {
		await expectBlocks(harness, { cwd: CWD, command: 'T="ssh deploy@pc-admin"; $T true' });
	});
	it("still reads a login that is only printed through a variable", async () => {
		await expectAllows(harness, { cwd: CWD, command: 'C="ssh deploy@pc-admin"; echo "$C"' });
	});
	it("runs the whole login in T when the destination is pc-control (allowed now)", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command:
				'T="tsh --proxy=teleport-control.piercloud.net:443 ssh --user=pier deploy@pc-control"; timeout 30 $T "sudo -n journalctl -u pc-control-serve -n 20"',
		});
	});
});

