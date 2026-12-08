#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { toJson } from "./json.js";
import { dataHome, DEFAULT_LOOPBACK_PORT } from "./paths.js";
import { redirectUriFor, writeDefaultConfig } from "./config.js";
import {
  beginConnect,
  completeConnect,
  connectionStatus,
  disconnectOrg,
  pendingCompletion,
  readDocument,
  readPatient,
  readSection,
  refreshOrgs,
  searchOrgs,
  setClientSecret,
  whatsNew,
  writeExport,
  type AppContext,
} from "./service.js";
import type { SectionName } from "./types.js";

const FETCH_SECTIONS: Record<string, SectionName | "both-procedures"> = {
  labs: "labs",
  vitals: "vitals",
  medications: "medications",
  conditions: "conditions",
  allergies: "allergies",
  immunizations: "immunizations",
  procedures: "both-procedures",
  encounters: "encounters",
  reports: "diagnosticReports",
  documents: "clinicalNotes",
};

export async function run(argv: string[], ctx: AppContext = { home: dataHome() }): Promise<number> {
  const [command, sub, ...rest] = argv;
  try {
    if (!command || command === "help" || command === "--help" || command === "-h") {
      process.stdout.write(helpText());
      return 0;
    }
    if (command === "config" && sub === "init") {
      const file = await writeDefaultConfig(ctx.home);
      process.stdout.write(toJson({ config: file }) + "\n");
      return 0;
    }
    if (command === "config" && sub === "show") {
      const { loadConfig } = await import("./config.js");
      const { readVault } = await import("./store/vault.js");
      const { loadMasterKey } = await import("./store/key.js");
      const config = await loadConfig(ctx.home);
      const { key, backend } = await loadMasterKey(ctx.home);
      const vault = await readVault(ctx.home, key);
      process.stdout.write(
        toJson({
          home: ctx.home,
          keyBackend: backend,
          redirectUri: config.redirectUri,
          sandboxRedirectUri: redirectUriFor(config, "sandbox"),
          productionRedirectUri: redirectUriFor(config, "production"),
          loopbackPort: config.loopbackPort ?? DEFAULT_LOOPBACK_PORT,
          authMode: config.authMode,
          tokenAuthMethod: config.tokenAuthMethod,
          sandboxClientId: config.sandboxClientId ?? config.clientId ?? "",
          productionClientId: config.productionClientId ?? config.clientId ?? "",
          sandboxClientSecret: vault.sandboxClientSecret ? "stored" : "missing",
          productionClientSecret: vault.productionClientSecret ? "stored" : "missing",
          directoryUrl: config.directoryUrl,
        }) + "\n",
      );
      return 0;
    }
    if (command === "config" && sub === "set-secret") {
      const which = rest[0];
      if (which !== "sandbox" && which !== "production") {
        throw new Error("Usage: mychart-fhir config set-secret <sandbox|production>");
      }
      const secret = await readSecret();
      await setClientSecret(ctx, which, secret);
      process.stdout.write(toJson({ stored: which, location: "encrypted local vault" }) + "\n");
      return 0;
    }
    if (command === "orgs" && sub === "refresh") {
      process.stderr.write("Downloading the Epic endpoint directory. The brands bundle is large.\n");
      process.stdout.write(toJson(await refreshOrgs(ctx)) + "\n");
      return 0;
    }
    if (command === "orgs" && sub === "search") {
      const query = rest.filter((item) => !item.startsWith("--")).join(" ");
      process.stdout.write(toJson(await searchOrgs(ctx, query, flagNumber(rest, "--limit") ?? 20)) + "\n");
      return 0;
    }
    if (command === "connect") {
      const flags = [sub, ...rest].filter((item): item is string => Boolean(item));
      const pasted = flagValue(flags, "--callback-url");
      if (pasted) {
        process.stdout.write(toJson(await completeConnect(ctx, pasted)) + "\n");
        return 0;
      }
      const org = flagValue(flags, "--org");
      if (!org) throw new Error("Usage: mychart-fhir connect --org <organization-id>");
      const noBrowser = flags.includes("--no-browser");
      const result = await beginConnect(ctx, org, {
        wait: false,
        openBrowser: !noBrowser,
        timeoutMs: (flagNumber(flags, "--timeout") ?? 600) * 1000,
      });
      process.stderr.write(`${result.authorizationUrl}\n`);
      const redirect = new URL(result.authorizationUrl).searchParams.get("redirect_uri") ?? "";
      if (redirect.startsWith("https:")) {
        process.stderr.write(
          "This sign-in uses an https redirect. Leave this process running so it can receive the code forwarded to 127.0.0.1.\n",
        );
      }
      if (noBrowser || flags.includes("--no-wait")) {
        process.stderr.write(
          "Waiting for the sign-in redirect. This process is the loopback listener and stays running until the redirect arrives or the timeout elapses.\n",
        );
      }
      const completion = pendingCompletion();
      if (!completion) {
        process.stdout.write(toJson(result) + "\n");
        return 0;
      }
      const connection = await completion;
      process.stdout.write(toJson({ ...result, status: "connected", connection }) + "\n");
      return 0;
    }
    if (command === "status") {
      process.stdout.write(toJson(await connectionStatus(ctx)) + "\n");
      return 0;
    }
    if (command === "disconnect") {
      const flags = [sub, ...rest].filter((item): item is string => Boolean(item));
      process.stdout.write(toJson(await disconnectOrg(ctx, flagValue(flags, "--org"))) + "\n");
      return 0;
    }
    if (command === "fetch") {
      const kind = sub;
      const flags = rest;
      if (kind === "patient") {
        process.stdout.write(toJson(await readPatient(ctx, flagValue(flags, "--org"))) + "\n");
        return 0;
      }
      if (!kind || !(kind in FETCH_SECTIONS)) {
        throw new Error(
          `Usage: mychart-fhir fetch <patient|${Object.keys(FETCH_SECTIONS).join("|")}> [--since YYYY-MM-DD] [--org id]`,
        );
      }
      const section = FETCH_SECTIONS[kind]!;
      if (kind === "documents" && flagValue(flags, "--id")) {
        process.stdout.write(
          toJson(await readDocument(ctx, flagValue(flags, "--id")!, flagValue(flags, "--org"))) + "\n",
        );
        return 0;
      }
      if (section === "both-procedures") {
        const orders = await readSection(ctx, sectionArgs("procedures", flags));
        const surgeries = await readSection(ctx, sectionArgs("surgeries", flags));
        process.stdout.write(toJson({ orders, surgeries }) + "\n");
        return 0;
      }
      process.stdout.write(toJson(await readSection(ctx, sectionArgs(section, flags))) + "\n");
      return 0;
    }
    if (command === "whats-new" || command === "export") {
      const flags = [sub, ...rest].filter((item): item is string => Boolean(item));
      const since = flagValue(flags, "--since");
      if (!since) throw new Error(`Usage: mychart-fhir ${command} --since YYYY-MM-DD [--org id] [--out file]`);
      const report = await whatsNew(ctx, {
        since,
        until: flagValue(flags, "--until"),
        connectionId: flagValue(flags, "--org"),
        limitPerSection: flagNumber(flags, "--limit"),
      });
      const out = flagValue(flags, "--out");
      if (out || command === "export") {
        const file = out || "mychart-export.json";
        await writeExport(file, report);
        process.stderr.write(`Wrote ${file} with mode 600. It contains health data. Do not commit it.\n`);
        process.stdout.write(toJson({ file, since, errors: report.errors.length }) + "\n");
        return 0;
      }
      process.stdout.write(toJson(report) + "\n");
      return 0;
    }
    throw new Error(`Unknown command ${command}. Run mychart-fhir help.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    return 1;
  }
}

function sectionArgs(section: SectionName, flags: string[]) {
  return {
    section,
    connectionId: flagValue(flags, "--org"),
    since: flagValue(flags, "--since"),
    until: flagValue(flags, "--until"),
    limit: flagNumber(flags, "--limit"),
  };
}

async function readSecret(): Promise<string> {
  if (process.env.MYCHART_FHIR_CLIENT_SECRET) return process.env.MYCHART_FHIR_CLIENT_SECRET;
  if (process.stdin.isTTY) {
    process.stderr.write("Paste the client secret and press Enter. It is not stored in the command line.\n");
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const line = Buffer.concat(chunks).toString("utf8").split(/\r?\n/).find((item) => item.trim()) ?? "";
  return line.trim();
}

function flagValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  return args[index + 1];
}

function flagNumber(args: string[], name: string): number | undefined {
  const value = flagValue(args, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function helpText(): string {
  return `mychart-fhir — read your own Epic MyChart record (SMART on FHIR, read-only)

  config init
  config show
  config set-secret <sandbox|production>
  orgs refresh
  orgs search <name>
  connect --org <organization-id> [--no-browser] [--no-wait] [--timeout seconds]
  connect --callback-url <redirect-url>
  status
  disconnect [--org <organization-id>]
  fetch patient [--org id]
  fetch <labs|vitals|medications|conditions|allergies|immunizations|procedures|encounters|reports|documents>
        [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--org id] [--limit n]
  fetch documents --id <document-id>
  whats-new --since YYYY-MM-DD [--until YYYY-MM-DD] [--org id] [--out file]
  export --since YYYY-MM-DD --out file [--org id]

connect prints the MyChart URL and keeps listening until the redirect arrives.
--no-browser skips opening a browser. --no-wait does not exit early: this process
is the loopback listener. --callback-url accepts the loopback URL or the https
Pages URL (code and state query parameters).

Data and tokens stay under MYCHART_FHIR_HOME (default ~/.mychart-fhir).
The MCP server is \`mychart-fhir-mcp\` (stdio).
`;
}

const isMain = Boolean(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href);
if (isMain) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${message}\n`);
      process.exit(1);
    },
  );
}
