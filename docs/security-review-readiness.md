# Security review readiness (checked 2026-12-08)

Salesforce Code Analyzer 5.16, rule selectors **AppExchange** and **Recommended**, workspace `force-app` (the product only; `samples` and `demo-org` are not shipped).

```
sf code-analyzer run --workspace force-app --rule-selector AppExchange --rule-selector Recommended --output-file ca.html
```

## Status after fixes (2026-12-08)

Re-run on the same rules: **0 CRUD/FLS, 0 SOQL injection, 0 sharing, 0 empty catch, 0 unused variables.** Total 4,614 → 3,293 (the rest is the bundled parser and theme colours). Left: the two documented false positives (`NAMED_CREDENTIAL` name, `SeeAllData` in the reports test).

- Setup-object queries and the settings DML now run in user mode. `checkAccess()` stays in **system mode on purpose** (`WITH SYSTEM_MODE` + comment): a user without View Setup can't query PermissionSetAssignment in user mode, so the "you need View Setup" message would become a crash (found by the existing test).
- New test `worksForANonAdminInUserMode` (Standard User + permission set + View Setup) passes: objects, triggers, flows and class bodies are all readable in user mode. 62/62 tests pass; every class 85–100%.
- `Org_Narrator_Settings__c` is Protected, `Resolver` uses `inherited sharing`, the empty catch logs, the count query escapes its names, the LWC's dead worker code is gone and `NarratorWorker` is built to `dist/` for the extension only (deleted from the org). The bundle banner shows the real engine version and names ANTLR's licence too.

**Blockers 1 and 2 fixed (2026-12-08):**
- The External Credential, Named Credential and the principal-access permission set left the package (`org-setup/`, created per org with `docs/setup-tooling-connection.md`). The External Credential names the Auth. Provider, which holds a secret, so it could never ship either.
- Einstein moved to an add-on (`einstein/`, class `OrgNarratorEinsteinModels`), found at runtime with `Type.forName`. `force-app` has no `aiplatform` reference; without the add-on the page hides every Einstein button. 67/67 tests pass, and the main package's tests also pass without the add-on.

**Still open:** the Graph Engine scan, a namespace + 2GP build, and a test install into a fresh org (with and without the add-on).

## Result before fixes, in one line

**Not ready yet.** Two items block packaging (the org-specific Named Credential URL, and the hard Einstein dependency, which may block installs), 20 CRUD/FLS findings need fixing, and a handful need a written false-positive note. No `eval`, `new Function`, `innerHTML` or `lwc:dom="manual"` anywhere.

## Counts

| Where | Findings | What they are |
| --- | --- | --- |
| `staticresources/ApexNarrator.js`, `NarratorWorker.js` | 3,246 | Bundled third-party code (apex-parser + ANTLR) after esbuild: `prefer-const`, `no-var`, `no-unused-vars`, `constructor-super`. Style rules, not security. |
| LWC CSS | 1,092 | `slds/no-hardcoded-values-slds2`: our dark theme uses its own colours. Style, not security. |
| Apex | ~280 | 20 CRUD/FLS, 1 SOQL injection, 1 sharing, 1 "hard-coded credential", 1 empty catch, plus style (ApexDoc, complexity, braces). |
| Flow engine | 1 "Critical" | Not a finding: the Flow scanner needs Python 3.10+, which isn't installed. `force-app` has no flows. |

## Must fix before submitting

