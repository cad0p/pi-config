# Sourced by ~/.pi/agent/bin/pi (the managed launcher, gitignored) right before exec. On a new
# machine or a regenerated launcher, add this line above the PI_MANAGED_INSTALL_ROOT export:
#   [ -r "$pi_agent_dir/launcher-env.sh" ] && . "$pi_agent_dir/launcher-env.sh"
#
# "pi update" BRINGS THE STEERING RULES TOO (cad0p/pi-steering#50), once it is switched on with
# "pi-steering update --auto on". pi has no hook for its update command and loads no extension there;
# this file is the one of ours that runs first. pi-steering tests the newest rules, and the packages
# they run on, in a private copy and puts them in place only when they pass. Exit 3 means it refused
# them: then the other packages stay as they are too (the old rules were tested with the old ones) and
# only pi itself is updated. Any other failure (no node, a crash) leaves "pi update" as it always was.
# No other pi command does more here than compare one word. A single named package
# ("pi update npm:x") and the model lists go straight to pi. PI_STEERING_UPDATING is set by
# pi-steering for its own "pi update" inside the copy, which must not come back here.
pi_steering_dist=$pi_agent_dir/npm/node_modules/@cad0p/pi-steering/dist
if [ "${1:-}" = update ] && [ -z "${PI_STEERING_UPDATING:-}" ] && [ -r "$pi_steering_dist/update.js" ]; then
  pi_update_rules=1 pi_update_self=1 pi_update_packages=
  for pi_arg in "$@"; do
    case $pi_arg in
      update|--force|-a|--approve|-na|--no-approve) ;;
      --self|self|pi) pi_update_self=asked ;;
      --all) pi_update_packages=1 ;;
      --extensions) pi_update_packages=1; [ "$pi_update_self" = asked ] || pi_update_self= ;;
      *) pi_update_rules= ;;
    esac
  done
  pi_rules_exit=0
  [ -z "$pi_update_rules" ] || node "$pi_steering_dist/bin/pi-steering.js" update --if-auto || pi_rules_exit=$?
  if [ "$pi_rules_exit" = 3 ] && [ -n "$pi_update_packages" ]; then
    echo "Your other pi packages were not updated either, because the rules run on some of them." >&2
    [ -n "$pi_update_self" ] || exit 1
    set -- update --self
  fi
  unset pi_update_rules pi_update_self pi_update_packages pi_rules_exit pi_arg
fi
unset pi_steering_dist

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
# THE SYSTEM BUS IS NOT THE AGENT'S (owner ruling 2026-12-21). This process is the parent of
# every command a session runs -- the bash tool, builds, fixtures, ansible-playbook -- so this is
# where a command that reaches for this machine's unit manager is stopped being able to ask for a
# password. Incident: on the night of 2026-12-20/21 a pc-tenant fixture ran the shipped probe
# files/pc-cert-reach with the host's PATH, its systemctl reload caddy.service went to polkit, and
# pier got sixteen password prompts on the screen he was working on (pc-tenant #3860). The suite
# now has its own boundary (ansible/tests/host_guard.py); this is the belt under it, for the case a
# PATH stub cannot cover: an ABSOLUTE /usr/bin/systemctl (pc-tenant #2809) and any child whose env
# we do not control. With the bus pointed at a socket that does not exist, systemctl fails to
# connect and cannot reach polkit at all; nothing is written to the system journal.
#
# WHAT THIS BREAKS, deliberately: anything that reads or moves SYSTEM units through the bus.
#   - systemctl, every verb, read-only included: show, is-active, status, is-enabled,
#     list-units, list-timers, cat, --failed. These are bus calls, not file reads.
#   - loginctl, busctl --system, systemd-run in the system scope, hostnamectl, timedatectl,
#     localectl, networkctl and resolvectl's bus paths, pkexec (polkit lives there).
#   - our own verbs that read unit state: pc-door-state, pc-boot-status, pc-gates, pc-install's
#     unit checks, pc-clock-step, pc-cert-reach's reload, and every ansible systemd/service task --
#     so a converge or a unit-grading fixture run from a session fails LOUDLY with "Failed to
#     connect to system scope bus" instead of acting on this machine.
# NOT broken: journalctl (the journald socket, not the bus), systemctl --user and anything on the
# session bus, sudo, ssh, and incus (its own socket).
# A session that genuinely needs the host's unit manager opts out with PC_ALLOW_SYSTEM_BUS=1; a
# caller that already set the address wins, like every other value in this file.
if [ -z "${DBUS_SYSTEM_BUS_ADDRESS+x}" ] && [ -z "${PC_ALLOW_SYSTEM_BUS:-}" ]; then
  DBUS_SYSTEM_BUS_ADDRESS='unix:path=/nonexistent'; export DBUS_SYSTEM_BUS_ADDRESS
