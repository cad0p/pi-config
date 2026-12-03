/**
 * malloc-env — keep the launcher's glibc allocator tuning inside pi's own process.
 *
 * Why: agent/launcher-env.sh (sourced by the managed launcher agent/bin/pi) exports
 * MALLOC_ARENA_MAX=2 and MALLOC_MMAP_THRESHOLD_=65536 for pi's node process: on the 587 MB
 * H4 session that cut native memory 241 -> 132 MB. Commands pi runs (builds, tests, Rust/C++
 * toolchains) should not inherit them: few arenas and forced mmap can slow multithreaded programs.
 *
 * glibc read these at exec, so deleting them here changes nothing for pi itself. The bash and
 * powershell tools spawn with getShellEnv() = { ...process.env, PATH } resolved at command time,
 * so deleting them from process.env keeps them out of every agent shell and what it spawns.
 *
 * Precedence: only the names listed in PI_MALLOC_TUNED (the ones the launcher set) are removed;
 * a value you exported before launching pi is left alone.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (_pi: ExtensionAPI): void {
  const tuned = process.env.PI_MALLOC_TUNED;
  if (tuned === undefined) return;
  for (const name of tuned.split(",")) {
    if (name === "MALLOC_ARENA_MAX" || name === "MALLOC_MMAP_THRESHOLD_") delete process.env[name];
  }
  delete process.env.PI_MALLOC_TUNED;
}
