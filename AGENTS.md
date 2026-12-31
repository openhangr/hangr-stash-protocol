# Project Rules

## Deployment & Branching

- **GitHub (`main`)**: Only the web UI (`web/`) is deployed via GitHub Pages (`.github/workflows/deploy-pages.yml`), alongside CI (`.github/workflows/ci.yml`).
- **`lightsail-server` branch**: Local-only branch rebased on top of `main` for the standalone Lightsail Node server deployment. **Never** push `lightsail-server` to GitHub or configure GitHub Actions to deploy it.
- When committing shared changes to `main`, rebase `lightsail-server` onto `main` afterward so it stays up to date locally.
