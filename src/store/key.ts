import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { keyBackendPath, keyPath } from "../paths.js";

const SERVICE = "mychart-fhir-mcp";
const ACCOUNT = "master-key";

export type KeyBackend = "file" | "keychain";

export async function loadMasterKey(home: string): Promise<{ key: Buffer; backend: KeyBackend }> {
  const forced = process.env.MYCHART_FHIR_KEY_BACKEND;
  if (forced === "file") return { key: await fileKey(home), backend: "file" };
  if (forced === "keychain") return { key: await keychainKey(home), backend: "keychain" };

  const remembered = await readBackendMarker(home);
  if (remembered === "file") return { key: await fileKey(home), backend: "file" };
  if (remembered === "keychain") {
    try {
      return { key: await keychainKey(home), backend: "keychain" };
    } catch {
      return { key: await fileKey(home), backend: "file" };
    }
  }

  try {
    const key = await keychainKey(home);
    await writeBackendMarker(home, "keychain");
    return { key, backend: "keychain" };
  } catch {
    const key = await fileKey(home);
    await writeBackendMarker(home, "file");
    return { key, backend: "file" };
  }
}

async function fileKey(home: string): Promise<Buffer> {
  const file = keyPath(home);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    const existing = (await readFile(file, "utf8")).trim();
    const key = Buffer.from(existing, "base64");
    if (key.length !== 32) throw new Error("master key has the wrong length");
    await chmod(file, 0o600);
    return key;
  } catch (error) {
    if (!isNotFound(error) && !(error instanceof Error && error.message.includes("wrong length"))) {
      if (error && typeof error === "object" && "code" in error && error.code !== "ENOENT") {
        // A short or corrupt key is replaced below only when the file was unreadable as a key.
      }
    }
    if (error && typeof error === "object" && "code" in error && error.code !== "ENOENT") {
      if (!(error instanceof Error && error.message.includes("wrong length"))) throw error;
    }
    const key = randomBytes(32);
    await writeFile(file, `${key.toString("base64")}\n`, { mode: 0o600 });
    await chmod(file, 0o600);
    return key;
  }
}

async function keychainKey(home: string): Promise<Buffer> {
  const existing = await lookupKeychain();
  if (existing) {
    const key = Buffer.from(existing.trim(), "base64");
    if (key.length === 32) return key;
  }
  const key = randomBytes(32);
  await storeKeychain(key.toString("base64"));
  await writeBackendMarker(home, "keychain");
  return key;
}

async function lookupKeychain(): Promise<string | undefined> {
  if (process.platform === "darwin") {
    const result = await run("security", [
      "find-generic-password",
      "-a",
      ACCOUNT,
      "-s",
      SERVICE,
      "-w",
    ]);
    if (result.code === 0) return result.stdout.trim();
    if (/could not be found/i.test(result.stderr)) return undefined;
    throw new Error(result.stderr || "macOS keychain lookup failed");
  }
  const result = await run("secret-tool", ["lookup", "service", SERVICE, "account", ACCOUNT]);
  if (result.code === 0) return result.stdout.trim();
  if (/not found|No such/i.test(result.stderr) || result.code === 1) return undefined;
  throw new Error(result.stderr || "libsecret lookup failed");
}

async function storeKeychain(secret: string): Promise<void> {
  if (process.platform === "darwin") {
    const result = await run("security", [
      "add-generic-password",
      "-a",
      ACCOUNT,
      "-s",
      SERVICE,
      "-w",
      secret,
      "-U",
    ]);
    if (result.code !== 0) throw new Error(result.stderr || "macOS keychain store failed");
    return;
  }
  const result = await run(
    "secret-tool",
    ["store", "--label=mychart-fhir-mcp", "service", SERVICE, "account", ACCOUNT],
    secret,
  );
  if (result.code !== 0) throw new Error(result.stderr || "libsecret store failed");
}

function run(
  command: string,
  args: string[],
  stdin?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${command} timed out`));
    }, 4000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (stdin !== undefined) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

async function readBackendMarker(home: string): Promise<KeyBackend | undefined> {
  try {
    const value = (await readFile(keyBackendPath(home), "utf8")).trim();
    return value === "file" || value === "keychain" ? value : undefined;
  } catch {
    return undefined;
  }
}

async function writeBackendMarker(home: string, backend: KeyBackend): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(keyBackendPath(home), `${backend}\n`, { mode: 0o600 });
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
