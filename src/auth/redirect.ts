import { timingSafeEqual } from "node:crypto";
import { AppError } from "../errors.js";
import { DEFAULT_LOOPBACK_PORT } from "../paths.js";
import { randomState } from "./pkce.js";

export type ListenPlan = {
  /** True when Epic's redirect URI is https and this process still listens on loopback. */
  relay: boolean;
  port: number;
  listenUri: string;
};

export type AuthorizationCallback = {
  code?: string;
  state: string;
  error?: string;
  errorDescription?: string;
};

/**
 * When Epic redirects to an https URI, the static page reads a `.p<port>` suffix on `state`
 * and forwards the browser to `http://127.0.0.1:<port>/callback`. The suffix is absent for a
 * direct loopback redirect. The random portion is base64url and does not contain `.`.
 */
export function stateForRedirect(relay: boolean, port: number): string {
  const state = randomState();
  if (!relay) return state;
  assertRelayPort(port);
  return `${state}.p${port}`;
}

export function loopbackPortFromState(state: string, fallback = DEFAULT_LOOPBACK_PORT): number {
  const match = /\.p(\d{1,5})$/.exec(state);
  if (!match?.[1]) return fallback;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fallback;
  return port;
}

export function planLoopbackListen(redirectUri: string, loopbackPort?: number): ListenPlan {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    throw new AppError(`redirectUri is not a URL: ${redirectUri}`, "CONFIG");
  }
  const loopbackHost = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol === "http:" && loopbackHost) {
    const port = url.port ? Number(url.port) : 80;
    return { relay: false, port, listenUri: redirectUri };
  }
  if (url.protocol !== "https:") {
    throw new AppError(
      "redirectUri must be a loopback URL (http://127.0.0.1:<port>/callback) or an https URL.",
      "CONFIG",
    );
  }
  const port = loopbackPort ?? DEFAULT_LOOPBACK_PORT;
  assertRelayPort(port);
  return { relay: true, port, listenUri: `http://127.0.0.1:${port}/callback` };
}

export function parseAuthorizationCallback(callbackUrl: string): AuthorizationCallback {
  let url: URL;
  try {
    url = new URL(callbackUrl);
  } catch {
    throw new AppError("The callback URL is not a URL.", "AUTH");
  }
  const loopback = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  if (!loopback && url.protocol !== "https:") {
    throw new AppError(
      "The callback URL must be the loopback redirect (http://127.0.0.1:<port>/callback) or the https redirect registered with Epic.",
      "AUTH",
    );
  }
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const error = url.searchParams.get("error") ?? "";
  const errorDescription = url.searchParams.get("error_description") ?? "";
  return {
    code: code || undefined,
    state,
    error: error || undefined,
    errorDescription: errorDescription || undefined,
  };
}

export function authorizationStatesMatch(received: string, expected: string): boolean {
  const left = Buffer.from(received);
  const right = Buffer.from(expected);
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

function assertRelayPort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AppError("loopbackPort must be an integer from 1 to 65535.", "CONFIG");
  }
}
