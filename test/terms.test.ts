import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const TERMS_URL = "https://elderibeiro.github.io/mychart-fhir-mcp/terms/";

test("terms page is static, strict, and named in the README", async () => {
  const terms = await readFile(new URL("../docs/terms/index.html", import.meta.url), "utf8");
  const landing = await readFile(new URL("../docs/index.html", import.meta.url), "utf8");
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const csp =
    "default-src 'none'; script-src 'none'; style-src 'none'; img-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

  assert.equal(TERMS_URL.endsWith("/"), true);
  assert.ok(readme.includes(TERMS_URL));
  assert.ok(landing.includes(TERMS_URL));
  assert.ok(landing.includes('href="terms/"'));
  assert.ok(landing.includes('href="callback/"'));
  assert.ok(landing.includes("https://github.com/elderibeiro/mychart-fhir-mcp"));

  for (const html of [terms, landing]) {
    assert.ok(html.includes(`content="${csp}"`));
    assert.ok(html.includes('<meta name="referrer" content="no-referrer">'));
    assert.equal(/<script/i.test(html), false);
    assert.equal(/<link\s/i.test(html), false);
    assert.equal(/https?:\/\/(?!elderibeiro\.github\.io|github\.com)/.test(html), false);
  }

  assert.match(terms, /Elder Ribeiro Lira/);
  assert.match(terms, /Apache License 2\.0/);
  assert.match(terms, /as-is, with no warranty/);
  assert.match(terms, /not medical advice and not a medical device/);
  assert.match(terms, /read-only access to your own records/);
  assert.match(terms, /does not receive, store, sell, or share/);
  assert.match(terms, /That app's own terms apply/);
  assert.match(terms, /revoke the app in MyChart/);
  assert.match(terms, /no ads/);
  assert.match(terms, /not used for research/);
  assert.match(terms, /GitHub issue/);
  assert.match(terms, /December 7, 2026/);
});
