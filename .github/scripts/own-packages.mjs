// Moves our own packages in agent/npm to the build npm's "next" tag names, in a PR that merges
// itself once main's required checks are green. Run by .github/workflows/own-packages.yml.
//
//   plan   reads npm and the open PRs; edits agent/npm/package.json when there is something to open
//   open   commits package.json and the lock through GitHub's API (signed there), opens the PR
//   assign asks the owner to look at a PR of ours whose checks are red
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const PACKAGE = "agent/npm/package.json";
const LOCK = "agent/npm/pnpm-lock.yaml";
const OURS = /^@(cad0p|piercloud-net)\//;
const PREFIX = "own-packages/";
const RED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

// 0.3.0 or our dated build 0.3.0-20261230.2, which is made after 0.3.0 and so is the newer one
// (semver says the opposite). Anything else is null, and is left alone.
export function parse(version) {
	const m = /^(\d+)\.(\d+)\.(\d+)(?:-(20\d{6})\.(\d+))?$/.exec(version ?? "");
	return m && [m[1], m[2], m[3], m[4] ?? 0, m[5] ?? 0].map(Number);
}

export function isNewer(next, current) {
	const a = parse(next);
	const b = parse(current);
	if (!a || !b) return false;
	const i = a.findIndex((n, at) => n !== b[at]);
	return i >= 0 && a[i] > b[i];
}

export function updates(dependencies, next) {
	return Object.entries(dependencies)
		.filter(([name, from]) => OURS.test(name) && isNewer(next[name], from))
		.map(([name, from]) => ({ name, from, to: next[name] }))
		.sort((a, b) => (a.name < b.name ? -1 : 1));
}

// The same step from the same versions has the same branch, so a PR somebody closed, or a merge
// somebody reverted, isn't opened a second time. The next build is another step.
export function branchFor(ups) {
	const steps = ups.map((u) => u.name + " " + u.from + " " + u.to).join("\n");
	return PREFIX + createHash("sha256").update(steps).digest("hex").slice(0, 12);
}

export function applied(text, ups) {
	for (const { name, from, to } of ups) {
		const before = JSON.stringify(name) + ": " + JSON.stringify(from);
		if (text.split(before).length !== 2) throw new Error(PACKAGE + ": want " + before + " exactly once");
		text = text.replace(before, () => JSON.stringify(name) + ": " + JSON.stringify(to));
	}
	return text;
}

export function isRed(pr) {
	return (pr.statusCheckRollup ?? []).some((c) => RED.has(c.conclusion || c.state));
}

const repo = process.env.GITHUB_REPOSITORY;

function gh(args, input) {
	return execFileSync("gh", args, { input: input && JSON.stringify(input), encoding: "utf8", maxBuffer: 64 << 20 });
}

function api(method, path, body) {
	const out = gh(["api", "-X", method, path, ...(body ? ["--input", "-"] : [])], body);
	return out ? JSON.parse(out) : null;
}

function prs(...args) {
	const fields = "number,headRefName,isCrossRepository,assignees,statusCheckRollup";
	return JSON.parse(gh(["pr", "list", "--repo", repo, "--limit", "100", "--json", fields, ...args])).filter(
		(pr) => !pr.isCrossRepository && pr.headRefName.startsWith(PREFIX),
	);
}

async function nextTag(name) {
	const answer = await fetch("https://registry.npmjs.org/-/package/" + name.replace("/", "%2f") + "/dist-tags", {
		signal: AbortSignal.timeout(20_000),
	});
	if (!answer.ok) throw new Error("npm answered " + answer.status + " for " + name);
	return (await answer.json()).next;
}

async function plan() {
	const text = readFileSync(PACKAGE, "utf8");
	const { dependencies } = JSON.parse(text);
	const names = Object.keys(dependencies).filter((name) => OURS.test(name));
	const next = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await nextTag(name)])));
	const ups = updates(dependencies, next);
	const red = prs("--state", "open").filter((pr) => isRed(pr) && pr.assignees.length === 0);
	const open = ups.length > 0 && prs("--state", "all", "--head", branchFor(ups)).length === 0;
	if (open) writeFileSync(PACKAGE, applied(text, ups));
	for (const u of ups) console.log(u.name + " " + u.from + " -> " + u.to);
	console.log(open ? "a PR is to be opened" : ups.length ? "this step already had its PR" : "nothing newer");
	appendFileSync(
		process.env.GITHUB_OUTPUT,
		"open=" + open + "\nred=" + red.map((pr) => pr.number).join(" ") + "\nups=" + JSON.stringify(ups) + "\n",
	);
}

function open(ups) {
	const branch = branchFor(ups);
	const changed = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trimEnd().split("\n");
	const want = [" M " + PACKAGE, " M " + LOCK];
	if (JSON.stringify(changed) !== JSON.stringify(want)) throw new Error("only these may change: " + want + "; found: " + changed);
	const base = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
	const title =
		ups.length === 1 ? "agent/npm: " + ups[0].name + " " + ups[0].to : "agent/npm: " + ups.length + " of our own packages";
	const body = [
		...ups.map((u) => "- [" + u.name + "](https://www.npmjs.com/package/" + u.name + "/v/" + u.to + "): " + u.from + " to " + u.to),
		"",
		"Opened by .github/workflows/own-packages.yml. It merges itself once the required checks are green. Close it to refuse this step; the next build gets a new PR.",
	].join("\n");

	// Left over from a run that stopped before its PR.
	try {
		api("DELETE", "repos/" + repo + "/git/refs/heads/" + branch);
	} catch {}
	api("POST", "repos/" + repo + "/git/refs", { ref: "refs/heads/" + branch, sha: base });
	const file = (path) => ({ path, contents: readFileSync(path).toString("base64") });
	const answer = api("POST", "graphql", {
		query: "mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }",
		variables: {
			input: {
				branch: { repositoryNameWithOwner: repo, branchName: branch },
				expectedHeadOid: base,
				message: { headline: title },
				fileChanges: { additions: [file(PACKAGE), file(LOCK)] },
			},
		},
	});
	if (!answer?.data?.createCommitOnBranch) throw new Error("no commit: " + JSON.stringify(answer?.errors));
	const before = prs("--state", "open");
	const pr = api("POST", "repos/" + repo + "/pulls", { title, body, head: branch, base: "main" });
	console.log(pr.html_url);
	gh(["pr", "merge", String(pr.number), "--repo", repo, "--auto", "--squash", "--subject", title + " (#" + pr.number + ")"]);
	for (const old of before) {
		api("POST", "repos/" + repo + "/issues/" + old.number + "/comments", { body: "#" + pr.number + " takes its place." });
		api("PATCH", "repos/" + repo + "/pulls/" + old.number, { state: "closed" });
	}
}

function assign(numbers) {
	for (const n of numbers) api("POST", "repos/" + repo + "/issues/" + n + "/assignees", { assignees: [repo.split("/")[0]] });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const verb = process.argv[2];
	if (verb === "plan") await plan();
	else if (verb === "open") open(JSON.parse(process.env.UPS));
	else if (verb === "assign") assign(process.env.RED.split(" "));
	else throw new Error("plan, open or assign");
}
