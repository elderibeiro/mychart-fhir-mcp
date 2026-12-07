import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { AppError } from "./errors.js";
import { clientIdFor, loadConfig } from "./config.js";
import { indexIsStale, loadIndex, refreshIndex } from "./directory/cache.js";
import { findOrganization, searchOrganizations } from "./directory/search.js";
import {
  discoverSmart,
  exchangeAuthorizationCode,
  refreshAccessToken,
  revokeToken,
  buildAuthorizeUrl,
} from "./auth/oauth.js";
import { listenForAuthorizationCode, type LoopbackWait } from "./auth/loopback.js";
import { createPkce, randomState } from "./auth/pkce.js";
import { assertReadOnlyScope, buildScope } from "./scopes.js";
import { loadMasterKey } from "./store/key.js";
import { publicConnection, readVault, updateVault } from "./store/vault.js";
import { FhirReadClient } from "./fhir/client.js";
import { relevantDate, textFromBinary, withinRange } from "./fhir/normalize.js";
import { WHATS_NEW_SECTIONS, buildSearchParams } from "./fhir/queries.js";
import type {
  AppConfig,
  Connection,
  Normalized,
  OrganizationHit,
  PendingAuth,
  PublicConnection,
  SectionName,
  Vault,
} from "./types.js";

export type AppContext = {
  home: string;
  fetchImpl?: typeof fetch;
  openUrl?: (url: string) => Promise<void>;
  now?: () => Date;
};

type Session = {
  config: AppConfig;
  key: Buffer;
  fetchImpl: typeof fetch;
  now: () => Date;
};

let activeLoopback: LoopbackWait | undefined;
let activeCompletion: Promise<PublicConnection> | undefined;

export async function searchOrgs(ctx: AppContext, query: string, limit = 20): Promise<{
  organizations: OrganizationHit[];
  directoryFetchedAt?: string;
  directoryCount?: number;
}> {
  const session = await openSession(ctx);
  let index = await loadIndex(ctx.home);
  if (!index || indexIsStale(index, session.config.directoryMaxAgeHours, session.now().getTime())) {
    index = await refreshIndex(ctx.home, session.config, session.fetchImpl);
  }
  return {
    organizations: searchOrganizations(index, query, limit),
    directoryFetchedAt: index.fetchedAt,
    directoryCount: index.records.length,
  };
}

export async function refreshOrgs(ctx: AppContext): Promise<{ fetchedAt: string; count: number; sourceUrl: string }> {
  const session = await openSession(ctx);
  const index = await refreshIndex(ctx.home, session.config, session.fetchImpl);
  return { fetchedAt: index.fetchedAt, count: index.records.length, sourceUrl: index.sourceUrl };
}

export async function beginConnect(
  ctx: AppContext,
  organizationId: string,
  options: { wait?: boolean; openBrowser?: boolean; timeoutMs?: number } = {},
): Promise<{
  authorizationUrl: string;
  organization: OrganizationHit;
  status: "waiting" | "connected";
  connection?: PublicConnection;
}> {
  const session = await openSession(ctx);
  const organization = await requireOrganization(ctx, organizationId);
  const clientId = clientIdFor(session.config, organization.environment);
  const scope = buildScope(session.config.authMode);
  assertReadOnlyScope(scope);
  const secret = await secretFor(ctx, session, organization.environment);
  if (session.config.authMode === "confidential" && !secret) {
    throw new AppError(
      `Store the ${organization.environment} client secret with: mychart-fhir config set-secret ${organization.environment}`,
      "CONFIG",
    );
  }
  const smart = await discoverSmart(organization.fhirBaseUrl, clientId, session.fetchImpl);
  if (smart.codeChallengeMethods.length > 0 && !smart.codeChallengeMethods.includes("S256")) {
    throw new AppError("This Epic endpoint does not advertise PKCE S256.", "AUTH");
  }
  const { verifier, challenge: _challenge } = createPkce();
  const state = randomState();
  const pending: PendingAuth = {
    state,
    codeVerifier: verifier,
    organizationId: organization.id,
    orgName: organization.name,
    fhirBaseUrl: organization.fhirBaseUrl,
    environment: organization.environment,
    redirectUri: session.config.redirectUri,
    tokenEndpoint: smart.tokenEndpoint,
    revocationEndpoint: smart.revocationEndpoint,
    clientId,
    authMode: session.config.authMode,
    tokenAuthMethod: session.config.tokenAuthMethod,
    scope,
    createdAt: session.now().toISOString(),
  };
  await updateVault(ctx.home, session.key, (vault) => {
    vault.pending = pending;
    vault.lastAuthError = undefined;
  });
  const authorizationUrl = buildAuthorizeUrl({
    authorizationEndpoint: smart.authorizationEndpoint,
    clientId,
    redirectUri: session.config.redirectUri,
    scope,
    state,
    codeVerifier: verifier,
    fhirBaseUrl: organization.fhirBaseUrl,
  });

  activeLoopback?.close();
  const loopback = canListen(session.config.redirectUri)
    ? listenForAuthorizationCode({
        redirectUri: session.config.redirectUri,
        expectedState: state,
        timeoutMs: options.timeoutMs ?? 600_000,
      })
    : undefined;
  activeLoopback = loopback;
  const completion = finishFromCode(ctx, pending, loopback?.callback).finally(() => {
    if (activeLoopback === loopback) activeLoopback = undefined;
  });
  activeCompletion = completion;
  if (options.openBrowser !== false) {
    const open = ctx.openUrl ?? openBrowser;
    await open(authorizationUrl).catch(() => undefined);
  }
  if (options.wait) {
    const connection = await completion;
    return { authorizationUrl, organization, status: "connected", connection };
  }
  completion.catch(() => undefined);
  return { authorizationUrl, organization, status: "waiting" };
}

