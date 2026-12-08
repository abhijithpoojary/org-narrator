# Publishing Org Narrator on AppExchange (free listing)

Written 2026-12-08 from general knowledge of the Salesforce partner process, not from the live partner
site. Screens, names and rules change: **check each step against the Partner site and the ISVforce
Guide** as you go, and update this file when something differs.

The path, start to finish:

```
1 Join the partner program  ->  2 Partner Business Org + Dev Hub  ->  3 Register a namespace
->  4 Make the project a managed package  ->  5 Build a beta version  ->  6 Test-install it
->  7 Promote (release) it  ->  8 Connect it to the Partner Console  ->  9 Security review
->  10 Create the listing  ->  11 Publish
```

Expect **4 to 10 weeks** in total; most of that is waiting for the security review.

---

## Before you start (decisions)

| Decision | Notes |
| --- | --- |
| Public name | Must not contain "Salesforce" or "Force" (hard rule 6). "Org Narrator" is fine; check it isn't already taken on AppExchange. |
| Namespace | A short prefix (e.g. `orgnarr`), **permanent**: it's in every API name forever. Lower case, letters and numbers, max 15 characters. |
| Packages | Main package **Org Narrator** = `force-app`. Optional **Org Narrator Einstein** add-on = `einstein/` (same namespace, depends on the main package). `org-setup/`, `samples/`, `demo-org/` are never packaged. |
| Price | Free: no security review fee (check the current fee page), no revenue share. |

Managed packages are **hard to change after release**: you can't delete global/public-to-subscriber
pieces or custom fields easily. Clean up names and fields before the first *promoted* version.

---

## Step 1: Join the Salesforce Partner Program (free)

1. Go to the Salesforce Partner site (partners.salesforce.com) and **sign up as an ISV / AppExchange
   partner** (the free entry tier).
2. Accept the partner program agreement (only you can do this).
3. You get access to the **Partner Console** (where listings and security reviews live) and Trailhead
   partner learning.

## Step 2: Partner Business Org (PBO) and Dev Hub

1. Request your **Partner Business Org** from the Partner Console (sometimes created automatically
   when you join). It's your company's own Salesforce org for partners: it holds your listings'
   back office and the License Management App.
2. In the PBO: **Setup → Dev Hub → Enable Dev Hub**, then **Enable Unlocked Packages and
   Second-Generation Managed Packages**. Salesforce recommends the PBO as the Dev Hub for
   AppExchange packages, because packages belong to the Dev Hub that created them.
3. Log in from the CLI:
   ```powershell
   sf org login web --alias narrator-hub --set-default-dev-hub
   ```

## Step 3: Register the namespace

1. Sign up for a **new, empty Developer Edition org** just for the namespace (not narrator-dev).
2. In it: **Setup → Package Manager → Namespace Prefix → Edit**, enter the prefix, check
   availability, save. This can't be undone.
3. In the Dev Hub (PBO): open the **Namespace Registries** tab (App Launcher) → **Link Namespace**,
   and log in to the namespace org. The namespace is now usable for packages from this Dev Hub.

## Step 4: Make the project a managed package

1. In `sfdx-project.json` set `"namespace": "orgnarr"` (your prefix).
2. Create the packages (once):
   ```powershell
   sf package create --name "Org Narrator" --package-type Managed --path force-app --target-dev-hub narrator-hub
   sf package create --name "Org Narrator Einstein" --package-type Managed --path einstein --target-dev-hub narrator-hub
   ```
   The CLI adds the package ids to `sfdx-project.json`. Give the Einstein package a dependency on the
   main one there (`"dependencies": [{ "package": "Org Narrator", "versionNumber": "1.0.0.LATEST" }]`).
3. Add `versionName` / `versionNumber` (e.g. `1.0.0.NEXT`) to each package directory.
4. **Things to check in the namespaced code** (not verified yet, test them in step 6):
   - `callout:Org_Narrator_Tooling`: the subscriber creates this Named Credential **without** a
     namespace. Check managed code still finds it; if not, the code needs the subscriber-namespace
     form or the setup guide must say so.
   - `Type.forName('OrgNarratorEinsteinModels')` from the main package finding the add-on class in the
     same namespace (may need `Type.forName('orgnarr', 'OrgNarratorEinsteinModels')`).
   - `@NamespaceAccessible` on `OrgNarratorEinstein` and its `Writer` (already added).
   - Hard-coded API names in LWC/Apex strings (e.g. `Org_Narrator_Settings__c`, `c__view` links)
     get the namespace automatically in most places, but string-built SOQL does not.
5. Create a scratch org definition (`config/project-scratch-def.json`) if the CLI asks for one; the
   build runs the tests in a scratch org.

## Step 5: Build a beta version

```powershell
sf package version create --package "Org Narrator" --installation-key-bypass --code-coverage --wait 60 --target-dev-hub narrator-hub
```

