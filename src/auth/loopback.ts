import { createServer, type Server } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { AppError } from "../errors.js";

export type LoopbackWait = {
  callback: Promise<{ code: string }>;
  close: () => void;
  address: Promise<number>;
};

export function listenForAuthorizationCode(input: {
  redirectUri: string;
  expectedState: string;
  timeoutMs: number;
}): LoopbackWait {
  const redirect = new URL(input.redirectUri);
  if (redirect.protocol !== "http:") {
    throw new AppError(
      "The built-in listener only accepts an http loopback redirect. Paste the callback URL instead, or set redirectUri to http://127.0.0.1:8787/callback.",
      "CONFIG",
    );
  }
  if (redirect.hostname !== "127.0.0.1" && redirect.hostname !== "localhost") {
    throw new AppError("The built-in listener only binds a loopback address.", "CONFIG");
  }
  const port = redirect.port ? Number(redirect.port) : 80;
  const callbackPath = redirect.pathname || "/";

  let settled = false;
  let server: Server | undefined;
  let timer: NodeJS.Timeout | undefined;

  const callback = new Promise<{ code: string }>((resolve, reject) => {
    const finish = (error?: Error, code?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      server?.close();
      if (error) reject(error);
      else if (code) resolve({ code });
    };

    timer = setTimeout(() => {
      finish(new AppError("Timed out waiting for the MyChart sign-in redirect.", "AUTH"));
    }, input.timeoutMs);

    server = createServer((request, response) => {
      const url = new URL(request.url || "/", redirect.origin);
      if (url.pathname !== callbackPath) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("Not found");
        return;
      }
      const error = url.searchParams.get("error");
      const returnedState = url.searchParams.get("state") ?? "";
      const code = url.searchParams.get("code") ?? "";
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      if (error) {
        response.end(page("MyChart did not authorize this app. You can close this window."));
        const description = url.searchParams.get("error_description") || error;
        finish(new AppError(`Authorization was not granted: ${description}`, "AUTH"));
        return;
      }
      if (!safeEqual(returnedState, input.expectedState) || !code) {
        response.end(page("This sign-in redirect did not match the request that was started. You can close this window."));
        finish(new AppError("The sign-in redirect had a missing or mismatched state.", "AUTH"));
        return;
      }
      response.end(page("Signed in. You can close this window and return to the assistant."));
      finish(undefined, code);
    });

    server.on("error", (error) => {
      finish(new AppError(`Could not listen on ${redirect.host}: ${error.message}`, "AUTH"));
    });
    server.listen(port, "127.0.0.1");
  });

  const address = new Promise<number>((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      const listening = server?.address();
      if (listening && typeof listening === "object") {
        resolve(listening.port);
        return;
      }
      if (settled || Date.now() - started > 2000) {
        reject(new AppError("The loopback listener did not start.", "AUTH"));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });

  return {
    callback,
    address,
    close: () => {
      if (!settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        server?.close();
      }
    },
  };
}

function page(message: string): string {
  const safe = message.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char] ?? char);
  return `<!doctype html><html><head><meta charset="utf-8"><title>MyChart sign-in</title></head><body><p>${safe}</p></body></html>`;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}
