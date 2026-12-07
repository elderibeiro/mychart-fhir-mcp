import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { indexBundle } from "../src/directory/parse.js";
import { searchOrganizations } from "../src/directory/search.js";

const brands = JSON.parse(await readFile(new URL("./fixtures/brands-bundle.json", import.meta.url), "utf8"));
const r4 = JSON.parse(await readFile(new URL("./fixtures/r4-endpoints.json", import.meta.url), "utf8"));

test("brands bundle keeps R4 patient-facing organizations and drops DSTU2", () => {
  const index = indexBundle(brands, "https://open.epic.com/Endpoints/Brands", "2026-12-07T00:00:00Z");
  const brandsOnly = index.records.filter((record) => record.kind === "brand");
  const names = brandsOnly.map((record) => record.name).sort();
  assert.deepEqual(names, [
    "Endeavor Health",
    "Endeavor Health – NorthShore University HealthSystem",
    "Northwestern Medicine",
  ]);
  const northwestern = brandsOnly.find((record) => record.name === "Northwestern Medicine");
  assert.equal(northwestern?.fhirBaseUrl, "https://nmepicproxy.nm.org/FHIR-PRD/api/FHIR/R4");
  assert.ok(northwestern?.states.includes("IL"));
  const endeavor = brandsOnly.find((record) => record.name === "Endeavor Health");
  assert.equal(endeavor?.fhirBaseUrl, "https://epicprdproxy.nch.org/prd-fhir/api/FHIR/R4");
  assert.ok(index.records.some((record) => record.kind === "facility" && record.brandId === "brand-northshore"));
});

test("search prefers the brand and can match a facility", () => {
  const index = indexBundle(brands, "https://open.epic.com/Endpoints/Brands");
  const endeavor = searchOrganizations(index, "endeavor", 10).filter((hit) => hit.environment === "production");
  assert.equal(endeavor.length, 2);
  const facility = searchOrganizations(index, "Evanston Hospital", 5);
  assert.equal(facility[0]?.name, "Endeavor Health – NorthShore University HealthSystem");
  assert.equal(facility[0]?.matchedFacility, "Endeavor Health Evanston Hospital");
  const sandbox = searchOrganizations(index, "sandbox", 5);
  assert.equal(sandbox[0]?.id, "epic-sandbox");
  assert.equal(sandbox[0]?.fhirBaseUrl, "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4");
});

test("legacy R4 endpoint bundle is searchable and skips inactive rows", () => {
  const index = indexBundle(r4, "https://open.epic.com/Endpoints/R4");
  assert.equal(index.records.length, 2);
  const hits = searchOrganizations(index, "NorthShore", 5);
  assert.equal(hits[0]?.fhirBaseUrl, "https://haiku.northshore.org/Interconnect-FHIR/api/FHIR/R4");
  assert.equal(searchOrganizations(index, "Closed System", 5).some((hit) => hit.name === "Closed System"), false);
});
