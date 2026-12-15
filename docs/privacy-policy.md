# Org Narrator: privacy policy

*Applies to the Org Narrator browser extension and the Org Narrator Salesforce app. Last updated: 14 December 2026.*

Org Narrator explains a Salesforce org in plain English. It's built so that **nothing about your org
leaves Salesforce or your browser**. There is no Org Narrator server, no account, no analytics and no
advertising.

## What the extension reads, and why

| What | Why | Where it goes |
| --- | --- | --- |
| The Salesforce session cookie (`sid`) of the org you open Org Narrator for | To call that org's own APIs as you, exactly like the Salesforce pages you already use | Only to that same org, in the `Authorization` header of its own API calls |
| The address of the Salesforce tab you clicked the toolbar button on | To know which org, object or field to explain | Nowhere: it's used inside the extension only |
| Your org's setup and code: objects, fields, triggers, Apex classes, flows, validation rules, workflow, approvals, reports, field permissions and field history dates | To explain what runs when a record is saved, where a field is used, and which fields look unused | Read from your org into the extension page; nowhere else |
| Counts of records that have a value in a field (and the date of the newest one) | To judge whether a field is used | Same as above. Org Narrator reads counts and dates, not the records' contents |

Everything is read **with your own access**: Org Narrator sees only what your Salesforce user can already
see, and it never changes anything in your org.

## What is stored, and where

Two things are saved in your browser's extension storage (`chrome.storage.local`), separately for each org:

- the results of your latest unused-field scan (field names, counts, scores and the reasons shown on screen)
- business area names you choose in the Org guide

They stay on your computer. Remove them by deleting the extension, or by clearing its storage in Chrome's
extension settings. Downloads you make (Markdown, Word, CSV) are created in your browser and saved where you
choose.

## What is never done

- No data is sent to Org Narrator, to its author or to anyone else. The only network calls go to the
  Salesforce org you're looking at.
- No data is sold, shared, or used for advertising, profiling or credit decisions.
- No tracking, analytics, cookies of its own, or remote code.
- The session cookie is never stored by the extension, logged or sent anywhere except your own org.

## The Salesforce app

The packaged Salesforce app runs entirely inside your org. Its optional Einstein add-on sends only the plain
English sentences Org Narrator wrote (never code or records) to Salesforce's Einstein, inside Salesforce's
trust boundary, and only after you or your admin turn it on. The browser extension has no Einstein features.

## Changes and contact

If this policy changes, the new version will be published here with a new date. Questions: open an issue at
https://github.com/abhijithpoojary/org-narrator/issues.

Org Narrator is an independent project and isn't affiliated with or endorsed by Salesforce, Inc.
Salesforce is a trademark of Salesforce, Inc.
