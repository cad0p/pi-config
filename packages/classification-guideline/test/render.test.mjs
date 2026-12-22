import test from "node:test";
import assert from "node:assert/strict";
import { render, DEFAULT_ROUTE, MAX_ROUTES } from "../shared/render.js";

const CLEF_FLASH = { provider: "cloudflare-workers-ai", id: "@cf/cloudflare/clef-flash", name: "Clef Flash" };

test("the shipped default alone renders the sentence pi-config#15 measured, byte for byte", () => {
  assert.equal(render([CLEF_FLASH]), "For classification, use `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` (ZDR).");
  assert.deepEqual({ ...DEFAULT_ROUTE }, { provider: CLEF_FLASH.provider, id: CLEF_FLASH.id });
});

test("nothing servable is no bullet at all, never a route that answers 503", () => {
  assert.equal(render([]), undefined);
  assert.equal(render(undefined), undefined);
  assert.equal(render(null), undefined);
  assert.equal(render("cloudflare-workers-ai"), undefined);
  assert.equal(render([{}, { provider: "" }, { provider: "x", id: 7 }]), undefined);
});

test("the default comes first with the only retention claim, the others follow sorted, and no claim is made for them", () => {
  const routes = [
    { provider: "typesafe", id: "jev-latest" },
    CLEF_FLASH,
    { provider: "openrouter", id: "some/classifier" },
  ];
  assert.equal(
    render(routes),
    "For classification, use `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` (ZDR), or `some/classifier` on `openrouter`, or `jev-latest` on `typesafe`.",
  );
  // Order in, same bytes out: the prompt does not change when the catalog reorders.
  assert.equal(render([...routes].reverse()), render(routes));
});

test("without the default no route is called ZDR", () => {
  const text = render([{ provider: "typesafe", id: "jev-latest" }]);
  assert.equal(text, "For classification, use `jev-latest` on `typesafe`.");
  assert.doesNotMatch(text, /ZDR/);
  // The same model id on another provider is not the default route.
  assert.doesNotMatch(render([{ provider: "openrouter", id: CLEF_FLASH.id }]), /ZDR/);
});

test("at most MAX_ROUTES routes are named, the default always among them", () => {
  const many = ["a", "b", "c", "d", "e"].map((p) => ({ provider: "p-" + p, id: "m" }));
  const text = render([...many, CLEF_FLASH]);
  assert.equal(MAX_ROUTES, 3);
  assert.equal(text.match(/` on `/g).length, MAX_ROUTES);
  assert.match(text, /^For classification, use `@cf\/cloudflare\/clef-flash` on `cloudflare-workers-ai` \(ZDR\), or `m` on `p-a`, or `m` on `p-b`\.$/);
  assert.equal(render(many).match(/` on `/g).length, MAX_ROUTES);
});

test("duplicates are named once", () => {
  assert.equal(render([CLEF_FLASH, CLEF_FLASH, { ...CLEF_FLASH }]), render([CLEF_FLASH]));
});

test("a name that could break out of its backticks or its line is dropped, never printed", () => {
  for (const bad of ["a`b", "a\nb", "a b", "<rules>", "", "-x", "x".repeat(129), "a\u0000b"]) {
    assert.equal(render([{ provider: bad, id: "m" }]), undefined, JSON.stringify(bad));
    assert.equal(render([{ provider: "p", id: bad }]), undefined, JSON.stringify(bad));
  }
  assert.equal(render([{ provider: "p`", id: "m" }, CLEF_FLASH]), render([CLEF_FLASH]));
});
