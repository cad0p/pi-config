import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const pack = join(import.meta.dirname, "../scripts/pack-pc.sh");
const good = async (value) => ({ ok: true, value: await value });

/** A chat's files, as pi-durable gives them, over the real ones. */
const files = {
  id: "local",
  canonicalPath: (path) => good(path),
  readBinaryFile: (path) => good(readFileSync(path)),
  readTextFile: (path) => good(readFileSync(path, "utf8")),
  openBinaryReader: (path) => good(path),
  writeFile: (path, text) => good(writeFileSync(path, text)),
};

test("an agent's old copy of a note is refused, and its next one after reading again is written", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "note-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = execFileSync("bash", [pack, dir], { encoding: "utf8" }).trim();
  execFileSync("tar", ["-xzf", archive, "-C", dir]);
  const { wraps } = (await import(join(dir, "durable/index.ts"))).default();
  const wrapped = (name, execute) => (args) =>
    wraps.find((wrap) => wrap.tool === name).wrap({ execute }).execute(args, { conversationId: "chat", env: files }, {});
  const read = wrapped("read", async ({ path }, { env }) => {
    await env.openBinaryReader(path);
    return { structuredOutput: readFileSync(path, "utf8") };
  });
  const write = wrapped("write", async ({ path, text }, { env }) => {
    const written = await env.writeFile(path, text);
    if (!written.ok) throw written.error;
  });

  const path = join(dir, "note.md");
  writeFileSync(path, "first\n");
  await read({ path });
  writeFileSync(path, "first\nhis words\n");
  await assert.rejects(write({ path, text: "first\nthe agent's\n" }), /was NOT written/);
  assert.equal(readFileSync(path, "utf8"), "first\nhis words\n");
  await read({ path });
  await write({ path, text: "first\nhis words\nthe agent's\n" });
  assert.match(readFileSync(path, "utf8"), /his words\nthe agent's/);
});
