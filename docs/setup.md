# Admin setup

This page is for Dynatrace admins. It covers deploying the app, connecting the contracted rate card, managing app admins, and fixing connection errors.

## Deploy the app

1. Build the app to produce `out/artifact.zip` in the project folder: run `npm run build` followed by `npm run package -- --environment-url https://YOUR-ENVIRONMENT.apps.dynatrace.com` using a signed-in identity for that target. The [README](../README.md#development-quick-start) describes the developer route, including deploying straight from the command line.
2. In Dynatrace, open **Hub → Manage → Upload app**.
3. Upload `out/artifact.zip`.

Once the app is installed, users with the permissions below can open it. Until the rate card is connected and fetched, the app prices everything at public list prices. Everything else in the app works without the rest of this setup.

## Before you start

- Users need the permissions listed in the [README](../README.md#required-permissions).
- Admins who save anything also need the tenant IAM permission **`app-settings:objects:write`** for this app (`shared:app-id = "my.query.optimiser"`). The app runs as the signed-in user, so a listed admin without it can't save.
- The admin who clicks **Test connection** or **Fetch now** must be able to read the vault entry, because the app reads it as that user.

## Connect the rate card

The app reads your account's rate card from the Account Management API. It needs an OAuth client, a vault entry holding the client's secret, and your account UUID. Open **Configure → Rate card → Connection**.

### 1. Create an OAuth client

In **Account Management → Identity & access management → OAuth clients**, create a client with only one permission: **View usage and consumption** (`account-uac-read`).

Copy the **client secret** when it is shown. It starts with `dt0s02.` and is shown only once. You don't need the client ID.

Docs: [OAuth clients](https://docs.dynatrace.com/docs/manage/identity-access-management/access-tokens-and-oauth-clients/oauth-clients)

### 2. Store the secret in the Credential Vault

In **Credential Vault**, create an entry:

| Field | Value |
|---|---|
| Type | **Token** |
| Value | The OAuth client secret (`dt0s02.…`) |
| Scope | **AppEngine** |
| Access | Shared with the app admins |

Copy the entry's ID. It looks like `CREDENTIALS_VAULT-…`.

Don't store an access token in the vault. Access tokens expire after 5 minutes. The app requests a fresh access token on every call.

Docs: [Credential vault](https://docs.dynatrace.com/docs/manage/credential-vault)

### 3. Enter the account UUID and vault ID

In **Configure → Rate card → Connection**, enter:

- **Account UUID**: from the Account Management URL, or the `urn:dtaccount:<UUID>` shown when you created the OAuth client.
- **Credential vault ID**: the `CREDENTIALS_VAULT-…` ID from step 2.

The app saves these two identifiers and shows them masked (last 4 characters). To change one, enter the full value again. The app never stores or shows the secret.

Docs: [Rate card API](https://docs.dynatrace.com/docs/dynatrace-api/account-management-api/dynatrace-platform-subscription-api)

### 4. Allow the outbound hosts

The app calls two Dynatrace hosts:

- `sso.dynatrace.com`, to exchange the client secret for a short-lived access token;
- `api.dynatrace.com`, to read the rate card.

If your environment limits outbound requests, add both under **Settings → General → External requests**.

Docs: [Allow outbound connections](https://developer.dynatrace.com/develop/app-functions/allow-outbound-connections/)

### 5. Test connection

Click **Test connection**. It runs every step without saving any rates and shows pass or fail for each step:

1. Read the vault entry
2. Get an access token
3. Read the rate card
4. Current licence period
5. Rates for Logs, Events, Traces, Metrics

If a step fails, see [Troubleshooting](#troubleshooting).

### 6. Fetch now

Click **Fetch now**. The app reads the rate card for your current licence period and saves the rates for Logs, Events, Traces and Metrics. Every user then sees costs at these rates.

The status shows the source, when the rates were fetched, and by whom. If a fetch fails, the previous rates are kept.

### Keep the rates fresh

The app never fetches automatically. If the last fetch is more than **30 days** old, a banner at the top of the app asks an admin to fetch again. Fetch again when your licence period changes.

### Manual override

Admins can turn on **Use manual override** and enter their own Logs rates. An override applies only while the switch is on, and only for the rates entered. Values more than 100 times above or below the public list price are saved, with a warning.

## Admins

Open **Configure → Admins**.

**Who is an admin.** Admins are a list of Dynatrace user IDs kept by the app in this environment. The check runs on the server, by user ID. There is no built-in admin.

**The first admin.** On a fresh install the list is empty. The first user whose **Test connection** passes becomes the first admin. That user has to type the connection details, which proves they hold the account's OAuth client.

**Add an admin.** Enter a user ID or an email.

- Your own email resolves to your user ID straight away.
- Any other email is saved as pending. It becomes a real admin entry, by user ID, the first time that person opens the app. A pending entry grants nothing until then.

**Remove an admin.** Click **Remove**. You can't remove the last admin.

Admins see admin emails in full. Other users see them masked.

## Troubleshooting

### Test connection and Fetch now

A failing step shows the message below, plus the HTTP status and the response from Dynatrace. Secrets, tokens and credential fields are removed from the response before it leaves the server.

| Step | Message (shortened) | What to do |
|---|---|---|
| Before the steps | Your user ID couldn't be verified. | Sign in again. |
| Before the steps | Only app admins can test the connection or fetch rates. | Ask an admin to add you. |
| Before the steps | Enter the account UUID and the vault credential ID first. | Enter both. |
| Before the steps | The value entered isn't valid. | The account UUID is 8-4-4-4-12 hexadecimal characters. The vault ID is `CREDENTIALS_VAULT-` followed by letters and digits. |
| Read the vault entry | No Credential Vault entry has this ID. | Check the `CREDENTIALS_VAULT-…` ID. |
| Read the vault entry | You (or this app) may not read this vault entry. | Share the entry with the app admins and allow this app to use it. |
| Read the vault entry | The vault entry must have the AppEngine credential scope. | Edit the entry and add the AppEngine scope. |
| Read the vault entry | Use a Token entry that holds the OAuth client secret. | The entry is the wrong type, or its user or password is empty. Use a Token entry. |
| Read the vault entry | This vault entry holds an access token. | Access tokens expire after 5 minutes. Put the OAuth client secret (`dt0s02.…`) in the entry instead. |
| Read the vault entry | This vault entry doesn't hold an OAuth client secret. | The value should start with `dt0s02.`. |
| Get an access token | The app could not reach the Dynatrace host. | Allow `sso.dynatrace.com` under Settings → General → External requests. |
| Get an access token | Dynatrace SSO rejected the OAuth client. | Check the secret, that the client has **View usage and consumption** (`account-uac-read`), and that the account UUID is the client's account. |
| Get an access token or read the rate card | The rate card service returned an error. | Try again later. |
| Read the rate card | The app could not reach the Dynatrace host. | Allow `api.dynatrace.com` under Settings → General → External requests. |
| Read the rate card | Dynatrace SSO rejected the OAuth client. | The rate card API refused the token. Check the client's permission and the account UUID. |
| Current licence period | The account has no rate card for today's date. | Check your licence period with your Dynatrace contact. |
| Rates for Logs, Events, Traces, Metrics | The current rate card has no Logs, Events, Traces or Metrics rates. | Check your rate card with your Dynatrace contact. |

If a rate is missing from the rate card, the fetch still succeeds. The missing rates are listed, and the app uses the public list price for them.

### Saving settings

These messages can come from any save in Configure, including Fetch now:

| Message (shortened) | What to do |
|---|---|
| You can't remove the last admin. | Add another admin first. |
| The value entered isn't valid. | Check the value and try again. |
| Someone else changed this at the same time. | Reload and try again. |
| You are an app admin, but saving also needs the IAM permission `app-settings:objects:write`. | Ask your Dynatrace administrator to grant it for this app (`shared:app-id = "my.query.optimiser"`). |
| The shared settings couldn't be saved or read right now. | Try again. If you are running the app locally and it has never been deployed, deploy it once: the settings store only exists after the first deployment. |
