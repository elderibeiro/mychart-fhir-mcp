import { AppError, redactSecrets } from "../errors.js";
import { USER_AGENT } from "../paths.js";
import type { AuthMode, SmartEndpoints, TokenAuthMethod } from "../types.js";
import { codeChallengeS256 } from "./pkce.js";

export type TokenSet = {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  scope?: string;
  patientId?: string;
};

type FetchLike = typeof fetch;

export function buildAuthorizeUrl(input: {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  codeVerifier: string;
  fhirBaseUrl: string;
  audience?: string;
}): string {
  const url = new URL(input.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", input.scope);
  url.searchParams.set("state", input.state);
  url.searchParams.set("aud", input.audience ?? input.fhirBaseUrl);
  url.searchParams.set("code_challenge", codeChallengeS256(input.codeVerifier));
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export function epicBasicAuthorization(clientId: string, clientSecret: string): string {
  const encoded = `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`;
  return `Basic ${Buffer.from(encoded, "utf8").toString("base64")}`;
}

export async function discoverSmart(
  fhirBaseUrl: string,
  clientId: string,
  fetchImpl: FetchLike = fetch,
): Promise<SmartEndpoints> {
  const root = fhirBaseUrl.replace(/\/+$/, "");
  const smartUrl = `${root}/.well-known/smart-configuration`;
  const response = await fetchImpl(smartUrl, {
    headers: {
      accept: "application/json",
      "user-agent": USER_AGENT,
      "epic-client-id": clientId,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new AppError(
      `SMART configuration request failed (${response.status}) at ${smartUrl}`,
      "AUTH",
    );
  }
  const body = (await response.json()) as Record<string, unknown>;
  const authorizationEndpoint = stringField(body.authorization_endpoint);
  const tokenEndpoint = stringField(body.token_endpoint);
  if (!authorizationEndpoint || !tokenEndpoint) {
    throw new AppError("SMART configuration did not include authorize and token endpoints.", "AUTH");
  }
  assertHttps(authorizationEndpoint, "authorization endpoint");
  assertHttps(tokenEndpoint, "token endpoint");
  const revocation = stringField(body.revocation_endpoint);
  return {
    authorizationEndpoint,
    tokenEndpoint,
    revocationEndpoint: revocation,
    codeChallengeMethods: stringList(body.code_challenge_methods_supported),
    capabilities: stringList(body.capabilities),
  };
}

export async function exchangeAuthorizationCode(input: {
  tokenEndpoint: string;
  code: string;
  redirectUri: string;
  clientId: string;
  codeVerifier: string;
  authMode: AuthMode;
  tokenAuthMethod: TokenAuthMethod;
  clientSecret?: string;
  fetchImpl?: FetchLike;
}): Promise<TokenSet> {
  const body = new URLSearchParams();
  body.set("grant_type", "authorization_code");
  body.set("code", input.code);
  body.set("redirect_uri", input.redirectUri);
  body.set("code_verifier", input.codeVerifier);
  return tokenRequest({
    tokenEndpoint: input.tokenEndpoint,
    body,
    clientId: input.clientId,
    authMode: input.authMode,
    tokenAuthMethod: input.tokenAuthMethod,
    clientSecret: input.clientSecret,
    fetchImpl: input.fetchImpl,
  });
}

export async function refreshAccessToken(input: {
  tokenEndpoint: string;
  refreshToken: string;
  clientId: string;
  tokenAuthMethod: TokenAuthMethod;
  clientSecret: string;
  fetchImpl?: FetchLike;
}): Promise<TokenSet> {
  const body = new URLSearchParams();
  body.set("grant_type", "refresh_token");
  body.set("refresh_token", input.refreshToken);
  return tokenRequest({
    tokenEndpoint: input.tokenEndpoint,
    body,
    clientId: input.clientId,
    authMode: "confidential",
    tokenAuthMethod: input.tokenAuthMethod,
    clientSecret: input.clientSecret,
    fetchImpl: input.fetchImpl,
  });
}

export async function revokeToken(input: {
  revocationEndpoint?: string;
  token: string;
  clientId: string;
  tokenAuthMethod: TokenAuthMethod;
  clientSecret?: string;
  fetchImpl?: FetchLike;
}): Promise<void> {
  if (!input.revocationEndpoint) return;
  assertHttps(input.revocationEndpoint, "revocation endpoint");
  const body = new URLSearchParams();
  body.set("token", input.token);
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/x-www-form-urlencoded",
    "user-agent": USER_AGENT,
  };
  if (input.clientSecret) {
    applyClientAuth(headers, body, {
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      tokenAuthMethod: input.tokenAuthMethod,
    });
  } else {
    body.set("client_id", input.clientId);
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  await fetchImpl(input.revocationEndpoint, {
    method: "POST",
    headers,
    body,
    signal: AbortSignal.timeout(20_000),
  });
}

async function tokenRequest(input: {
  tokenEndpoint: string;
  body: URLSearchParams;
  clientId: string;
  authMode: AuthMode;
  tokenAuthMethod: TokenAuthMethod;
  clientSecret?: string;
  fetchImpl?: FetchLike;
}): Promise<TokenSet> {
  assertHttps(input.tokenEndpoint, "token endpoint");
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/x-www-form-urlencoded",
    "user-agent": USER_AGENT,
  };
  if (input.authMode === "confidential") {
    if (!input.clientSecret) {
      throw new AppError(
        "Confidential mode needs a client secret in the local vault. Run: mychart-fhir config set-secret",
        "CONFIG",
      );
    }
    applyClientAuth(headers, input.body, {
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      tokenAuthMethod: input.tokenAuthMethod,
    });
  } else {
    input.body.set("client_id", input.clientId);
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(input.tokenEndpoint, {
    method: "POST",
    headers,
    body: input.body,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  if (text) {
    try {
      payload = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new AppError(`Token endpoint returned non-JSON (HTTP ${response.status}).`, "AUTH");
    }
  }
  if (!response.ok) {
    const message = stringField(payload.error_description) || stringField(payload.error) || `HTTP ${response.status}`;
    const code = stringField(payload.error) === "invalid_grant" ? "REAUTH_REQUIRED" : "AUTH";
    throw new AppError(`Token request failed: ${redactSecrets(message)}`, code);
  }
  const accessToken = stringField(payload.access_token);
  if (!accessToken) throw new AppError("Token response did not include an access token.", "AUTH");
  const expiresIn = typeof payload.expires_in === "number" ? payload.expires_in : undefined;
  return {
    accessToken,
    refreshToken: stringField(payload.refresh_token),
    expiresIn,
    scope: stringField(payload.scope),
    patientId: stringField(payload.patient),
  };
}

function applyClientAuth(
  headers: Record<string, string>,
  body: URLSearchParams,
  input: { clientId: string; clientSecret: string; tokenAuthMethod: TokenAuthMethod },
): void {
  if (input.tokenAuthMethod === "client_secret_post") {
    body.set("client_id", input.clientId);
    body.set("client_secret", input.clientSecret);
    return;
  }
  headers.authorization = epicBasicAuthorization(input.clientId, input.clientSecret);
}

function assertHttps(value: string, label: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError(`The ${label} is not a URL.`, "AUTH");
  }
  if (url.protocol !== "https:") {
    throw new AppError(`The ${label} must use https.`, "AUTH");
  }
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
