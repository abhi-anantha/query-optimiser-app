# Code audit and test installation

Reviewed the private repository at `710a6a987b2b1d5fd2cf41ab10923f71c835252b` on 30 November 2026. Candidate 0.7.6 retains the app ID `my.query.optimiser`. The review covered the manifest, all app function entrypoint names, the server authorization and configuration paths, billing and query loading, browser storage, dependency ownership, tests and delivery. Code inspection and synthetic tests cover different ground from a tenant reconciliation.

## Version 0.8.0 review

The release adds four AppEngine functions, bringing the total to 48, and two Settings schemas, bringing the total to five. The app still requests ten scopes. Consumers of the rate card and billing events continue to operate under the signed-in user's access. Issue #32 later removed the per-finding status feature with its two functions and its schema, leaving 46 functions and four Settings schemas. The original 0.7.6 audit below records the earlier state.

| Area | Changes and verification |
| --- | --- |
| Shared writes | Admin-only settings check the app-admin role on the server. The Settings store enforces tenant IAM and optimistic concurrency. |
| Cost estimates | Synthetic tests cover pricing, attribution reconciliation, split retention, baseline windows, spike drivers and finding overlap. The UI discloses assumptions that depend on scan age, refresh interval, metric cardinality or future usage. |
| Privacy | The pre-existing Classic user drill-down exception and browser cache expiry still apply. |
| Maintainability | Extracted asset classification, Assist redaction and finding presentation logic, and restored the historical 0.7.5 release notes. |
| Dependencies | React Router was patched to 7.18.7. The production dependency audit reported zero findings. The full audit retained three moderate findings in the development lint dependency chain. npm proposes a breaking downgrade of the Microsoft SDL lint plugin for that chain. |
| Recovery | The preceding tenant installation was version 0.7.6. Restoring the old UI requires rebuilding that revision with a higher version and accounting for the added Settings schemas. Preserve tenant configuration when preparing a rollback. |

## Findings and disposition at 0.7.6

| Priority | Finding and consequence | Disposition |
| --- | --- | --- |
| High | The original app treated one publisher user ID as an admin in every installation where that user could sign in. IAM still governed writes. | Resolved: the app has no built-in admin; every installation's admins come from its own stored list, and the first admin is set through Test connection (issue #31). |
| High | Query Explorer used a common fallback identity for persisted billing slices when the SDK could not identify a caller. That could reuse cached query data across sign-ins on a shared browser profile. | 0.7.6 skips both cache reads and writes in this case. A regression test makes either operation fail if called. Previously stored fallback entries are no longer selected. |
| Medium | Known users can reuse closed slices for seven days. The cache key includes user, range and rate-card state. A permission change can precede cache expiry. The current read-time expiry also does not guarantee immediate deletion from disk. | Open for enhancement. Test revocation and shared-device retention before expanding access. See `ui/app/lib/sliceStore.ts` and `ui/app/lib/windowedLoad.ts`. |
| Medium | On an empty install, the first successful rate-card connection can establish an app admin. This path accepts an account UUID and a vault ID supplied by the caller. The control depends on that caller's vault access, account entitlement and app-settings write permission. | Preserve existing bootstrap. Inspect actual IAM before enabling contracted rates. Testing with public prices needs no credential setup. See `api/testRateCardConnection.function.ts`. |
| Medium | Cost and recommendation code has substantially less direct coverage than the UI loading helpers. The largest modules have 1,509, 1,264 and 1,111 lines at the audited revision. Incorrect pricing or attribution can survive a green UI suite. | Added a synthetic server billing check for included/excess trace and metric units. Issue #12 owns broader backend coverage and refactoring. First compare a bounded billing period and its currency with the tenant's authorized usage report. |
| Medium | The repository default pointed to the publisher environment, and the original deploy script accepted it silently. A build alone produced bundles without the ZIP described in the guide. | The npm deploy command requires an explicit HTTPS origin. The package command creates the distributable ZIP using the App Toolkit dry run. |
| Maintenance | ESLint failed on a deprecated React style property. Three directly imported SDK packages and the test bundler were supplied only by transitive dependencies. | Kept the existing two-line preview in CSS, declared the four packages at their locked versions and added a PR verification workflow. |
| Maintenance | The lockfile audit reported 10 moderate development-tool package findings, including transitive packages. The production-only audit reported zero. | Track the toolchain update separately. These are npm findings for the checked lockfile, not proof of application exploitability. |
| Maintenance | Most app functions return bounded diagnostic categories and timing. The React error boundary still writes the caught error and component stack to the browser console. | Review error redaction before adding exported client error telemetry. See `ui/app/components/ErrorBoundary.tsx`. |

## Runtime and data boundaries

The app has 44 AppEngine function entrypoints, ten declared scopes and three app-owned settings schemas. Platform reads use the signed-in user's permissions. Config writes use app authorization and platform IAM. Updates include an optimistic-lock version. Migration reads the original document by ID and checks its owner. The rate-card chain reads the selected vault entry and calls Dynatrace SSO and Account Management. Davis Assist is user-triggered and rebuilds evidence server-side. Exact query text and the Classic drill-down identifier are sensitive surfaces even when aggregate charts show masked names.

## Reproducible checks

Use Node 24. Run `npm ci` and `npm run verify`. The latter runs the unit suite, UI and API type checks, lint and the App Toolkit production build. The toolkit reads the target registry schema during ZIP generation, even in dry-run mode. After the build, use an authenticated session and run `npm run package -- --environment-url https://YOUR-ENVIRONMENT.apps.dynatrace.com` to create the tenant-validated ZIP. Run `npm audit --omit=dev` for the shipped dependency graph and `npm audit` for the full graph. The candidate suite has 179 tests. Use the linked pull request for the results on the current commit.

CI runs on pull requests and pushes to main without tenant credentials. At audit time main was unprotected, automatic head-branch deletion was disabled and the available GitHub identity had write access. GitHub returned HTTP 403 for effective branch rules on this private plan. The repository maintainer owns administrative settings.

## Acceptance and recovery

Confirm the installed ID and version in the target registry. Query an empty document ID list for a read-only function smoke check and confirm an invalid timeframe returns the application's validation failure. On first interactive use, open Prioritise, Trend Analysis and Query Explorer for a short window. Compare a billed query with the corresponding usage period. Record version, date and aggregate outcomes only. Tenant-specific rates, Assist, account setup and multi-role acceptance need separate evidence.

Before updating an existing installation, record its version and retain its known-good bundle. For rollback, build the reviewed recovery source with a higher patch version and explicitly select the affected environment. The first test installation has no previous app version there. Removal through Hub is a separate administrator action. This candidate changes no settings schemas, and restoring code does not restore settings values.
