# Sourced by ~/.pi/agent/bin/pi (the managed launcher, gitignored) right before exec. On a new
# machine or a regenerated launcher, add this line above the PI_MANAGED_INSTALL_ROOT export:
#   [ -r "$pi_agent_dir/launcher-env.sh" ] && . "$pi_agent_dir/launcher-env.sh"
# glibc allocator tuning for pi's node process only. Measured 2026-12-03 on the H4 session
# (587 MB file, all extensions): native memory (RSS minus V8 heap) 241 -> 132 MB, settled RSS
# 1441 -> 1320 MB. MALLOC_ARENA_MAX alone gave nothing; the mmap threshold alone gave -60..-75 MB.
# Vault: open-source/debugging/2026-12-03-pi-long-session-memory-is-abandoned-branches.md
#
# A value the caller already set wins. PI_MALLOC_TUNED lists what this file set, and
# patches/local-patches/extensions/malloc-env.ts removes exactly those from process.env at load,
# so commands pi runs (bash tool, builds, tests) keep the stock allocator. glibc reads these at
# process start, so removing them later does not undo the tuning for pi itself.
PI_MALLOC_TUNED=
if [ -z "${MALLOC_ARENA_MAX+x}" ]; then
  MALLOC_ARENA_MAX=2; export MALLOC_ARENA_MAX
  PI_MALLOC_TUNED="MALLOC_ARENA_MAX"
fi
if [ -z "${MALLOC_MMAP_THRESHOLD_+x}" ]; then
  MALLOC_MMAP_THRESHOLD_=65536; export MALLOC_MMAP_THRESHOLD_
  PI_MALLOC_TUNED="${PI_MALLOC_TUNED:+$PI_MALLOC_TUNED,}MALLOC_MMAP_THRESHOLD_"
fi
export PI_MALLOC_TUNED
