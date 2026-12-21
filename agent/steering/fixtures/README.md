# bw-cli-guard fixtures

Files the guard reads. They are data for the tests, never executed.

## console_login.py

The runbook's press tool, copied 2026-12-21 from the release-0189 lane's
`console_login.py` (the file the restart-dispatch lane had to run as
`python3 /data/tmp/release-0189/console_login.py …`). It is the 2026-12-21
false positive, kept as a regression: it MENTIONS `bw get item` three times —
in the module docstring (L51), in a `#` comment (L229) and in a function
docstring (L375) — and it calls `print(` 41 times, while every vault read it
really performs goes through its own `_bw([...])` helper (argv words, never the
contiguous phrase). Prose read as code refused it; nothing it runs is a leak.

What was changed, and nothing else (diffable against the copy in the lane's
scratch dir):

- the console hostnames → `console.example.test` / `ops.example.test`, and the
  bare word naming the platform → `example`;
- the operator item's org prefix and the vault item names → `widgets/…`,
  `agent passkey <rpId> <user>`, `example verification tenant console passkey`,
  `run4`;
- two CSS-id spellings and one prose sentence that carried the platform's repo
  prefix → `your-restart` / `restart-panel`.

Those hostname, item and prefix strings go because this config's steering layer
keeps generic rules only (`agent-steering-scope-guard` refuses a new file here
that names the platform's repos, and it is right to). No secret is in the file,
before or after: the tool reads every credential out of the vault at runtime and
prints none.

## bw_reader.py

A purpose-built helper that really does `bw get item` in code and prints a field
— the leak the rail exists for. Its docstring and comment are prose, so the
guard must still refuse it: the refusal has to come from the code, which is
exactly what the file has.