export async function completeConnect(ctx: AppContext, callbackUrl: string): Promise<PublicConnection> {
  const session = await openSession(ctx);
  const vault = await readVault(ctx.home, session.key);
  const pending = vault.pending;
  if (!pending) throw new AppError("There is no sign-in in progress. Start connect again.", "AUTH");
  const url = new URL(callbackUrl);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  const error = url.searchParams.get("error");
  if (error) {
    throw new AppError(url.searchParams.get("error_description") || error, "AUTH");
  }
  if (state !== pending.state || !code) {
    throw new AppError("The callback URL did not match the sign-in that was started.", "AUTH");
  }
  activeLoopback?.close();
  return exchangePending(ctx, pending, code);
}

export async function connectionStatus(ctx: AppContext): Promise<{
  connections: PublicConnection[];
  pending: boolean;
  lastAuthError?: { message: string; at: string };
}> {
  const session = await openSession(ctx);
  const vault = await readVault(ctx.home, session.key);
  return {
    connections: Object.values(vault.connections).map(publicConnection),
    pending: Boolean(vault.pending),
    lastAuthError: vault.lastAuthError,
  };
}

export async function disconnectOrg(ctx: AppContext, organizationId?: string): Promise<{ disconnected: string[] }> {
  const session = await openSession(ctx);
  const vault = await readVault(ctx.home, session.key);
  const targets = organizationId
    ? [vault.connections[organizationId]].filter((item): item is Connection => Boolean(item))
    : Object.values(vault.connections);
  if (organizationId && targets.length === 0) {
    throw new AppError(`No local connection is stored for ${organizationId}.`, "NOT_FOUND");
  }
  for (const connection of targets) {
    const secret = await secretFor(ctx, session, connection.environment);
    const token = connection.refreshToken || connection.accessToken;
    if (token) {
      await revokeToken({
        revocationEndpoint: connection.revocationEndpoint,
        token,
        clientId: connection.clientId,
        tokenAuthMethod: connection.tokenAuthMethod,
        clientSecret: secret,
        fetchImpl: session.fetchImpl,
      }).catch(() => undefined);
    }
  }
  await updateVault(ctx.home, session.key, (current) => {
    for (const connection of targets) delete current.connections[connection.id];
    if (!organizationId) current.pending = undefined;
  });
  return { disconnected: targets.map((item) => item.id) };
}

export async function readSection(
  ctx: AppContext,
  input: { section: SectionName; connectionId?: string; since?: string; until?: string; limit?: number },
): Promise<{ connection: PublicConnection; items: Normalized[]; truncated: boolean }> {
  assertDate(input.since, "since");
  assertDate(input.until, "until");
  const limit = clampLimit(input.limit);
  const { connection, client } = await reader(ctx, input.connectionId);
  const built = buildSearchParams({
    section: input.section,
    patientId: requirePatient(connection),
    since: input.since,
    until: input.until,
    count: Math.min(limit, 50),
  });
  const result = await client.searchWithDateFallback({
    resourceType: built.resourceType,
    params: built.params,
    limit,
  });
  const items = filterByDate(result.items, input.since, input.until, result.usedClientDateFilter);
  return { connection: publicConnection(connection), items, truncated: result.truncated };
}

