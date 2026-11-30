# Releasing 1.0.0

This repository contains the 1.0 source snapshot. The Windows portable executable is published as a GitHub Release asset, not committed to git.

## Prerequisites

- Windows 10/11 x64
- Node.js 22+
- a clean worktree and push access to `WilsonsInsight/ai-photo-assistant`
- the 1.0 portable executable and its SHA-256 checksum

## 1. Verify the source

```bash
npm ci
npm run typecheck
npm test
npm run build
```

`npm test` runs the 13 test files / 53 tests documented in [docs/TESTING.md](docs/TESTING.md).

## 2. Build the portable executable

```bash
npm run dist
```

The artifact is written to `release/AI-Photo-Assistant-1.0.0-portable.exe`. The build needs Electron and NSIS; the first build may download them. `release/` is ignored by git.

If you use the already-built archive, use:

```text
1.0/AI-Photo-Assistant-1.0.0-portable.exe
SHA-256 35cb148800ac29fcd250a22291190b7bf9fe6de0c72966227ad502609d02cea2
```

## 3. Commit and tag

```bash
git add .
git commit -m "chore: prepare 1.0.0 release"
git tag -a v1.0.0 -m "AI Photo Assistant 1.0.0"
git push origin main
git push origin v1.0.0
```

Do not commit `release/`, `node_modules/`, `data/`, Adobe DCP assets, logs, API keys or personal photos.

## 4. Publish the GitHub Release

Create a release for tag `v1.0.0` and attach:

- `AI-Photo-Assistant-1.0.0-portable.exe`
- `SHA256SUMS` (the archive file is in `1.0/SHA256SUMS`)

With GitHub CLI:

```bash
gh release create v1.0.0 \
  "1.0/AI-Photo-Assistant-1.0.0-portable.exe" \
  "1.0/SHA256SUMS" \
  --title "AI Photo Assistant 1.0.0" \
  --notes-file CHANGELOG.md
```

## 5. Post-release checks

- Confirm the `CI` workflow is green on `main` and on the tag.
- Download the release asset and verify its SHA-256. On Windows:
  ```powershell
  Get-FileHash -Algorithm SHA256 .\AI-Photo-Assistant-1.0.0-portable.exe
  ```
  On Linux/macOS: `sha256sum -c SHA256SUMS`.
- Enable Dependabot alerts and private vulnerability reporting in repository settings.
- Protect `main` and require the CI check before merge.
- Do not claim OpenCode Go was verified with a real account; only the HTTP contract was tested with a local mock.
