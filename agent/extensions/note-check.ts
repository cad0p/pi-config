/**
 * note-check — an agent's old copy of a note never replaces what somebody wrote there since.
 *
 * The rule, and what it can't see, is ./lib/note-check.ts: the same file Pi Roam and bb load (packages/note-check).
 *
 * It asks before a call (`tool_call`) and learns how the call went after it (`tool_result`). It does NOT register read,
 * edit and write anew: a tool an extension registers counts as the extension's, and a read-only helper then gets edit
 * and write from its parent. So pi's tools stay pi's, and nobody has one more or one less.
 *
 * The price: the look at the note is made before the call, not inside it. When the agent makes several calls at once and
 * another one waits for a person's answer, the write waits with it, and what is typed meanwhile isn't seen.
 */
import { constants } from "node:fs";
import { access, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import createNoteCheck, { isNote } from "./lib/note-check.ts";

const answer = async <Value>(work: Promise<Value>) => {
  try {
    return { ok: true as const, value: await work };
  } catch (error) {
    return { ok: false as const, error: error as Error & { code?: string } };
  }
};

/** A path's real place, also for a file that isn't there yet. */
const realPlace = (path: string): Promise<string> =>
  realpath(path).catch(async (error) => {
    if (error.code !== "ENOENT" || dirname(path) === path) throw error;
    return join(await realPlace(dirname(path)), basename(path));
  });

/** What a call would do: the file pi's own tool finds for it, and the text it would leave there. Nothing is written. */
type Plan = { readonly path: string; readonly content?: string };
async function planOf(name: string, args: any, ctx: any): Promise<Plan | undefined> {
  let plan: Plan | undefined;
  /** The file is known: for a read, and for what is no note, that is all there is to know. */
  const found = async (path: string, enough: boolean) => {
    plan = { path };
    if (enough || !(isNote(path) || isNote(await realPlace(path)))) throw new Error("enough");
  };
  const writeFile = async (path: string, content: string) => void (plan = { path, content });
  const tool: any =
    name === "read"
      ? createReadToolDefinition(ctx.cwd, { operations: { access: (path) => access(path, constants.R_OK), detectImageMimeType: async (path) => (await found(path, true), null), readFile } })
      : name === "edit"
        ? createEditToolDefinition(ctx.cwd, { operations: { access: (path) => access(path, constants.R_OK | constants.W_OK), readFile: async (path) => (await found(path, false), readFile(path)), writeFile } })
        : createWriteToolDefinition(ctx.cwd, { operations: { mkdir: async () => {}, writeFile } });
  // A call that fails here fails in the tool too, and the tool says why.
  await tool.execute("note-check", args, undefined, undefined, ctx).catch(() => {});
  return name === "edit" && plan?.content === undefined ? undefined : plan;
}

/** The lines of the file that were shown, without pi's own remark under them; undefined for a picture. */
function shown(event: any): string | undefined {
  const { content, details, input } = event;
  if (content.length !== 1 || content[0].type !== "text") return undefined;
  if (details?.truncation?.truncated) return details.truncation.content;
  return input.limit === undefined ? content[0].text : content[0].text.replace(/\n\n\[[\d.]+ more lines in file\. Use offset=[\d.]+ to continue\.\]$/, "");
}

export default function (pi: ExtensionAPI): void {
  const { wraps } = createNoteCheck();
  /** The calls under way: what to tell the rule when the tool has answered, undefined for a call that failed. */
  const under = new Map<string, (event: any | undefined) => Promise<void>>();

  pi.on("tool_call", async (event, ctx) => {
    const wrap = wraps.find((one) => one.tool === event.toolName)?.wrap;
    if (wrap === undefined) return;
    const args = event.input as any;
    const plan = await planOf(event.toolName, args, ctx);
    if (plan === undefined) return;

    let looked = () => {};
    const ready = new Promise<void>((resolve) => (looked = resolve));
    let tell = (_event: any | undefined) => {};
    const told = new Promise<any | undefined>((resolve) => (tell = resolve));
    /** This computer's files, as the rule asks for them. Its write is the tool's own: it has looked, and waits for the answer. */
    const files: any = {
      id: "local",
      canonicalPath: (path: string) => answer(realPlace(path)),
      async readBinaryFile(path: string) {
        const read = await answer(readFile(path));
        return !read.ok && read.error.code === "ENOENT" ? { ok: false, error: Object.assign(new Error(read.error.message), { code: "not_found" }) } : read;
      },
      readTextFile: (path: string) => answer(readFile(path, "utf8")),
      openBinaryReader: async () => ({ ok: true, value: undefined }),
      async writeFile() {
        looked();
        return (await told) === undefined ? { ok: false, error: new Error("the call failed") } : { ok: true, value: undefined };
      },
    };
    const call = wrap({
      async execute(_args, api) {
        const own = api.env as any;
        if (event.toolName === "read") {
          await own.openBinaryReader(plan.path);
          looked();
          const result = await told;
          return { structuredOutput: result && shown(result), details: result?.details };
        }
        if (event.toolName === "edit") await own.readTextFile(plan.path);
        const written = await own.writeFile(plan.path, plan.content);
        if (!written.ok) throw written.error;
        return {};
      },
    }).execute(args, { conversationId: ctx.sessionManager.getSessionId(), env: files }, undefined);

    const refused = await Promise.race([ready, call.then(() => undefined, (error: Error) => error)]);
    if (refused instanceof Error) return { block: true, reason: refused.message };
    under.set(event.toolCallId, async (result) => {
      tell(result);
      await call.catch(() => {});
    });
  });

  pi.on("tool_result", async (event) => {
    const done = under.get(event.toolCallId);
    under.delete(event.toolCallId);
    await done?.(event.isError ? undefined : event);
  });

  // A call that was stopped has no answer.
  pi.on("agent_end", () => under.clear());
}
