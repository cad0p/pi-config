# Sourced by ~/.pi/agent/bin/pi (the managed launcher, gitignored) right before exec. On a new
# machine or a regenerated launcher, add this line above the PI_MANAGED_INSTALL_ROOT export:
#   [ -r "$pi_agent_dir/launcher-env.sh" ] && . "$pi_agent_dir/launcher-env.sh"
# glibc allocator tuning for pi's node process only. Measured 2026-12-03 on the H4 session
# (587 MB file, all extensions): native memory (RSS minus V8 heap) 241 -> 132 MB, settled RSS
# 1441 -> 1320 MB. MALLOC_ARENA_MAX alone gave nothing; the mmap threshold alone gave -60..-75 MB.
# Vault: open-source/debugging/2026-12-03-pi-long-session-memory-is-abandoned-branches.md
#
# A value the caller already set wins. PI_MALLOC_TUNED lists what this file set, and
# extensions/malloc-env.ts removes exactly those from process.env at load,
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

# CPU priority for interactive pi windows (owner 2026-12-04: "ci is disposable, the harness must
# stay durable"). Every systemd-run --user CI unit is its own cgroup next to the terminal's scope at
# CPUWeight 100, and nice does not cross cgroups, so at load 100 a pi window got ~1/9 of the CPU.
# Raise only an interactive terminal scope (app-*.scope); a pi started inside a CI unit, a
# distill wrapper unit or any other service keeps that unit's weight. The terminal and pi share
# the scope; commands from pi's bash tool are reniced by settings.json shellCommandPrefix.
# Async and bounded so startup never waits on the user manager.
# Vault: personal/guides/2026-12-04-ci-is-disposable-the-harness-stays-durable.md
if [ -z "${PI_NO_CPU_WEIGHT:-}" ] && [ -r /proc/self/cgroup ] && command -v systemctl >/dev/null 2>&1; then
  pi_cg_unit=$(sed -n 's|^0::.*/\([^/]*\)$|\1|p' /proc/self/cgroup)
  pi_cg_parent=$(sed -n 's|^0::.*/\([^/]*\)/[^/]*$|\1|p' /proc/self/cgroup)
  case "$pi_cg_unit" in
    app-*.scope)
      # The scope's weight only counts inside its parent. Under uwsm/Hyprland (Omarchy) terminals
      # sit in app-graphical.slice, which competes with each CI unit as ONE group, so raise that
      # slice too when it is a per-session app-*.slice (never app.slice itself). GNOME/KDE put
      # app-*.scope directly in app.slice, where the scope weight alone does the job.
      (timeout 3 systemctl --user set-property --runtime "$pi_cg_unit" CPUWeight=1000 >/dev/null 2>&1
       case "$pi_cg_parent" in
         app-*.slice) timeout 3 systemctl --user set-property --runtime "$pi_cg_parent" CPUWeight=1000 >/dev/null 2>&1 ;;
       esac) >/dev/null 2>&1 &
      ;;
  esac
  unset pi_cg_unit pi_cg_parent
fi
