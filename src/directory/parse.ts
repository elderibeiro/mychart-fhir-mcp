import type { DirectoryIndex, DirectoryRecord } from "../types.js";

type Json = Record<string, unknown>;

export function indexBundle(bundle: unknown, sourceUrl: string, fetchedAt = new Date().toISOString()): DirectoryIndex {
  if (!isRecord(bundle) || bundle.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
    throw new Error("Epic directory download was not a FHIR Bundle.");
  }
  const entries = bundle.entry.filter(isRecord);
  const hasOrganizations = entries.some((entry) => resourceOf(entry)?.resourceType === "Organization");
  const records = hasOrganizations ? indexBrands(entries) : indexEndpointBundle(entries);
  const timestamp = typeof bundle.timestamp === "string" ? bundle.timestamp : undefined;
  return {
    version: 1,
    fetchedAt,
    sourceUrl,
    sourceTimestamp: timestamp,
    records,
  };
}

function indexEndpointBundle(entries: Json[]): DirectoryRecord[] {
  const records: DirectoryRecord[] = [];
  for (const entry of entries) {
    const resource = resourceOf(entry);
    if (!resource || resource.resourceType !== "Endpoint") continue;
    const address = r4Address(resource.address);
    if (!address) continue;
    if (typeof resource.status === "string" && resource.status !== "active") continue;
    const name = stringOf(resource.name) || "Epic organization";
    const id = stringOf(resource.id) || address;
    records.push({
      id,
      brandId: id,
      name,
      brandName: name,
      kind: "brand",
      fhirBaseUrl: address,
      states: [],
      source: "r4-endpoints",
    });
  }
  return records;
}

function indexBrands(entries: Json[]): DirectoryRecord[] {
  const byKey = new Map<string, Json>();
  for (const entry of entries) {
    const resource = resourceOf(entry);
    if (!resource) continue;
    const id = stringOf(resource.id);
    const fullUrl = stringOf(entry.fullUrl);
    if (id) {
      byKey.set(id, resource);
      byKey.set(`urn:uuid:${id}`, resource);
      const type = stringOf(resource.resourceType);
      if (type) byKey.set(`${type}/${id}`, resource);
    }
    if (fullUrl) byKey.set(fullUrl, resource);
  }

  const endpointByBrand = new Map<string, string[]>();
  const brands: Json[] = [];
  for (const entry of entries) {
    const resource = resourceOf(entry);
    if (!resource || resource.resourceType !== "Organization") continue;
    const urls = endpointUrls(resource, byKey);
    if (urls.length === 0) continue;
    const id = stringOf(resource.id);
    if (!id) continue;
    endpointByBrand.set(id, urls);
    brands.push(resource);
  }

  const records: DirectoryRecord[] = [];
  for (const brand of brands) {
    const id = stringOf(brand.id);
    if (!id) continue;
    const urls = endpointByBrand.get(id) ?? [];
    const name = stringOf(brand.name) || "Epic organization";
    const { states, city } = addressParts(brand.address);
    for (const fhirBaseUrl of urls) {
      records.push({
        id,
        brandId: id,
        name,
        brandName: name,
        kind: "brand",
        fhirBaseUrl,
        states,
        city,
        source: "brands",
      });
    }
  }

  for (const entry of entries) {
    const resource = resourceOf(entry);
    if (!resource || resource.resourceType !== "Organization") continue;
    const id = stringOf(resource.id);
    if (!id || endpointByBrand.has(id)) continue;
    const parent = findBrand(resource, byKey, endpointByBrand);
    if (!parent) continue;
    const urls = endpointByBrand.get(parent) ?? [];
    const parentResource = byKey.get(parent);
    const brandName = (parentResource && stringOf(parentResource.name)) || "Epic organization";
    const name = stringOf(resource.name) || brandName;
    const { states, city } = addressParts(resource.address);
    for (const fhirBaseUrl of urls) {
      records.push({
        id,
        brandId: parent,
        name,
        brandName,
        kind: "facility",
        fhirBaseUrl,
        states,
        city,
        source: "brands",
      });
    }
  }
  return records;
}

function findBrand(
  resource: Json,
  byKey: Map<string, Json>,
  brands: Map<string, string[]>,
): string | undefined {
  let current: Json | undefined = resource;
  const seen = new Set<string>();
  for (let depth = 0; depth < 6 && current; depth += 1) {
    const id = stringOf(current.id);
    if (!id || seen.has(id)) return undefined;
    seen.add(id);
    if (brands.has(id)) return id;
    const partOf = isRecord(current.partOf) ? stringOf(current.partOf.reference) : undefined;
    if (!partOf) return undefined;
    current = resolve(partOf, byKey);
  }
  return undefined;
}

function endpointUrls(organization: Json, byKey: Map<string, Json>): string[] {
  if (!Array.isArray(organization.endpoint)) return [];
  const urls: string[] = [];
  for (const item of organization.endpoint) {
    if (!isRecord(item)) continue;
    const reference = stringOf(item.reference);
    if (!reference) continue;
    const endpoint = resolve(reference, byKey);
    if (!endpoint || endpoint.resourceType !== "Endpoint") continue;
    if (typeof endpoint.status === "string" && endpoint.status !== "active") continue;
    const address = r4Address(endpoint.address);
    if (address) urls.push(address);
  }
  return [...new Set(urls)];
}

function resolve(reference: string, byKey: Map<string, Json>): Json | undefined {
  return byKey.get(reference) ?? byKey.get(reference.replace(/^urn:uuid:/, ""));
}

function addressParts(value: unknown): { states: string[]; city?: string } {
  if (!Array.isArray(value)) return { states: [] };
  const states = new Set<string>();
  let city: string | undefined;
  for (const item of value) {
    if (!isRecord(item)) continue;
    const state = stringOf(item.state);
    if (state) states.add(state);
    if (!city) city = stringOf(item.city);
  }
  return { states: [...states], city };
}

export function r4Address(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^https:\/\//i.test(trimmed)) return undefined;
  if (!/\/api\/fhir\/r4\/?$/i.test(trimmed)) return undefined;
  return trimmed.replace(/\/+$/, "");
}

function resourceOf(entry: Json): Json | undefined {
  return isRecord(entry.resource) ? entry.resource : undefined;
}

function isRecord(value: unknown): value is Json {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
