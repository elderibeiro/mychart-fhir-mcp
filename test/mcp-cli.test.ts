import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/mcp.js";
import { run } from "../src/cli.js";
import { indexBundle } from "../src/directory/parse.js";
import { saveIndex } from "../src/directory/cache.js";
import { readFile } from "node:fs/promises";

async function fixtureHome(): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), "mychart-mcp-"));
  process.env.MYCHART_FHIR_KEY_BACKEND = "file";
  const brands = JSON.parse(await readFile(new URL("./fixtures/brands-bundle.json", import.meta.url), "utf8"));
  await saveIndex(home, indexBundle(brands, "https://open.epic.com/Endpoints/Brands"));
  await mkdir(home, { recursive: true });
  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({
      sandboxClientId: "sandbox-client",
      productionClientId: "production-client",
      redirectUri: "http://127.0.0.1:8787/callback",
      authMode: "public",
      directoryMaxAgeHours: 24 * 365,
    }),
    { mode: 0o600 },
  );
  return home;
}

test("MCP lists the read tools and searches organizations without a network call", async () => {
  const home = await fixtureHome();
  let fetched = false;
  const server = createMcpServer({
    home,
    fetchImpl: async () => {
      fetched = true;
      throw new Error("network should not be used");
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  for (const required of [
    "search_organizations",
    "start_connect",
    "connection_status",
    "disconnect",
    "list_observations",
    "list_medications",
    "list_conditions",
    "list_allergies",
    "list_immunizations",
    "list_procedures",
    "list_surgeries",
    "list_encounters",
    "list_diagnostic_reports",
    "list_documents",
    "get_document",
    "whats_new",
  ]) {
    assert.ok(names.includes(required), required);
  }
  const result = await client.callTool({ name: "search_organizations", arguments: { query: "Northwestern" } });
  const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
  assert.match(text, /nmepicproxy\.nm\.org/);
  assert.equal(fetched, false);
  const status = await client.callTool({ name: "connection_status", arguments: {} });
  assert.match((status.content as Array<{ text: string }>)[0]?.text ?? "", /"connections"/);
  await client.close();
});

test("CLI help and org search run offline", async () => {
  const home = await fixtureHome();
  let output = "";
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output += chunk.toString();
    return true;
  }) as typeof process.stdout.write;
  try {
    assert.equal(await run(["help"], { home }), 0);
    assert.match(output, /whats-new/);
    assert.match(output, /fetch patient/);
    assert.match(output, /--callback-url/);
    output = "";
    assert.equal(await run(["orgs", "search", "NorthShore"], { home, fetchImpl: async () => { throw new Error("offline"); } }), 0);
    assert.match(output, /et0431\.epichosted\.com/);
    output = "";
    assert.equal(await run(["status"], { home }), 0);
    assert.match(output, /"connections"/);
  } finally {
    process.stdout.write = original;
  }
});
