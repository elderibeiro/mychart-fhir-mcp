import { createHash, randomBytes } from "node:crypto";

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: codeChallengeS256(verifier) };
}

export function codeChallengeS256(verifier: string): string {
  return base64url(createHash("sha256").update(verifier).digest());
}

export function base64url(bytes: Buffer): string {
  return bytes.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export function randomState(): string {
  return base64url(randomBytes(32));
}
