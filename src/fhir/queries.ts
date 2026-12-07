import type { SectionName } from "../types.js";

export type SectionQuery = {
  section: SectionName;
  resourceType: string;
  params: Record<string, string | string[]>;
  dateParam?: string;
};

const PROCEDURE_ORDERS = "http://snomed.info/sct|103693007";
const PROCEDURE_SURGERIES = "http://snomed.info/sct|387713003";

export function sectionQuery(section: SectionName): Omit<SectionQuery, "params"> & { params: Record<string, string> } {
  switch (section) {
    case "labs":
      return { section, resourceType: "Observation", params: { category: "laboratory" }, dateParam: "date" };
    case "vitals":
      return { section, resourceType: "Observation", params: { category: "vital-signs" }, dateParam: "date" };
    case "medications":
      return { section, resourceType: "MedicationRequest", params: {}, dateParam: "authoredon" };
    case "conditions":
      return { section, resourceType: "Condition", params: { category: "problem-list-item" }, dateParam: "recorded-date" };
    case "encounterDiagnoses":
      return { section, resourceType: "Condition", params: { category: "encounter-diagnosis" }, dateParam: "recorded-date" };
    case "allergies":
      return { section, resourceType: "AllergyIntolerance", params: {}, dateParam: "date" };
    case "immunizations":
      return { section, resourceType: "Immunization", params: {}, dateParam: "date" };
    case "procedures":
      return { section, resourceType: "Procedure", params: { category: PROCEDURE_ORDERS }, dateParam: "date" };
    case "surgeries":
      return { section, resourceType: "Procedure", params: { category: PROCEDURE_SURGERIES }, dateParam: "date" };
    case "encounters":
      return { section, resourceType: "Encounter", params: {}, dateParam: "date" };
    case "diagnosticReports":
      return { section, resourceType: "DiagnosticReport", params: {}, dateParam: "date" };
    case "clinicalNotes":
      return { section, resourceType: "DocumentReference", params: { category: "clinical-note" }, dateParam: "date" };
    case "labDocuments":
      return { section, resourceType: "DocumentReference", params: {}, dateParam: "date" };
    default: {
      const neverSection: never = section;
      throw new Error(`Unknown section ${neverSection}`);
    }
  }
}

export function buildSearchParams(input: {
  section: SectionName;
  patientId: string;
  since?: string;
  until?: string;
  count: number;
}): { resourceType: string; params: URLSearchParams } {
  const query = sectionQuery(input.section);
  const params = new URLSearchParams();
  params.set("patient", input.patientId);
  params.set("_count", String(input.count));
  for (const [key, value] of Object.entries(query.params)) params.set(key, value);
  if (query.dateParam && input.since) params.append(query.dateParam, `ge${input.since}`);
  if (query.dateParam && input.until) params.append(query.dateParam, `le${input.until}`);
  return { resourceType: query.resourceType, params };
}

export const WHATS_NEW_SECTIONS: SectionName[] = [
  "labs",
  "vitals",
  "medications",
  "conditions",
  "encounterDiagnoses",
  "allergies",
  "immunizations",
  "procedures",
  "surgeries",
  "encounters",
  "diagnosticReports",
  "clinicalNotes",
  "labDocuments",
];
