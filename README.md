# Org Narrator

**Click any object or field and get a plain-English story of everything that happens to it.**

Org Narrator explains a Salesforce org the way a colleague would. It reads your triggers, Apex classes,
flows, validation rules and workflow rules, and tells you in sentences what runs, in the order Salesforce
actually runs it.

It's built for admins, business analysts and consultants, especially anyone who inherits an org they
didn't build.

- **Plain English.** Explanations read like a person talking, not a dependency graph.
- **Nothing leaves your org.** There's no outside server: everything runs inside Salesforce and your browser.
- **Your access, nothing more.** You only see what Setup already shows you.
- **AI is optional.** Explanations are rule-based. Einstein can rewrite them in friendlier words if an
  admin turns it on, and it only ever sees the sentences on the page, never code or records.

> Status: early version, tested in Developer Edition orgs. Not on AppExchange yet.

---

## What it does

### Object story

Everything that runs when a record is saved, in Salesforce's order of execution: before-save flows, before
triggers, validation rules, after triggers and after-save flows. Triggers are followed into their handler
classes and explained with a worked example. A **Watch out** panel flags fields written by more than one
automation.

![Object story: a trigger explained with an example](docs/images/object-story-trigger-example.png)

### Field story

Where a field is used (Apex lines, formulas, flows, validation rules, layouts and reports), how many records
hold a value, and whether it's safe to delete, with the reasons and an honest list of what wasn't checked.
It also finds field names hidden inside dynamic queries.

![Field story: delete verdict](docs/images/field-story-verdict.png)

### Unused fields

A background scan of every custom field: data, recent activity, field history, references, reports and who
can see it. Each field gets a score and a verdict (**Likely unused**, **Possibly unused** or **In use**)
with every reason in plain English. Export to CSV.

![Unused fields overview](docs/images/unused-fields-overview.png)

### Org guide

The whole org's automation as a handbook. **For business users**: business areas and journeys
("Creating an Opportunity": what you do, what Salesforce does for you, what stops the save). **Technical**:
every process with its automation in save order, and the chains between processes. Download as Word or
Markdown.

![Org guide: a business journey](docs/images/org-guide-business.png)

---

## Install in your org

You need the [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) and an org where you
can deploy (a Developer Edition or sandbox is best for trying it).

```bash
sf org login web --alias my-org
sf project deploy start --source-dir force-app --target-org my-org
sf org assign permset --name Org_Narrator_User --target-org my-org
sf org open --path lightning/n/Org_Narrator --target-org my-org
```

Users need the **Org Narrator User** permission set **and** *View Setup and Configuration* from their own
profile or permission sets. The permission set deliberately doesn't grant View Setup, so nobody sees more
than Setup already shows them.

**Try it on demo automation:** `sf project deploy start --source-dir samples --target-org my-org` adds an
Opportunity trigger and handler, then pick **Opportunity** in the app.

**On a record page:** open a record → gear → **Edit Page** → drag **Org Narrator** onto the page → Save. It
reads the page's object, so the object picker is hidden.

### Optional: Tooling API connection

Flows, validation rules and "Where is this used?" data come from Salesforce's Tooling API. Each user
connects once, as themselves, through a per-user Named Credential. Follow
[docs/setup-tooling-connection.md](docs/setup-tooling-connection.md). Without it, Org Narrator still
explains Apex triggers and shows what it couldn't read.

### Optional: Einstein add-on

Needs Einstein generative AI in the org. Deploy the add-on and Einstein buttons appear:

```bash
sf project deploy start --source-dir einstein --target-org my-org
```

It's off for everyone until a user clicks **Explain with Einstein**, or an admin turns on automatic
explanations for the org.

---

## Or use the Chrome extension (nothing to install in the org)

The same four modules also run as a Chrome extension that works in **any org you can log in to**: no
package, no permission set and no setup. It reads the org with your own Salesforce login, so it only shows
what your access allows, and nothing goes anywhere except your org. Einstein isn't available there (it needs
Apex inside the org).

```bash
npm install
npm run build:extension
```

Then open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick
`extension/dist`. Open any Salesforce tab and click the Org Narrator button in the toolbar. See
[extension/README.md](extension/README.md).

---

## Project layout

| Folder | What's in it |
| --- | --- |
| `engine/` | The explanation engine (JavaScript): parses Apex, extracts facts, writes English. Built into a static resource. |
| `force-app/` | The app: Apex controllers, Lightning web components, custom objects, permission set, tab and app |
| `extension/` | The Chrome extension: the same screens, reading the org with your browser login |
| `einstein/` | Optional Einstein add-on (the only code that uses the Models API) |
| `org-setup/` | Example per-org Tooling connection metadata (see the setup guide); not part of the app |
| `samples/`, `demo-org/` | Demo automation for trying it out in a dev org |
| `docs/` | Setup guide and notes |

### Working on the engine

```bash
npm install
npm test               # engine tests
npm run build:engine   # rebuilds force-app/main/default/staticresources/ApexNarrator.js
```

The built static resource must keep esbuild's `keepNames: true`: the engine relies on parser class names.

---

## Licence

Copyright © 2026. All rights reserved. No licence is granted yet: you're welcome to read the code and try
it in your own org, and to get in touch about anything else.

Third-party code bundled in the static resource is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
