// The classification bullet, rendered from the classifier routes a host can
// serve right now. Both halves call it: the pi extension
// (extensions/classification-guideline.ts) and the durable half
// (durable/index.js), so a laptop and a piercloud say the same sentence for the
// same routes.
//
// Plain ESM, no imports: the durable half runs it as shipped, and pi loads it
// through the extension's own import.

/** The route this package ships as the default, and the one it makes a
 * retention claim for: Workers AI's clef-flash is zero data retention (ZDR). No
 * other route gets a claim, because the claim is a fact we checked, not a
 * property of being a classifier. */
export const DEFAULT_ROUTE = Object.freeze({ provider: "cloudflare-workers-ai", id: "@cf/cloudflare/clef-flash" });

/** The most routes one bullet names: ONE.
 *
 * It was three, and on 2026-12-22 it became one (main's ruling, and the owner's
 * before it): the line keeps exactly the one route the laptop has always named —
 * the shipped default, with its ZDR promise — and a list that grows by itself
 * would send text about providers nobody chose. A second usable classifier is
 * still not named, so the same machine renders the same sentence as before. */
export const MAX_ROUTES = 1;

// A provider id or a model id is printed inside backticks in the system prompt.
// Anything that could close the backtick, start a new line or carry markup is
// not printed at all: a route with such a name is dropped, never escaped.
const TOKEN = /^[A-Za-z0-9@][A-Za-z0-9@/._:+-]{0,127}$/;

const named = (route) => "`" + route.id + "` on `" + route.provider + "`";

/**
 * render(routes) -> the bullet, or undefined when there is nothing to name.
 *
 * routes: [{ provider, id }], in any order, duplicates allowed. The default
 * route comes first with "(ZDR)"; the others follow sorted by provider then id,
 * so the same set always renders the same bytes. No route means no bullet: the
 * model is never told to use a route that cannot answer.
 */
export function render(routes) {
  if (!Array.isArray(routes)) return undefined;
  const seen = new Set();
  const clean = [];
  for (const route of routes) {
    const provider = typeof route?.provider === "string" ? route.provider : "";
    const id = typeof route?.id === "string" ? route.id : "";
    if (!TOKEN.test(provider) || !TOKEN.test(id)) continue;
    const key = provider + "\u0000" + id;
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push({ provider, id });
  }
  if (clean.length === 0) return undefined;
  const isDefault = (route) => route.provider === DEFAULT_ROUTE.provider && route.id === DEFAULT_ROUTE.id;
  const others = clean
    .filter((route) => !isDefault(route))
    .sort((a, b) => (a.provider === b.provider ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.provider < b.provider ? -1 : 1));
  const parts = [];
  if (clean.some(isDefault)) parts.push(named(DEFAULT_ROUTE) + " (ZDR)");
  for (const route of others) {
    if (parts.length >= MAX_ROUTES) break;
    parts.push(named(route));
  }
  return "For classification, use " + parts.join(", or ") + ".";
}
