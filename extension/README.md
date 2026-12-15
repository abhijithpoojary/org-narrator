# Org Narrator for Chrome

The whole of Org Narrator (Object story, Field story, Unused fields and Org guide) as a Chrome extension.
It works in any Salesforce org you can log in to, with nothing installed in the org.

## How it works

- **Your login, your access.** The extension uses the Salesforce session you already have in Chrome and
  calls your org's own APIs (REST, Tooling and Reports) as you. It sees only what you could see in Setup.
- **Nothing leaves your browser except calls to your org.** There's no Org Narrator server. Code is parsed
  and explained inside the extension page.
- **The same screens as the app.** The extension is built from the app's Lightning web components
  (`force-app/main/default/lwc`), compiled with the open-source LWC compiler. Their Apex calls are answered
  by `src/api/`, which reads the same data with REST calls.
- **No Einstein.** Einstein's Models API can only be called from Apex inside the org, so its buttons don't
  appear in the extension.

## Look

The extension has its own light theme; the Salesforce app keeps its dark one.

- **Soft white surfaces on a gently coloured page** (teal, blue and violet washes that stay put while you
  scroll), and no pure black: text contrast is still WCAG AA or better.
- **A clean professional sans-serif** (Segoe UI Variable on Windows, San Francisco on a Mac).
- **One clear colour per save-order stage** (teal, indigo, amber, purple, blue), tinted number tiles, and a
  teal-blue-violet brand gradient for the logo and the main buttons.

How it's built: `theme/recolor.mjs` converts every colour of the app's stylesheets to the light palette, then
`theme/_tokens.css` (palette, type, shared controls) and `theme/<component>.css` are added on top, at build
time. The app's own files aren't changed.

## Build and load

```bash
npm install
npm run build:extension      # writes extension/dist
```

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension/dist` folder.
4. Open a Salesforce tab, log in, and click the **Org Narrator** button in the toolbar.

It opens on the object (and field) of the page you were on: a record, a list view, or an object or field
in Object Manager. Without a Salesforce tab it lists the orgs you're logged in to.

After a rebuild, reload the Org Narrator tab. After changing `static/manifest.json` or
`static/background.js`, also click the reload icon on the extension's card.

## What's different from the app

| | Salesforce app | Chrome extension |
| --- | --- | --- |
| Install | Deploy the package, assign the permission set | Load the extension |
| Who can use it | Users with the permission set and View Setup | Anyone with API access (code, flows and Tooling data need View Setup, as in Setup) |
| Tooling API (flows, validation rules, "Where is this used?") | Per-user Named Credential, set up once per org | Your session, no setup |
| Unused-fields scan | Batch Apex, keeps running after you leave | Runs in the Org Narrator tab; keep it open |
| Saved scan results and business areas | In the org | In this browser (per org) |
| Einstein | Optional add-on | Not available |

**API limits.** Every call the extension makes counts toward your org's daily API request limit
(15,000 a day in a Developer Edition). A full Org guide or unused-field scan in a big org can take a few
thousand calls.

## Folders

| Path | What's in it |
| --- | --- |
| `src/main.js` | The page: connects to the org, shows the org picker or the app |
| `src/sf.js` | REST and Tooling calls with your session; describe cache |
| `src/api/` | Stand-ins for the app's Apex classes (same inputs and answers) |
| `src/modules/lightning/` | Stand-ins for `lightning-icon`, `lightning/navigation` and `lightning/platformResourceLoader` |
| `theme/` | The light theme: colour converter, shared tokens and one layer per screen |
| `static/` | Manifest, toolbar button (`background.js`), page, styles and icons |
| `../scripts/build-extension.mjs` | The build |
