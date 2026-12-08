/**
 * settings.mjs
 * Explains custom metadata records that automation follows ("rules admins set up"), for one object.
 * The records come from the org (OrgNarratorController.getSettingsRecords); nothing leaves the browser.
 *
 *   settingsTypesOf(trace)          which __mdt types the traced code reads or builds
 *   explainSettings(result, opts)   records that mention the object -> plain-English rules
 *
 * Known tools get a real sentence and an example (apex-rollup's Rollup__mdt, DLRS-style rollups);
 * any other type gets a readable list of its filled-in fields.
 */
import { humanizeName, objectLabel } from "./summary.mjs";

const uniq = (arr) => [...new Set(arr.filter(Boolean))];
const article = (w) => (/^[aeiou]/i.test(w || "") ? "an" : "a");
const SETTINGS_FACTS = new Set(["soql", "fieldWrite", "dml", "settingsRead"]);

/** __mdt types the code touches, in the order first seen. */
export function settingsTypesOf(trace) {
  return uniq((trace.facts || [])
    .filter((f) => SETTINGS_FACTS.has(f.type) && /__mdt$/i.test(f.object || ""))
    .map((f) => f.object))
    .filter((v, i, a) => a.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i);
}

const lc = (s) => String(s == null ? "" : s).toLowerCase();

/** Does this record name the object? (API name or DurableId, alone or as "Object.Field") */
function mentions(record, keys) {
  const k = keys.map(lc).filter(Boolean);
  return Object.values(record).some((v) => {
    if (typeof v !== "string") return false;
    const s = lc(v.trim());
    return k.some((key) => s === key || s.startsWith(`${key}.`));
  });
}

