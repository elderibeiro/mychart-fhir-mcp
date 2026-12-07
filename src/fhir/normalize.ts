import type {
  AllergySummary,
  CodingSummary,
  ConditionSummary,
  DiagnosticReportSummary,
  DocumentSummary,
  EncounterSummary,
  ImmunizationSummary,
  MedicationSummary,
  Normalized,
  ObservationSummary,
  PatientSummary,
  ProcedureSummary,
  QuantitySummary,
  ReferenceRangeSummary,
} from "../types.js";

type Json = Record<string, unknown>;

export function normalizeResource(resource: unknown): Normalized | undefined {
  if (!isRecord(resource)) return undefined;
  switch (resource.resourceType) {
    case "Observation":
      return normalizeObservation(resource);
    case "MedicationRequest":
      return normalizeMedication(resource);
    case "Condition":
      return normalizeCondition(resource);
    case "AllergyIntolerance":
      return normalizeAllergy(resource);
    case "Immunization":
      return normalizeImmunization(resource);
    case "Procedure":
      return normalizeProcedure(resource);
    case "Encounter":
      return normalizeEncounter(resource);
    case "DiagnosticReport":
      return normalizeReport(resource);
    case "DocumentReference":
      return normalizeDocument(resource);
    case "Patient":
      return normalizePatient(resource);
    default:
      return undefined;
  }
}

export function relevantDate(resource: Normalized): string | undefined {
  switch (resource.resourceType) {
    case "Observation":
      return resource.effective || resource.issued;
    case "MedicationRequest":
      return resource.authoredOn;
    case "Condition":
      return resource.recordedDate || resource.onset;
    case "AllergyIntolerance":
      return resource.recordedDate || resource.onset;
    case "Immunization":
      return resource.occurrence;
    case "Procedure":
      return resource.performed;
    case "Encounter":
      return resource.periodStart;
    case "DiagnosticReport":
      return resource.effective || resource.issued;
    case "DocumentReference":
      return resource.date;
    case "Patient":
      return undefined;
    default:
      return undefined;
  }
}

export function withinRange(value: string | undefined, since?: string, until?: string): boolean | "undated" {
  if (!value) return "undated";
  const day = value.slice(0, 10);
  if (since && day < since) return false;
  if (until && day > until) return false;
  return true;
}

function normalizeObservation(resource: Json): ObservationSummary {
  const categories = concepts(resource.category).map((item) => item.code || item.display).filter(Boolean) as string[];
  return {
    resourceType: "Observation",
    id: idOf(resource),
    category: categories[0],
    name: conceptText(resource.code),
    codes: codings(resource.code),
    status: stringOf(resource.status),
    effective: effectiveOf(resource),
    issued: stringOf(resource.issued),
    value: valueOf(resource),
    components: Array.isArray(resource.component)
      ? resource.component.filter(isRecord).map((component) => ({
          name: conceptText(component.code),
          codes: codings(component.code),
          value: valueOf(component),
        }))
      : undefined,
    referenceRanges: ranges(resource.referenceRange),
    interpretations: concepts(resource.interpretation).map((item) => item.display || item.code || "").filter(Boolean),
  };
}

function normalizeMedication(resource: Json): MedicationSummary {
  const medication = isRecord(resource.medicationCodeableConcept)
    ? resource.medicationCodeableConcept
    : isRecord(resource.medicationReference)
      ? resource.medicationReference
      : undefined;
  const dosage = Array.isArray(resource.dosageInstruction)
    ? resource.dosageInstruction.filter(isRecord).map((item) => stringOf(item.text)).filter((item): item is string => Boolean(item))
    : [];
  return {
    resourceType: "MedicationRequest",
    id: idOf(resource),
    status: stringOf(resource.status),
    intent: stringOf(resource.intent),
    name: medication ? conceptText(medication) || stringOf(medication.display) : undefined,
    codes: medication ? codings(medication) : [],
    authoredOn: stringOf(resource.authoredOn),
    requester: referenceDisplay(resource.requester),
    dosage,
    categories: concepts(resource.category).map((item) => item.display || item.code || "").filter(Boolean),
  };
}

function normalizeCondition(resource: Json): ConditionSummary {
  return {
    resourceType: "Condition",
    id: idOf(resource),
    name: conceptText(resource.code),
    codes: codings(resource.code),
    clinicalStatus: conceptText(resource.clinicalStatus),
    verificationStatus: conceptText(resource.verificationStatus),
    categories: concepts(resource.category).map((item) => item.code || item.display || "").filter(Boolean),
    onset: stringOf(resource.onsetDateTime) || (isRecord(resource.onsetPeriod) ? stringOf(resource.onsetPeriod.start) : undefined),
    recordedDate: stringOf(resource.recordedDate),
    abatement: stringOf(resource.abatementDateTime),
  };
}

