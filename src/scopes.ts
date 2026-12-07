/**
 * SMART v1 granular read scopes.
 *
 * Epic returned only SMART v1 scopes before the August 2024 version, and still
 * returns v1 scopes when that is what the app selected. These names match the
 * patient-facing read APIs in Epic's USCDI v1 and v3 auto-distribution lists.
 * Nothing here grants create, update, or delete.
 */
export const READ_SCOPES = [
  "launch/patient",
  "openid",
  "fhirUser",
  "patient/Patient.read",
  "patient/Observation.read",
  "patient/Condition.read",
  "patient/MedicationRequest.read",
  "patient/Medication.read",
  "patient/AllergyIntolerance.read",
  "patient/Immunization.read",
  "patient/Procedure.read",
  "patient/Encounter.read",
  "patient/DiagnosticReport.read",
  "patient/DocumentReference.read",
  "patient/Binary.read",
] as const;

const ALLOWED = new Set<string>([...READ_SCOPES, "offline_access"]);

export function buildScope(mode: "public" | "confidential"): string {
  const scopes: string[] = [...READ_SCOPES];
  if (mode === "confidential") scopes.push("offline_access");
  return scopes.join(" ");
}

export function assertReadOnlyScope(scope: string): void {
  const parts = scope.split(/\s+/).filter(Boolean);
  for (const part of parts) {
    if (!ALLOWED.has(part)) {
      throw new Error(`Scope is not in the read-only allowlist: ${part}`);
    }
    if (/\.(write|[cud])$/.test(part) || part.includes("*")) {
      throw new Error(`Refusing non-read scope: ${part}`);
    }
  }
}
