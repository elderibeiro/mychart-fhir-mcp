# mychart-fhir-mcp

Self-hosted MCP server and CLI that connects AI assistants to your own Epic MyChart records via SMART on FHIR (read-only, patient-authorized).

> Work in progress. Code is coming soon.

## What it will do

- Sign in on your health system's own MyChart page (SMART on FHIR standalone patient launch with PKCE).
- Read-only access to your own records (labs, vitals, medications, conditions, encounters, documents).
- Works with any Epic health system that exposes the patient FHIR API.
- Runs on your own machine. Tokens stay local.

## Privacy

This repository never contains health data, tokens, client secrets, or personal information. You register your own app at [Epic on FHIR](https://fhir.epic.com/) and keep your client ID in your own config.

## Disclaimer

This project is not affiliated with, endorsed by, or supported by Epic Systems Corporation. Epic and MyChart are trademarks of their owners. Not medical advice.

## License

[Apache-2.0](LICENSE)
