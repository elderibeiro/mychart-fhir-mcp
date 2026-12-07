/**
 * Checks Epic's public, unauthenticated metadata.
 * It does not start OAuth and it does not send a client id that belongs to anyone.
 */
import { indexBundle } from "../src/directory/parse.js";
import { searchOrganizations } from "../src/directory/search.js";

const smartUrl = "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4/.well-known/smart-configuration";
const r4Url = "https://open.epic.com/Endpoints/R4";
const brands = process.argv.includes("--brands");

const smartResponse = await fetch(smartUrl, { headers: { accept: "application/json" } });
if (!smartResponse.ok) {
  throw new Error(`SMART configuration HTTP ${smartResponse.status}`);
}
const smart = (await smartResponse.json()) as Record<string, unknown>;
const capabilities = Array.isArray(smart.capabilities) ? smart.capabilities.map(String) : [];
const required = [
  "launch-standalone",
  "client-public",
  "client-confidential-symmetric",
  "permission-patient",
  "permission-offline",
  "permission-v1",
  "sso-openid-connect",
];
for (const item of required) {
  if (!capabilities.includes(item)) throw new Error(`Sandbox SMART configuration is missing ${item}`);
}
if (smart.authorization_endpoint !== "https://fhir.epic.com/interconnect-fhir-oauth/oauth2/authorize") {
  throw new Error(`Unexpected authorize endpoint: ${String(smart.authorization_endpoint)}`);
}
if (smart.token_endpoint !== "https://fhir.epic.com/interconnect-fhir-oauth/oauth2/token") {
  throw new Error(`Unexpected token endpoint: ${String(smart.token_endpoint)}`);
}
const methods = Array.isArray(smart.code_challenge_methods_supported) ? smart.code_challenge_methods_supported : [];
if (!methods.includes("S256")) throw new Error("Sandbox did not advertise PKCE S256");
console.log("sandbox smart-configuration: ok");
console.log(`  revocation_endpoint: ${smart.revocation_endpoint ?? "(not advertised)"}`);
console.log(`  capabilities: ${capabilities.join(" ")}`);

const r4Response = await fetch(r4Url, { headers: { accept: "application/json" } });
if (!r4Response.ok) throw new Error(`R4 directory HTTP ${r4Response.status}`);
const r4Index = indexBundle(await r4Response.json(), r4Url);
const northwestern = searchOrganizations(r4Index, "Northwestern Medicine", 5).find((hit) => hit.environment === "production");
const northshore = searchOrganizations(r4Index, "NorthShore University Health System", 5).find(
  (hit) => hit.name === "NorthShore University Health System",
);
console.log(`legacy R4 bundle: ${r4Index.records.length} endpoints, timestamp ${r4Index.sourceTimestamp ?? "unknown"}`);
console.log(`  Northwestern Medicine: ${northwestern?.fhirBaseUrl ?? "NOT FOUND"}`);
console.log(`  NorthShore University Health System: ${northshore?.fhirBaseUrl ?? "NOT FOUND"}`);

if (brands) {
  console.log("downloading user-access brands bundle...");
  const response = await fetch("https://open.epic.com/Endpoints/Brands", { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`Brands bundle HTTP ${response.status}`);
  const index = indexBundle(await response.json(), "https://open.epic.com/Endpoints/Brands");
  for (const query of ["Northwestern Medicine", "Endeavor Health"]) {
    const hits = searchOrganizations(index, query, 10).filter((hit) => hit.environment === "production" && !hit.matchedFacility);
    console.log(`brands query ${JSON.stringify(query)}:`);
    for (const hit of hits.slice(0, 8)) console.log(`  ${hit.name} -> ${hit.fhirBaseUrl}`);
  }
}

console.log("no OAuth was attempted");
