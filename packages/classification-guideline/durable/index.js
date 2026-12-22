// The durable half: a piercloud's pc-agentd loads this file from
// /opt/pc-extensions/<name>/durable/index.js and hands its default export the
// host object.
//
// One prompt section, "rules", rendered on every request from
// host.models.classifiers(): the catalog's classifier models whose relay row is
// servable right now (keyed, and its key bound to where the row sends). A route
// keyed a minute ago is in the next request; nothing keyed is no bullet.
//
// It holds nothing and asks for nothing: no tool, no network, no file. The list
// it reads carries a provider id, a model id and a display name, never an
// upstream or a key.
import { render } from "../shared/render.js";

export const NAME = "classification";
export const SECTION_KEY = "rules";

/** The routes the host can serve, or none: a host without models (an older
 * pc-agentd) or one whose read throws is a host with nothing to name. */
export function servableRoutes(host) {
  try {
    const routes = host?.models?.classifiers?.();
    return Array.isArray(routes) ? routes : [];
  } catch {
    return [];
  }
}

export default function create(host) {
  return {
    name: NAME,
    sections: [{ key: SECTION_KEY, render: () => render(servableRoutes(host)) }],
  };
}
