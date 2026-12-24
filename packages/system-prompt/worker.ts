// The Pi Roam adapter: the durable half (durable/index.js) in every chat, and in every helper of one, with the names of
// the model its two pi lines need.
import { contribute, defineFacet, until, withCancel, withTicks } from "@earendil-works/pi-roam/v1";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import createSystemPrompt from "./durable/index.js";
import { systemPromptPlugin } from "./plugin.ts";

type RequestContext = Parameters<OpenHarness["ready"]>[0];
type Named = { readonly name: string; readonly provider: string };

/** How long a request waits for the model's names, once per model and worker, before the line names it by its ids. */
const WAIT_MS = 5_000;

export default defineFacet((host) => {
  contribute(host, systemPromptPlugin.id("name"), (self) => {
    const harness = self.registry(SessionHarness);
    const runtime = self.registry(WorkerRuntime);
    /** Read once: the line may not change between two requests to one model, or the prompt changes with it. */
    const known = new Map<string, Named>();
    const describeModel = async (provider: string, model: string, asked: RequestContext): Promise<Named | undefined> => {
      const key = JSON.stringify([provider, model]);
      const before = known.get(key);
      const workspace = harness.value?.objects?.here.info.value.workspace;
      if (before !== undefined || workspace === undefined) return before;
      const { context, cancel } = withCancel(asked);
      const timer = setTimeout(cancel, WAIT_MS);
      try {
        const named = await runtime.value.host.root(async (as): Promise<Named | undefined> => {
          const models = withTicks(await as.get(SessionModels, { workspace, agents: "own" }), "worker");
          if (models === undefined) return undefined;
          await until(models.complete, (complete) => complete, as);
          // Pi Roam's id of a provider says nothing to a model; its name is the one the person sees in the model picker.
          const row = (await models.list({}, as)).find((one) => one.provider === provider);
          const found = row?.models.find((one) => one.model === model);
          return found && row && { name: found.name, provider: row.name };
        }, context);
        if (named !== undefined) known.set(key, named);
        return named;
      } finally {
        clearTimeout(timer);
        cancel();
      }
    };
    const { name: _, ...half } = createSystemPrompt({ describeModel });
    self.contribute(HarnessPlugins, [{ ...half, name: systemPromptPlugin.id("name") }]);
  });
});
