# Tempo Snapshots

Cloudflare Worker for browsing and downloading Tempo snapshots stored in R2. The UI lets operators choose a Tempo network, select a published snapshot, and generate the matching `tempo download` command for minimal, full, archive, or custom component profiles.

## Prerequisites

- R2 bucket `tempo-node-snapshots` with public domain at `tempo-node-snapshots.tempoxyz.net`
- Monorepo dependencies installed from the repository root with `pnpm install`

## Setup

```bash
pnpm install
pnpm --filter tempo-snapshots-viewer gen:types
```

Local development uses `wrangler.json`. Production builds use `wrangler.prd.json`; keep the two in sync.

## Development

```bash
pnpm --filter tempo-snapshots-viewer dev  # Local development at http://localhost:8787
```

## Deployment

```bash
pnpm --filter tempo-snapshots-viewer deploy:testnet  # Worker nvnm-snapshots-viewer-testnet → download.nvnm.testnet.nvnmchain.io
pnpm --filter tempo-snapshots-viewer deploy:mainnet  # Worker nvnm-snapshots-viewer-mainnet → download.nvnm.mainnet.nvnmchain.io
```

### Mainnet via Cloudflare Workers Builds

Mainnet deploys from the `nvnm` branch through Cloudflare Workers Builds and
redeploys only when files under this app change. Set these on the
`nvnm-snapshots-viewer-mainnet` Worker → Settings → Builds:

| Setting | Value |
|---|---|
| Git repository / branch | `NVNM-Chain/tempo-apps` / `nvnm` |
| Root directory | `/` (repository root) |
| Build command | *(empty; the Worker has no build step)* |
| Deploy command | `pnpm --filter tempo-snapshots-viewer deploy:mainnet` |
| Non-production branch builds | Disabled |
| Build watch paths: include | `apps/tempo-snapshots-viewer/*` |
| Build watch paths: exclude | `apps/tempo-snapshots-viewer/README.md`, `apps/tempo-snapshots-viewer/test/*` |

Dependency bumps in `pnpm-lock.yaml` or the `pnpm-workspace.yaml` catalog do
not trigger a deploy. After changing `hono` or `wrangler` there, push an app
change or select **Retry build** to redeploy.

## Project Structure

```
apps/tempo-snapshots-viewer/
├── src/
│   └── index.ts        # Main Worker logic
├── wrangler.json       # Local development configuration
├── wrangler.prd.json   # Production configuration built by the deploy broker
├── package.json        # Dependencies
├── tsconfig.json       # TypeScript config
├── worker-configuration.d.ts
└── README.md           # This file
```

## How It Works

1. The worker scans the bucket for both legacy root-level metadata files and v2 snapshot directories containing `manifest.json`.
2. It normalizes every snapshot into one API shape, groups them by Tempo network, and caches the result at the edge.
3. The UI presents Tempo network selection for mainnet, Moderato, and devnet, then derives download profiles from the selected manifest.
4. If a network has not published a modular manifest yet, the UI falls back to the latest archive download command for that network.

API endpoint: `/api/snapshots` returns the normalized snapshot list without raw manifest payloads.
