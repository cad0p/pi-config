// The durable half: Pi Roam's adapter (worker.ts) contributes this extension, and pc-agentd loads it for bb.
//
// It wraps the host's own bash tool and sets the CLI's two variables in front of the command. Only the agent's commands
// get them: a person's terminal on the same machine keeps its editor. A wrap is found by the tool's name, so it also
// holds for a bash call made from a code mode script or by a helper.
//
// git-editor.ts is agent/extensions/lib/git-editor.ts, put here by scripts/pack-pc.sh.
import { GIT_EDITORS } from "../git-editor.ts";

export const NAME = "giteditor";

/** One line of shell: each variable, unless the machine or the person has set it. */
export const PREFIX =
  "export " + Object.entries(GIT_EDITORS).map(([name, value]) => name + '="${' + name + "-" + value + '}"').join(" ");

type BashTool = { execute(args: { command: string }, api: unknown, context: unknown): unknown };

export default function create() {
  return {
    name: NAME,
    wraps: [
      {
        kind: "tool",
        tool: "bash",
        wrap: (tool: BashTool) => ({
          ...tool,
          execute: (args: { command: string }, api: unknown, context: unknown) =>
            tool.execute({ ...args, command: PREFIX + "\n" + args.command }, api, context),
        }),
      },
    ],
  };
}
