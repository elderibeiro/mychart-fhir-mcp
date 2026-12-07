import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { AppError } from "./errors.js";
import {
  BRANDS_URL,
  DEFAULT_REDIRECT_URI,
  R4_ENDPOINTS_URL,
  configPath,
} from "./paths.js";
import type { AppConfig, AuthMode, EnvironmentName, TokenAuthMethod } from "./types.js";

export const DEFAULT_CONFIG: AppConfig = {
  redirectUri: DEFAULT_REDIRECT_URI,
  authMode: "confidential",
  tokenAuthMethod: "client_secret_basic",
  directoryUrl: BRANDS_URL,
  fallbackDirectoryUrl: R4_ENDPOINTS_URL,
  directoryMaxAgeHours: 168,
};

export async function loadConfig(home: string): Promise<AppConfig> {
  const file = configPath(home);
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (isNotFound(error)) return { ...DEFAULT_CONFIG };
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError(`Configuration file is not valid JSON: ${file}`, "CONFIG");
  }
  return normalizeConfig(parsed);
}

export function normalizeConfig(value: unknown): AppConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError("Configuration must be a JSON object.", "CONFIG");
  }
  const record = value as Record<string, unknown>;
  const authMode = optionalString(record.authMode) === "public" ? "public" : "confidential";
  const tokenMethod = optionalString(record.tokenAuthMethod);
  const tokenAuthMethod: TokenAuthMethod =
    tokenMethod === "client_secret_post" ? "client_secret_post" : "client_secret_basic";
  const redirectUri = optionalString(record.redirectUri) || DEFAULT_REDIRECT_URI;
  assertLoopbackOrHttps(redirectUri);
  const maxAge = record.directoryMaxAgeHours;
  return {
    sandboxClientId: blankToUndefined(optionalString(record.sandboxClientId)),
    productionClientId: blankToUndefined(optionalString(record.productionClientId)),
    clientId: blankToUndefined(optionalString(record.clientId)),
    redirectUri,
    authMode: authMode as AuthMode,
    tokenAuthMethod,
    directoryUrl: optionalString(record.directoryUrl) || BRANDS_URL,
    fallbackDirectoryUrl: optionalString(record.fallbackDirectoryUrl) || R4_ENDPOINTS_URL,
    directoryMaxAgeHours:
      typeof maxAge === "number" && Number.isFinite(maxAge) && maxAge > 0 ? maxAge : 168,
  };
}

export function clientIdFor(config: AppConfig, environment: EnvironmentName): string {
  const specific = environment === "sandbox" ? config.sandboxClientId : config.productionClientId;
  const id = specific || config.clientId;
  if (!id) {
    throw new AppError(
      environment === "sandbox"
        ? "Set sandboxClientId in the config to your app's non-production client ID from fhir.epic.com."
        : "Set productionClientId in the config to your app's production client ID from fhir.epic.com.",
      "CONFIG",
    );
  }
  return id;
}

export async function writeDefaultConfig(home: string): Promise<string> {
  const file = configPath(home);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    await readFile(file, "utf8");
    throw new AppError(`Configuration already exists at ${file}`, "CONFIG");
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (!isNotFound(error)) throw error;
  }
  const example = {
    ...DEFAULT_CONFIG,
    sandboxClientId: "",
    productionClientId: "",
  };
  await writeFile(file, `${JSON.stringify(example, null, 2)}\n`, { mode: 0o600 });
  return file;
}

export function assertLoopbackOrHttps(redirectUri: string): void {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    throw new AppError(`redirectUri is not a URL: ${redirectUri}`, "CONFIG");
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol === "http:" && loopback) return;
  if (url.protocol === "https:") return;
  throw new AppError(
    "redirectUri must be a loopback URL (http://127.0.0.1:<port>/callback) or an https URL.",
    "CONFIG",
  );
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

function blankToUndefined(value: string | undefined): string | undefined {
  return value ? value : undefined;
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
