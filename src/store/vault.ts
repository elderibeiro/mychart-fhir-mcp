import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { vaultPath } from "../paths.js";
import type { Connection, PublicConnection, Vault } from "../types.js";

const MAGIC = Buffer.from("MCFH1");
const AAD = Buffer.from("mychart-fhir-mcp-vault-v1");

const locks = new Map<string, Promise<unknown>>();

export function emptyVault(): Vault {
  return { version: 1, connections: {} };
}

export async function readVault(home: string, key: Buffer): Promise<Vault> {
  const file = vaultPath(home);
  try {
    const bytes = await readFile(file);
    return decryptVault(bytes, key);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return emptyVault();
    }
    throw error;
  }
}

export async function writeVault(home: string, key: Buffer, vault: Vault): Promise<void> {
  const file = vaultPath(home);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const bytes = encryptVault(vault, key);
  await writeFile(file, bytes, { mode: 0o600 });
  await chmod(file, 0o600);
}

export async function updateVault(
  home: string,
  key: Buffer,
  mutate: (vault: Vault) => void | Promise<void>,
): Promise<Vault> {
  const previous = locks.get(home) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(async () => {
    const vault = await readVault(home, key);
    await mutate(vault);
    await writeVault(home, key, vault);
    return vault;
  });
  locks.set(home, run);
  return run;
}

export function encryptVault(vault: Vault, key: Buffer): Buffer {
  if (key.length !== 32) throw new Error("vault key must be 32 bytes");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(vault), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, Buffer.from([1]), iv, tag, ciphertext]);
}

export function decryptVault(bytes: Buffer, key: Buffer): Vault {
  if (key.length !== 32) throw new Error("vault key must be 32 bytes");
  if (bytes.length < MAGIC.length + 1 + 12 + 16 || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("vault file is not a mychart-fhir vault");
  }
  const version = bytes[MAGIC.length];
  if (version !== 1) throw new Error(`unsupported vault version ${version}`);
  let offset = MAGIC.length + 1;
  const iv = bytes.subarray(offset, offset + 12);
  offset += 12;
  const tag = bytes.subarray(offset, offset + 16);
  offset += 16;
  const ciphertext = bytes.subarray(offset);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);
  const json = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  const parsed = JSON.parse(json) as Vault;
  if (!parsed.connections) parsed.connections = {};
  return parsed;
}

export function publicConnection(connection: Connection): PublicConnection {
  return {
    id: connection.id,
    orgName: connection.orgName,
    fhirBaseUrl: connection.fhirBaseUrl,
    environment: connection.environment,
    patientId: connection.patientId,
    expiresAt: connection.expiresAt,
    scope: connection.scope,
    hasRefreshToken: Boolean(connection.refreshToken),
    authMode: connection.authMode,
    needsReauth: connection.needsReauth,
    obtainedAt: connection.obtainedAt,
    lastError: connection.lastError,
  };
}
