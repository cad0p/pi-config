// SPDX-License-Identifier: MIT
import { existsSync } from "node:fs";

/**
 * Should an optional composed layer be loaded on this machine?
 *
 * Absence of the layer's default directory is a FACT, not a fault: a machine that
 * never had the layer is not one that should carry it, and blocking every mutation
 * there is a false positive that reads as a safety property. What separates fact
 * from fault is INTENT — an explicit `<envVar>` naming a directory that is not
 * there is an operator asserting the layer belongs here, so that case fails closed.
 *
 * Callers treat `"skip"` as "contribute nothing and say so", and `"compose"` /
 * `"fault"` as "go on to import" — a `"fault"` import fails and the caller throws,
 * which is what puts an engine's own mutating-tool guard in charge.
 *
 * @param dir the layer's default directory
 * @param envVar the override variable whose presence asserts intent
 * @returns `"skip"` when neither the directory nor the intent exists
 */
export function composeRequested(dir: string, envVar: string): "compose" | "fault" | "skip" {
	if (existsSync(dir)) return "compose";
	return process.env[envVar] === undefined ? "skip" : "fault";
}
