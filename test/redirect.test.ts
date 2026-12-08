import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import { normalizeConfig, redirectUriFor } from "../src/config.js";
import {
  authorizationStatesMatch,
  loopbackPortFromState,
  parseAuthorizationCallback,
  planLoopbackListen,
  stateForRedirect,
} from "../src/auth/redirect.js";
import { beginConnect, completeConnect, pendingCompletion, readPatient } from "../src/service.js";
import { run } from "../src/cli.js";
import { indexBundle } from "../src/directory/parse.js";
import { saveIndex } from "../src/directory/cache.js";
import { loadMasterKey } from "../src/store/key.js";
import { writeVault } from "../src/store/vault.js";
import { PAGES_REDIRECT_URI, SANDBOX_FHIR_BASE } from "../src/paths.js";

const REDIRECT_ENV = [
  "MYCHART_FHIR_REDIRECT_URI",
  "MYCHART_FHIR_SANDBOX_REDIRECT_URI",
  "MYCHART_FHIR_PRODUCTION_REDIRECT_URI",
  "MYCHART_FHIR_LOOPBACK_PORT",
] as const;

test("redirect URI config defaults to loopback and can target the Pages URL per environment", () => {
  const saved = snapshotRedirectEnv();
  try {
    for (const name of REDIRECT_ENV) delete process.env[name];

    const defaults = normalizeConfig({});
    assert.equal(defaults.redirectUri, "http://127.0.0.1:8787/callback");
    assert.equal(redirectUriFor(defaults, "sandbox"), "http://127.0.0.1:8787/callback");
    assert.equal(redirectUriFor(defaults, "production"), "http://127.0.0.1:8787/callback");

    const split = normalizeConfig({
      redirectUri: "http://127.0.0.1:8787/callback",
      productionRedirectUri: PAGES_REDIRECT_URI,
      sandboxRedirectUri: "",
      loopbackPort: 8791,
    });
    assert.equal(redirectUriFor(split, "sandbox"), "http://127.0.0.1:8787/callback");
    assert.equal(redirectUriFor(split, "production"), PAGES_REDIRECT_URI);
    assert.equal(split.loopbackPort, 8791);
    assert.equal(split.productionRedirectUri, PAGES_REDIRECT_URI);
    assert.equal(split.sandboxRedirectUri, undefined);

    process.env.MYCHART_FHIR_REDIRECT_URI = "https://example.test/callback/";
    process.env.MYCHART_FHIR_PRODUCTION_REDIRECT_URI = PAGES_REDIRECT_URI;
    process.env.MYCHART_FHIR_LOOPBACK_PORT = "8792";
    const fromEnv = normalizeConfig({
      redirectUri: "http://127.0.0.1:8787/callback",
      productionRedirectUri: "https://ignored.example/callback/",
    });
    assert.equal(redirectUriFor(fromEnv, "sandbox"), "https://example.test/callback/");
    assert.equal(redirectUriFor(fromEnv, "production"), PAGES_REDIRECT_URI);
    assert.equal(fromEnv.loopbackPort, 8792);

    const relay = planLoopbackListen(PAGES_REDIRECT_URI, fromEnv.loopbackPort);
    assert.equal(relay.relay, true);
    assert.equal(relay.port, 8792);
    assert.equal(relay.listenUri, "http://127.0.0.1:8792/callback");
    const direct = planLoopbackListen("http://127.0.0.1:9999/callback", 8792);
    assert.equal(direct.relay, false);
    assert.equal(direct.listenUri, "http://127.0.0.1:9999/callback");
    assert.equal(direct.port, 9999);

    const relayState = stateForRedirect(true, 8792);
    assert.match(relayState, /^[A-Za-z0-9_-]+\.p8792$/);
    assert.equal(loopbackPortFromState(relayState), 8792);
    assert.equal(loopbackPortFromState("no-suffix"), 8787);
    assert.equal(loopbackPortFromState("x.p0"), 8787);
    assert.equal(loopbackPortFromState("x.p65536"), 8787);
    assert.equal(loopbackPortFromState("x.p99999"), 8787);
    assert.equal(stateForRedirect(false, 8787).includes("."), false);

    for (const name of REDIRECT_ENV) delete process.env[name];
    assert.throws(() => normalizeConfig({ redirectUri: "http://evil.example/callback" }), /loopback/);
    assert.throws(() => normalizeConfig({ productionRedirectUri: "http://example.com/cb" }), /https/);
    assert.throws(() => normalizeConfig({ loopbackPort: 0 }), /loopbackPort/);
    assert.throws(() => normalizeConfig({ loopbackPort: 70000 }), /loopbackPort/);

    const pages = parseAuthorizationCallback(`${PAGES_REDIRECT_URI}?code=abc&state=state.p8787`);
    assert.equal(pages.code, "abc");
    assert.equal(pages.state, "state.p8787");
    const withoutSlash = parseAuthorizationCallback(
      "https://elderibeiro.github.io/mychart-fhir-mcp/callback?code=abc&state=s",
    );
    assert.equal(withoutSlash.code, "abc");
    assert.equal(parseAuthorizationCallback("http://127.0.0.1:8787/callback?code=abc&state=s").code, "abc");
    assert.equal(parseAuthorizationCallback("http://localhost:8787/callback?code=abc&state=s").code, "abc");
    const epicError = parseAuthorizationCallback(
      `${PAGES_REDIRECT_URI}?error=access_denied&error_description=User%20cancelled`,
    );
    assert.equal(epicError.error, "access_denied");
    assert.equal(epicError.errorDescription, "User cancelled");
    assert.throws(() => parseAuthorizationCallback("http://evil.example/callback?code=abc&state=s"), /loopback/);
    assert.throws(() => parseAuthorizationCallback("not a url"), /not a URL/);
    assert.equal(authorizationStatesMatch("state.p8787", "state.p8787"), true);
    assert.equal(authorizationStatesMatch("state.p8787", "state.p8788"), false);
    assert.equal(authorizationStatesMatch("", "state"), false);
  } finally {
    restoreRedirectEnv(saved);
  }
});

