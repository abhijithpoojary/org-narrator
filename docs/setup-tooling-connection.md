# Org Narrator: Tooling API connection (one-time setup)

Org Narrator reads flows, validation rules and "where is this used?" data through Salesforce's
**Tooling API**. Apex can't call that API with the Lightning session, so the org gets a small
OAuth setup that lets each user connect **as themselves**:

| Piece | What it is | Who sets it up |
| --- | --- | --- |
| External Client App "Org Narrator" | The OAuth app that signs users in to this same org for API calls | Admin (you), once |
| Auth. Provider "Org_Narrator" | Runs that sign-in, using the app's consumer key and secret | Admin (you), once |
| External Credential "Org_Narrator_Tooling" (per-user principal) | Stores each user's own token, so every call runs with that user's access | Admin (you), once |
| Named Credential "Org_Narrator_Tooling" | The address Apex calls: `callout:Org_Narrator_Tooling/services/data/...` | Admin (you), once |
| Permission set "Org Narrator Tooling Access" | Gives users access to the per-user credential | Admin (you), once, then assign it with "Org Narrator User" |
| Connect | Each user clicks it once to authorize | Every user |

Nothing leaves Salesforce: the org calls its own API.

Values for your org (replace `<your-domain>` with your My Domain, from Setup → My Domain):

- Callback URL: `https://<your-domain>.my.salesforce.com/services/authcallback/Org_Narrator`

---

## Step 1: External Client App (admin, ~3 minutes)

1. **Setup → Quick Find → "External Client App Manager" → New External Client App.**
2. Basic information:
   - External Client App Name: `Org Narrator`
   - API Name: `Org_Narrator`
   - Contact Email: your email
   - Distribution State: **Local**
3. **API (Enable OAuth Settings)**: tick **Enable OAuth**.
   - Callback URL: the callback URL above.
   - OAuth Scopes: from **Available OAuth Scopes**, move these two to **Selected OAuth Scopes**:
     - **Manage user data via APIs (api)**: the 2nd item in the list. Its label starts with "Manage user data", not "API".
     - **Perform requests at any time (refresh_token, offline_access)**.
   - Flow Enablement: leave **all** boxes unticked. The normal web server (authorization code) flow is on without them; "Enable Authorization Code and Credentials Flow" is a different, headless flow.
   - Security: keep **Require secret for Web Server Flow** and **Require secret for Refresh Token Flow** ticked.
     Salesforce now forces three settings on (greyed out, "contact Support" to change):
     - PKCE: tick PKCE in the Auth. Provider too (step 2).
     - Refresh token rotation.
     - A 30-day idle limit on refresh tokens: a user who doesn't use Org Narrator for 30 days clicks Connect again.
4. **Create.**
5. Open the app → **Settings** tab → **OAuth Settings** → **Consumer Key and Secret**. Salesforce may email you a verification code. Keep this tab open: you'll paste both values in step 2.
6. **Policies** tab → **Edit** → OAuth Policies:
   - Permitted Users: **All users may self-authorize**.
   - Refresh Token Policy: **Refresh token is valid until revoked**.
   - Save.

## Step 2: Auth. Provider (admin, ~2 minutes)

1. **Setup → Quick Find → "Auth. Providers" → New.**
2. Provider Type: **Salesforce**.
3. Fill in:
   - Name: `Org Narrator`
   - URL Suffix: `Org_Narrator` (this must match the end of the callback URL)
   - Consumer Key / Consumer Secret: paste them from step 1.
   - Authorize Endpoint URL: `https://<your-domain>.my.salesforce.com/services/oauth2/authorize`
   - Token Endpoint URL: `https://<your-domain>.my.salesforce.com/services/oauth2/token`
   - Default Scopes: `api refresh_token`
   - Tick **Use Proof Key for Code Exchange (PKCE) Extension**.
   - Leave Registration Handler empty.
4. **Save.** In **Salesforce Configuration**, check that **Callback URL** is exactly the callback URL above. If it's different, copy it into the External Client App's Callback URL (step 1.3).

## Step 2b: External Credential, Named Credential, permission set (admin, ~4 minutes)

These are **not in the Org Narrator package** (decided 2026-12-08): the External Credential refers to the
Auth. Provider by name and the Named Credential holds this org's own address, so neither can ship.
Org Narrator works without them; only flows, validation rules and "where is this used?" need them.

1. **External Credential.** Setup → Quick Find → **Named Credentials** → **External Credentials** tab → **New**:
   - Label `Org Narrator Tooling`, Name `Org_Narrator_Tooling`
   - Authentication Protocol **OAuth 2.0**, Authentication Flow Type **Browser Flow**
   - Scope `api refresh_token`, Identity Provider (Auth. Provider) **Org Narrator** from step 2
   - Save, then under **Principals** → **New**: Parameter Name `PerUser`, Identity Type **Per User Principal**, Sequence 1.
2. **Named Credential.** Named Credentials tab → **New**:
   - Label `Org Narrator Tooling`, Name `Org_Narrator_Tooling` (Org Narrator calls it by this name)
   - URL: your org's My Domain, e.g. `https://<mydomain>.my.salesforce.com`
   - External Credential **Org Narrator Tooling**; keep **Generate Authorization Header** ticked.
3. **Permission set.** Setup → Permission Sets → **New**: Label `Org Narrator Tooling Access`. Open
   **External Credential Principal Access** → Edit → add `Org_Narrator_Tooling - PerUser` → Save.
   Assign it to everyone who has **Org Narrator User**.

**Developers:** `org-setup/` in the project holds this metadata as retrieved from `narrator-dev`
(same three pieces). For another dev org, create the Auth. Provider first, change the Named Credential URL,
then `sf project deploy start --source-dir org-setup --target-org <alias>` and assign
`Org_Narrator_Tooling_Access`.

## Step 3: Connect (every user, once)

Open Org Narrator and pick a field in the Field Story. If you're not connected yet, it shows a
**Connect** button that opens your personal **External Credentials** settings
(`/lightning/settings/personal/ExternalCredentials/home`). Click **Allow Access** next to
"Org Narrator Tooling" and approve the sign-in. From then on, Tooling calls run as you. You need
to connect again after 30 days without use: the External Client App forces an idle limit on
refresh tokens.

---

### Why per-user?

A shared ("named principal") credential would let everyone see Tooling data through one admin's
access. Per-user means Org Narrator never shows a user more than Setup already shows them
(hard rule 3).

### Never commit secrets

The consumer secret lives only in the Auth. Provider in the org. The project doesn't ship the Auth.
Provider or the External Client App; each org creates its own with this guide.