export async function readPatient(ctx: AppContext, connectionId?: string): Promise<{
  connection: PublicConnection;
  patient: Normalized;
}> {
  const { connection, client } = await reader(ctx, connectionId);
  const patientId = requirePatient(connection);
  const resource = await client.read("Patient", patientId);
  const { normalizeResource } = await import("./fhir/normalize.js");
  const patient = normalizeResource(resource);
  if (!patient || patient.resourceType !== "Patient") {
    throw new AppError("Patient read did not return a Patient resource.", "FHIR");
  }
  return { connection: publicConnection(connection), patient };
}

export async function readDocument(
  ctx: AppContext,
  documentId: string,
  connectionId?: string,
): Promise<{
  connection: PublicConnection;
  document: Normalized;
  text?: string;
  truncated: boolean;
  contentType?: string;
  note?: string;
}> {
  const { connection, client } = await reader(ctx, connectionId);
  const resource = await client.read("DocumentReference", documentId);
  const { normalizeResource } = await import("./fhir/normalize.js");
  const document = normalizeResource(resource);
  if (!document || document.resourceType !== "DocumentReference") {
    throw new AppError("Document read did not return a DocumentReference.", "FHIR");
  }
  const binaryId = document.contents.find((item) => item.binaryId)?.binaryId;
  if (!binaryId) {
    return {
      connection: publicConnection(connection),
      document,
      truncated: false,
      note: "This document has no Binary reference to read.",
    };
  }
  const binary = await client.read("Binary", binaryId);
  if (!binary || typeof binary !== "object") {
    throw new AppError("Binary read did not return a resource.", "FHIR");
  }
  const record = binary as Record<string, unknown>;
  const contentType = typeof record.contentType === "string" ? record.contentType : undefined;
  const data = typeof record.data === "string" ? record.data : undefined;
  const extracted = textFromBinary(contentType, data);
  return {
    connection: publicConnection(connection),
    document,
    text: extracted.text,
    truncated: extracted.truncated,
    contentType,
    note: extracted.omitted,
  };
}

export async function whatsNew(
  ctx: AppContext,
  input: { since: string; until?: string; connectionId?: string; limitPerSection?: number },
): Promise<{
  since: string;
  until?: string;
  generatedAt: string;
  connection: PublicConnection;
  sections: Partial<Record<SectionName, Normalized[]>>;
  errors: Array<{ section: SectionName; message: string }>;
  truncated: boolean;
}> {
  assertDate(input.since, "since");
  assertDate(input.until, "until");
  const session = await openSession(ctx);
  const sections: Partial<Record<SectionName, Normalized[]>> = {};
  const errors: Array<{ section: SectionName; message: string }> = [];
  let truncated = false;
  let connection: PublicConnection | undefined;
  for (const section of WHATS_NEW_SECTIONS) {
    try {
      const result = await readSection(ctx, {
        section,
        connectionId: input.connectionId,
        since: input.since,
        until: input.until,
        limit: input.limitPerSection ?? 50,
      });
      connection = result.connection;
      sections[section] = result.items;
      if (result.truncated) truncated = true;
    } catch (error) {
      errors.push({ section, message: error instanceof Error ? error.message : String(error) });
    }
  }
  if (!connection) {
    const vault = await readVault(ctx.home, session.key);
    connection = publicConnection(selectConnection(vault, input.connectionId));
  }
  return {
    since: input.since,
    until: input.until,
    generatedAt: session.now().toISOString(),
    connection,
    sections,
    errors,
    truncated,
  };
}

export async function writeExport(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(path.resolve(file)), { recursive: true, mode: 0o700 });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
}

export async function setClientSecret(ctx: AppContext, environment: "sandbox" | "production", secret: string): Promise<void> {
  const trimmed = secret.trim();
  if (!trimmed) throw new AppError("The client secret was empty.", "CONFIG");
  const session = await openSession(ctx);
  await updateVault(ctx.home, session.key, (vault) => {
    if (environment === "sandbox") vault.sandboxClientSecret = trimmed;
    else vault.productionClientSecret = trimmed;
  });
}

