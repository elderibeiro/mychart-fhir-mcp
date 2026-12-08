#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { toJson } from "./json.js";
import { dataHome } from "./paths.js";
import {
  beginConnect,
  completeConnect,
  connectionStatus,
  disconnectOrg,
  readDocument,
  readPatient,
  readSection,
  refreshOrgs,
  searchOrgs,
  whatsNew,
  type AppContext,
} from "./service.js";
import type { SectionName } from "./types.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Calendar date, YYYY-MM-DD");
const connectionId = z.string().optional().describe("Organization id from search_organizations. Optional when only one health system is connected.");
const limit = z.number().int().min(1).max(200).optional().describe("Maximum number of resources to return. Defaults to 50.");

export function createMcpServer(ctx: AppContext = { home: dataHome() }): McpServer {
  const server = new McpServer({
    name: "mychart-fhir",
    version: "0.1.0",
  });

  server.registerTool(
    "search_organizations",
    {
      title: "Search Epic organizations",
      description:
        "Search Epic's cached public FHIR endpoint directory by health-system name, city, or state. Includes the Epic sandbox. Downloads the directory into the local cache when it is missing or older than a week. Returns FHIR base URLs only, never patient data.",
      inputSchema: {
        query: z.string().optional().describe("Name, city, state, or URL fragment. Omit to return the sandbox and cache stats."),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query, limit: resultLimit }) => tool(() => searchOrgs(ctx, query ?? "", resultLimit ?? 20)),
  );

  server.registerTool(
    "refresh_directory",
    {
      title: "Refresh Epic organization directory",
      description:
        "Download Epic's public user-access brands bundle (falling back to the R4 endpoint bundle) and cache it locally. Epic asks apps not to query open.epic.com on every request.",
      inputSchema: {},
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false },
    },
    async () => tool(() => refreshOrgs(ctx)),
  );

  server.registerTool(
    "start_connect",
    {
      title: "Start MyChart sign-in",
      description:
        "Start a standalone SMART on FHIR patient launch for one organization. Opens the health system's own MyChart page in a browser when possible. A loopback redirect is received directly. An https redirect is forwarded by the static callback page to the loopback listener in this process. Read-only scopes only. The access token is stored encrypted on this machine. Call connection_status after the patient finishes signing in, or pass wait=true to block until then.",
      inputSchema: {
        organizationId: z.string().describe("Id from search_organizations, or epic-sandbox."),
        wait: z.boolean().optional().describe("Wait until MyChart redirects back. Defaults to false so the authorization URL can be shown first."),
        openBrowser: z.boolean().optional().describe("Open the MyChart page in the local browser. Defaults to true."),
      },
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false },
    },
    async ({ organizationId, wait, openBrowser }) =>
      tool(() => beginConnect(ctx, organizationId, { wait: wait ?? false, openBrowser: openBrowser ?? true })),
  );

  server.registerTool(
    "complete_connect",
    {
      title: "Complete MyChart sign-in from a callback URL",
      description:
        "Finish sign-in by pasting the full redirect URL (it contains a one-time code and the state value). Accepts the loopback URL or the https Pages callback URL.",
      inputSchema: {
        callbackUrl: z.string().describe("The full redirect URL from the browser address bar after MyChart signs in."),
      },
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false },
    },
    async ({ callbackUrl }) => tool(() => completeConnect(ctx, callbackUrl)),
  );

  server.registerTool(
    "connection_status",
    {
      title: "Connection status",
      description:
        "List health systems connected on this machine. Tokens are not included. hasRefreshToken is false for public clients, which must sign in again after the access token expires.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => tool(() => connectionStatus(ctx)),
  );

  server.registerTool(
    "disconnect",
    {
      title: "Disconnect a health system",
      description:
        "Delete the local tokens for one organization, or for every organization when organizationId is omitted. If the SMART configuration advertised a revocation endpoint, the refresh token is revoked there too. The patient should also remove the app inside MyChart; Epic's sandbox does not advertise revocation.",
      inputSchema: {
        organizationId: z.string().optional().describe("Organization id to disconnect. Omit to disconnect every local connection."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ organizationId }) => tool(() => disconnectOrg(ctx, organizationId)),
  );

  server.registerTool(
    "get_patient",
    {
      title: "Read the signed-in patient",
      description: "Read the patient's own Patient resource: name, birth date, and gender. Address and phone are not returned.",
      inputSchema: { connectionId },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => tool(() => readPatient(ctx, args.connectionId)),
  );

  registerRead(server, ctx, "list_observations", "List labs or vitals", "Read Observation resources. Epic requires a category: laboratory for labs, vital-signs for vitals. Results include units and reference ranges when Epic sends them.", {
    category: z.enum(["laboratory", "vital-signs"]).describe("laboratory selects Observation (Labs). vital-signs selects Observation (Vital Signs)."),
  }, (args) => readSection(ctx, { section: args.category === "laboratory" ? "labs" : "vitals", connectionId: args.connectionId, since: args.since, until: args.until, limit: args.limit }));

  registerSimple(server, ctx, "list_medications", "List medications", "Read MedicationRequest resources for the signed-in patient.", "medications");
  registerSimple(server, ctx, "list_conditions", "List problems", "Read problem-list Condition resources.", "conditions");
  registerSimple(server, ctx, "list_allergies", "List allergies", "Read AllergyIntolerance resources.", "allergies");
  registerSimple(server, ctx, "list_immunizations", "List immunizations", "Read Immunization resources.", "immunizations");
  registerSimple(server, ctx, "list_procedures", "List procedures", "Read procedure orders and surgeries.", "procedures");
  registerSimple(server, ctx, "list_encounters", "List encounters", "Read patient-chart Encounter resources. Epic returns outpatient encounters after check-in.", "encounters");
  registerSimple(server, ctx, "list_diagnostic_reports", "List diagnostic reports", "Read DiagnosticReport results.", "diagnosticReports");
  server.registerTool(
    "list_documents",
    {
      title: "List documents",
      description:
        "Read clinical-note and lab DocumentReference resources. Epic routes clinical notes with category clinical-note. Lab narratives are requested without that category.",
      inputSchema: { connectionId, since: date.optional(), until: date.optional(), limit },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) =>
      tool(async () => {
        const notes = await readSection(ctx, {
          section: "clinicalNotes",
          connectionId: args.connectionId,
          since: args.since,
          until: args.until,
          limit: args.limit,
        });
        const labs = await readSection(ctx, {
          section: "labDocuments",
          connectionId: args.connectionId,
          since: args.since,
          until: args.until,
          limit: args.limit,
        }).catch((error: unknown) => ({
          connection: notes.connection,
          items: [],
          truncated: false,
          error: error instanceof Error ? error.message : String(error),
        }));
        const seen = new Set(notes.items.map((item) => item.id));
        const items = [...notes.items, ...labs.items.filter((item) => !seen.has(item.id))];
        return {
          connection: notes.connection,
          items,
          truncated: notes.truncated || labs.truncated,
          labDocumentError: "error" in labs ? labs.error : undefined,
        };
      }),
  );

  server.registerTool(
    "get_document",
    {
      title: "Read one document",
      description:
        "Read a DocumentReference by id and, when it points at a Binary note, return the text of HTML, RTF, or plain text. Other file types are described but not inlined.",
      inputSchema: {
        documentId: z.string(),
        connectionId,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => tool(() => readDocument(ctx, args.documentId, args.connectionId)),
  );

  server.registerTool(
    "whats_new",
    {
      title: "What is new since a date",
      description:
        "Read labs, vitals, medications, problems, encounter diagnoses, allergies, immunizations, procedures, surgeries, encounters, diagnostic reports, and clinical notes dated on or after the given day. This is the monthly check. A section that Epic rejects is reported under errors and does not block the others.",
      inputSchema: {
        since: date,
        until: date.optional(),
        connectionId,
        limitPerSection: limit,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) =>
      tool(() =>
        whatsNew(ctx, {
          since: args.since,
          until: args.until,
          connectionId: args.connectionId,
          limitPerSection: args.limitPerSection,
        }),
      ),
  );

  return server;
}

function registerSimple(
  server: McpServer,
  ctx: AppContext,
  name: string,
  title: string,
  description: string,
  section: SectionName,
): void {
  registerRead(server, ctx, name, title, description, {}, (args) =>
    readSection(ctx, {
      section: name === "list_procedures" ? "procedures" : section,
      connectionId: args.connectionId,
      since: args.since,
      until: args.until,
      limit: args.limit,
    }),
  );
  if (name === "list_procedures") {
    server.registerTool(
      "list_surgeries",
      {
        title: "List surgeries",
        description: "Read Procedure (Surgeries) resources. Epic selects this sub-API with SNOMED 387713003.",
        inputSchema: { connectionId, since: date.optional(), until: date.optional(), limit },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      async (args) =>
        tool(() =>
          readSection(ctx, {
            section: "surgeries",
            connectionId: args.connectionId,
            since: args.since,
            until: args.until,
            limit: args.limit,
          }),
        ),
    );
  }
}

function registerRead(
  server: McpServer,
  _ctx: AppContext,
  name: string,
  title: string,
  description: string,
  extra: Record<string, z.ZodTypeAny>,
  run: (args: {
    connectionId?: string;
    since?: string;
    until?: string;
    limit?: number;
    category?: "laboratory" | "vital-signs";
  }) => Promise<unknown>,
): void {
  server.registerTool(
    name,
    {
      title,
      description,
      inputSchema: {
        ...extra,
        connectionId,
        since: date.optional().describe("Include resources on or after this day when the FHIR API supports a date search."),
        until: date.optional(),
        limit,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => tool(() => run(args as never)),
  );
}

async function tool(run: () => Promise<unknown>) {
  try {
    const value = await run();
    return { content: [{ type: "text" as const, text: toJson(value) }] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text" as const, text: message }] };
  }
}

async function main(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isMain = Boolean(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href);
if (isMain) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
