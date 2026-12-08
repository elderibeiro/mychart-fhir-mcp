# mychart-fhir-mcp

Self-hosted MCP server and CLI that lets an assistant read **your own** Epic MyChart chart. Sign-in happens on the health system's MyChart page. The app uses Epic's patient-facing SMART on FHIR (R4) API, requests read scopes only, and keeps tokens on your machine.

This repository does not contain a client ID, a client secret, or anyone's health data. You register your own app at [fhir.epic.com](https://fhir.epic.com/).

## What this is, and what Epic has announced

Epic publishes a documentation-only MCP server at `https://mcp.open.epic.com` (Streamable HTTP). Its tools, `search_documents` and `get_document`, search Epic on FHIR specifications, tutorials, and FAQs. That server does not serve a patient's chart. This project is the piece that does, after you authorize it.

Epic has also described **incoming** Agent Factory Connectors. As of Epic's pre-release note dated 18 November 2026, those connectors are still under development and the details can change. Epic says it will host MCP tools that expose its USCDI v5 FHIR R4 APIs, starting in a **backend** (app-level) context, with pilots by the end of 2026 and broader availability targeted for the end of Q1 2027. That is a health-system integration, not a patient signing in to MyChart on their own computer.

This project is the patient-authorized, self-hosted alternative you can run now: standalone SMART launch, your Epic app registration, your laptop, read-only.

## Privacy

- OAuth uses authorization code plus PKCE. The health system sees the MyChart password. This program does not.
- Tokens and the client secret are encrypted at rest (AES-256-GCM). The key goes in the OS keychain when `security` or `secret-tool` is available, otherwise in a mode-`600` file under the data directory.
- Disconnect deletes the local tokens. Also remove the app in MyChart. Epic's sandbox SMART configuration does not advertise a revocation endpoint, so local delete is not the same as Epic-side revoke.
- Chart JSON is returned to the assistant you attached, and `export` writes a file. It is not uploaded by this program. Your assistant vendor may log tool results.
- The organization directory is Epic's public list of FHIR base URLs. It is cached locally. Epic asks apps not to query `open.epic.com` on every request.