function normalizeAllergy(resource: Json): AllergySummary {
  const reactions: string[] = [];
  if (Array.isArray(resource.reaction)) {
    for (const reaction of resource.reaction) {
      if (!isRecord(reaction)) continue;
      const manifestations = concepts(reaction.manifestation).map((item) => item.display || item.code || "").filter(Boolean);
      if (manifestations.length) reactions.push(manifestations.join(", "));
    }
  }
  return {
    resourceType: "AllergyIntolerance",
    id: idOf(resource),
    name: conceptText(resource.code),
    codes: codings(resource.code),
    clinicalStatus: conceptText(resource.clinicalStatus),
    verificationStatus: conceptText(resource.verificationStatus),
    type: stringOf(resource.type),
    criticality: stringOf(resource.criticality),
    categories: Array.isArray(resource.category) ? resource.category.filter((item): item is string => typeof item === "string") : [],
    recordedDate: stringOf(resource.recordedDate),
    onset: stringOf(resource.onsetDateTime),
    reactions,
  };
}

function normalizeImmunization(resource: Json): ImmunizationSummary {
  return {
    resourceType: "Immunization",
    id: idOf(resource),
    name: conceptText(resource.vaccineCode),
    codes: codings(resource.vaccineCode),
    status: stringOf(resource.status),
    occurrence: stringOf(resource.occurrenceDateTime) || stringOf(resource.occurrenceString),
    primarySource: typeof resource.primarySource === "boolean" ? resource.primarySource : undefined,
  };
}

function normalizeProcedure(resource: Json): ProcedureSummary {
  const performed =
    stringOf(resource.performedDateTime) ||
    (isRecord(resource.performedPeriod) ? stringOf(resource.performedPeriod.start) : undefined) ||
    stringOf(resource.performedString);
  return {
    resourceType: "Procedure",
    id: idOf(resource),
    name: conceptText(resource.code),
    codes: codings(resource.code),
    status: stringOf(resource.status),
    performed,
    category: conceptText(resource.category),
  };
}

function normalizeEncounter(resource: Json): EncounterSummary {
  const reasons = concepts(resource.reasonCode).map((item) => item.display || item.code || "").filter(Boolean);
  return {
    resourceType: "Encounter",
    id: idOf(resource),
    status: stringOf(resource.status),
    class: isRecord(resource.class) ? stringOf(resource.class.display) || stringOf(resource.class.code) : undefined,
    types: concepts(resource.type).map((item) => item.display || item.code || "").filter(Boolean),
    periodStart: isRecord(resource.period) ? stringOf(resource.period.start) : undefined,
    periodEnd: isRecord(resource.period) ? stringOf(resource.period.end) : undefined,
    serviceProvider: referenceDisplay(resource.serviceProvider),
    reason: reasons[0],
  };
}

function normalizeReport(resource: Json): DiagnosticReportSummary {
  const results = Array.isArray(resource.result)
    ? resource.result.filter(isRecord).map((item) => stringOf(item.display)).filter((item): item is string => Boolean(item))
    : [];
  return {
    resourceType: "DiagnosticReport",
    id: idOf(resource),
    name: conceptText(resource.code),
    codes: codings(resource.code),
    status: stringOf(resource.status),
    category: concepts(resource.category).map((item) => item.display || item.code || "").filter(Boolean)[0],
    effective: effectiveOf(resource),
    issued: stringOf(resource.issued),
    conclusion: stringOf(resource.conclusion),
    resultDisplays: results,
  };
}

function normalizeDocument(resource: Json): DocumentSummary {
  const contents = Array.isArray(resource.content)
    ? resource.content.filter(isRecord).map((item) => {
        const attachment = isRecord(item.attachment) ? item.attachment : {};
        return {
          contentType: stringOf(attachment.contentType),
          title: stringOf(attachment.title),
          binaryId: binaryIdFrom(stringOf(attachment.url)),
        };
      })
    : [];
  const authors = Array.isArray(resource.author)
    ? resource.author.filter(isRecord).map((item) => stringOf(item.display)).filter((item): item is string => Boolean(item))
    : [];
  return {
    resourceType: "DocumentReference",
    id: idOf(resource),
    status: stringOf(resource.status),
    type: conceptText(resource.type),
    categories: concepts(resource.category).map((item) => item.code || item.display || "").filter(Boolean),
    date: stringOf(resource.date),
    description: stringOf(resource.description),
    authors,
    contents,
  };
}

export function normalizePatient(resource: Json): PatientSummary {
  return {
    resourceType: "Patient",
    id: idOf(resource),
    name: patientName(resource.name),
    birthDate: stringOf(resource.birthDate),
    gender: stringOf(resource.gender),
  };
}

