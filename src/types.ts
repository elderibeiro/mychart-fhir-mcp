export type AuthMode = "public" | "confidential";
export type TokenAuthMethod = "client_secret_basic" | "client_secret_post";
export type EnvironmentName = "sandbox" | "production";

export type AppConfig = {
  sandboxClientId?: string;
  productionClientId?: string;
  /** Used when the environment-specific client id is blank. */
  clientId?: string;
  redirectUri: string;
  /** Used for sandbox organizations when set. Otherwise `redirectUri`. */
  sandboxRedirectUri?: string;
  /** Used for production organizations when set. Otherwise `redirectUri`. */
  productionRedirectUri?: string;
  /**
   * Loopback port the https callback page forwards to.
   * Used only when the redirect Epic sees is https. Default 8787.
   */
  loopbackPort?: number;
  authMode: AuthMode;
  tokenAuthMethod: TokenAuthMethod;
  directoryUrl: string;
  fallbackDirectoryUrl: string;
  directoryMaxAgeHours: number;
};

export type OrganizationHit = {
  id: string;
  name: string;
  fhirBaseUrl: string;
  environment: EnvironmentName;
  states: string[];
  city?: string;
  matchedFacility?: string;
  source: "built-in" | "brands" | "r4-endpoints";
};

export type DirectoryRecord = {
  id: string;
  brandId: string;
  name: string;
  brandName: string;
  kind: "brand" | "facility";
  fhirBaseUrl: string;
  states: string[];
  city?: string;
  source: "brands" | "r4-endpoints";
};

export type DirectoryIndex = {
  version: 1;
  fetchedAt: string;
  sourceUrl: string;
  sourceTimestamp?: string;
  records: DirectoryRecord[];
};

export type SmartEndpoints = {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  codeChallengeMethods: string[];
  capabilities: string[];
};

export type Connection = {
  id: string;
  orgName: string;
  fhirBaseUrl: string;
  environment: EnvironmentName;
  patientId?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
  scope?: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  clientId: string;
  authMode: AuthMode;
  tokenAuthMethod: TokenAuthMethod;
  obtainedAt: string;
  needsReauth: boolean;
  lastError?: string;
};

export type PendingAuth = {
  state: string;
  codeVerifier: string;
  organizationId: string;
  orgName: string;
  fhirBaseUrl: string;
  environment: EnvironmentName;
  redirectUri: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  clientId: string;
  authMode: AuthMode;
  tokenAuthMethod: TokenAuthMethod;
  scope: string;
  createdAt: string;
};

export type Vault = {
  version: 1;
  sandboxClientSecret?: string;
  productionClientSecret?: string;
  connections: Record<string, Connection>;
  pending?: PendingAuth;
  lastAuthError?: { message: string; at: string };
};

export type PublicConnection = {
  id: string;
  orgName: string;
  fhirBaseUrl: string;
  environment: EnvironmentName;
  patientId?: string;
  expiresAt?: string;
  scope?: string;
  hasRefreshToken: boolean;
  authMode: AuthMode;
  needsReauth: boolean;
  obtainedAt: string;
  lastError?: string;
};

export type CodingSummary = {
  system?: string;
  code?: string;
  display?: string;
};

export type QuantitySummary = {
  value?: number | string;
  unit?: string;
  system?: string;
  code?: string;
  comparator?: string;
};

export type ReferenceRangeSummary = {
  text?: string;
  low?: QuantitySummary;
  high?: QuantitySummary;
};

export type ObservationSummary = {
  resourceType: "Observation";
  id: string;
  category?: string;
  name?: string;
  codes: CodingSummary[];
  status?: string;
  effective?: string;
  issued?: string;
  value?: QuantitySummary | { text: string };
  components?: Array<{
    name?: string;
    codes: CodingSummary[];
    value?: QuantitySummary | { text: string };
  }>;
  referenceRanges: ReferenceRangeSummary[];
  interpretations: string[];
};

export type MedicationSummary = {
  resourceType: "MedicationRequest";
  id: string;
  status?: string;
  intent?: string;
  name?: string;
  codes: CodingSummary[];
  authoredOn?: string;
  requester?: string;
  dosage: string[];
  categories: string[];
};

export type ConditionSummary = {
  resourceType: "Condition";
  id: string;
  name?: string;
  codes: CodingSummary[];
  clinicalStatus?: string;
  verificationStatus?: string;
  categories: string[];
  onset?: string;
  recordedDate?: string;
  abatement?: string;
};

export type AllergySummary = {
  resourceType: "AllergyIntolerance";
  id: string;
  name?: string;
  codes: CodingSummary[];
  clinicalStatus?: string;
  verificationStatus?: string;
  type?: string;
  criticality?: string;
  categories: string[];
  recordedDate?: string;
  onset?: string;
  reactions: string[];
};

export type ImmunizationSummary = {
  resourceType: "Immunization";
  id: string;
  name?: string;
  codes: CodingSummary[];
  status?: string;
  occurrence?: string;
  primarySource?: boolean;
};

export type ProcedureSummary = {
  resourceType: "Procedure";
  id: string;
  name?: string;
  codes: CodingSummary[];
  status?: string;
  performed?: string;
  category?: string;
};

export type EncounterSummary = {
  resourceType: "Encounter";
  id: string;
  status?: string;
  class?: string;
  types: string[];
  periodStart?: string;
  periodEnd?: string;
  serviceProvider?: string;
  reason?: string;
};

export type DiagnosticReportSummary = {
  resourceType: "DiagnosticReport";
  id: string;
  name?: string;
  codes: CodingSummary[];
  status?: string;
  category?: string;
  effective?: string;
  issued?: string;
  conclusion?: string;
  resultDisplays: string[];
};

export type DocumentSummary = {
  resourceType: "DocumentReference";
  id: string;
  status?: string;
  type?: string;
  categories: string[];
  date?: string;
  description?: string;
  authors: string[];
  contents: Array<{
    contentType?: string;
    title?: string;
    binaryId?: string;
  }>;
};

export type PatientSummary = {
  resourceType: "Patient";
  id: string;
  name?: string;
  birthDate?: string;
  gender?: string;
};

export type Normalized =
  | ObservationSummary
  | MedicationSummary
  | ConditionSummary
  | AllergySummary
  | ImmunizationSummary
  | ProcedureSummary
  | EncounterSummary
  | DiagnosticReportSummary
  | DocumentSummary
  | PatientSummary;

export type SectionName =
  | "labs"
  | "vitals"
  | "medications"
  | "conditions"
  | "encounterDiagnoses"
  | "allergies"
  | "immunizations"
  | "procedures"
  | "surgeries"
  | "encounters"
  | "diagnosticReports"
  | "clinicalNotes"
  | "labDocuments";
