import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { FhirReadClient } from "../src/fhir/client.js";

async function withServer(
  handler: (url: URL, method: string) => { status?: number; body: unknown },
  run: (base: string, calls: string[]) => Promise<void>,
): Promise<void> {
  const calls: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    calls.push(`${request.method} ${url.pathname}?${url.searchParams.toString()}`);
    const result = handler(url, request.method || "GET");
    response.writeHead(result.status ?? 200, { "content-type": "application/fhir+json" });
    response.end(JSON.stringify(result.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://127.0.0.1:${port}/api/FHIR/R4`, calls);
  } finally {
    await new Promise<void>((resolve, close) => server.close(() => resolve()));
  }
}

test("client follows same-host next links, sends only GET, and stops at the limit", async () => {
  await withServer((url) => {
    if (url.pathname.endsWith("/Observation")) {
      return {
        body: {
          resourceType: "Bundle",
          link: [{ relation: "next", url: `${url.origin}/api/FHIR/R4/next-page` }],
          entry: [
            {
              resource: {
                resourceType: "Observation",
                id: "one",
                status: "final",
                code: { text: "Example" },
                effectiveDateTime: "2026-11-02",
                valueQuantity: { value: 1, unit: "mg/dL" },
              },
            },
          ],
        },
      };
    }
    return {
      body: {
        resourceType: "Bundle",
        entry: [
          {
            resource: {
              resourceType: "Observation",
              id: "two",
              status: "final",
              code: { text: "Second" },
              effectiveDateTime: "2026-11-03",
            },
          },
        ],
      },
    };
  }, async (base, calls) => {
    const client = new FhirReadClient(base, "token-value", "client-id", fetch, true);
    const params = new URLSearchParams({ patient: "patient-1", category: "laboratory" });
    const result = await client.search({ resourceType: "Observation", params, limit: 1 });
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0]?.id, "one");
    assert.equal(result.truncated, true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0]?.startsWith("GET "));
    assert.match(calls[0] ?? "", /patient=patient-1/);
    assert.match(calls[0] ?? "", /category=laboratory/);
  });
});

test("client refuses to send the bearer token to another host", async () => {
  await withServer(() => ({
    body: {
      resourceType: "Bundle",
      link: [{ relation: "next", url: "https://evil.example/steal" }],
      entry: [],
    },
  }), async (base) => {
    const client = new FhirReadClient(base, "token-value", "client-id", fetch, true);
    await assert.rejects(
      () => client.search({ resourceType: "Observation", params: new URLSearchParams({ patient: "p" }), limit: 10 }),
      /different host/,
    );
  });
});

test("a rejected date search falls back to a client-side filter", async () => {
  let attempts = 0;
  await withServer((url) => {
    attempts += 1;
    if (url.searchParams.has("date")) {
      return {
        status: 400,
        body: {
          resourceType: "OperationOutcome",
          issue: [{ severity: "error", code: "invalid", diagnostics: "date is not supported" }],
        },
      };
    }
    return {
      body: {
        resourceType: "Bundle",
        entry: [
          { resource: { resourceType: "Immunization", id: "old", status: "completed", vaccineCode: { text: "Old" }, occurrenceDateTime: "2020-01-01" } },
          { resource: { resourceType: "Immunization", id: "new", status: "completed", vaccineCode: { text: "New" }, occurrenceDateTime: "2026-12-01" } },
          { resource: { resourceType: "Immunization", id: "undated", status: "completed", vaccineCode: { text: "Undated" } } },
        ],
      },
    };
  }, async (base) => {
    const client = new FhirReadClient(base, "token", "client", fetch, true);
    const params = new URLSearchParams({ patient: "patient-1", date: "ge2026-11-01" });
    const result = await client.searchWithDateFallback({ resourceType: "Immunization", params, limit: 20 });
    assert.equal(result.usedClientDateFilter, true);
    assert.equal(attempts, 2);
    const { withinRange, relevantDate } = await import("../src/fhir/normalize.js");
    const kept = result.items.filter((item) => withinRange(relevantDate(item), "2026-11-01") === true);
    assert.deepEqual(kept.map((item) => item.id), ["new"]);
  });
});

test("resource reads reject ids that could change the request path", async () => {
  const client = new FhirReadClient("https://fhir.example.test/api/FHIR/R4", "token", "client");
  await assert.rejects(() => client.read("Patient", "../Observation"), /single path segment/);
  await assert.rejects(() => client.read("Patient.write", "1"), /plain resource/);
});
