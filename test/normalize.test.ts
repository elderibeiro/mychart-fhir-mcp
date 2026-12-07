import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { binaryIdFrom, normalizeResource, relevantDate, textFromBinary, withinRange } from "../src/fhir/normalize.js";
import { buildSearchParams } from "../src/fhir/queries.js";

const resources = JSON.parse(await readFile(new URL("./fixtures/resources.json", import.meta.url), "utf8")) as Record<
  string,
  unknown
>;

test("normalizes labs with units and reference ranges and omits patient address", () => {
  const lab = normalizeResource(resources.observation);
  assert.equal(lab?.resourceType, "Observation");
  if (lab?.resourceType !== "Observation") return;
  assert.equal(lab.name, "Hemoglobin");
  assert.deepEqual(lab.value, {
    value: 13.4,
    unit: "g/dL",
    system: "http://unitsofmeasure.org",
    code: "g/dL",
  });
  assert.equal(lab.referenceRanges[0]?.low?.value, 12);
  assert.match(lab.referenceRanges[0]?.text ?? "", /12/);
  assert.equal(lab.interpretations[0], "Normal");

  const vital = normalizeResource(resources.vital);
  if (vital?.resourceType !== "Observation") throw new Error("expected vital");
  assert.equal(vital.components?.length, 2);
  assert.equal(vital.components?.[0]?.value && "value" in vital.components[0].value ? vital.components[0].value.value : undefined, 118);

  const patient = normalizeResource(resources.patient);
  assert.equal(patient?.resourceType, "Patient");
  if (patient?.resourceType !== "Patient") return;
  assert.equal(patient.name, "Example Patient");
  assert.equal("address" in patient, false);
  assert.equal(JSON.stringify(patient).includes("555-0100"), false);
  assert.equal(JSON.stringify(patient).includes("do-not-copy"), false);
});

test("normalizes the other read resources and their relevant dates", () => {
  const medication = normalizeResource(resources.medication);
  assert.equal(medication && relevantDate(medication), "2026-11-15");
  const condition = normalizeResource(resources.condition);
  assert.equal(condition && relevantDate(condition), "2026-11-20");
  const allergy = normalizeResource(resources.allergy);
  if (allergy?.resourceType !== "AllergyIntolerance") throw new Error("allergy");
  assert.deepEqual(allergy.reactions, ["Sneezing"]);
  const document = normalizeResource(resources.document);
  if (document?.resourceType !== "DocumentReference") throw new Error("document");
  assert.equal(document.contents[0]?.binaryId, "note-1");
  assert.equal(binaryIdFrom("Binary/abc%2Fdef"), undefined);
  assert.equal(withinRange("2026-11-02T15:00:00Z", "2026-11-01", "2026-11-30"), true);
  assert.equal(withinRange("2026-10-01", "2026-11-01"), false);
  assert.equal(withinRange(undefined, "2026-11-01"), "undated");
});

test("document text is decoded for html and omitted for images", () => {
  const html = Buffer.from("<p>Example <b>note</b></p><script>secret()</script>", "utf8").toString("base64");
  const text = textFromBinary("text/html", html);
  assert.match(text.text ?? "", /Example note/);
  assert.doesNotMatch(text.text ?? "", /secret/);
  const image = textFromBinary("application/pdf", Buffer.from("not-a-real-pdf").toString("base64"));
  assert.equal(image.text, undefined);
  assert.match(image.omitted ?? "", /not inlined/);
});

test("search parameters follow Epic's patient read contracts", () => {
  const labs = buildSearchParams({ section: "labs", patientId: "patient-1", since: "2026-11-01", count: 50 });
  assert.equal(labs.resourceType, "Observation");
  assert.equal(labs.params.get("category"), "laboratory");
  assert.equal(labs.params.get("patient"), "patient-1");
  assert.deepEqual(labs.params.getAll("date"), ["ge2026-11-01"]);
  const vitals = buildSearchParams({ section: "vitals", patientId: "patient-1", count: 10 });
  assert.equal(vitals.params.get("category"), "vital-signs");
  const meds = buildSearchParams({ section: "medications", patientId: "patient-1", since: "2026-11-01", count: 10 });
  assert.equal(meds.params.get("authoredon"), "ge2026-11-01");
  const orders = buildSearchParams({ section: "procedures", patientId: "patient-1", count: 10 });
  assert.equal(orders.params.get("category"), "http://snomed.info/sct|103693007");
  const notes = buildSearchParams({ section: "clinicalNotes", patientId: "patient-1", count: 10 });
  assert.equal(notes.params.get("category"), "clinical-note");
});
