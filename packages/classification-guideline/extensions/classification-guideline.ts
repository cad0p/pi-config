/**
 * classification-guideline, the pi half: one <rules> bullet naming the
 * classifier routes this pi can use right now.
 *
 * "Can use" is pi's own answer: the classifier models whose provider has
 * credentials (ctx.modelRegistry.getAvailableOfType("classifier")). On a laptop
 * that is the providers you are signed in to; behind a model relay it is the
 * rows the relay serves. The bullet comes from shared/render.js, the same
 * function the durable half calls, so both say the same sentence for the same
 * routes, and nothing available means no bullet.
 *
 * Mutating promptGuidelines is the documented way to add a <rules> bullet, and pi
 * diffs the sections, so only <rules> is patched instead of the whole prompt.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { render } from "../shared/render.js";

type Route = { provider: string; id: string };

/** The classifier routes pi can use, or none: a registry without the call (an
 * older pi) or one that throws is a pi with nothing to name. */
export async function availableRoutes(registry: any): Promise<Route[]> {
  try {
    if (typeof registry?.getAvailableOfType !== "function") return [];
    const models = await registry.getAvailableOfType("classifier");
    return Array.isArray(models) ? models.map((model: any) => ({ provider: String(model?.provider ?? ""), id: String(model?.id ?? "") })) : [];
  } catch {
    return [];
  }
}

export default function (pi: ExtensionAPI): void {
  pi.on("before_agent_start", async (event, ctx) => {
    const bullet = render(await availableRoutes(ctx.modelRegistry));
    if (bullet === undefined) return;
    const rules = event.systemPromptOptions.promptGuidelines;
    if (!rules.includes(bullet)) rules.push(bullet);
  });
}
