import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { buildAuthorizeUrl, exchangeAuthorizationCode, refreshAccessToken } from "../src/auth/oauth.js";
import { createPkce } from "../src/auth/pkce.js";
import { decryptVault, encryptVault, writeVault } from "../src/store/vault.js";
import { vaultPath } from "../src/paths.js";

test("authorize URL is a standalone PKCE request and does not carry a secret", () => {
  const { verifier } = createPkce();
  const url = new URL(
    buildAuthorizeUrl({
      authorizationEndpoint: "https://fhir.epic.com/interconnect-fhir-oauth/oauth2/authorize",
      clientId: "non-production-client",
      redirectUri: "http://127.0.0.1:8787/callback",
      scope: "launch/patient patient/Observation.read openid",
      state: "state-value",
      codeVerifier: verifier,
      fhirBaseUrl: "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4",
    }),
  );
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("aud"), "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4");
  assert.equal(url.searchParams.get("client_secret"), null);
  assert.equal(url.searchParams.get("code_verifier"), null);
  assert.ok(url.searchParams.get("code_challenge"));
});

test("public and confidential token requests match Epic's documented bodies", async () => {
  const seen: Array<{ url: string; authorization?: string; body: string }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    seen.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization") ?? undefined,
      body: String(init?.body),
    });
    return new Response(
      JSON.stringify({
        access_token: "access-token",
        refresh_token: "refresh-token",
        expires_in: 3600,
        patient: "patient-1",
        scope: "patient/Patient.read",
        token_type: "bearer",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  await exchangeAuthorizationCode({
    tokenEndpoint: "https://fhir.example.test/oauth2/token",
    code: "one-time-code",
    redirectUri: "http://127.0.0.1:8787/callback",
    clientId: "client-id",
    codeVerifier: "verifier",
    authMode: "public",
    tokenAuthMethod: "client_secret_basic",
    fetchImpl,
  });
  assert.equal(seen[0]?.authorization, undefined);
  assert.match(seen[0]?.body ?? "", /grant_type=authorization_code/);
  assert.match(seen[0]?.body ?? "", /client_id=client-id/);
  assert.match(seen[0]?.body ?? "", /code_verifier=verifier/);
  assert.doesNotMatch(seen[0]?.body ?? "", /client_secret/);

  await exchangeAuthorizationCode({
    tokenEndpoint: "https://fhir.example.test/oauth2/token",
    code: "one-time-code",
    redirectUri: "http://127.0.0.1:8787/callback",
    clientId: "client-id",
    codeVerifier: "verifier",
    authMode: "confidential",
    tokenAuthMethod: "client_secret_basic",
    clientSecret: "secret/1",
    fetchImpl,
  });
  assert.match(seen[1]?.authorization ?? "", /^Basic /);
  assert.doesNotMatch(seen[1]?.body ?? "", /client_secret/);
  assert.doesNotMatch(seen[1]?.body ?? "", /client_id=/);

  const refreshed = await refreshAccessToken({
    tokenEndpoint: "https://fhir.example.test/oauth2/token",
    refreshToken: "refresh-token",
    clientId: "client-id",
    tokenAuthMethod: "client_secret_basic",
    clientSecret: "secret/1",
    fetchImpl: async (input, init) => {
      const body = String(init?.body);
      assert.match(body, /grant_type=refresh_token/);
      assert.match(body, /refresh_token=refresh-token/);
      assert.equal(new Headers(init?.headers).get("authorization")?.startsWith("Basic "), true);
      assert.equal(String(input).startsWith("https://fhir.example.test/"), true);
      return new Response(
        JSON.stringify({ access_token: "new-access", refresh_token: "rolled-refresh", expires_in: 3600, token_type: "bearer" }),
        { status: 200 },
      );
    },
  });
  assert.equal(refreshed.refreshToken, "rolled-refresh");
});

test("vault ciphertext does not contain the token and is mode 600", async () => {
  const key = randomBytes(32);
  const home = await mkdtemp(path.join(tmpdir(), "mychart-vault-"));
  const token = "super-secret-access-token";
  await writeVault(home, key, {
    version: 1,
    connections: {
      "epic-sandbox": {
        id: "epic-sandbox",
        orgName: "Epic Sandbox",
        fhirBaseUrl: "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4",
        environment: "sandbox",
        accessToken: token,
        refreshToken: "refresh-secret",
        tokenEndpoint: "https://fhir.epic.com/interconnect-fhir-oauth/oauth2/token",
        clientId: "client",
        authMode: "confidential",
        tokenAuthMethod: "client_secret_basic",
        obtainedAt: "2026-12-07T00:00:00Z",
        needsReauth: false,
      },
    },
    sandboxClientSecret: "client-secret-value",
  });
  const file = vaultPath(home);
  const { readFile } = await import("node:fs/promises");
  const raw = await readFile(file);
  assert.equal(raw.includes(Buffer.from(token)), false);
  assert.equal(raw.includes(Buffer.from("client-secret-value")), false);
  const mode = (await stat(file)).mode & 0o777;
  assert.equal(mode, 0o600);
  const opened = decryptVault(raw, key);
  assert.equal(opened.connections["epic-sandbox"]?.accessToken, token);
  assert.throws(() => decryptVault(encryptVault(opened, key), randomBytes(32)));
});
