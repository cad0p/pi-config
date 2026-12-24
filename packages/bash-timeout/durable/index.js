// The durable half: Pi Roam's adapter (worker.ts) contributes this extension, and any other pi-durable host can.
//
// It wraps the host's own bash tool and changes two things, as the pi half does: the description names the default, and
// a call without a timeout gets it. The host's tool runs the command, stops it and says so. A wrap is found by the
// tool's name, so it also holds for a bash call made from a code mode script or by a helper.
//
// The wrap is what pi-durable's wrapTool() returns, written out: a durable half imports nothing but ../shared/.
import { describe, withDefault } from "../shared/timeout.js";

export const NAME = "bash-timeout";

export default function create() {
  return {
    name: NAME,
    wraps: [
      {
        kind: "tool",
        tool: "bash",
        wrap: (tool) => ({
          ...tool,
          description: describe(tool.description),
          execute: (args, api, context) => tool.execute(withDefault(args), api, context),
        }),
      },
    ],
  };
}
