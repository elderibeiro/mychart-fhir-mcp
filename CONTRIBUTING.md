# Contributing

## Ground rules

- Do not commit health data, access tokens, refresh tokens, authorization codes, client secrets, or a filled-in config.
- Tests use the JSON fixtures in `test/fixtures`. Those fixtures are synthetic except for public Epic endpoint URLs and organization names copied from Epic's public directory so the parser can be checked against that shape.
- Do not point tests at a real patient's token.
- Keep the client read-only. A change that adds a FHIR write, or a SMART scope other than the allowlist in `src/scopes.ts`, needs a reason that still leaves the patient record unmodified. The default answer is not to add it.

## Setup

```bash
npm ci
npm test
npm run typecheck
npm run build
```

Node.js 22 or newer is required. CI runs those three commands on Ubuntu.

`npm run verify:public` calls Epic's public sandbox SMART configuration and the legacy R4 endpoint bundle. It does not start OAuth. Add `--brands` to also download the large user-access brands bundle. That script is intentionally outside CI because it depends on Epic's website.

## Sandbox

Register your own non-production client ID. The repository does not contain one. Epic publishes synthetic MyChart usernames for the sandbox; use those, not a real patient account. A successful sandbox check is: search organizations, connect to `epic-sandbox`, and fetch one read-only resource. Do not paste the token or the response into an issue or a commit.

## Pull requests

Describe the behavior change and how you tested it. If you touched OAuth or the directory parser, say which Epic document you checked. Epic's documentation-only MCP server at `https://mcp.open.epic.com` can search those documents. It does not serve patient data.
