import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { AppError, redactSecrets } from "../errors.js";
import { USER_AGENT, directoryIndexPath } from "../paths.js";
import type { AppConfig, DirectoryIndex } from "../types.js";
import { indexBundle } from "./parse.js";

const MAX_BYTES = 200 * 1024 * 1024;

export async function loadIndex(home: string): Promise<DirectoryIndex | undefined> {
  try {
    const raw = await readFile(directoryIndexPath(home), "utf8");
    const parsed = JSON.parse(raw) as DirectoryIndex;
    if (parsed.version !== 1 || !Array.isArray(parsed.records)) return undefined;
    return parsed;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined;
    throw new AppError("The local organization directory cache is unreadable. Refresh it.", "DIRECTORY");
  }
}

export function indexIsStale(index: DirectoryIndex, maxAgeHours: number, now = Date.now()): boolean {
  const fetched = Date.parse(index.fetchedAt);
  if (!Number.isFinite(fetched)) return true;
  return now - fetched > maxAgeHours * 60 * 60 * 1000;
}

export async function refreshIndex(
  home: string,
  config: AppConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<DirectoryIndex> {
  const primary = await downloadBundle(config.directoryUrl, fetchImpl).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (!primary.ok) {
    const fallback = await downloadBundle(config.fallbackDirectoryUrl, fetchImpl).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (!fallback.ok) {
      const primaryMessage = primary.error instanceof Error ? primary.error.message : String(primary.error);
      const fallbackMessage = fallback.error instanceof Error ? fallback.error.message : String(fallback.error);
      throw new AppError(
        `Could not download the Epic organization directory. ${primaryMessage} Fallback: ${fallbackMessage}`,
        "DIRECTORY",
      );
    }
    return saveIndex(home, indexBundle(fallback.value.bundle, config.fallbackDirectoryUrl));
  }
  return saveIndex(home, indexBundle(primary.value.bundle, config.directoryUrl));
}

export async function saveIndex(home: string, index: DirectoryIndex): Promise<DirectoryIndex> {
  const file = directoryIndexPath(home);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(index), { mode: 0o600 });
  await chmod(file, 0o600);
  return index;
}

async function downloadBundle(
  url: string,
  fetchImpl: typeof fetch,
): Promise<{ bundle: unknown }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Directory URL is not valid: ${url}`);
  }
  if (parsed.protocol !== "https:") throw new Error("Directory URL must use https.");
  const response = await fetchImpl(url, {
    headers: { accept: "application/json", "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) {
    throw new Error(`GET ${url} returned HTTP ${response.status}`);
  }
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > MAX_BYTES) throw new Error("Directory download is larger than 200 MB.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error("Directory download is larger than 200 MB.");
  try {
    return { bundle: JSON.parse(bytes.toString("utf8")) };
  } catch {
    throw new Error(`Directory download from ${url} was not valid JSON. ${redactSecrets("")}`);
  }
}
