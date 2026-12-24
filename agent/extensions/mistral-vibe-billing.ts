/**
 * request marks — which body fields a provider's requests carry, and why; the Mistral rule, read from
 * data, is the first one.
 *
 * THE RULE IS DATA, IN lib/request-marks.json, NOT HERE. One file states, per provider, the body
 * fields a request must carry and why; this extension applies them to the client's own payload, and
 * piercloud's model relay applies the same file to the requests a slice's apps make with the person's
 * key (relay-side, so a chat there is billed as the CLI's is). Two readers, one statement: a renamed
 * field is edited once, and neither side guesses.
 *
 * The file travels with this extension: agent/extensions/** is what the signed config release delivers
 * to a slice, byte for byte (agent/checks/delivered-extensions), so it lives in lib/ beside this
 * module and never at the repo root, which a slice does not receive.
 *
 * A MISSING OR BROKEN FILE IS NO MARK, NEVER A REFUSED REQUEST: pi keeps working and one line says the
 * file could not be read. The relay makes the same choice, and a slice with no file at all sends
 * nothing extra.
 *
 * THE SLOT NAME DECIDES THE BUDGET. Mistral charges a /v1/chat/completions call to the org's API budget
 * unless the body carries `metadata.call_source: "vibe_code"`. Found 2026-11-26 by capturing the Vibe
 * CLI (3.1.5) with mitmproxy: same endpoint, same key, and only this field moved the charge; pi's
 * mistral-conversations provider spreads the payload onto the wire (toMistralWirePayload), so it
 * reaches Mistral unchanged. A slot ending in `-api` (`mistral-2-api`, `mistral-8-dev-api`) is left
 * untouched and bills the API budget — that is what the name is for, and the file says so as an
 * `except` pattern rather than as a second rule here. A new API key therefore needs a /login nickname
 * ending in `api`; under any other name it bills Vibe.
 *
 * THE FILE KEEPS THE OLD NAME. pc-pi-config links each delivered file into ~/.pc-platform/pi by name,
 * and a rename would leave a stale link on every slice that already carries it — a link to nothing is
 * an extension that fails to load, on the person's own pi. What the file does now is stated above, not
 * in its name.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Mark = { readonly providers: RegExp; readonly except: RegExp | undefined; readonly body: Record<string, unknown> };

const here = dirname(fileURLToPath(import.meta.url));

/** A mark's patterns, or undefined when the entry does not carry what one needs. */
function pattern(value: unknown): RegExp | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return new RegExp(value);
  } catch {
    return undefined;
  }
}

/** request-marks.json's marks, or none, saying once why an entry or the file could not be used. */
export function marksOf(path: string): readonly Mark[] {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    console.warn(`[request-marks] no marks: ${path} cannot be read (${why})`);
    return [];
  }
  const listed = (doc as { marks?: unknown } | null)?.marks;
  if (!Array.isArray(listed)) {
    console.warn(`[request-marks] no marks: ${path} has no marks array`);
    return [];
  }
  const marks: Mark[] = [];
  for (const entry of listed) {
    const body = (entry as { body?: unknown })?.body;
    const providers = pattern((entry as { providers?: unknown })?.providers);
    const except = (entry as { except?: unknown })?.except === undefined ? undefined : pattern((entry as { except?: unknown })?.except);
    if (providers === undefined || body === null || typeof body !== "object" || Array.isArray(body) || (((entry as { except?: unknown }).except !== undefined) && except === undefined)) {
      console.warn(`[request-marks] skipping a mark in ${path}: it needs a providers pattern, a body object, and any except pattern must compile`);
      continue;
    }
    marks.push({ providers, except, body: body as Record<string, unknown> });
  }
  return marks;
}

/** `body` written into `payload`: an object's keys merged one level down, everything else replaced. */
export function marked(payload: Record<string, unknown>, body: Record<string, unknown>): Record<string, unknown> {
  const out = { ...payload };
  for (const [key, value] of Object.entries(body)) {
    const current = out[key];
    const merge = value !== null && typeof value === "object" && !Array.isArray(value) && current !== null && typeof current === "object" && !Array.isArray(current);
    out[key] = merge ? { ...(current as Record<string, unknown>), ...(value as Record<string, unknown>) } : value;
  }
  return out;
}

export default function requestMarks(pi: ExtensionAPI) {
  const marks = marksOf(join(here, "lib", "request-marks.json"));
  if (marks.length === 0) return;
  pi.on("before_provider_request", (event, ctx) => {
    const provider = ctx.model?.provider;
    if (typeof provider !== "string") return undefined;
    const payload = event.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || !("messages" in payload)) return undefined;
    let out = payload as Record<string, unknown>;
    let applied = false;
    for (const mark of marks) {
      if (!mark.providers.test(provider) || mark.except?.test(provider) === true) continue;
      out = marked(out, mark.body);
      applied = true;
    }
    return applied ? out : undefined;
  });
}