/** Read a field whatever its case, preferring the first name that has a value. */
function pick(record, ...names) {
  const byLower = new Map(Object.entries(record).map(([k, v]) => [k.toLowerCase(), v]));
  for (const n of names) {
    const v = byLower.get(n.toLowerCase());
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

/** "Opportunity.Amount" -> "Amount"; "Picklist__c" -> "Picklist" */
const fieldName = (v) => humanizeName(String(v || "").split(".").pop());
const objName = (v) => objectLabel(String(v || "").split(".")[0]);

// Rollup operations: what the parent field becomes, and a worked example over three child values
const ROLLUP_OPS = {
  SUM: { phrase: "the total of", ex: (n) => `${n[0]} + ${n[1]} + ${n[2]} = ${n[0] + n[1] + n[2]}` },
  COUNT: { phrase: "the number of records with a value in", ex: () => "3" },
  COUNT_DISTINCT: { phrase: "the number of different values in", ex: () => "3" },
  MAX: { phrase: "the highest", ex: (n) => `${Math.max(...n)}` },
  MIN: { phrase: "the lowest", ex: (n) => `${Math.min(...n)}` },
  AVERAGE: { phrase: "the average", ex: (n) => `${(n[0] + n[1] + n[2]) / 3}` },
  FIRST: { phrase: "the first", ex: (_, t) => `“${t[0]}”` },
  LAST: { phrase: "the last", ex: (_, t) => `“${t[2]}”` },
  CONCAT: { phrase: "a list of every", ex: (_, t) => `“${t.join(", ")}”` },
  CONCAT_DISTINCT: { phrase: "a list of the different values of", ex: (_, t) => `“${t.join(", ")}”` },
  SOME: { phrase: "whether any record has a value in", ex: () => "true" },
  NONE: { phrase: "whether no record has a value in", ex: () => "false" },
};

/**
 * apex-rollup (Rollup__mdt) and lookalikes: a record names a child object and field, a parent
 * object and field, and an operation. Returns null when the record doesn't look like that.
 */
function explainRollup(r, objectKeys) {
  const op = String(pick(r, "RollupOperation__c", "AggregateOperation__c") || "").toUpperCase()
    .replace(/^(UPDATE|DELETE|INSERT)_/, "").replace(/^REFRESH_/, "");
  const child = pick(r, "CalcItem__c", "CalcItemText__c", "ChildObject__c");
  if (!op || !child) return null;
  const childField = pick(r, "RollupFieldOnCalcItem__c", "RollupFieldOnCalcItemText__c", "FieldToAggregate__c");
  const parent = pick(r, "LookupObject__c", "LookupObjectText__c", "ParentObject__c");
  const parentField = pick(r, "RollupFieldOnLookupObject__c", "RollupFieldOnLookupObjectText__c", "AggregateResultField__c");
  const link = pick(r, "LookupFieldOnCalcItem__c", "LookupFieldOnCalcItemText__c", "RelationshipField__c");
  const where = pick(r, "CalcItemWhereClause__c", "RelationshipCriteria__c");
  const disabled = pick(r, "IsDisabled__c") === true || pick(r, "Active__c") === false;

  const childLabel = objName(child);
  const parentLabel = parent ? objName(parent) : "parent record";
  const info = ROLLUP_OPS[op] || { phrase: `the ${op.toLowerCase().replace(/_/g, " ")} of`, ex: null };
  const cf = childField ? fieldName(childField) : "the value";
  const pf = parentField ? fieldName(parentField) : "a field";

  let text = `Keeps ${pf} on the ${parentLabel} up to date: ${info.phrase} ${cf} across its ${childLabel} records`;
  if (link) text += ` (linked by ${fieldName(link)})`;
  if (where) text += `, counting only records where ${readableWhere(where)}`;
  text += ".";

  let example = "";
  if (info.ex) {
    const result = info.ex([100, 200, 300], ["A", "B", "C"]);
    const isText = /FIRST|LAST|CONCAT/.test(op);
    const values = isText ? "“A”, “B” and “C”" : (/COUNT|SOME|NONE/.test(op) ? "a value" : "100, 200 and 300");
    example = /COUNT|SOME|NONE/.test(op)
      ? `Example: ${article(parentLabel)} ${parentLabel} with 3 ${childLabel} records that each have ${cf} filled in gets ${pf} = ${result}.`
      : `Example: ${article(parentLabel)} ${parentLabel} with 3 ${childLabel} records whose ${cf} is ${values} gets ${pf} = ${result}.`;
  }
  return { title: humanizeName(pick(r, "MasterLabel", "DeveloperName") || "Rule"), text, example, disabled };
}

/** "ParentApplication__r.Name = 'Parent' AND Status__c != null" -> "Parent Application's Name is “Parent” and Status is filled in" */
export function readableWhere(where) {
  return String(where)
    .replace(/\s*!=\s*null\b/gi, " is filled in").replace(/\s*=\s*null\b/gi, " is blank")
    .replace(/\s*!=\s*/g, " is not ").replace(/\s*<>\s*/g, " is not ")
    .replace(/\s*>=\s*/g, " is at least ").replace(/\s*<=\s*/g, " is at most ")
    .replace(/\s+>\s+/g, " is more than ").replace(/\s+<\s+/g, " is less than ")
    .replace(/\s*=\s*/g, " is ")
    .replace(/\bAND\b/g, "and").replace(/\bOR\b/g, "or").replace(/\bNOT\b/g, "not")
    .replace(/\bIN\s*\(/gi, "is one of (")
    .replace(/'([^']*)'/g, "“$1”")
    .replace(/\b([A-Za-z]\w*?)__r\.(\w+)/g, (_, rel, f) => `${humanizeName(rel)}'s ${humanizeName(f)}`)
    .replace(/\b(\w+)\.(\w+)/g, (m, rel, f) => (/^\d/.test(rel) ? m : `${humanizeName(rel)}'s ${humanizeName(f)}`))
    .replace(/\b\w+__c\b/g, (f) => humanizeName(f));
}

/** Any other custom metadata record: its filled-in fields, in admin words. */
function explainGeneric(r, fieldLabels) {
  const parts = [];
  for (const [k, v] of Object.entries(r)) {
    if (/^(id|developername|masterlabel|label|qualifiedapiname|language|namespaceprefix|systemmodstamp|attributes)$/i.test(k)) continue;
    if (v === null || v === undefined || v === "" || v === false) continue;
    if (typeof v === "string" && /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(v) && /\d/.test(v) && /[A-Z]/.test(v) && /[a-z]/.test(v)) continue; // record ids
    const label = (fieldLabels && fieldLabels[k]) || humanizeName(k);
    parts.push(`${label}: ${v === true ? "yes" : v}`);
    if (parts.length === 8) break;
  }
  return { title: humanizeName(pick(r, "MasterLabel", "DeveloperName") || "Record"), text: parts.join("; ") + (parts.length ? "." : ""), example: "", disabled: false };
}

/**
 * @param {{objectKeys:string[], types:{typeName:string, typeLabel?:string, fieldLabels?:object,
 *          records:object[], truncated?:boolean, error?:string}[]}} result  from getSettingsRecords
 * @param {{objectLabel?:string}} [opts]
 * @returns {{typeName:string, typeLabel:string, total:number, rules:{title,text,example,disabled}[],
 *            kind:'rollup'|'generic', error:string, truncated:boolean}[]}
 *          one entry per type; `rules` are only the records that mention the object
 */
export function explainSettings(result, opts = {}) {
  const keys = (result && result.objectKeys) || [];
  return ((result && result.types) || []).map((t) => {
    const relevant = (t.records || []).filter((r) => mentions(r, keys));
    const rollups = relevant.map((r) => explainRollup(r, keys));
    const isRollup = relevant.length > 0 && rollups.every(Boolean);
    const rules = isRollup ? rollups : relevant.map((r) => explainGeneric(r, t.fieldLabels));
    return {
      typeName: t.typeName,
      typeLabel: t.typeLabel || objectLabel(t.typeName),
      total: (t.records || []).length,
      rules: rules.sort((a, b) => Number(a.disabled) - Number(b.disabled)),
      kind: isRollup ? "rollup" : "generic",
      error: t.error || "",
      truncated: !!t.truncated,
    };
  });
}

/**
 * A purpose sentence when the code itself is settings-driven:
 * "After an Application is saved, it recalculates roll-up values (1 rule admins set up)."
 */
export function settingsPurpose(explained, { phase, objectLabel: label = "record" } = {}) {
  const active = explained.flatMap((t) => t.rules.filter((r) => !r.disabled).map((r) => ({ ...r, kind: t.kind })));
  if (!active.length) return "";
  const when = `${phase === "before" ? "Before" : "After"} ${article(label)} ${label} is saved`;
  const n = active.length;
  const rules = `${n} ${n === 1 ? "rule" : "rules"} admins set up`;
  return active.every((r) => r.kind === "rollup")
    ? `${when}, it recalculates roll-up values on related records, following ${rules}.`
    : `${when}, it follows ${rules} in custom metadata.`;
}
