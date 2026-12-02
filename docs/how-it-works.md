# How it works

This page gives a high-level view of how Query Optimiser fits into your Dynatrace environment. To run or build the app yourself, see the [README](../README.md#development-quick-start).

Query Optimiser is a Dynatrace AppEngine app. It runs entirely inside your environment, as the signed-in user, and only reads your data.

## Components

| Component | Role |
|---|---|
| **App UI** | The tabs, the Configure dialog and the detail panel, running in the Dynatrace web UI. |
| **App functions** | The app's backend. They run in the Dynatrace JavaScript runtime as the calling user, so each user only sees what their own permissions allow. |
| **Grail** | The source of every cost: Dynatrace billing events, query executions and bucket information. |
| **Documents, workflows and detectors** | Dashboard and notebook names and stored queries, plus workflow and anomaly-detector queries, so the app can show the real DQL and readable names. |
| **App Settings** | Where the app keeps its shared settings: the rate card, admin list and app settings. |
| **Credential Vault** | Holds the OAuth client secret for the rate card. The app reads it only when an admin tests the connection or fetches rates. |
| **Dynatrace account rate-card API** | Supplies your contracted rates, reached through Dynatrace SSO. |
| **Davis Assist** | Gives a recommendation for one asset, only when a user asks. |

## How data flows

1. You pick a timeframe. The UI asks the app functions for the figures it needs.
2. The app functions read billing events and query details from Grail for that timeframe, as you.
3. They price the billed quantities with the rates in use (see [How costs are calculated](cost-model.md)) and assign each billed query to the asset that ran it.
4. For the detail panel, they look up the stored query and the document name, when you can read them.
5. User emails are masked on the server before any row is sent to the browser.
6. The UI shows the results and keeps them for the session, so switching tabs doesn't reload them.

The rate card follows a separate path, started only by an admin:

1. The admin clicks **Test connection** or **Fetch now**.
2. The app reads the client secret from the Credential Vault, exchanges it with Dynatrace SSO for a short-lived access token, and reads the current rates from your account.
3. It saves the rates to App Settings. Every user then sees costs at those rates.

## Where settings live

The app keeps shared configuration in App Settings and checks administrator access on the server before saving changes. The saved records include the following.

- the rate-card connection (account UUID and vault ID; never the secret);
- the fetched rates and when they were fetched;
- any manual override rates;
- the admin list;
- app switches.

## Privacy by design

- **Read-only.** The app never changes monitored data, dashboards, notebooks, workflows or billing settings.
- **Your permissions apply.** Everything runs as the signed-in user.
- **Emails masked on the server**, not just hidden in the browser.
- **The secret is never stored**, logged or returned to the browser.
- **Davis Assist gets no identities.** No user names, emails or asset names are sent, and quoted values are removed from the DQL.
- **Safe errors.** Errors are short, fixed messages, without internal details.

Details: [Security and privacy](security.md).
