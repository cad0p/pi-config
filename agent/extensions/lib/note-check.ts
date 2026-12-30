// AN AGENT'S OLD COPY NEVER REPLACES A NOTE. An agent reads a note, a person types in it and closes it, the agent writes
// its older copy of the whole note back: their words were gone, 45 of 45 in ten tries out of ten (2026-12-30, real
// SilverBullet). So a chat may write a whole note only over the text it knows: what it last read there, or put there
// itself. Otherwise nothing is written, and the answer says to read the note again. An edit replaces exact words in the
// text of that moment, so it is never held up.
//
// One rule, three apps: the pi CLI (../note-check.ts), and Pi Roam and bb (packages/note-check), load this same file.
//
// WHAT IT REMEMBERS is one digest per chat and note, in memory. Forgotten (a restart, a helper's or a copied chat's new
// conversation) only means the note is read once more before it is replaced: never that something is lost.
//
// A LONG NOTE counts as read once all its parts were, in any order: a look at the first lines is not having read what
// somebody added further down. A note with a line too long for the read tool never counts, so there only edit works.
//
// WHAT IT CAN'T SEE: a shell command or a program that writes the file itself; the moment between the look and the write;
// whether the model saw what was read (a script can read a note, show nothing of it and write an older text); and a chat
// taken back to before a read, which keeps its number and so what it is taken to know.
import { createHash } from "node:crypto";

export const NAME = "notecheck";

/** So many notes are remembered; the ones used longest ago go first. */
const REMEMBERED = 5_000;

type Result<Value> = { readonly ok: true; readonly value: Value } | { readonly ok: false; readonly error: Error & { readonly code?: string } };
/** What this uses of a chat's files (pi-durable's FileSystem): this device, a member's box or another machine. */
type Files = {
  readonly id: string;
  canonicalPath(path: string, context: unknown): Promise<Result<string>>;
  readBinaryFile(path: string, context: unknown): Promise<Result<Uint8Array>>;
  readTextFile(path: string, context: unknown): Promise<Result<string>>;
  openBinaryReader(path: string, options: unknown, context: unknown): Promise<Result<unknown>>;
  writeFile(path: string, content: string | Uint8Array, context: unknown): Promise<Result<void>>;
};
type Api = { readonly conversationId: unknown; readonly env?: Files };
type Tool = { execute(args: unknown, api: Api, context: unknown): Promise<unknown> };

type Lines = readonly [from: number, to: number];
/** What a chat has read of the text with this digest: these lines, or all of it. */
type Seen = { readonly text: string; readonly read: readonly Lines[] | "all" };

export const isNote = (path: string) => /\.md$/i.test(path);
const digest = (content: string | Uint8Array) => createHash("sha256").update(content).digest("base64");

/** As a person counts them: the newline at the end of a file begins no line. */
const linesOf = (text: string) => (text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0));

/** The parts read, joined where they meet: "all" once they are the whole text of so many lines. */
function joined(parts: readonly Lines[], lines: number): readonly Lines[] | "all" {
  const out: Lines[] = [];
  for (const part of [...parts].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last !== undefined && part[0] <= last[1]) out[out.length - 1] = [last[0], Math.max(last[1], part[1])];
    else out.push(part);
  }
  return out[0] !== undefined && out[0][0] === 0 && out[0][1] >= lines ? "all" : out;
}

const CHANGED = (path: string) =>
  path + " was NOT written. It changed after you last read it, and your text would remove what was written there since. " +
  "Read it again, then make your change with edit, or write the whole file with the new words kept.";
const UNREAD = (path: string) =>
  path + " was NOT written. It already has text that you haven't read in this conversation, and your text would replace all of it. " +
  "Read all of it first (a long one in parts), then make your change with edit, or write the whole file with what must stay.";