async function finishFromCode(
  ctx: AppContext,
  pending: PendingAuth,
  codePromise: Promise<{ code: string }> | undefined,
): Promise<PublicConnection> {
  if (!codePromise) {
    throw new AppError(
      "This redirect URI is not a loopback URL, so paste the callback URL into complete_connect.",
      "CONFIG",
    );
  }
  try {
    const { code } = await codePromise;
    return await exchangePending(ctx, pending, code);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const session = await openSession(ctx);
    await updateVault(ctx.home, session.key, (vault) => {
      if (vault.pending?.state === pending.state) vault.pending = undefined;
      vault.lastAuthError = { message, at: new Date().toISOString() };
    });
    throw error;
  }
}

async function exchangePending(ctx: AppContext, pending: PendingAuth, code: string): Promise<PublicConnection> {
  const session = await openSession(ctx);
  if (Date.now() - Date.parse(pending.createdAt) > 15 * 60 * 1000) {
    throw new AppError("The sign-in attempt expired. Start connect again.", "AUTH");
  }
  const secret = await secretFor(ctx, session, pending.environment);
  const token = await exchangeAuthorizationCode({
    tokenEndpoint: pending.tokenEndpoint,
    code,
    redirectUri: pending.redirectUri,
    clientId: pending.clientId,
    codeVerifier: pending.codeVerifier,
    authMode: pending.authMode,
    tokenAuthMethod: pending.tokenAuthMethod,
    clientSecret: secret,
    fetchImpl: session.fetchImpl,
  });
  const connection = connectionFromToken(pending, token, session.now());
  await updateVault(ctx.home, session.key, (vault) => {
    vault.connections[connection.id] = connection;
    if (vault.pending?.state === pending.state) vault.pending = undefined;
    vault.lastAuthError = undefined;
  });
  return publicConnection(connection);
}

function connectionFromToken(
  pending: PendingAuth,
  token: { accessToken: string; refreshToken?: string; expiresIn?: number; scope?: string; patientId?: string },
  now: Date,
): Connection {
  const expiresIn = token.expiresIn ?? 300;
  return {
    id: pending.organizationId,
    orgName: pending.orgName,
    fhirBaseUrl: pending.fhirBaseUrl,
    environment: pending.environment,
    patientId: token.patientId,
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    expiresAt: new Date(now.getTime() + expiresIn * 1000).toISOString(),
    scope: token.scope,
    tokenEndpoint: pending.tokenEndpoint,
    revocationEndpoint: pending.revocationEndpoint,
    clientId: pending.clientId,
    authMode: pending.authMode,
    tokenAuthMethod: pending.tokenAuthMethod,
    obtainedAt: now.toISOString(),
    needsReauth: false,
  };
}

async function reader(ctx: AppContext, connectionId?: string): Promise<{ connection: Connection; client: FhirReadClient }> {
  const session = await openSession(ctx);
  let vault = await readVault(ctx.home, session.key);
  let connection = selectConnection(vault, connectionId);
  connection = await ensureAccessToken(ctx, session, connection);
  vault = await readVault(ctx.home, session.key);
  connection = vault.connections[connection.id] ?? connection;
  if (!connection.accessToken || !connection.patientId) {
    throw new AppError(`Connect to ${connection.orgName} again before reading.`, "REAUTH_REQUIRED");
  }
  return {
    connection,
    client: new FhirReadClient(connection.fhirBaseUrl, connection.accessToken, connection.clientId, session.fetchImpl),
  };
}

