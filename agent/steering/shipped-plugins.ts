// SPDX-License-Identifier: MIT
/**
 * The shipped plugins this layer declares, named in a module of their own.
 *
 * WHY THEY ARE NOT IMPORTED IN ./index.ts DIRECTLY. A slice's rule tree is built
 * from this composition by target: the release's builder reads ./index.ts,
 * follows the RELATIVE imports, and asks the engine's own `ruleAppliesTo` which
 * rules are for a slice. A package import in the composition is not a relative
 * one, so the plugins declared there were invisible to that builder: the first
 * bundle carried the twenty marked config rules and none of the shipped plugin
 * rules — the git and rm guards, which are the portable ones. Naming them here
 * puts them in the closure, where the same `where` filter decides them as
 * everything else.
 *
 * WHY ONLY THESE TWO. Both plugins' rules are marked `where: "both"` upstream
 * (every one of them is about a repository or a file, which a slice has too).
 * The napkin and github plugins are laptop rules — their rules name the vault —
 * and they stay declared in ./index.ts, where a by-target build never looks.
 * A future plugin belongs here only when its rules say which machine they are
 * for; a mix of both marks in one module is refused by the builder rather than
 * guessed at.
 */
import gitPlugin from "@cad0p/pi-steering/plugins/git";
import rmPlugin from "@cad0p/pi-steering/plugins/rm";

export { gitPlugin, rmPlugin };