1. **Named Credential URL is this org's My Domain** (`namedCredentials/Org_Narrator_Tooling`: `https://orgfarm-…develop.my.salesforce.com`). A package can't carry it. Options: ship it out of the package and let the setup guide create it (like the External Client App), or check whether a relative/`{!$Org…}`-style URL works for a same-org Named Credential (not verified).
2. **Einstein is a compile-time dependency.** `OrgNarratorEinstein` uses `aiplatform.ModelsAPI` types directly. In a managed package this probably makes install require Einstein generative AI in the customer org (not verified; confirm with a test install into an org without it). Fix: move Einstein into a small extension package, or call it through an interface that's only resolved at runtime.
3. **CRUD/FLS (20 × `ApexCRUDViolation`).** Reviewers expect every query and DML to respect the user's access.
   - Read queries on setup objects without user mode: `OrgNarratorController` 93, 120, 133, 167, 252, 306; `OrgNarratorFieldController` 64, 78, 106, 110; `OrgNarratorFieldScanController` 48, 155, 181; `OrgNarratorGuide` 97, 140, 346; `OrgNarratorTooling` 382; `OrgNarratorSettings` 46. Add `WITH USER_MODE`. Our users have View Setup (hard rule 3), so this should still work, **but test it as a user with only the permission set + View Setup** (not an admin): some setup objects (ApexClass bodies, FlowDefinitionView, AsyncApexJob) may behave differently in user mode.
   - DML: `OrgNarratorSettings` 40 `upsert row` in system mode → `Database.upsert(row, AccessLevel.USER_MODE)`; admins with Customize Application can edit custom settings, so the behaviour stays the same.
   - The PermissionSetAssignment checks in `checkAccess()` and `canEdit()` check the user's own permissions; user mode is fine there too.
4. **Custom setting visibility.** `Org_Narrator_Settings__c` is **Public**. Make it **Protected** for the managed package so only our code can read or change it.
5. **Don't ship `NarratorWorker`.** Lightning Web Security blocks it, so it's dead code in the package and adds ~1,300 findings. Keep it in the build for the Chrome extension, but leave it out of `force-app` (or `.forceignore` it for packaging).

## Explain as false positives (write these into the review submission)

| Finding | Why it's safe |
| --- | --- |
| `ApexSOQLInjection`, `OrgNarratorFieldController` 148 | The object and field names come from `Schema` describe (`d.getName()`, describe field names), never from user text, and the query runs `WITH USER_MODE`. Add a comment and, to be safe, `String.escapeSingleQuotes`. |
| `AvoidHardcodedCredentialsInFieldDecls`, `OrgNarratorTooling` 12 | `NAMED_CREDENTIAL = 'Org_Narrator_Tooling'` is the Named Credential's *name*, not a secret. Tokens are held by Salesforce per user. |
| `ApexUnitTestShouldNotUseSeeAllDataTrue`, `OrgNarratorReportsTest` 7 | Report records can't be created in tests, and the Reports API needs real ones. |
| `AvoidHardcodingId` in tests | Fake ids for mocked Tooling responses; no real records. |
| 3,246 findings in `ApexNarrator.js` | Bundled open-source parser (apex-parser, ANTLR; BSD-3, notice at the top of the file), built with esbuild. No `eval`/`new Function`, no network calls; it only parses text it's given. |
| SLDS hard-coded values | Deliberate custom theme; no security impact. |

## Small fixes worth doing anyway

- `ApexSharingViolations`, `OrgNarratorGuide` 333: inner class `Resolver` queries without declaring sharing → add `inherited sharing`.
- `EmptyCatchBlock`, `OrgNarratorFieldScanController` 134: keep the comment but record why (e.g. a debug line) so it isn't empty.
- 5 `no-unused-vars` in LWC JS.
- `ApexUnitTestClassShouldHaveRunAs` (14): wrap tests in `System.runAs` where they aren't already.
- The bundle banner says `Org Narrator engine v0.1.0`, but the engine is 0.11.0.

## Checked by hand, outside the scanner

- **Callouts:** only to the same org's own Tooling API through the per-user Named Credential; no other endpoint. Say so in the submission, with a data-flow diagram.
- **Einstein:** opt-in (a click, or an admin's org setting), sends only the page's own sentences, never code or records, via Salesforce's Models API inside the trust boundary.
- **Downloads** (Markdown, Word, CSV) are built in the browser as `data:` URLs; nothing goes to a server.
- **Access:** every `@AuraEnabled` method calls `checkAccess()` (custom permission + View Setup); classes are `with sharing`.
- **Licences:** the apex-parser/ANTLR BSD-3 notice is at the top of the static resource (hard rule 5).

## Not covered by this check

- The Flow scanner (needs Python 3.10+; no flows in `force-app` today).
- The **Salesforce Graph Engine / DFA** path-based scan, which the review also asks for: `sf code-analyzer run --rule-selector sfge` (slow; run before submitting).
- A test install of the packaged app into a fresh org without Einstein or Tooling setup.
- The review's own manual penetration testing.
