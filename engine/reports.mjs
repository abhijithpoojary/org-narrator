/**
 * reports.mjs
 * Which reports use a field, from report definitions (Apex Reports.ReportManager.describeReport,
 * flattened by OrgNarratorReports.describeReports into "places": column, grouping, filter,
 * crossFilter, summary, bucket, each with a column token).
 *
 * Column tokens come in two styles (seen in the org 2026-12-07):
 *   - custom report types and custom fields everywhere: "Contact.Languages__c",
 *     "WorkCapacityAvailability.ServiceTerritory.Name"
 *   - standard report types, standard fields: legacy names such as "AMOUNT", "NEXT_STEP",
 *     "STAGE_NAME", "CLOSED" (IsClosed), "OPPORTUNITY_NAME" (Name), "ACCOUNT.NAME", "ACCOUNT_NAME"
 * Summaries are prefixed: "s!AMOUNT" (sum), "a!" average, "m!" smallest, "mx!" largest, "u!" unique.
 *
 *   findReportUsage({ objectApiName, field, reports, definitions })
 *     -> { hits[{ id, name, developerName, folderName, format, namespacePrefix, certainty, places[] }],
 *          checked, unreadable[{ id, name, error }] }
 */

const SUMMARY = { s: "sum", a: "average", m: "smallest value", mx: "largest value", u: "unique count" };

/** "NextStep" -> "NEXT_STEP", "Application__c" -> "APPLICATION__C" */
function snake(api) {
  return String(api || "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

/** Legacy column names a standard report type may use for this field. */
function legacyNames(objectApiName, fieldApiName) {
  const f = snake(fieldApiName);
  const names = new Set([f]);
  if (f.startsWith("IS_")) names.add(f.slice(3)); // IsClosed -> CLOSED
  if (/^name$/i.test(fieldApiName)) names.add(`${snake(objectApiName)}_NAME`); // OPPORTUNITY_NAME
  if (/_ID$/.test(f)) names.add(f.slice(0, -3)); // AccountId -> ACCOUNT
  return names;
}

/** Does the report type's base look like this object? ("ContactList" for Contact, "Opportunity") */
function baseIsObject(reportType, objectApiName) {
  const t = String(reportType || "").toLowerCase();
  const o = objectApiName.toLowerCase();
  return t === o || t.startsWith(o);
}

/**
 * How sure we are that a column token means objectApiName.field: "sure", "likely", "maybe" or null.
 * @returns {string|null}
 */
export function matchToken(token, reportType, objectApiName, fieldApiName) {
  if (!token) return null;
  const clean = String(token).replace(/^[a-z]+!/, "");
  const parts = clean.split(".");
  const last = parts[parts.length - 1];
  const prev = parts.length > 1 ? parts[parts.length - 2] : null;
  const obj = objectApiName.toLowerCase();
  const exact = last.toLowerCase() === fieldApiName.toLowerCase();
  const legacy = legacyNames(objectApiName, fieldApiName).has(last.toUpperCase());

  if (exact && prev) {
    if (prev.toLowerCase() === obj) return "sure";                       // Contact.Languages__c
    if (/__r$/i.test(prev) && /__c$/i.test(fieldApiName)) return "maybe"; // Opportunity.Primary__r.Languages__c
    return null;                                                         // Account.X: another object's field
  }
  if (legacy) {
    if (prev) return prev.toUpperCase() === snake(objectApiName) ? "likely" : null;   // ACCOUNT.NAME
    if (/^name$/i.test(fieldApiName) && last.toUpperCase() === `${snake(objectApiName)}_NAME`) return "likely";
    return baseIsObject(reportType, objectApiName) ? "likely" : null;   // AMOUNT on an Opportunity report
  }
  if (exact && !prev && baseIsObject(reportType, objectApiName)) return "likely";
  return null;
}

/** "summary: sum" etc. for one place, in words. */
function describePlace(p) {
  const prefix = String(p.token || "").match(/^([a-z]+)!/);
  switch (p.kind) {
    case "column": return "shown as a column";
    case "grouping": return "groups the report";
    case "filter": return `filters the report${p.detail ? ` (${p.detail.trim()})` : ""}`;
    case "crossFilter": return `used in a cross filter${p.detail ? ` (${p.detail.trim()})` : ""}`;
    case "summary": return `summarised${prefix && SUMMARY[prefix[1]] ? ` (${SUMMARY[prefix[1]]})` : ""}`;
    case "bucket": return `a bucket field${p.label ? ` “${p.label}”` : ""} is built on it`;
    default: return p.kind;
  }
}

const RANK = { sure: 0, likely: 1, maybe: 2 };

/**
 * @param {{objectApiName:string, field:{apiName:string}, reports:object[], definitions:Object<string,object>}} input
 *        reports: OrgNarratorReports.ReportRef[]; definitions: report id -> ReportDefinition
 */
export function findReportUsage({ objectApiName, field, reports = [], definitions = {} }) {
  const hits = [];
  const unreadable = [];
  let checked = 0;
  for (const r of reports) {
    const def = definitions[r.id];
    if (!def) continue;
    if (def.error) {
      unreadable.push({ id: r.id, name: r.name, error: def.error });
      continue;
    }
    checked += 1;
    let best = null;
    const places = [];
    for (const p of def.places || []) {
      const c = matchToken(p.token, def.reportType, objectApiName, field.apiName);
      if (!c) continue;
      if (!best || RANK[c] < RANK[best]) best = c;
      places.push({ kind: p.kind, token: p.token, label: p.label || "", text: describePlace(p) });
    }
    if (!best) continue;
    hits.push({
      id: r.id,
      name: r.name,
      developerName: r.developerName,
      folderName: r.folderName,
      format: r.format,
      namespacePrefix: r.namespacePrefix || "",
      reportType: def.reportTypeLabel || def.reportType || "",
      certainty: best,
      places,
    });
  }
  hits.sort((a, b) => RANK[a.certainty] - RANK[b.certainty] || a.name.localeCompare(b.name));
  return { hits, checked, unreadable };
}
