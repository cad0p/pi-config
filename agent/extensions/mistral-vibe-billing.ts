/**
 * mistral-vibe-billing — bill Mistral requests to the organisation's Vibe budget, except on `-api` slots.
 *
 * Mistral charges a /v1/chat/completions call to the org's API budget unless the body carries
 * `metadata.call_source: "vibe_code"`, which is what the Vibe CLI (3.1.5) sends. Found 2026-11-26 by
 * capturing the CLI with mitmproxy: same endpoint, same key (its browser sign-in returned the key pi
 * already had), and only this field moved the charge. Live probe, deepseek-v4-1-flash-1017, the
 * dev/dev2/dev3 orgs (API budget 100 %, Vibe budget left): without it 402 billing_api_budget_exhausted,
 * with it 200; `client_name` alone does not do it, headers (user-agent, x-affinity) do not matter.
 *
 * pi's mistral-conversations provider spreads the payload onto the wire (toMistralWirePayload), so the
 * field reaches Mistral unchanged. Applies to `mistral` and every `mistral-<n>-…` alias slot whose id
 * does not end in `-api`.
 *
 * THE SLOT NAME DECIDES THE BUDGET. A slot ending in `-api` (`mistral-2-api`, `mistral-8-dev-api`) is
 * left untouched and bills the API budget. A new API key therefore needs a `/login` nickname ending in
 * `api`; under any other name it bills Vibe.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MISTRAL_PROVIDER = /^mistral(-|$)/;
const API_SLOT = /-api$/;

export default function mistralVibeBilling(pi: ExtensionAPI) {
  pi.on("before_provider_request", (event, ctx) => {
    const provider = ctx.model?.provider;
    if (typeof provider !== "string" || !MISTRAL_PROVIDER.test(provider) || API_SLOT.test(provider)) return undefined;
    const payload = event.payload;
    if (!payload || typeof payload !== "object" || !("messages" in payload)) return undefined;
    const current = (payload as { metadata?: unknown }).metadata;
    const metadata = { ...(current && typeof current === "object" ? current : {}), call_source: "vibe_code" };
    return { ...(payload as Record<string, unknown>), metadata };
  });
}