fi

if [ -z "${MALLOC_ARENA_MAX+x}" ]; then
  MALLOC_ARENA_MAX=2; export MALLOC_ARENA_MAX
  PI_MALLOC_TUNED="MALLOC_ARENA_MAX"
fi
if [ -z "${MALLOC_MMAP_THRESHOLD_+x}" ]; then
  MALLOC_MMAP_THRESHOLD_=65536; export MALLOC_MMAP_THRESHOLD_
  PI_MALLOC_TUNED="${PI_MALLOC_TUNED:+$PI_MALLOC_TUNED,}MALLOC_MMAP_THRESHOLD_"
fi
export PI_MALLOC_TUNED

# THE HARNESS IS NEVER AN OOMD CANDIDATE (lane oom-never-again, 2026-12-21). Incident: at 03:16 CET
# systemd-oomd killed the terminal scope holding the main pi and its 12 lanes. Every terminal, and
# so every pi, was a leaf of app.slice, which Omarchy marks ManagedOOMMemoryPressure=kill +
# ManagedOOMSwap=kill, and where probes, lane browsers and VMs pushed the pressure to 62-93%.
# oomd only kills descendants of a ManagedOOM-marked cgroup (systemd v262 oomd-manager.c), so an
# interactive pi moves ITSELF, before exec, into its own scope in harness.slice
# (agent/systemd/harness.slice: no ManagedOOM*, CPU/IO weight 1000, MemoryLow), whatever terminal
# or launcher started it. A ManagedOOMPreference=omit xattr would NOT do: the swap action ignores
# a user unit's xattrs. The move is a D-Bus StartTransientUnit with this shell's PID (no fork, no
# signal, same tty); if it fails, pi starts exactly where it was. Only an app-*.scope (a terminal)
# is moved: a pi inside a CI unit, a service or an ssh session keeps that unit's bounds.
# oom_score_adj 100 is the floor without root (the user manager's own value); tool shells sit at
# 800, so the kernel OOM killer takes a tool command first. PI_NO_HARNESS_SLICE=1 opts out.
# Vault: personal/debugging/2026-12-21-oomd-killed-the-orchestrator-again-pi-was-in-app-slice.md
if [ -z "${PI_NO_HARNESS_SLICE:-}" ] && [ -r /proc/self/cgroup ] && command -v busctl >/dev/null 2>&1; then
  case $(sed -n 's|^0::.*/\([^/]*\)$|\1|p' /proc/self/cgroup) in
    app-*.scope)
      timeout 3 busctl --user --quiet call org.freedesktop.systemd1 /org/freedesktop/systemd1 \
        org.freedesktop.systemd1.Manager StartTransientUnit 'ssa(sv)a(sa(sv))' \
        "harness-pi-$$.scope" fail 3 PIDs au 1 "$$" Slice s harness.slice \
        Description s "pi (interactive harness session)" 0 >/dev/null 2>&1 || true
      ;;
  esac
  echo 100 > /proc/$$/oom_score_adj 2>/dev/null || true
fi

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
