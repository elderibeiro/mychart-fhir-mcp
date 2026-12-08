# Security

This project reads a patient's own Epic chart after that patient signs in on the health system's MyChart page. It is a local OAuth client. It is not an Epic product, and it is not a place to send someone else's credentials.

## Reporting

Open a GitHub issue for a bug that does not include a working exploit against a live system. Do not include tokens, client secrets, authorization codes, or health data in the issue. If the report needs those details, describe the shape of the data instead of pasting it.

## What is stored

- The non-secret config (client IDs, redirect URI, auth mode) is a JSON file under `MYCHART_FHIR_HOME`, default `~/.mychart-fhir`.
- Access tokens, refresh tokens, pending PKCE verifiers, and client secrets live in `vault.enc`.
- The vault is AES-256-GCM. The 32-byte key is stored in the OS keychain when `security` (macOS) or `secret-tool` (Linux libsecret) works. Otherwise it is stored in `master.key` with mode `600`.
- Set `MYCHART_FHIR_KEY_BACKEND=file` to force the file key, or `keychain` to require the OS keychain.
- Exports from `whats-new --out` and `export` are written with mode `600`. They contain health data. Do not commit them. `.gitignore` ignores `export/` and `*.export.json`, but a path you choose yourself is your responsibility.

Disconnect deletes the local tokens. If the SMART configuration advertises `revocation_endpoint`, the client also posts the refresh token there. Epic's public sandbox configuration checked for this project did not advertise that endpoint. Revoke the app in MyChart as well. A refresh token stays valid at Epic until the patient-selected access period ends or the patient revokes it, even after the local copy is gone.

## OAuth

- Authorization code plus PKCE S256. The `plain` challenge method is not used.
- `state` is 32 random bytes and checked with a constant-time compare.
- The built-in redirect listener binds `127.0.0.1` only and accepts a single matching callback.
- The listener's HTML page does not echo the authorization code.
- Production sign-in can use the static page at `docs/callback/index.html`, published with GitHub Pages. The page forwards `code` and `state` to `http://127.0.0.1` and stores nothing. It makes no network requests and loads no third-party scripts. The PKCE verifier and the client secret stay on the computer that started sign-in. Epic's authorization code is single-use and short-lived. The listener still checks `state` before the token request.
- Client secrets are read from the `MYCHART_FHIR_CLIENT_SECRET` environment variable or from stdin. They are not accepted as command-line arguments.
- The access token is sent only to the FHIR host it was issued for. Paging links on another host are refused.
- FHIR requests are GET searches and reads. The client has no write method.

## Scope

The requested scopes are the granular SMART v1 `patient/*.read` scopes listed in `src/scopes.ts`, plus `launch/patient`, `openid`, and `fhirUser`. Confidential mode also requests `offline_access`. A unit test rejects `write`, create/update/delete, and wildcard scopes.

Register only read and search APIs on the Epic app. Do not add create or update APIs. Epic will not issue a refresh token to a public client; do not try to obtain one by asking a patient for their MyChart password.

## Directory data

Organization search uses Epic's public endpoint bundles. Those files name health systems. They are not patient records. Cache them locally. Epic asks applications not to query `open.epic.com` on every request and publishes no uptime guarantee for those files.

## Using this with an AI assistant

The MCP tools return chart data to the assistant you attached. That assistant's vendor may log tool output. Tokens stay on this machine, but the clinical JSON does not stay on this machine once a tool returns it. Use an assistant whose logging and retention you accept.

## This is not medical advice

The normalized JSON is a view of what the FHIR server returned. It can be incomplete, delayed, or filtered by the health system. Do not use it to decide emergency care.