export default function create() {
  const known = new Map<string, Seen>();
  const remember = (key: string, text: string, read: Seen["read"] = "all") => {
    known.delete(key);
    known.set(key, { text, read });
    if (known.size > REMEMBERED) known.delete(known.keys().next().value as string);
  };

  /** The chat's files, with these of their functions in place of their own. */
  const with_ = (files: Files, own: Partial<Files>): Files =>
    new Proxy(files, {
      get(target, name) {
        if (Object.hasOwn(own, name)) return own[name as keyof Files];
        const member: unknown = Reflect.get(target, name, target);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });

  /** One tool, run with a chat's files that watch what goes in and out of its notes. The tool names the file; the look is
   *  made with the path it really uses, inside its own queue for that file. `done` is told what the tool answered. */
  type Watch = { readonly own: Partial<Files>; readonly done?: (args: unknown, result: unknown) => void };
  const wrap = (name: string, watch: (files: Files, noteAt: (path: string, context: unknown) => Promise<string | undefined>) => Watch) => ({
    kind: "tool" as const,
    tool: name,
    wrap: (tool: Tool): Tool => ({
      ...tool,
      execute: async (args, api, context) => {
        const files = api.env;
        if (files === undefined) return tool.execute(args, api, context);
        /** Where this chat's note at this path is remembered, by its real place; undefined for what is no note. */
        const noteAt = async (path: string, asked: unknown) => {
          const found = await files.canonicalPath(path, asked);
          const real = found.ok ? found.value : path;
          return isNote(path) || isNote(real) ? JSON.stringify([String(api.conversationId), files.id, real]) : undefined;
        };
        const { own, done } = watch(files, noteAt);
        const result = await tool.execute(args, { ...api, env: with_(files, own) }, context);
        done?.(args, result);
        return result;
      },
    }),
  });

  return {
    name: NAME,
    wraps: [
      wrap("read", (files, noteAt) => {
        let there: { readonly key: string; readonly text: string; readonly lines: number } | undefined;
        return {
          own: {
            async openBinaryReader(path, options, context) {
              // Before the tool reads: what changes in between was not known, and the next whole write says so.
              const key = await noteAt(path, context);
              const now = key === undefined ? undefined : await files.readBinaryFile(path, context);
              if (key !== undefined && now?.ok) there = { key, text: digest(now.value), lines: linesOf(new TextDecoder().decode(now.value)) };
              return files.openBinaryReader(path, options, context);
            },
          },
          done(args, result) {
            if (there === undefined) return;
            const { structuredOutput: shown, details } = result as { structuredOutput?: unknown; details?: { truncation?: { firstLineExceedsLimit?: boolean } } };
            if (typeof shown !== "string" || details?.truncation?.firstLineExceedsLimit === true) return;
            const { offset, limit } = args as { offset?: number; limit?: number };
            const from = Math.max(0, Math.trunc(offset || 1) - 1);
            // What is shown ends without its last line's newline, so a blank last line counts too.
            const part: Lines = [from, limit !== undefined && limit < 1 ? from : from + shown.split("\n").length];
            const last = known.get(there.key);
            const before = last?.text === there.text ? last.read : [];
            remember(there.key, there.text, before === "all" ? before : joined([...before, part], there.lines));
          },
        };
      }),
      wrap("edit", (files, noteAt) => {
        let before: string | undefined;
        return { own: {
          async readTextFile(path, context) {
            const text = await files.readTextFile(path, context);
            before = text.ok ? digest(text.value) : undefined;
            return text;
          },
          async writeFile(path, content, context) {
            const written = await files.writeFile(path, content, context);
            const key = written.ok ? await noteAt(path, context) : undefined;
            // Only a chat that knew the whole note knows it after its edit.
            const last = key === undefined ? undefined : known.get(key);
            if (key !== undefined && last?.text === before && last?.read === "all") remember(key, digest(content));
            return written;
          },
        } };
      }),
      wrap("write", (files, noteAt) => ({ own: {
        async writeFile(path, content, context) {
          const key = await noteAt(path, context);
          if (key === undefined) return files.writeFile(path, content, context);
          const now = await files.readBinaryFile(path, context);
          // A note that can't be read is not replaced either: the tool says why.
          if (!now.ok && now.error.code !== "not_found") return now;
          if (now.ok && now.value.length > 0) {
            const there = digest(now.value);
            const last = known.get(key);
            if (!(last?.text === there && last.read === "all") && there !== digest(content)) return { ok: false, error: new Error(last === undefined || last.text === there ? UNREAD(path) : CHANGED(path)) };
          }
          const written = await files.writeFile(path, content, context);
          // Asked again: a new file's real place is known only now.
          if (written.ok) remember((await noteAt(path, context)) ?? key, digest(content));
          return written;
        },
      } })),
    ],
  };
}
