import assert from "node:assert/strict";
import { test } from "node:test";
import { codeChallengeS256 } from "../src/auth/pkce.js";
import { epicBasicAuthorization } from "../src/auth/oauth.js";
import { assertReadOnlyScope, buildScope, READ_SCOPES } from "../src/scopes.js";

test("PKCE S256 matches the RFC 7636 appendix vector", () => {
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  assert.equal(codeChallengeS256(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("Epic basic auth percent-encodes the secret before base64", () => {
  const header = epicBasicAuthorization("d45049c3-3441-40ef-ab4d-b9cd86a17225", "this-is-the-secret-2/7");
  assert.equal(header, "Basic ZDQ1MDQ5YzMtMzQ0MS00MGVmLWFiNGQtYjljZDg2YTE3MjI1OnRoaXMtaXMtdGhlLXNlY3JldC0yJTJGNw==");
});

test("scopes are patient read scopes plus offline_access only for confidential clients", () => {
  const confidential = buildScope("confidential");
  const pub = buildScope("public");
  assert.match(confidential, /offline_access/);
  assert.doesNotMatch(pub, /offline_access/);
  assert.doesNotMatch(confidential, /write|\.c\b|\.u\b|\.d\b|\*/);
  assert.ok(confidential.includes("patient/Observation.read"));
  assert.ok(READ_SCOPES.every((scope) => confidential.includes(scope)));
  assert.doesNotThrow(() => assertReadOnlyScope(confidential));
  assert.throws(() => assertReadOnlyScope("patient/Observation.write"));
  assert.throws(() => assertReadOnlyScope("patient/*.read"));
});
