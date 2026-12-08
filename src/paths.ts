import { homedir } from "node:os";
import path from "node:path";

export const DEFAULT_LOOPBACK_PORT = 8787;
export const DEFAULT_REDIRECT_URI = `http://127.0.0.1:${DEFAULT_LOOPBACK_PORT}/callback`;
/**
 * Canonical GitHub Pages callback for this repository, including the trailing slash.
 * Forks host the same `docs/callback/index.html` on their own Pages site and register that URL instead.
 */
export const PAGES_REDIRECT_URI = "https://elderibeiro.github.io/mychart-fhir-mcp/callback/";
export const BRANDS_URL = "https://open.epic.com/Endpoints/Brands";
export const R4_ENDPOINTS_URL = "https://open.epic.com/Endpoints/R4";
export const USER_AGENT = "mychart-fhir-mcp/0.1.0 (self-hosted; read-only patient SMART on FHIR)";

export const SANDBOX_FHIR_BASE = "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4";

export function dataHome(): string {
  const override = process.env.MYCHART_FHIR_HOME;
  if (override && override.trim()) return path.resolve(override);
  return path.join(homedir(), ".mychart-fhir");
}

export function configPath(home = dataHome()): string {
  return path.join(home, "config.json");
}

export function vaultPath(home = dataHome()): string {
  return path.join(home, "vault.enc");
}

export function keyPath(home = dataHome()): string {
  return path.join(home, "master.key");
}

export function keyBackendPath(home = dataHome()): string {
  return path.join(home, "key-backend.txt");
}

export function directoryIndexPath(home = dataHome()): string {
  return path.join(home, "directory", "index.json");
}