test("static Pages callback forwards only to 127.0.0.1 and keeps no secrets", async () => {
  const html = await readFile(new URL("../docs/callback/index.html", import.meta.url), "utf8");
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  assert.equal(PAGES_REDIRECT_URI, "https://elderibeiro.github.io/mychart-fhir-mcp/callback/");
  assert.equal(PAGES_REDIRECT_URI.endsWith("/"), true);
  assert.ok(readme.includes(PAGES_REDIRECT_URI));
  assert.ok(html.includes('<meta name="referrer" content="no-referrer">'));
  assert.equal(/<script\s+src=/i.test(html), false);
  assert.equal(/<link\s/i.test(html), false);
  assert.equal(html.includes("innerHTML"), false);
  for (const banned of ["fetch(", "XMLHttpRequest", "WebSocket", "localStorage", "sessionStorage", "indexedDB", "sendBeacon", "document.cookie"]) {
    assert.equal(html.includes(banned), false, banned);
  }
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1];
  assert.ok(script);
  assert.ok(style);
  const scriptHash = createHash("sha256").update(script, "utf8").digest("base64");
  const styleHash = createHash("sha256").update(style, "utf8").digest("base64");
  assert.ok(html.includes(`script-src 'sha256-${scriptHash}'`));
  assert.ok(html.includes(`style-src 'sha256-${styleHash}'`));
  assert.ok(html.includes("connect-src 'none'"));
  assert.ok(html.includes("default-src 'none'"));
  const urls: string[] = script.match(/https?:\/\/[^\s"'`]+/g) ?? [];
  assert.ok(urls.length > 0);
  assert.ok(urls.every((url) => url.startsWith("http://127.0.0.1")));
  assert.ok(urls.includes("http://127.0.0.1:"));
  await readFile(new URL("../docs/.nojekyll", import.meta.url));

  const success = runPage(html, "?code=a%20b%26c&state=abc_DEF-123.p8791");
  assert.deepEqual(success.events, ["strip", "nav"]);
  assert.equal(success.stripped[0]?.includes("code"), false);
  assert.equal(success.timeouts[0]?.ms, 1500);
  const target = new URL(success.navigations[0] ?? "");
  assert.equal(target.protocol, "http:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.port, "8791");
  assert.equal(target.pathname, "/callback");
  assert.equal(target.searchParams.get("code"), "a b&c");
  assert.equal(target.searchParams.get("state"), "abc_DEF-123.p8791");
  assert.equal(loopbackPortFromState("abc_DEF-123.p8791"), 8791);
  success.timeouts[0]?.fn();
  assert.equal(success.elements["fallback"]?.hidden, false);
  assert.equal(success.elements["callback-url"]?.value, success.originalUrl);
  assert.match(success.elements["callback-url"]?.value ?? "", /code=/);
  success.elements["copy"]?.listeners.click?.();
  await Promise.resolve();
  assert.deepEqual(success.copied, [success.originalUrl]);
  assert.equal(success.elements["copy-status"]?.textContent, "Copied.");

  const defaultPort = runPage(html, "?code=abc&state=plain-state");
  assert.equal(new URL(defaultPort.navigations[0] ?? "").port, "8787");

  const invalidPort = runPage(html, "?code=abc&state=value.p99999");
  assert.equal(new URL(invalidPort.navigations[0] ?? "").hostname, "127.0.0.1");
  assert.equal(new URL(invalidPort.navigations[0] ?? "").port, "8787");

  const hostile = runPage(html, "?code=https%3A%2F%2Fevil.example%2Fsteal&state=https%3A%2F%2Fevil.example.p8787");
  const hostileTarget = new URL(hostile.navigations[0] ?? "");
  assert.equal(hostileTarget.hostname, "127.0.0.1");
  assert.equal(hostileTarget.protocol, "http:");
  assert.equal(hostileTarget.searchParams.get("code"), "https://evil.example/steal");

  const denied = runPage(html, "?error=access_denied&error_description=User%20cancelled&code=should-not-forward&state=s");
  assert.deepEqual(denied.navigations, []);
  assert.deepEqual(denied.timeouts, []);
  assert.equal(denied.elements["error"]?.hidden, false);
  assert.equal(denied.elements["error"]?.textContent, "access_denied: User cancelled");
  assert.equal(denied.stripped[0]?.includes("error"), false);

  const missing = runPage(html, "?state=only-state");
  assert.deepEqual(missing.navigations, []);
  assert.match(missing.elements["fallback-lead"]?.textContent ?? "", /did not include a code/);
});

test("https redirect is exchanged as the Pages URI while the loopback listener receives the code", async () => {
  const saved = snapshotRedirectEnv();
  for (const name of REDIRECT_ENV) delete process.env[name];
  process.env.MYCHART_FHIR_KEY_BACKEND = "file";
  try {
    const sandboxPort = await freePort();
    const sandbox = await fixtureHome({ redirectUri: `http://127.0.0.1:${sandboxPort}/callback` });
    const seen = { bodies: [] as string[] };
    const ctx = { home: sandbox.home, fetchImpl: smartFetch(seen), openUrl: async () => undefined };
    const started = await beginConnect(ctx, "epic-sandbox", { wait: false, openBrowser: false, timeoutMs: 5_000 });
    const sandboxAuth = new URL(started.authorizationUrl);
    assert.equal(sandboxAuth.searchParams.get("redirect_uri"), `http://127.0.0.1:${sandboxPort}/callback`);
    const sandboxState = sandboxAuth.searchParams.get("state") ?? "";
    assert.equal(sandboxState.includes("."), false);
    assert.equal(sandboxAuth.searchParams.get("code_verifier"), null);
    const sandboxHit = await fetch(
      `http://127.0.0.1:${sandboxPort}/callback?code=sandbox-code&state=${encodeURIComponent(sandboxState)}`,
    );
    assert.equal(sandboxHit.status, 200);
    const sandboxConnection = await pendingCompletion();
    assert.equal(sandboxConnection?.patientId, "patient-1");
    assert.equal(new URLSearchParams(seen.bodies.at(-1) ?? "").get("redirect_uri"), `http://127.0.0.1:${sandboxPort}/callback`);
    assert.equal(new URLSearchParams(seen.bodies.at(-1) ?? "").get("code"), "sandbox-code");

    const relayPort = await freePort();
    const production = await fixtureHome({
      redirectUri: "http://127.0.0.1:8787/callback",
      productionRedirectUri: PAGES_REDIRECT_URI,
      loopbackPort: relayPort,
    });
    const prodSeen = { bodies: [] as string[] };
    const prodCtx = { home: production.home, fetchImpl: smartFetch(prodSeen), openUrl: async () => undefined };
    const prod = await beginConnect(prodCtx, "brand-northwestern", { wait: false, openBrowser: false, timeoutMs: 5_000 });
    const prodAuth = new URL(prod.authorizationUrl);
    assert.equal(prodAuth.searchParams.get("redirect_uri"), PAGES_REDIRECT_URI);
    const prodState = prodAuth.searchParams.get("state") ?? "";
    assert.equal(loopbackPortFromState(prodState), relayPort);
    const forwarded = await fetch(
      `http://127.0.0.1:${relayPort}/callback?code=prod-code&state=${encodeURIComponent(prodState)}`,
    );
    assert.equal(forwarded.status, 200);
    assert.equal((await pendingCompletion())?.id, "brand-northwestern");
    const token = new URLSearchParams(prodSeen.bodies.at(-1) ?? "");
    assert.equal(token.get("redirect_uri"), PAGES_REDIRECT_URI);
    assert.equal(token.get("code"), "prod-code");
    assert.match(token.get("code_verifier") ?? "", /.+/);
    assert.equal(token.get("client_secret"), null);

    await waitUntilFree(relayPort);
    const pasted = await beginConnect(prodCtx, "brand-northwestern", { wait: false, openBrowser: false, timeoutMs: 5_000 });
    const pastedState = new URL(pasted.authorizationUrl).searchParams.get("state") ?? "";
    await assert.rejects(
      () => completeConnect(prodCtx, "http://evil.example/callback?code=nope&state=" + pastedState),
      /loopback/,
    );
    await assert.rejects(
      () => completeConnect(prodCtx, `http://127.0.0.1:${relayPort}/callback?code=nope&state=wrong-state`),
      /did not match/,
    );
    await assert.rejects(
      () =>
        completeConnect(
          prodCtx,
          `${PAGES_REDIRECT_URI}?error=access_denied&error_description=User%20cancelled&state=${encodeURIComponent(pastedState)}`,
        ),
      /User cancelled/,
    );
    const fromPages = await completeConnect(
      prodCtx,
      `${PAGES_REDIRECT_URI}?code=from-pages&state=${encodeURIComponent(pastedState)}`,
    );
    assert.equal(fromPages.patientId, "patient-1");
    assert.equal(new URLSearchParams(prodSeen.bodies.at(-1) ?? "").get("redirect_uri"), PAGES_REDIRECT_URI);
    assert.equal(new URLSearchParams(prodSeen.bodies.at(-1) ?? "").get("code"), "from-pages");

    await waitUntilFree(relayPort);
    const loopbackPaste = await beginConnect(prodCtx, "brand-northwestern", {
      wait: false,
      openBrowser: false,
      timeoutMs: 5_000,
    });
    const loopbackState = new URL(loopbackPaste.authorizationUrl).searchParams.get("state") ?? "";
    await completeConnect(
      prodCtx,
      `http://127.0.0.1:${relayPort}/callback?code=from-loopback&state=${encodeURIComponent(loopbackState)}`,
    );
    assert.equal(new URLSearchParams(prodSeen.bodies.at(-1) ?? "").get("code"), "from-loopback");
    assert.equal(new URLSearchParams(prodSeen.bodies.at(-1) ?? "").get("redirect_uri"), PAGES_REDIRECT_URI);

    const cliPort = await freePort();
    const cliHome = await fixtureHome({
      redirectUri: "http://127.0.0.1:8787/callback",
      productionRedirectUri: PAGES_REDIRECT_URI,
      loopbackPort: cliPort,
    });
    let opened = false;
    const cliSeen = { bodies: [] as string[] };
    const io = { stdout: "", stderr: "" };
    const restoreIo = captureIo(io);
    let settled = false;
    const done = run(
      ["connect", "--org", "brand-northwestern", "--no-browser", "--no-wait", "--timeout", "5"],
      { home: cliHome.home, fetchImpl: smartFetch(cliSeen), openUrl: async () => { opened = true; } },
    ).then((code) => {
      settled = true;
      return code;
    });
    try {
      await waitFor(() => io.stderr.includes("oauth2/authorize"), io);
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal(settled, false);
      assert.equal(opened, false);
      assert.match(io.stderr, /stays running/);
      const authorizeLine = io.stderr.split("\n").find((line) => line.includes("oauth2/authorize"));
      assert.ok(authorizeLine);
      const cliAuth = new URL(authorizeLine);
      assert.equal(cliAuth.searchParams.get("redirect_uri"), PAGES_REDIRECT_URI);
      const cliState = cliAuth.searchParams.get("state") ?? "";
      const cliHit = await fetch(
        `http://127.0.0.1:${cliPort}/callback?code=cli-code&state=${encodeURIComponent(cliState)}`,
      );
      assert.equal(cliHit.status, 200);
      assert.equal(await done, 0);
      assert.match(io.stdout, /"status": "connected"/);
      assert.equal(new URLSearchParams(cliSeen.bodies.at(-1) ?? "").get("redirect_uri"), PAGES_REDIRECT_URI);
      assert.equal(new URLSearchParams(cliSeen.bodies.at(-1) ?? "").get("code"), "cli-code");
    } finally {
      restoreIo();
      await done.catch(() => undefined);
    }

    const patientHome = await mkdtemp(path.join(tmpdir(), "mychart-patient-"));
    const { key } = await loadMasterKey(patientHome);
    await writeVault(patientHome, key, {
      version: 1,
      connections: {
        "epic-sandbox": {
          id: "epic-sandbox",
          orgName: "Epic Sandbox",
          fhirBaseUrl: SANDBOX_FHIR_BASE,
          environment: "sandbox",
          patientId: "patient-1",
          accessToken: "access-token",
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          tokenEndpoint: "https://fhir.example.test/oauth2/token",
          clientId: "sandbox-client",
          authMode: "public",
          tokenAuthMethod: "client_secret_basic",
          obtainedAt: new Date().toISOString(),
          needsReauth: false,
        },
      },
    });
    const patientIo = { stdout: "", stderr: "" };
    const restorePatient = captureIo(patientIo);
    try {
      const emptyHome = await mkdtemp(path.join(tmpdir(), "mychart-empty-"));
      assert.equal(await run(["fetch", "patient"], { home: emptyHome }), 1);
      assert.match(patientIo.stderr, /No health system is connected/);
      patientIo.stdout = "";
      patientIo.stderr = "";
      assert.equal(
        await run(["fetch", "patient"], {
          home: patientHome,
          fetchImpl: async (input) => {
            const url = String(input);
            if (!url.includes("/Patient/patient-1")) throw new Error(`unexpected ${url}`);
            return Response.json({
              resourceType: "Patient",
              id: "patient-1",
              name: [{ given: ["Camila"], family: "Lopez" }],
              birthDate: "1985-01-01",
              gender: "female",
              address: [{ line: ["secret street"] }],
              telecom: [{ system: "phone", value: "555-0100" }],
            });
          },
        }),
        0,
      );
      assert.match(patientIo.stdout, /Camila Lopez/);
      assert.equal(patientIo.stdout.includes("secret street"), false);
      assert.equal(patientIo.stdout.includes("555-0100"), false);
      const direct = await readPatient({
        home: patientHome,
        fetchImpl: async () => Response.json({ resourceType: "Patient", id: "patient-1", name: [{ text: "Camila Lopez" }] }),
      });
      assert.equal(direct.patient.resourceType, "Patient");
    } finally {
      restorePatient();
    }
  } finally {
    restoreRedirectEnv(saved);
  }
});

function snapshotRedirectEnv(): Record<string, string | undefined> {
  return Object.fromEntries(REDIRECT_ENV.map((name) => [name, process.env[name]]));
}

function restoreRedirectEnv(saved: Record<string, string | undefined>): void {
  for (const name of REDIRECT_ENV) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

function smartFetch(seen: { bodies: string[] }): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    if (url.endsWith("/.well-known/smart-configuration")) {
      return Response.json({
        authorization_endpoint: "https://fhir.example.test/oauth2/authorize",
        token_endpoint: "https://fhir.example.test/oauth2/token",
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (url === "https://fhir.example.test/oauth2/token") {
      seen.bodies.push(String(init?.body ?? ""));
      return Response.json({
        access_token: "access-token",
        expires_in: 3600,
        patient: "patient-1",
        token_type: "bearer",
      });
    }
    throw new Error(`unexpected ${url}`);
  };
}

async function fixtureHome(config: Record<string, unknown>): Promise<{ home: string }> {
  const home = await mkdtemp(path.join(tmpdir(), "mychart-redirect-"));
  const brands = JSON.parse(await readFile(new URL("./fixtures/brands-bundle.json", import.meta.url), "utf8")) as unknown;
  await saveIndex(home, indexBundle(brands, "https://open.epic.com/Endpoints/Brands"));
  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({
      sandboxClientId: "sandbox-client",
      productionClientId: "production-client",
      authMode: "public",
      directoryMaxAgeHours: 24 * 365,
      ...config,
    }),
    { mode: 0o600 },
  );
  return { home };
}

async function waitUntilFree(port: number): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      await new Promise<void>((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => server.close(() => resolve()));
      });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw new Error(`port ${port} stayed busy`);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function waitFor(predicate: () => boolean, io: { stderr: string }): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > 4_000) throw new Error(`timed out waiting for authorize URL\n${io.stderr}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

function captureIo(io: { stdout: string; stderr: string }): () => void {
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    io.stdout += chunk.toString();
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    io.stderr += chunk.toString();
    return true;
  }) as typeof process.stderr.write;
  return () => {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  };
}

type PageElement = {
  hidden: boolean;
  textContent: string;
  value: string;
  listeners: Record<string, () => void>;
  focus: () => void;
  select: () => void;
  addEventListener: (type: string, fn: () => void) => void;
};

function runPage(html: string, search: string) {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
  const elements: Record<string, PageElement> = {};
  for (const id of ["lead", "error", "fallback", "fallback-lead", "callback-url", "copy", "copy-status"]) {
    const element: PageElement = {
      hidden: id !== "lead",
      textContent: "",
      value: "",
      listeners: {},
      focus() {},
      select() {},
      addEventListener(type: string, fn: () => void) {
        this.listeners[type] = fn;
      },
    };
    elements[id] = element;
  }
  const events: string[] = [];
  const navigations: string[] = [];
  const stripped: string[] = [];
  const timeouts: Array<{ fn: () => void; ms: number }> = [];
  const copied: string[] = [];
  const originalUrl = `https://elderibeiro.github.io/mychart-fhir-mcp/callback/${search}`;
  const location = {
    href: originalUrl,
    search,
    pathname: "/mychart-fhir-mcp/callback/",
    hash: "",
    assign(url: string) {
      events.push("nav");
      navigations.push(url);
    },
  };
  const context = {
    window: {
      location,
      history: {
        replaceState(_state: unknown, _title: string, next: string) {
          events.push("strip");
          stripped.push(next);
        },
      },
      setTimeout(fn: () => void, ms: number) {
        timeouts.push({ fn, ms });
        return 1;
      },
    },
    document: {
      getElementById(id: string) {
        return elements[id] ?? null;
      },
    },
    navigator: {
      clipboard: {
        writeText(value: string) {
          copied.push(value);
          return Promise.resolve();
        },
      },
    },
    URL,
    URLSearchParams,
  };
  vm.runInNewContext(script, context);
  return { elements, events, navigations, stripped, timeouts, copied, originalUrl };
}
