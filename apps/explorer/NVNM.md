# NVNM fork notes

Each build serves **one NVNM chain**: `nvnm-canary`, `nvnm-testnet`, or
`nvnm-mainnet`. The header links to the separate explorer deployments; it does
not change the chain served by the current deployment.

## What changed and why

| Area | Change |
|---|---|
| `src/lib/chains.ts` | NVNM canary (**787222**), testnet (**787223**), and mainnet (**7872**). Each inherits Tempo's block/transaction formatters and serializers from viem's `tempoDevnet`. |
| `src/lib/env.ts` | `VITE_TEMPO_ENV` selects the chain at build time. An unrecognised value throws, and the request hostname cannot override the selection. |
| `src/wagmi.config.ts` | Wallets and browser RPC queries use only the selected chain. |
| `src/comps/ConnectWallet.tsx` | The wallet names the selected chain; testnet hides the Fund action because its RPC does not expose `tempo_fundAddress`. |
| `src/lib/account.ts`, `src/lib/domain/contracts.ts` | The genesis token is nUSD, the only TIP-20 in every NVNM genesis; Tempo's genesis-token labels are gone. |
| `src/routes/api/simulate.ts` | Simulations accept only the selected chain and use its RPC. |
| `src/lib/server/*` | No Tempo API (tapimo), whose npm package ships only the client since 0.21.0: pages read the RPC and tidx. SQL double-quotes `"from"`/`"to"`, as the public indexer's WAF refuses ``SELECT `from` ``. |
| `src/lib/server/tempo-queries-provider.ts` | Queries use the indexer's ClickHouse engine by default; testnet's default engine does not respond. |
| `src/lib/explorer-network.ts` | Switcher links to the separate NVNM explorers. |
| `src/lib/explorer-indexing.ts` | NVNM hosts; the internal canary is `noindex`, mainnet is indexed. |
| `wrangler.json` | A Cloudflare environment per network, each with its own route, indexer setting, rate-limit namespaces, and browser binding. |
| `package.json`, `scripts/*.sh` | `dev:` / `deploy:` per env. |

## Running

```bash
pnpm install
pnpm --filter explorer check:types
pnpm --filter explorer dev:nvnm-testnet
```

Alternatively, set `VITE_TEMPO_ENV=nvnm-testnet` in the environment or
`apps/explorer/.env` and run `pnpm --filter explorer dev`. If unset, the
network defaults to `nvnm-canary`. A local `TIDX_URL` overrides the indexer in the
selected Wrangler environment, so update or remove it when changing networks.

## Deploying

The explorer is a Cloudflare Worker and stays one — containerising it would mean
dropping `@cloudflare/vite-plugin` and shimming `env.BROWSER`, four rate-limiter
bindings and `request.cf.asn`.

```bash
pnpm --filter explorer deploy:nvnm-canary    # scan.nvnm.canary.mantrachain.dev
pnpm --filter explorer deploy:nvnm-testnet   # scan.nvnm.testnet.nvnmchain.io
pnpm --filter explorer deploy:nvnm-mainnet   # nvnmscan.io
```

Each command builds the selected network before deploying it. You can also use
`VITE_TEMPO_ENV=nvnm-testnet pnpm --filter explorer deploy`. If both
`CLOUDFLARE_ENV` and `VITE_TEMPO_ENV` are set, they must match.

For Cloudflare Workers Builds connected to this repository, use the repository
root as the root directory, set the build variable `CLOUDFLARE_ENV` to the
network (for example `nvnm-testnet`), and configure:

- Build command: `pnpm --filter explorer ci:build`
- Deploy command: `pnpm --filter explorer ci:deploy`

Connect the corresponding Worker (`explorer-nvnm-testnet` for testnet).
Cloudflare applies the network at build time, so rebuild to change it. The
header switcher lists Canary on Canary's own build; other builds list it only
with `VITE_SHOW_CANARY=true`. GitHub Actions no longer deploys the explorer.

`TIDX_URL` is configured per Worker in `wrangler.json` as
`https://indexer.<scan host minus "scan.">`: canary uses
`https://indexer.nvnm.canary.mantrachain.dev`, testnet
`https://indexer.nvnm.testnet.nvnmchain.io`, mainnet
`https://indexer.nvnm.mainnet.nvnmchain.io`. `test/env-sync.node.test.ts` checks
that the three Worker environments stay identical apart from these values.
Mainnet is served at `nvnmscan.io`, and its `scan.` host redirects there.

## Rebasing on upstream

Conflicts concentrate in `src/wagmi.config.ts` (upstream edits `getTempoChain`
often) and `wrangler.json` (new upstream envs land in the same object). The rest
is additive or deletion-only.

`pnpm-workspace.yaml` sets `minimumReleaseAge: 1440` but **excludes** `viem`,
`wagmi`, `accounts`, `tidx.ts` and `@wagmi/core` — those five can move the same
day upstream publishes. Pin them on this branch.

## Version coupling

The queries name tidx's tables, so pin tidx and this branch as a matched set.
Registry pages read `anchoring_events`, which only NVNM's tidx build has; on
another tidx they decode five event queries, which can pass its 5 s limit.

## Migrating canary from `nvnm` to `nvnm-canary`

The canary env was renamed from `nvnm` (Worker `explorer-nvnm`) to
`nvnm-canary` (Worker `explorer-nvnm-canary`) to match testnet and mainnet.
Wrangler treats the new name as a new Worker, so once:

1. List the old Worker's secrets and dashboard vars (`wrangler secret list --env
   nvnm` before this change, or the dashboard) and re-add them with
   `wrangler secret put <NAME> --env nvnm-canary`. Secret values cannot be read
   back, so take them from their source. `TIDX_URL` now comes from
   `wrangler.json`, so do not copy it.
2. Delete the old Worker `explorer-nvnm`, which releases the
   `scan.nvnm.canary.mantrachain.dev` custom domain.
3. `pnpm --filter explorer deploy:nvnm-canary`.
4. If Workers Builds is connected, point it at `explorer-nvnm-canary` and set
   `CLOUDFLARE_ENV=nvnm-canary`.
