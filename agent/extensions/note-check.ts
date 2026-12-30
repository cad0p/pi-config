/**
 * note-check — an agent's old copy of a note never replaces what somebody wrote there since.
 *
 * The rule, and what it can't see, is ./lib/note-check.ts: the same file Pi Roam and bb load (packages/note-check). It
 * watches a chat's files, so this puts pi's own read, edit and write tools on files it can watch, through the
 * `operations` they take. Everything else about the three tools stays pi's.
 *
 * `defaultActive: false`: a tool that a session or a helper doesn't have is not handed to it by this extension.
 */
import { createReadStream, constants } from "node:fs";
import { access, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import {
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  detectSupportedImageMimeTypeFromFile,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import createNoteCheck from "./lib/note-check.ts";

const answer = async <Value>(work: Promise<Value>) => {
  try {
    return { ok: true as const, value: await work };
  } catch (error) {
    return { ok: false as const, error: error as Error & { code?: string } };
  }
};
const valueOf = <Value>(result: { ok: true; value: Value } | { ok: false; error: Error }): Value => {
  if (!result.ok) throw result.error;
  return result.value;
};

/** This computer's files, as the rule asks for them. */
const local = {
  id: "local",
  canonicalPath: (path: string) => answer(realpath(path)),
  async readBinaryFile(path: string) {
    const read = await answer(readFile(path));
    if (!read.ok && read.error.code === "ENOENT") return { ok: false as const, error: Object.assign(new Error(read.error.message), { code: "not_found" }) };
    return read;
  },
  readTextFile: (path: string) => answer(readFile(path, "utf8")),
  /** The rule looks at the note here, before the tool reads it itself. */
  openBinaryReader: async () => ({ ok: true as const, value: undefined }),
  writeFile: (path: string, content: string | Uint8Array) => answer(writeFile(path, content)),
};
type Files = typeof local;

/** The lines of the file that were shown, without pi's own remark under them; undefined for a picture. */
function shown(result: any, limit: number | undefined): string | undefined {
  if (typeof result.structuredContent !== "string") return undefined;
  if (result.details?.truncation?.truncated) return result.details.truncation.content;
  return limit === undefined ? result.structuredContent : result.structuredContent.replace(/\n\n\[\d+ more lines in file\. Use offset=\d+ to continue\.\]$/, "");
}

export default function (pi: ExtensionAPI): void {
  const cwd = process.cwd();
  const { wraps } = createNoteCheck();

  const tools = {
    read: (files: Files) => {
      const look = async (path: string) => valueOf(await (files.openBinaryReader as (path: string) => ReturnType<Files["openBinaryReader"]>)(path));
      return createReadToolDefinition(cwd, {
        autoResizeImages: pi.getSettings().images?.autoResize ?? true,
        operations: {
          access: (path) => access(path, constants.R_OK),
          detectImageMimeType: detectSupportedImageMimeTypeFromFile,
          readFile: async (path) => (await look(path), readFile(path)),
          createReadStream: async function* (path) {
            await look(path);
            yield* createReadStream(path);
          },
        },
      });
    },
    edit: (files: Files) =>
      createEditToolDefinition(cwd, {
        operations: {
          access: (path) => access(path, constants.R_OK | constants.W_OK),
          readFile: async (path) => Buffer.from(valueOf(await files.readTextFile(path))),
          writeFile: async (path, content) => valueOf(await files.writeFile(path, content)),
        },
      }),
    write: (files: Files) =>
      createWriteToolDefinition(cwd, {
        operations: {
          mkdir: async (dir) => void (await mkdir(dir, { recursive: true })),
          writeFile: async (path, content) => valueOf(await files.writeFile(path, content)),
        },
      }),
  };

  for (const { tool: name, wrap } of wraps) {
    const make = tools[name as keyof typeof tools] as (files: Files) => any;
    // What pi says about the tool doesn't depend on its files; the settings are asked at each call, not here.
    const own = name === "read" ? createReadToolDefinition(cwd) : make(local);
    pi.registerTool({
      ...own,
      defaultActive: false,
      async execute(id: string, args: any, signal: any, onUpdate: any, ctx: any) {
        let result: any;
        await wrap({
          async execute(_args, api) {
            result = await make(api.env as unknown as Files).execute(id, args, signal, onUpdate, ctx);
            return { structuredOutput: name === "read" ? shown(result, args.limit) : undefined, details: result.details };
          },
        }).execute(args, { conversationId: ctx.sessionManager.getSessionId(), env: local as never }, undefined);
        return result;
      },
    });
  }
}
