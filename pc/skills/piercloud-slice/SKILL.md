---
name: piercloud-slice
description: The facts of the piercloud slice the agent is running in — where the person's files are, what the platform owns, how model traffic is served, and which paths a command in the dev zone can and cannot write. Use when the user asks where files or settings live on their machine, why a path is read-only or missing, what the dev zone is, how their model key is handled, or what "the platform" means for a file they want to edit.
---

# piercloud slice

A piercloud is the person's own machine, hosted for them. Everything below is the shape this slice has, and each line is a fact you can check rather than a convention you have to assume.

## Where the person's files are

- `~` is the tenant's home and the account is named after their enrolled alias (`/home/<alias>`); older slices keep `/home/pc`. Read it from `$HOME` and never from a literal.
- `~/projects` is their code (writable), and it is the same tree that `/srv/pc-tenant/projects` is on the slice's root.
- `~/docs` is their knowledge-base vault (writable), mounted from `/srv/pc-tenant/space`.
- `~/piercloud` is a read-only view of the piercloud source; a write there fails by design and is not something to work around.
- `~/bin` and `~/personal` are theirs too: if it is under their home and it is not named below, it is theirs.

## What the platform owns

- `~/.pc-platform` is the platform's tree, refreshed on every release: read it, never edit it. Its `pi/` half is the pre-shipped pi configuration.
- `~/.pc` is the person's own folder of links into the platform's copies; it is theirs, and the platform does not rewrite it.
- `~/.pi/agent` is the one agent directory both front doors read (the pi CLI on the slice, and the agent daemon): `settings.json` there is merged key by key from the platform's document, and exactly one context file plus the tree under `skills/` is installed from the person's configuration repository at a commit the platform names.
- `/etc/pc`, `/etc/pc-agent`, `/var/lib/pc-*` and the systemd units are root's. They are readable where they are world-readable, and nothing an agent does needs to write them.

## What a command can write

- Bash runs in the slice's dev zone, not on the slice's root: containers under incus, entered as uid 2000 (`pc-agent-tools`), the same uid the shared trees are mounted for.
- A file you create in `~/projects` or `~/docs` carries mode `0660` and group `pc`, so the person, their editor in the browser and their own shell can all edit it.
- The zone has no account of the person's own and no password; it has no reach into `/etc` or the root's own units.

## Model traffic

- Model calls go through the slice's own relay (`pc-model-relay`), which holds the person's key in the slice's OpenBao and writes it onto the request for the provider row the request names.
- There is no `auth.json` on a slice, ever: never search for one, never ask for a key in a command, and never write a key into a file.
- A provider row, its key and the default model are the person's own choice in their settings screen; adding a key is their action, not the agent's.

## When the configuration changed

- What the platform installs here comes from a commit of the person's configuration repository, which this slice follows on a five-minute timer; the last good configuration stays in place when a fetch or an install fails.
- A change to this file, to a skill, or to the settings belongs in that repository, where it survives the next install; an edit made only here is replaced.