export function binaryIdFrom(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const match = url.match(/(?:^|\/)Binary\/([^/?#]+)$/);
  const raw = match?.[1];
  if (!raw) return undefined;
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (!id || id.includes("/") || id.includes("..") || id.includes("\\")) return undefined;
  return id;
}

export function textFromBinary(contentType: string | undefined, data: string | undefined, limit = 8000): {
  text?: string;
  truncated: boolean;
  omitted?: string;
} {
  if (!data) return { truncated: false };
  const type = (contentType || "").toLowerCase();
  const textual =
    type.startsWith("text/") ||
    type.includes("xml") ||
    type.includes("html") ||
    type.includes("json") ||
    type.includes("rtf");
  if (!textual) {
    const bytes = Buffer.from(data, "base64");
    return { truncated: false, omitted: `binary content (${contentType || "unknown type"}, ${bytes.length} bytes) was not inlined` };
  }
  const decoded = Buffer.from(data, "base64").toString("utf8");
  const plain = type.includes("html") || type.includes("xml") ? stripTags(decoded) : decoded;
  if (plain.length <= limit) return { text: plain.trim(), truncated: false };
  return { text: `${plain.slice(0, limit).trim()}…`, truncated: true };
}

function stripTags(value: string): string {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function ranges(value: unknown): ReferenceRangeSummary[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((range) => {
    const low = quantity(range.low);
    const high = quantity(range.high);
    const text =
      stringOf(range.text) ||
      (low || high
        ? [low ? formatQuantity(low) : undefined, high ? formatQuantity(high) : undefined].filter(Boolean).join(" – ")
        : undefined);
    return { text, low, high };
  });
}

function formatQuantity(quantity: QuantitySummary): string {
  return [quantity.comparator, quantity.value, quantity.unit || quantity.code].filter((part) => part !== undefined && part !== "").join(" ");
}

function valueOf(resource: Json): QuantitySummary | { text: string } | undefined {
  const quantityValue = quantity(resource.valueQuantity);
  if (quantityValue) return quantityValue;
  const text =
    stringOf(resource.valueString) ||
    conceptText(resource.valueCodeableConcept) ||
    (typeof resource.valueInteger === "number" ? String(resource.valueInteger) : undefined) ||
    (typeof resource.valueBoolean === "boolean" ? String(resource.valueBoolean) : undefined);
  return text ? { text } : undefined;
}

function quantity(value: unknown): QuantitySummary | undefined {
  if (!isRecord(value)) return undefined;
  const numeric = typeof value.value === "number" || typeof value.value === "string" ? value.value : undefined;
  const result: QuantitySummary = {};
  if (numeric !== undefined) result.value = numeric;
  const unit = stringOf(value.unit);
  const system = stringOf(value.system);
  const code = stringOf(value.code);
  const comparator = stringOf(value.comparator);
  if (unit) result.unit = unit;
  if (system) result.system = system;
  if (code) result.code = code;
  if (comparator) result.comparator = comparator;
  return Object.keys(result).length > 0 ? result : undefined;
}

function effectiveOf(resource: Json): string | undefined {
  return (
    stringOf(resource.effectiveDateTime) ||
    (isRecord(resource.effectivePeriod) ? stringOf(resource.effectivePeriod.start) : undefined)
  );
}

function concepts(value: unknown): CodingSummary[] {
  if (Array.isArray(value)) return value.flatMap((item) => codings(item));
  return codings(value);
}

function codings(value: unknown): CodingSummary[] {
  if (!isRecord(value)) return [];
  const list = Array.isArray(value.coding) ? value.coding : [];
  const coded = list.filter(isRecord).map((coding) => ({
    system: stringOf(coding.system),
    code: stringOf(coding.code),
    display: stringOf(coding.display),
  }));
  if (coded.length === 0 && stringOf(value.text)) return [{ display: stringOf(value.text) }];
  return coded;
}

function conceptText(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  if (stringOf(value.text)) return stringOf(value.text);
  const coding = Array.isArray(value.coding) ? value.coding.find(isRecord) : undefined;
  if (coding) return stringOf(coding.display) || stringOf(coding.code);
  return stringOf(value.display);
}

function referenceDisplay(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  return stringOf(value.display) || stringOf(value.reference);
}

function patientName(value: unknown): string | undefined {
  const name = Array.isArray(value) ? value.find(isRecord) : undefined;
  if (!name) return undefined;
  if (stringOf(name.text)) return stringOf(name.text);
  const given = Array.isArray(name.given) ? name.given.filter((item): item is string => typeof item === "string") : [];
  const family = stringOf(name.family);
  const combined = [...given, family].filter(Boolean).join(" ");
  return combined || undefined;
}

function idOf(resource: Json): string {
  const id = stringOf(resource.id);
  if (!id) throw new Error("FHIR resource is missing an id");
  return id;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Json {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
