#!/usr/bin/env node
// Fails when a regular expression in a steering rule can backtrack exponentially.
//
// Rules run on pi's main thread, on text an agent wrote. On 2026-12-25 a regex that could read a backslash
// two ways met a command with 44 of them and froze pi, with every subagent in it, for over an hour; a second
// one like it was in another guard. pi-steering stops such a rule after a second, and this keeps it from
// landing at all.
//
// What fails: a regex recheck calls exponential, and one it cannot decide in time. Polynomial ones are not
// reported: they are slow on long text only, there are many, and most never see any. One that does is stopped
// by pi-steering's limit, which then refuses the call: a rule that reads whole files must be linear.
// What it cannot see: a regex built at run time from parts. Those are counted, not judged.
//
// Only a regex that repeats a GROUP is given to recheck: exponential work needs a repeated part that can
// match the same text two ways, and a repeated single character or class cannot. That takes the check from
// minutes to seconds.
//
// Usage: node check.mjs <dir>...   Exit: 0 clean, 1 found, 2 nothing to check.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";

const TIMEOUT_MS = 20_000;
const SKIP_DIR = /^(?:node_modules|dist|test|tests|fixtures|\..*)$/;
const CODE = /\.[cm]?[jt]s$/;
const NOT_CODE = /\.(?:test|d)\.[cm]?[jt]s$/;

// Resolved from the working directory, whose package.json declares both.
const require = createRequire(join(process.cwd(), "package.json"));
process.env.RECHECK_BACKEND = "pure"; // the JavaScript build: no Java or native binary is started
const ts = require("typescript");
const { checkSync } = require("recheck");

/** Does the pattern repeat a group: `)` and then `*`, `+` or `{`, outside a class and not escaped? */
export function repeatsAGroup(source) {
	let inClass = false;
	for (let i = 0; i < source.length; i++) {
		const c = source[i];
		if (c === "\\") i++;
		else if (inClass) inClass = c !== "]";
		else if (c === "[") inClass = true;
		else if (c === ")" && "*+{".includes(source[i + 1] || " ")) return true;
	}
	return false;
}

function* codeFiles(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!SKIP_DIR.test(entry.name)) yield* codeFiles(path);
		} else if (CODE.test(entry.name) && !NOT_CODE.test(entry.name)) yield path;
	}
}

function regexesIn(path) {
	const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
	const found = [];
	const add = (node, source, flags) =>
		found.push({ path, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, source, flags });
	const visit = (node) => {
		if (ts.isRegularExpressionLiteral(node)) {
			const end = node.text.lastIndexOf("/");
			add(node, node.text.slice(1, end), node.text.slice(end + 1));
		} else if (
			(ts.isNewExpression(node) || ts.isCallExpression(node)) &&
			node.expression.getText() === "RegExp"
		) {
			const [source, flags] = node.arguments ?? [];
			if (source && ts.isStringLiteralLike(source)) {
				add(node, source.text, flags && ts.isStringLiteralLike(flags) ? flags.text : "");
			} else if (source) add(node, undefined, "");
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return found;
}

const dirs = process.argv.slice(2);
const regexes = dirs.flatMap((dir) => [...codeFiles(resolve(dir))].flatMap(regexesIn));
if (regexes.length === 0) {
	console.error("regex-backtracking: no regex found, so nothing was checked. Usage: check.mjs <dir>...");
	process.exit(2);
}
const builtAtRunTime = regexes.filter((r) => r.source === undefined).length;
const candidates = regexes.filter((r) => r.source !== undefined && repeatsAGroup(r.source));
let bad = 0;
for (const { path, line, source, flags } of candidates) {
	let why;
	try {
		const result = checkSync(source, flags, { timeout: TIMEOUT_MS });
		if (result.status === "vulnerable" && result.complexity.type === "exponential") {
			why = "can backtrack exponentially: two ways to match the same text inside a repeated group";
		} else if (result.status === "unknown") why = `could not be judged (${result.error?.kind}): make it simpler`;
	} catch (err) {
		why = `could not be read: ${err.message}`;
	}
	if (why === undefined) continue;
	bad++;
	console.error(`${relative(process.cwd(), path)}:${line} ${why}\n    /${source}/${flags}`);
}
if (bad > 0) {
	console.error(
		"\nThe usual cause is (?:\\\\.|[^\"])*, where a backslash fits both branches. Write (?:\\\\.|[^\"\\\\])*.",
	);
	process.exit(1);
}
console.log(
	`regex-backtracking: ${regexes.length} regexes, ${candidates.length} repeat a group, none exponential; ` +
		`${builtAtRunTime} built at run time, not judged`,
);
