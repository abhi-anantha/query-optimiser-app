# Security and privacy

Query Optimiser reads monitored data, queries, dashboards, workflows and billing records. The app writes its configuration to its own App Settings.

The app runs as the signed-in user. A user can only see data their own Dynatrace permissions allow.

## Permissions

These are the permissions the app requests, and why each one is needed.

| Scope | Why the app needs it |
|---|---|
| `storage:bucket-definitions:read` | Read bucket definitions and retention settings for the Log Licensing Advisor. |
| `storage:system:read` | Read Dynatrace billing events and query executions. All costs and query details come from here. |
| `storage:buckets:read` | Read bucket retention and table types. Grail also needs it alongside `storage:system:read`: without it, those reads return no data instead of an error. |
| `document:documents:read` | Read dashboard and notebook content to show the real DQL behind a query, and document metadata to show names. Also reads the app's own older settings documents once, to migrate them. The app never creates, changes or deletes a document. |
| `app-settings:objects:read` | Read the shared settings, so every user sees the same rates, admin list and settings. |
| `app-settings:objects:write` | Save the shared settings. Only admin actions write, and the user also needs this permission in IAM. |
| `davis-copilot:conversations:execute` | Ask Davis Assist for a recommendation, only when a user clicks **Ask Assist**. |
| `automation:workflows:read` | Read a workflow definition to show the real DQL of its query task. |
| `settings:objects:read` | Read a Davis anomaly detector's settings to show its real DQL. |
| `environment-api:credentials:read` | Read the one Credential Vault entry an admin configured for the rate card. |

## What the app stores

The app stores its shared settings in App Settings (see [How it works](how-it-works.md#where-settings-live)):

- **Rate card connection**: the account UUID and the Credential Vault entry ID. These are identifiers, not secrets. The UI shows them masked (last 4 characters).
- **Fetched rates**: the rates, quote number, quote period, currency code, when they were fetched and the user ID of who fetched them.
- **Manual override rates** and the override switch.
- **App settings** include administrator-selected feature switches.
- **Admin list**: user IDs, plus the email of any admin added by email who hasn't opened the app yet.

**The secret is never stored.** The OAuth client secret stays in the Credential Vault. On each Test connection or Fetch now, the app reads it on the server, exchanges it at `sso.dynatrace.com` for a short-lived access token, and uses that token once. The secret, the client ID and the token are never stored, logged, returned to the browser or sent anywhere else. When a step fails, the response shown to the admin has secrets, tokens and credential fields removed.

## Browser cache

Query Explorer can keep up to 60 closed query slices in IndexedDB. Entries can be reused for seven days and are keyed by user ID, timeframe and rate-card state. An unidentified caller always fetches fresh slices. A known user can see cached results until expiry after an IAM change. Clearing site data removes these local records.

## Email masking

User emails are masked on the server, before any row reaches the browser. Masking in the browser alone would not be enough, because the browser can read the raw network response.

**The one disclosed exception.** In the Classic view, the Overview **Cost by user** chart lets you click a user to open the Query Inventory filtered to that user. That filter needs the exact email, so the email is passed between those two views for that purpose only.

Other notes:

- In Configure → Admins, admins see admin emails in full, because they manage the list. Everyone else sees them masked.
- The app reads the signed-in user's own email to match a pending admin entry.

## Davis Assist

The app calls Davis Assist only when a user clicks **Ask Assist** on one dashboard, notebook, Davis anomaly detector, workflow, app or integration asset. The evidence sent to Assist is rebuilt on the server; the app does not trust text sent from the browser.

**Sent:**

- the asset type and ID (for an app, tool or integration the ID is a generic placeholder, because its real ID is its own name);
- the timeframe;
- cost figures;
- the asset's DQL, with comments and quoted values removed.

**Never sent:**

- user names, emails or user IDs;
- dashboard, notebook or other asset names;
- quoted values from the DQL, such as filter strings.

## Document names

The app shows the names of dashboards and notebooks the viewer can open. It reads **metadata only** for this, never the document content. Names are for display only: they are not stored, not used in filters or calculations, and never sent to Davis Assist.

When the viewer can't open a document, it is labelled "Private Dashboard …" or "Private Notebook …".

## Admin enforcement

Every admin check runs **on the server**, by user ID, and fails closed:

- A missing or unverified user ID is never an admin.
- Every change to the shared settings checks the caller first and is refused for non-admins.
- Hiding buttons in the UI is a convenience only. It is not the control.
- Saving also needs `app-settings:objects:write` in IAM. Without it, the save is refused.
- The app has no built-in admin. Admins come only from this installation's stored list. On a new installation, the first admin is the first signed-in user whose rate-card Test connection passes.
- The last admin can't be removed.
- Non-admins don't receive the rate-card connection identifiers or who fetched the rates.

## Errors

- Errors are shown as short, fixed messages. They never contain stack traces, internal details or the values you entered.
- Invalid input, such as an impossible timeframe, is refused before any query runs.
- Calls without a valid Dynatrace session are rejected by the platform.
- Rate-card and settings messages are listed in [Admin setup → Troubleshooting](setup.md#troubleshooting).
