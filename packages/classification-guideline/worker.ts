// The Pi Roam adapter: the durable half (durable/index.js) in every chat and helper, over the classifier models this
// session's agents may use now (the list Pi Roam's own `models` tool answers).
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { TypedModels } from "@earendil-works/pi-roam/v1/worker/providers";
import createClassification from "./durable/index.js";
import { classificationPlugin } from "./plugin.ts";
import { DEFAULT_ROUTE } from "./shared/render.js";

export default defineFacet((host) => {
  contribute(host, classificationPlugin.id("rules"), (self) => {
    const typed = self.registry(TypedModels);
    // Pi Roam's `classify` takes a provider by an id of Pi Roam's own, so that id is what the sentence names. The
    // shipped route is recognised by its model; render() knows it by pi's provider id, which is swapped after.
    let shipped: string = DEFAULT_ROUTE.provider;
    const routes = async (context: Parameters<NonNullable<typeof typed.value>["list"]>[2]) =>
      ((await typed.value?.list("classifier", undefined, context)) ?? []).flatMap((row) =>
        row.models.map(({ model }) => {
          const id = String(model);
          if (id !== DEFAULT_ROUTE.id) return { provider: String(row.provider), id };
          shipped = String(row.provider);
          return { provider: DEFAULT_ROUTE.provider, id };
        }),
      );
    let now: Awaited<ReturnType<typeof routes>> = [];
    const rules = createClassification({ models: { classifiers: () => now } });
    self.contribute(HarnessPlugins, [
      {
        name: classificationPlugin.id("rules"),
        sections: rules.sections.map((one) => ({
          key: one.key,
          render: async (_input: unknown, context: Parameters<typeof routes>[0]) => {
            // While the session's models are still loading there is nothing to name; the next request asks again.
            now = await routes(context).catch(() => []);
            return one.render()?.replace("on `" + DEFAULT_ROUTE.provider + "`", () => "on `" + shipped + "`");
          },
        })),
      },
    ]);
  });
});
