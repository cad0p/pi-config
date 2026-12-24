// The Pi Roam adapter: the durable half (durable/index.js) in every chat and helper, over the classifier models this
// session's agents may use now (the list Pi Roam's own `models` tool answers).
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { wrapSection } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { TypedModels } from "@earendil-works/pi-roam/v1/worker/providers";
import createClassification, { SECTION_KEY } from "./durable/index.js";
import { classificationPlugin } from "./plugin.ts";
import { DEFAULT_ROUTE } from "./shared/render.js";

/** The rule in a `rules` text: this one's line, whichever model it names. */
const RULE = /^- For classification, use .*$/m;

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
    const [rules] = createClassification({ models: { classifiers: () => now } }).sections;
    /** The line as pi has it, a bullet of `rules`. */
    const bullet = async (
      { shown }: { readonly shown: Readonly<Record<string, string>> },
      context: Parameters<typeof routes>[0],
    ): Promise<string | undefined> => {
      try {
        now = await routes(context);
      } catch {
        // The session's models are still loading: the line shown last stays. Gone and back would be two changes of the
        // prompt for nothing.
        return shown[SECTION_KEY]?.match(RULE)?.[0];
      }
      const line = rules!.render();
      return line && "- " + line.replace("on `" + DEFAULT_ROUTE.provider + "`", () => "on `" + shipped + "`");
    };
    self.contribute(HarnessPlugins, [
      {
        name: classificationPlugin.id("rules"),
        sections: [{ key: SECTION_KEY, render: bullet }],
        // Another plugin may bring `rules` too (pi-system-prompt does), and of two with one key only the last is sent.
        // So the line also joins the one that is sent, first as in pi, unless it is there already.
        wraps: [
          wrapSection(SECTION_KEY, (base) => ({
            ...base,
            render: async (input, context) => {
              const text = await base.render(input, context);
              if (text !== undefined && RULE.test(text)) return text;
              const line = await bullet(input, context);
              return line === undefined ? text : text === undefined ? line : line + "\n" + text;
            },
          })),
        ],
      },
    ]);
  });
});
