<img src="brand/query-optimiser.png" alt="Query Optimiser app icon" width="80" height="80">

# Query Optimiser

Prioritise, seek recommendations and govern Grail query, ingest and retain cost.

Query Optimiser is a Dynatrace AppEngine app. It shows what your Grail queries, ingest and retention cost in this environment, priced from Dynatrace billing events. It also shows which dashboards, notebooks, apps and API callers to fix first. Costs use your contracted rate card when an admin has fetched it, otherwise public list prices. The app reads monitored data and billing events. It stores its rate card, admin list and app switches in its own shared settings.

## Request an enhancement

Before starting work, [search the open issues](https://github.com/abhi-anantha/query-optimiser-app/issues?q=is%3Aissue+is%3Aopen). Add your use case to an existing issue if it covers the enhancement. Otherwise, [open an issue](https://github.com/abhi-anantha/query-optimiser-app/issues/new). Describe what you want to do and how you would verify the change. Link the issue in the implementation pull request.

| Prioritise | Trend Analysis | Query Explorer |
|---|---|---|
| ![Prioritise: assets by cost and effort to fix](ui/assets/about-overview.png) | ![Trend Analysis: Grail spend over time](ui/assets/about-trend.png) | ![Query Explorer: every billed query](ui/assets/about-explore.png) |
| Assets by cost and effort to fix | Grail spend over time | Every billed query |

## The tabs at a glance

- **Prioritise**: a map of dashboards, notebooks and apps by cost and findings, and a Pattern Explorer table with estimated savings. Start with the top-right corner of the map.
- **Trend Analysis**: Grail spend for the timeframe: Query, Ingest & Process and Retain, split by data type, with the top buckets, users and apps, a daily trend, unit costs, selectable comparison periods, spike detection and bucket strategy.
- **Query Explorer**: every billed query in the timeframe, with its asset, user and billed cost. Filter the list and open a query to see its DQL, findings and estimated savings.
- **Configure**: the rate card and the admin list.

The older seven-tab layout is still available as **Classic view** from the ⓘ menu.

Full guide: [docs/user-guide.md](docs/user-guide.md).

## Quick setup: connect the rate card

An admin connects the contracted rate card once, in **Configure → Rate card → Connection**. Until then, costs use public list prices.

1. Create an OAuth client in Account Management with only **View usage and consumption** (`account-uac-read`).
2. Store its client secret (`dt0s02.…`) in a Credential Vault **Token** entry with the **AppEngine** scope.
3. Enter your account UUID and the vault ID, then click **Test connection** and **Fetch now**.
4. If outbound requests are limited, allow `sso.dynatrace.com` and `api.dynatrace.com`.

Step-by-step details and troubleshooting: [docs/setup.md](docs/setup.md).

## Required permissions

Users need these permissions (from `app.config.json`):

| Permission | What it is for |
|---|---|
| `storage:bucket-definitions:read` | Read bucket definitions and retention settings |
| `storage:system:read` | Read system tables (billing, query executions) |
| `storage:buckets:read` | Read bucket retention and table types |
| `document:documents:read` | Read dashboard and notebook metadata and content |
| `app-settings:objects:read` | Read shared app settings |
| `app-settings:objects:write` | Save shared app settings (admins only) |
| `davis-copilot:conversations:execute` | Ask Davis Assist for recommendations |
| `automation:workflows:read` | Read workflow definitions |
| `settings:objects:read` | Read anomaly detector settings |
| `environment-api:credentials:read` | Read the rate-card vault entry |

Why each one is needed: [docs/security.md](docs/security.md).

## Data and privacy

- User emails are masked on the server before they reach the browser. One disclosed exception is described in [docs/security.md](docs/security.md#email-masking).
- Nothing identifying is sent to Davis Assist: no emails, no user identities and no asset names.
- The app stores the account UUID and the vault ID, never the secret.

## Development quick start

Use Node.js 24 and access to a Dynatrace environment. Pass the target environment to the development server and deployment commands.

```bash
npm ci
npm run start -- --environment-url https://YOUR-ENVIRONMENT.apps.dynatrace.com
```

Checks:

```bash
npm run verify         # tests, both TypeScript projects, lint and production build
```

Build and deploy:

```bash
npm run build          # dt-app build
npm run deploy -- --environment-url https://YOUR-ENVIRONMENT.apps.dynatrace.com
```

> **Warning: don't run `npm run build` while `npm run start` (dt-app dev) is running.** It crashes the dev server. Use tsc and lint instead while the dev server is up.

Other scripts: `npm run create:function` (add an app function in `api/`), `npm run uninstall`, `npm run update`, `npm run info`, `npm run help`.

## Documentation

- [Code audit and deployment checks](docs/code-audit.md)
- [Documentation index](docs/index.md)
- [User guide](docs/user-guide.md)
- [Admin setup](docs/setup.md)
- [How costs are calculated](docs/cost-model.md)
- [How it works](docs/how-it-works.md)
- [Security and privacy](docs/security.md)
- [Release notes](docs/release-notes.md)

Report an issue: <https://github.com/abhi-anantha/query-optimiser-app/issues>
