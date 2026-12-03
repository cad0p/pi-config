// Keeps the launcher's glibc allocator tuning (agent/launcher-env.sh) inside pi's own process.
// glibc read MALLOC_* when this process started, so deleting them now changes nothing for pi;
// it only stops commands pi spawns (bash tool, builds, tests) from inheriting them, since pi
// builds child environments from process.env at spawn time (utils/shell.js getShellEnv).
// Side-effect module imported first by autopatch.ts (settings.json loads only autopatch.ts from
// this package), so it runs at extension load, before any session starts. Only the names the
// launcher set are removed; a value the user exported before launching pi is left alone.
const tuned = process.env.PI_MALLOC_TUNED;
if (tuned !== undefined) {
	for (const name of tuned.split(",")) {
		if (name === "MALLOC_ARENA_MAX" || name === "MALLOC_MMAP_THRESHOLD_") delete process.env[name];
	}
	delete process.env.PI_MALLOC_TUNED;
}
