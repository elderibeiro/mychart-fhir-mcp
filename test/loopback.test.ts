import assert from "node:assert/strict";
import { test } from "node:test";
import { listenForAuthorizationCode } from "../src/auth/loopback.js";

test("loopback listener accepts a state that carries the relay port", async () => {
  const state = "abcDEF123_xyz-00.p8799";
  const server = listenForAuthorizationCode({
    redirectUri: "http://127.0.0.1:0/callback",
    expectedState: state,
    timeoutMs: 5_000,
  });
  const port = await server.address;
  try {
    const response = await fetch(
      `http://127.0.0.1:${port}/callback?code=relay-code&state=${encodeURIComponent(state)}`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await server.callback, { code: "relay-code" });
  } finally {
    server.close();
  }
});

test("loopback listener accepts the matching state and rejects a mismatch", async () => {
  const server = listenForAuthorizationCode({
    redirectUri: "http://127.0.0.1:0/callback",
    expectedState: "expected-state-value",
    timeoutMs: 5_000,
  });
  const port = await server.address;
  const rejected = assert.rejects(server.callback, /mismatched state/);
  try {
    const bad = await fetch(`http://127.0.0.1:${port}/callback?code=nope&state=wrong`);
    assert.equal(bad.status, 200);
    await rejected;
  } finally {
    server.close();
  }

  const good = listenForAuthorizationCode({
    redirectUri: "http://127.0.0.1:0/callback",
    expectedState: "expected-state-value",
    timeoutMs: 5_000,
  });
  const goodPort = await good.address;
  try {
    const response = await fetch(`http://127.0.0.1:${goodPort}/callback?code=good-code&state=expected-state-value`);
    const html = await response.text();
    assert.equal(html.includes("good-code"), false);
    assert.deepEqual(await good.callback, { code: "good-code" });
  } finally {
    good.close();
  }
});