async function ensureAccessToken(ctx: AppContext, session: Session, connection: Connection): Promise<Connection> {
  const expires = connection.expiresAt ? Date.parse(connection.expiresAt) : 0;
  if (connection.accessToken && expires - session.now().getTime() > 60_000) return connection;
  if (!connection.refreshToken) {
    await markReauth(ctx, session, connection.id, "The access token expired. Sign in again to continue.");
    throw new AppError(`The access token for ${connection.orgName} expired. Sign in again.`, "REAUTH_REQUIRED");
  }
  const secret = await secretFor(ctx, session, connection.environment);
  if (!secret) {
    throw new AppError("The client secret is missing, so the refresh token cannot be used.", "CONFIG");
  }
  try {
    const token = await refreshAccessToken({
      tokenEndpoint: connection.tokenEndpoint,
      refreshToken: connection.refreshToken,
      clientId: connection.clientId,
      tokenAuthMethod: connection.tokenAuthMethod,
      clientSecret: secret,
      fetchImpl: session.fetchImpl,
    });
    let updated = connection;
    await updateVault(ctx.home, session.key, (vault) => {
      const current = vault.connections[connection.id];
      if (!current) return;
      current.accessToken = token.accessToken;
      current.refreshToken = token.refreshToken || current.refreshToken;
      current.expiresAt = new Date(session.now().getTime() + (token.expiresIn ?? 300) * 1000).toISOString();
      current.scope = token.scope || current.scope;
      current.needsReauth = false;
      current.lastError = undefined;
      updated = current;
    });
    return updated;
  } catch (error) {
    if (error instanceof AppError && error.code === "REAUTH_REQUIRED") {
      await markReauth(ctx, session, connection.id, error.message);
    }
    throw error;
  }
}

async function markReauth(ctx: AppContext, session: Session, id: string, message: string): Promise<void> {
  await updateVault(ctx.home, session.key, (vault) => {
    const current = vault.connections[id];
    if (!current) return;
    current.needsReauth = true;
    current.accessToken = undefined;
    current.lastError = message;
  });
}

function selectConnection(vault: Vault, connectionId?: string): Connection {
  const connections = Object.values(vault.connections);
  if (connectionId) {
    const found = vault.connections[connectionId];
    if (!found) throw new AppError(`No local connection is stored for ${connectionId}.`, "NOT_FOUND");
    return found;
  }
  if (connections.length === 1) return connections[0]!;
  if (connections.length === 0) {
    throw new AppError("No health system is connected yet. Search organizations, then start connect.", "NOT_CONNECTED");
  }
  throw new AppError(
    `More than one health system is connected. Pass connectionId. Connected: ${connections.map((item) => item.id).join(", ")}`,
    "CONFIG",
  );
}

async function requireOrganization(ctx: AppContext, organizationId: string): Promise<OrganizationHit> {
  const index = await loadIndex(ctx.home);
  const found = findOrganization(index, organizationId);
  if (found) return found;
  if (!index) {
    throw new AppError("The organization directory is not downloaded yet. Search or refresh organizations first.", "NOT_FOUND");
  }
  throw new AppError(`No organization with id ${organizationId} is in the local directory.`, "NOT_FOUND");
}

async function secretFor(
  ctx: AppContext,
  session: Session,
  environment: "sandbox" | "production",
): Promise<string | undefined> {
  const vault = await readVault(ctx.home, session.key);
  return environment === "sandbox" ? vault.sandboxClientSecret : vault.productionClientSecret;
}

function requirePatient(connection: Connection): string {
  if (!connection.patientId) {
    throw new AppError("The token response did not include a patient id. Sign in again.", "REAUTH_REQUIRED");
  }
  return connection.patientId;
}

function filterByDate(items: Normalized[], since?: string, until?: string, clientFilter = false): Normalized[] {
  if (!since && !until) return items;
  return items.filter((item) => {
    const verdict = withinRange(relevantDate(item), since, until);
    if (verdict === true) return true;
    if (verdict === false) return false;
    return !clientFilter;
  });
}

function assertDate(value: string | undefined, label: string): void {
  if (value === undefined) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AppError(`${label} must be a calendar date, YYYY-MM-DD.`, "CONFIG");
  }
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new AppError("limit must be an integer from 1 to 200.", "CONFIG");
  }
  return limit;
}

function canListen(redirectUri: string): boolean {
  try {
    const url = new URL(redirectUri);
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  } catch {
    return false;
  }
}

async function openSession(ctx: AppContext): Promise<Session> {
  const config = await loadConfig(ctx.home);
  const { key } = await loadMasterKey(ctx.home);
  return {
    config,
    key,
    fetchImpl: ctx.fetchImpl ?? fetch,
    now: ctx.now ?? (() => new Date()),
  };
}

export async function openBrowser(url: string): Promise<void> {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", reject);
    child.on("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export function pendingCompletion(): Promise<PublicConnection> | undefined {
  return activeCompletion;
}
