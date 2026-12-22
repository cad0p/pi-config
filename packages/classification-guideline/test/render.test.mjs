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

test("the default carries the only retention claim, and the others are left out of the line", () => {
  const routes = [
    { provider: "typesafe", id: "jev-latest" },
    CLEF_FLASH,
    { provider: "openrouter", id: "some/classifier" },
  ];
  assert.equal(
    render(routes),
    "For classification, use `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` (ZDR).",
  );
  // Order in, same bytes out: the prompt does not change when the catalog reorders.
  assert.equal(render([...routes].reverse()), render(routes));
  assert.doesNotMatch(render(routes), /ZDR.*, or/);
});

test("without the default no route is called ZDR", () => {
  const text = render([{ provider: "typesafe", id: "jev-latest" }]);
  assert.equal(text, "For classification, use `jev-latest` on `typesafe`.");
  assert.doesNotMatch(text, /ZDR/);
  // The same model id on another provider is not the default route.
  assert.doesNotMatch(render([{ provider: "openrouter", id: CLEF_FLASH.id }]), /ZDR/);
});

test("ONE route is named: the shipped default, with its retention claim and nothing else", () => {
  const many = ["a", "b", "c", "d", "e"].map((p) => ({ provider: "p-" + p, id: "m" }));
  assert.equal(MAX_ROUTES, 1);
  // The default is named first, alone: the sentence is the one pi-config#15 measured.
  assert.equal(render([...many, CLEF_FLASH]), render([CLEF_FLASH]));
  assert.equal(render([CLEF_FLASH]), "For classification, use `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` (ZDR).");
});

test("a second usable provider does not change the line (owner ruling, 2026-12-22)", () => {
  // A provider being keyed is not consent to send text about it: with one route
  // already named, the others are dropped however many there are, and the same
  // bytes come out whatever order the registry lists them in.
  const before = render([CLEF_FLASH]);
  const after = render([{ provider: "typesafe", id: "jev-latest" }, CLEF_FLASH]);
  assert.equal(after, before);
  assert.equal(after, "For classification, use `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` (ZDR).");
  assert.doesNotMatch(after, /typesafe/);
  assert.equal(render([CLEF_FLASH, { provider: "openrouter", id: "some/classifier" }]), before);
});

test("with the default unusable, ONE keyed route is named and no claim is made for it", () => {
  const many = [{ provider: "p-a", id: "m" }, { provider: "p-b", id: "m" }];
  const text = render(many);
  assert.equal(text.match(/` on `/g).length, 1);
  assert.equal(text, "For classification, use `m` on `p-a`.");
  assert.doesNotMatch(text, /ZDR/);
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
