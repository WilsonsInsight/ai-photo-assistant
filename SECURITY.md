# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.x | Yes |

2.0 / 3.0 are separate source trees and are not maintained in this repository.

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Use GitHub's **Security → Advisories → Report a vulnerability** for this repository. Include:

- affected version / commit;
- reproduction steps;
- impact and affected component;
- whether personal data, API keys or original files are at risk;
- any suggested fix.

Maintainers will acknowledge reports on a best-effort basis and coordinate disclosure after a fix is available.

## Scope

In scope:

- local HTTP API authentication/origin checks;
- path traversal or unintended file writes;
- API key storage/decryption;
- command injection in native dialogs or Provider launch;
- unsafe handling of untrusted image metadata;
- XMP/export writing outside the authorized directory.

Out of scope:

- vulnerabilities in third-party AI providers or their desktop clients;
- issues requiring an already-compromised local machine;
- denial of service from intentionally huge local files without a realistic attack path.

## Safe defaults

- The local server binds to `127.0.0.1` by default.
- The original photo is opened read-only.
- API keys are encrypted at rest with DPAPI or AES-256-GCM.
- AI analysis images are temporary and deleted after the request.
