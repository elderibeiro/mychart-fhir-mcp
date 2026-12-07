import type { DirectoryIndex, DirectoryRecord, OrganizationHit } from "../types.js";
import { SANDBOX_FHIR_BASE } from "../paths.js";

export const SANDBOX_ORGANIZATION: OrganizationHit = {
  id: "epic-sandbox",
  name: "Epic Sandbox (fhir.epic.com)",
  fhirBaseUrl: SANDBOX_FHIR_BASE,
  environment: "sandbox",
  states: [],
  source: "built-in",
};

export function searchOrganizations(
  index: DirectoryIndex | undefined,
  query: string,
  limit = 20,
): OrganizationHit[] {
  const q = query.trim().toLowerCase();
  const capped = Math.min(Math.max(limit, 1), 50);
  const hits: Array<OrganizationHit & { score: number }> = [];

  const sandboxScore = scoreText(SANDBOX_ORGANIZATION.name, q) || (q && "epic sandbox fhir.epic.com".includes(q) ? 70 : 0);
  if (!q || sandboxScore > 0) {
    hits.push({ ...SANDBOX_ORGANIZATION, score: q ? sandboxScore : 1 });
  }

  if (q && index) {
    const best = new Map<string, OrganizationHit & { score: number }>();
    for (const record of index.records) {
      const scored = scoreRecord(record, q);
      if (!scored) continue;
      const hit = toHit(record, scored.matchedFacility);
      const key = `${hit.id}|${hit.fhirBaseUrl}`;
      const current = best.get(key);
      if (!current || scored.score > current.score) best.set(key, { ...hit, score: scored.score });
    }
    hits.push(...best.values());
  }

  hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return hits.slice(0, capped).map(({ score: _score, ...hit }) => hit);
}

export function findOrganization(index: DirectoryIndex | undefined, id: string): OrganizationHit | undefined {
  if (id === SANDBOX_ORGANIZATION.id) return SANDBOX_ORGANIZATION;
  const record = index?.records.find((item) => item.brandId === id || item.id === id);
  if (!record) return undefined;
  const brand = index?.records.find((item) => item.brandId === record.brandId && item.kind === "brand") ?? record;
  return toHit(brand);
}

function toHit(record: DirectoryRecord, matchedFacility?: string): OrganizationHit {
  return {
    id: record.brandId,
    name: record.brandName,
    fhirBaseUrl: record.fhirBaseUrl,
    environment: "production",
    states: record.states,
    city: record.kind === "brand" ? record.city : undefined,
    matchedFacility,
    source: record.source,
  };
}

function scoreRecord(record: DirectoryRecord, query: string): { score: number; matchedFacility?: string } | undefined {
  const nameScore = scoreText(record.name, query);
  const cityScore = record.city && record.city.toLowerCase().includes(query) ? 45 : 0;
  const stateScore = record.states.some((state) => state.toLowerCase() === query) ? 25 : 0;
  const urlScore = record.fhirBaseUrl.toLowerCase().includes(query) ? 50 : 0;
  const score = Math.max(nameScore, cityScore, stateScore, urlScore);
  if (score <= 0) return undefined;
  const bonus = record.kind === "brand" ? 5 : 0;
  return {
    score: score + bonus,
    matchedFacility: record.kind === "facility" ? record.name : undefined,
  };
}

function scoreText(name: string, query: string): number {
  if (!query) return 0;
  const value = name.toLowerCase();
  if (value === query) return 100;
  if (value.startsWith(query)) return 80;
  if (value.includes(query)) return 60;
  return 0;
}