See [SECURITY.md](SECURITY.md). The public terms and privacy notice is [https://elderibeiro.github.io/mychart-fhir-mcp/terms/](https://elderibeiro.github.io/mychart-fhir-mcp/terms/).

## Disclaimer

This project is not affiliated with, endorsed by, or supported by Epic Systems Corporation. Epic, MyChart, and other product names are trademarks of their owners.

This is not medical advice and not a medical device. FHIR responses can be incomplete or filtered by the health system. Do not use this for emergency decisions. Call emergency services or your clinician for medical care.

## Install

Node.js 22 or newer.

```bash
npm ci
npm run build
```

Data lives in `MYCHART_FHIR_HOME`, or `~/.mychart-fhir` if that is unset.

```bash
export MYCHART_FHIR_HOME="$HOME/.mychart-fhir"
node dist/cli.js config init
```

You can also run the TypeScript entry points with `npx tsx src/cli.ts` and `npx tsx src/mcp.ts` without building.

## Register the Epic app

Do this yourself. Nothing in this repo can create the client ID.

1. Create an account at [fhir.epic.com](https://fhir.epic.com/) and open **Build Apps**.
2. Create an app. Do not put "Epic" in the name.
3. Primary user: **Patients**. FHIR version: **R4**. SMART on FHIR version: **v1** (Epic still has customers that only return v1 scopes; this client requests v1 `.read` scopes).
4. Incoming APIs: **read and search only**, R4, from the USCDI lists Epic documents for automatic distribution. Select:
   - Patient.Read (R4)
   - Observation.Read and Observation.Search (Labs) (R4)
   - Observation.Read and Observation.Search (Vitals) (R4)
   - Condition.Read and Condition.Search (Problems) (R4)
   - Condition.Read and Condition.Search (Encounter Diagnosis) (R4)
   - MedicationRequest.Read and MedicationRequest.Search (Signed Medication Order) (R4). Epic's current name for the orders API. The older USCDI appendix called a similar API MedicationRequest.Search (Orders).
   - Medication.Read and Medication.Search (R4), optional, for medication displays that are references
   - AllergyIntolerance.Read and AllergyIntolerance.Search (Patient Chart) (R4)
   - Immunization.Read and Immunization.Search (Patient Chart) (R4)
   - Procedure.Read and Procedure.Search (Orders) (R4)
   - Procedure.Read and Procedure.Search (Surgeries) (R4)
   - Encounter.Read and Encounter.Search (Patient Chart) (R4)
   - DiagnosticReport.Read and DiagnosticReport.Search (Results) (R4)
   - DocumentReference.Read and DocumentReference.Search (Clinical Notes) (R4)
   - DocumentReference.Read and DocumentReference.Search (Labs) (R4)
   - Binary.Read (Clinical Notes) (R4)
   - Binary.Read (Labs) (R4), if you want note or result text rather than metadata only
5. Do not select Create, Update, or Delete.
6. Redirect URIs. Register both of these on the app, exactly as written:
   - Sandbox and local development: `http://127.0.0.1:8787/callback`
   - Production: `https://elderibeiro.github.io/mychart-fhir-mcp/callback/`

   The production value includes the trailing slash. Epic matches `redirect_uri` character for character, so `productionRedirectUri` in the config has to be that same string. A fork registers its own Pages URL, `https://<github-user>.github.io/<repository>/callback/`, in place of the production value above.

   Terms and Conditions Secure URL, required before production: [https://elderibeiro.github.io/mychart-fhir-mcp/terms/](https://elderibeiro.github.io/mychart-fhir-mcp/terms/). Use that exact string, including the trailing slash. A fork hosts its own copy at `https://<github-user>.github.io/<repository>/terms/`.
7. For a monthly unattended pull, mark the app as a **confidential client**, enable persistent access, and enable rolling refresh tokens if the form offers them. Generate the client secret on the Epic site. For a sign-in every time you read, leave it a public client and set `"authMode": "public"` in the config. See [Refresh tokens](#refresh-tokens) below.
8. Save for the sandbox. Epic says a new draft can take up to an hour to sync to the sandbox.
9. Put the **non-production client ID** in `sandboxClientId`.

```bash
node dist/cli.js config set-secret sandbox
```

The secret is read from the `MYCHART_FHIR_CLIENT_SECRET` environment variable, or from stdin. It is not a command-line argument. It is stored only in the encrypted vault.

10. Fill out the **Data Use Questionnaire** on the app. Epic shows your answers to the patient on the authorization screen. If you leave it blank, Epic shows the patient a warning.
11. The separate app questionnaire is for health-system security review. You do not need it for the public sandbox.

### Sandbox walkthrough

Epic's sandbox FHIR base URL is `https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4`. This client already knows it as organization id `epic-sandbox`.

```bash
node dist/cli.js orgs search sandbox
node dist/cli.js connect --org epic-sandbox
node dist/cli.js fetch patient
node dist/cli.js fetch labs
node dist/cli.js status
```

`connect` opens MyChart in a browser and waits on `127.0.0.1:8787`. It prints the MyChart URL before it waits. `connect --no-browser` prints that URL and still waits, so you can paste it into a browser yourself. `connect --no-wait` does the same: the process stays running, because it is the loopback listener. Sign in with a **synthetic** sandbox patient from Epic's [sandbox test data](https://fhir.epic.com/Documentation?docId=testpatients) page. Epic publishes those usernames for developers. One account Epic documents for patient apps is username `fhircamila` and password `epicepic1`. That is Epic's test patient, not a real person. If those credentials have changed, use the list on Epic's page.

Then:

```bash
node dist/cli.js whats-new --since 2020-01-01
```

`npm run verify:public` checks the sandbox SMART configuration and the public R4 directory without OAuth. It cannot complete sign-in, because this repository has no client ID.

### Production, Northwestern, and Endeavor

Sandbox access does not authorize a health system's production MyChart. Epic's own rules, from the OAuth and app-creation documents:

- The app cannot be used in a community member's environment until you mark it **Ready for Production**. After that, Epic will not let you change technical settings except redirect URIs and JWK Set URLs. Test in the sandbox first. Marking ready is your attestation plus Epic's terms, not a same-day switch.
- Client records sync to customer systems on roughly a 12-hour cycle. Epic says to allow up to 12 hours before production authentication works.
- USCDI apps can be auto-downloaded when they are patient-facing, read-only, limited to the USCDI v3 API list (which includes the USCDI v1 APIs), marked for auto-download, and Ready for Production after 3 September 2020. The health system must allow auto-download.
- If the app **uses refresh tokens**, auto-download does not happen until you upload a client credential for that specific organization under **Review & Manage Downloads**. Epic recommends a different secret per organization and per environment. A public client that does not use refresh tokens can auto-download without that per-organization secret.
- Apps that miss the auto-download rules have to be requested by someone at the health system who can download client records. A personal app should not assume Northwestern or Endeavor staff will do that.

Checked against Epic's public files on 7 December 2026:

| What a patient should search for | FHIR R4 base URL | Where it was listed |
| --- | --- | --- |
| Northwestern Medicine | `https://nmepicproxy.nm.org/FHIR-PRD/api/FHIR/R4` | Brands bundle and the legacy R4 bundle |
| Endeavor Health – NorthShore University HealthSystem | `https://epicproxy.et0431.epichosted.com/FHIRProxyPRD/HOME/api/FHIR/R4` | Brands bundle (recommended). Not in the legacy R4 name list |
| Endeavor Health | `https://epicprdproxy.nch.org/prd-fhir/api/FHIR/R4` | Brands bundle. The legacy R4 bundle still calls this URL **Northwest Community Hospital** |
| NorthShore University Health System | `https://haiku.northshore.org/Interconnect-FHIR/api/FHIR/R4` | Legacy R4 bundle only. A different host from the Brands NorthShore row |

The brands bundle is the directory this client downloads by default (`https://open.epic.com/Endpoints/Brands`). Epic recommends it and says the older endpoint bundle is for compatibility. The brands file is large (on the order of 100 MB). The first search downloads it once and caches it for a week.

NorthShore patients should try **Endeavor Health – NorthShore University HealthSystem** first, because that is the current patient-facing brand. If MyChart rejects the app, the legacy `haiku.northshore.org` endpoint is a different registration and may be an older front end. This client cannot tell which portal holds a given person's chart. Names and URLs change when Epic republishes the directory; refresh with `orgs refresh`.

## Refresh tokens

Epic's sandbox SMART configuration advertises `permission-offline`, `client-public`, and `client-confidential-symmetric`, and PKCE method `S256`. What you actually receive depends on how the app is registered.

**Public client (no secret).** PKCE, loopback redirect, no hosted server. Epic's standalone-launch document says a public app is not issued a refresh token. Access tokens in Epic's examples last 3240 or 3600 seconds. When the token expires, sign in again. This mode can meet the "does not use refresh tokens" auto-download rule.

**Confidential client (secret on this machine).** Same loopback redirect and PKCE, plus `offline_access`. Epic documents refresh tokens for confidential standalone apps that can store a credential. The client secret never leaves this computer; you are the app's only operator, so there is no shared secret baked into a published binary. Do not publish your secret or reuse one client secret across people.

Epic does not publish one refresh-token lifetime for every patient app:

- The **access token** is short. Plan on about an hour, and trust `expires_in` from the token response.
- The **persistent access period** is chosen by the patient on the MyChart screen, from durations the health system configured. Epic's examples are along the lines of 1 hour, 1 day, 1 week, and so on. For a monthly pull, pick at least a month if that choice is offered.
- **Rolling refresh** (an app setting, plus the health system's configuration) issues a new refresh token when you refresh, but Epic says those later tokens keep the **same end date** as the first one. Rolling does not extend the period the patient picked.
- **Indefinite** access exists only if that health system sets MyChart's Global Max OAuth Access Duration to Indefinite (Login and Access Configuration, OAuth Access Duration Configuration). The patient still has to choose it. An app cannot turn that on.

There is no refresh-token grant for a public client in Epic's document, and this client does not pretend otherwise. A localhost redirect does not remove the need for a confidential client if you want refresh tokens.

### Redirect URI

Sandbox default: `http://127.0.0.1:8787/callback`.

Epic requires an `https` redirect URI for a production app, and allows `http://127.0.0.1` for development. Register this production callback exactly, including the trailing slash:

`https://elderibeiro.github.io/mychart-fhir-mcp/callback/`

Keep the loopback URI registered as well. Sandbox sign-in sends the loopback URI. Production sign-in sends the Pages URI when `productionRedirectUri` is set to that string. The token request sends the same `redirect_uri` as the authorize request.

The Pages URL is a static file, `docs/callback/index.html`. GitHub Pages serves it after a repository admin enables Pages (Settings → Pages → Deploy from a branch → `main` → `/docs`). The file is in the repository; Pages does not publish it until that setting is saved. Forks enable Pages on their own repository and register `https://<github-user>.github.io/<repository>/callback/`.

What the page does:

1. Epic redirects the browser to the Pages URL with `code`, `state`, and, on failure, `error` and `error_description`.
2. The page reads those parameters, then removes them from the address bar with `history.replaceState`.
3. It navigates the browser to `http://127.0.0.1:<port>/callback` with the same `code` and `state`. The port is the `.p<port>` suffix on `state` (for example `.p8787`). A missing or invalid suffix uses port 8787. The host is always `127.0.0.1`.
4. The connector process, still listening from `connect`, checks `state` and exchanges the code.
5. If that navigation does not happen, the page shows the full callback URL, a copy button, and the command `mychart-fhir connect --callback-url <url>`. An Epic error is shown as plain text and is not forwarded.

```bash
node dist/cli.js connect --callback-url 'https://elderibeiro.github.io/mychart-fhir-mcp/callback/?code=...&state=...'
node dist/cli.js connect --callback-url 'http://127.0.0.1:8787/callback?code=...&state=...'
```

`connect --callback-url` accepts either form. It does not need `--org`; the sign-in that is already in progress has the organization.

Why this relay is safe: Epic's authorization code is single-use and short-lived. The page stores nothing (no cookies, no local storage, no network calls, no third-party scripts). The PKCE code verifier and the client secret stay in the encrypted vault on the computer that started `connect`. The page never receives them. A copied code still has to be exchanged by that computer, with the verifier, before it becomes an access token.

Set a different loopback port with `loopbackPort` or `MYCHART_FHIR_LOOPBACK_PORT`. `connect` puts that port in the `state` suffix so the page forwards to the port this process is listening on.

## Configuration

`config.json` in the data directory, from `config init` or [config.example.json](config.example.json):

| Field | Meaning |
| --- | --- |
| `sandboxClientId` | Non-production client ID. Used for `epic-sandbox`. |
| `productionClientId` | Production client ID. Used for every other organization. |
| `redirectUri` | Default `http://127.0.0.1:8787/callback`. Used when the environment-specific URI below is blank. Overridden by `MYCHART_FHIR_REDIRECT_URI`. |
| `sandboxRedirectUri` | Optional. Sandbox organizations use this instead of `redirectUri`. Overridden by `MYCHART_FHIR_SANDBOX_REDIRECT_URI`. |
| `productionRedirectUri` | Optional. Production organizations use this instead of `redirectUri`. Set it to `https://elderibeiro.github.io/mychart-fhir-mcp/callback/` (trailing slash). Overridden by `MYCHART_FHIR_PRODUCTION_REDIRECT_URI`. |
| `loopbackPort` | Port the https callback forwards to. Default `8787`. Overridden by `MYCHART_FHIR_LOOPBACK_PORT`. Ignored when the redirect Epic sees is already a loopback URL; that URL's port is used. |
| `authMode` | `confidential` (default) or `public`. |
| `tokenAuthMethod` | `client_secret_basic` (Epic's documented header, secret percent-encoded then base64) or `client_secret_post`. |
| `directoryUrl` | Default `https://open.epic.com/Endpoints/Brands`. |
| `fallbackDirectoryUrl` | Default `https://open.epic.com/Endpoints/R4` if the brands download fails. |
| `directoryMaxAgeHours` | Default 168 (one week). |

`config show` prints client IDs and whether a secret is stored. It does not print the secret.

## CLI

```text
mychart-fhir config init
mychart-fhir config show
mychart-fhir config set-secret sandbox|production
mychart-fhir orgs refresh
mychart-fhir orgs search "Northwestern"
mychart-fhir connect --org <id>
mychart-fhir connect --callback-url <redirect-url>
mychart-fhir status
mychart-fhir disconnect --org <id>
mychart-fhir fetch patient
mychart-fhir fetch labs --since 2026-11-01
mychart-fhir fetch vitals|medications|conditions|allergies|immunizations|procedures|encounters|reports|documents
mychart-fhir fetch documents --id <document-id>
mychart-fhir whats-new --since 2026-11-01
mychart-fhir export --since 2026-11-01 --out ./export/november.json
```

`fetch patient` reads the signed-in patient's name, birth date, and gender. Address and phone are not returned. The other `fetch` names map to Epic sub-APIs. Labs and vitals are both Observation, split by `category=laboratory` and `category=vital-signs`, because Epic requires one of those (or a code) and routes them to different APIs. Procedures are requested twice: orders (SNOMED `103693007`) and surgeries (SNOMED `387713003`). Clinical notes use DocumentReference category `clinical-note`. Dates are `YYYY-MM-DD`.

A monthly cron entry, after a confidential connect whose MyChart duration covers the month:

```bash
node /path/to/dist/cli.js whats-new --since "$(date -u -d '35 days ago' +%F)" --out "$HOME/.mychart-fhir/latest.json"
```

The output file is mode `600`. It is health data. Do not commit it.

## MCP

stdio server: `node dist/mcp.js` (bin name `mychart-fhir-mcp`).

```json
{
  "mcpServers": {
    "mychart-fhir": {
      "command": "node",
      "args": ["/absolute/path/to/dist/mcp.js"],
      "env": {
        "MYCHART_FHIR_HOME": "/absolute/path/to/.mychart-fhir"
      }
    }
  }
}
```

Tools:

| Tool | What it does |
| --- | --- |
| `search_organizations` | Search the cached directory. Omitting the query returns the sandbox and cache stats. |
| `refresh_directory` | Download the directory now. |
| `start_connect` | Build the MyChart URL, listen on the loopback redirect, and by default open a browser. Returns before sign-in unless `wait` is true. |
| `complete_connect` | Paste a redirect URL when you are not using the loopback listener. |
| `connection_status` | Connected organizations, expiry, and whether a refresh token is stored. No tokens. |
| `disconnect` | Delete local tokens. Optional Epic revocation when the server advertises it. |
| `get_patient` | Name, birth date, and gender. Address and phone are not returned. |
| `list_observations` | `category` is `laboratory` or `vital-signs`. |
| `list_medications` | MedicationRequest. "Since" uses `authoredon`. |
| `list_conditions` | Problem list. |
| `list_allergies` | AllergyIntolerance. |
| `list_immunizations` | Immunization. |
| `list_procedures` / `list_surgeries` | The two Procedure sub-APIs. |
| `list_encounters` | Patient-chart encounters. Epic does not return appointments that are not checked in. |
| `list_diagnostic_reports` | Results. |
| `list_documents` / `get_document` | Clinical notes and lab document references. `get_document` inlines HTML, RTF, or plain text and skips other binaries. |
| `whats_new` | All of the above on or after `since`. A section Epic rejects is listed under `errors` and does not wipe the rest. |

Read tools accept `since`, `until`, `limit` (1–200, default 50), and `connectionId` when more than one organization is connected.

Responses are normalized JSON: names, codes, dates, quantity values, units, and reference ranges when the resource has them. Raw FHIR is not returned.

## How a read is chosen

Epic's R4 specifications (confirmed against the public docs) require:

- Observation (Labs) and Observation (Vital Signs): `patient`, and either `category` or `code`, not both. `date` filters specimen time for labs and measurement time for vitals.
- MedicationRequest (Signed Medication Order): `patient`. `authoredon` is when the prescription was written. `date` is an administration window, so "what's new" uses `authoredon`.
- Condition (Problems) and Condition (Encounter Diagnosis): `patient`, with `recorded-date` for the since filter. Category `problem-list-item` or `encounter-diagnosis`.
- AllergyIntolerance: `patient`. `date` is when it was recorded. Epic accepts clinical status `active` only if you send that parameter, so this client omits it and returns active and inactive.
- Immunization, Procedure, Encounter, DiagnosticReport, DocumentReference: `patient`, with `date` when a since or until is set.
- DocumentReference (Clinical Notes): category `clinical-note` or a note type is required to select that sub-API. This client sends `clinical-note`.
- Binary.Read returns base64 HTML or RTF for a note id taken from the DocumentReference. Text is capped at 8,000 characters.

If a date parameter is rejected, that call is retried without it and filtered locally. Resources with no date are kept when Epic already filtered, and dropped when the local filter is the only filter, because an undated row is not known to be new.

## Development

```bash
npm test
npm run typecheck
npm run build
npm run verify:public
```

Tests use fixtures. They do not call Epic and they do not contain real charts. CI is `.github/workflows/ci.yml`.

## License

[Apache-2.0](LICENSE). The terms and privacy notice patients and Epic's production form can open is [https://elderibeiro.github.io/mychart-fhir-mcp/terms/](https://elderibeiro.github.io/mychart-fhir-mcp/terms/).