- `--code-coverage` runs every test; **75% overall** is required to promote later (our classes are 85–100%).
- The tests run in a fresh scratch org **without** narrator-dev's data, Apex Recipes or reports. Ours
  were written for that (own users, Product2, reports optional), but this is the first real proof.
- The result is a `04t…` version id and an install URL. Betas can only go into sandboxes, scratch
  orgs and Developer Edition orgs, and can't be upgraded: fine for testing.
- Then the add-on: `sf package version create --package "Org Narrator Einstein" …`.

## Step 6: Test-install it in a fresh org

1. Sign up for a **new Developer Edition org** (or a Trailhead Playground).
2. Install: `https://login.salesforce.com/packaging/installPackage.apexp?p0=04t…` (or
   `sf package install --package 04t… --target-org <alias> --wait 20`).
3. Work through it as a new customer would:
   - Assign **Org Narrator User**; confirm View Setup comes from the profile, not from our permission set.
   - Open the app **without** the Tooling setup: triggers explained, flows/validation rules show the
     "connect" notice, nothing crashes.
   - Follow `docs/setup-tooling-connection.md` end to end in that org (this also checks the guide).
   - Without the Einstein add-on: no Einstein buttons. Install the add-on: buttons appear.
   - Unused fields scan, Field Story, Org guide.
4. Fix, build a new beta, repeat until clean.

## Step 7: Promote (release) the version

```powershell
sf package version promote --package "Org Narrator@1.0.0-1" --target-dev-hub narrator-hub
```

A promoted version can be installed in production orgs and is what you submit for review. After this,
the package's components are locked in (see "hard to change" above).

## Step 8: Connect the package to the Partner Console

1. Partner Console → **Publishing** (or **Technologies / Solutions**) → connect your package. For
   2GP you log in to the **Dev Hub** that owns it.
2. Optional but useful even for free apps: install the **License Management App** in the PBO and
   register the package with it, so you can see which orgs installed it.

## Step 9: Security review (required, also for free apps)

Start it from the Partner Console (**Security Review** on your solution). The wizard asks for:

| What | Org Narrator |
| --- | --- |
| Package version | The promoted `04t` of Org Narrator (and the add-on if you list it). |
| Test org + login | A Developer Edition org with the package installed and configured (Tooling connected, sample automation like `demo-org`), plus a user for the reviewers. Don't reuse narrator-dev. |
| Scan reports | Code Analyzer (AppExchange + Recommended) **and the Graph Engine scan** (`--rule-selector sfge`), as HTML/CSV. See `docs/security-review-readiness.md`. |
| False-positive document | The table in `docs/security-review-readiness.md` (Named Credential name, SeeAllData in the reports test, the bundled parser's lint findings, theme colours). |
| External endpoints | Only the customer's own org (Tooling API through the per-user Named Credential) and Einstein's Models API. No Org Narrator servers. |
| Architecture / data flow | One page: browser parses code; Apex reads metadata as the user; nothing leaves Salesforce. |
| Documentation | Install guide, `docs/setup-tooling-connection.md`, what Einstein sends (opt-in), permissions needed. |
| Fee | Free apps: none (confirm on the fee page). |

Typical wait: several weeks. If it fails, you get a report: fix, build and promote a new version,
resubmit.

## Step 10: Create the listing

In the Partner Console → **Listings → New** (can be drafted while the review runs):

- Title, tagline (one line), description (what it does, who it's for).
- Screenshots (Object story, Field Story, Unused fields, Org guide) and optionally a short video.
- Pricing: **Free**. Editions supported. Categories (Admin & Developer Tools, IT & Administration).
- Requirements: View Setup and Configuration, Lightning; Tooling connection optional; Einstein add-on
  optional (needs Einstein generative AI).
- Support: an email or website, and a privacy statement ("no data leaves your org").
- Link the package version to the listing.

## Step 11: Publish

After the security review passes, set the listing to **Public**. Done: it's on AppExchange.

---

## Free alternative while you wait

Share an **unlocked package** (no review needed) from your website or GitHub with its install link.
Unlocked and managed packages can't be converted into each other, so pick the managed path for
AppExchange from the start, and use unlocked only for early testers.

## Checklist

- [ ] Partner program joined, agreement accepted
- [ ] PBO received, Dev Hub + 2GP enabled
- [ ] Namespace registered and linked
- [ ] `sfdx-project.json` namespaced, packages created
- [ ] Beta built with coverage
- [ ] Fresh-org test install passes (with and without the add-on, with and without Tooling)
- [ ] Graph Engine scan run and cleaned up
- [ ] Version promoted
- [ ] Package connected in the Partner Console
- [ ] Security review submitted
- [ ] Listing drafted
- [ ] Review passed, listing public
