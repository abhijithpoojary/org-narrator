/**
 * fieldUsage.mjs
 * Field Story: where one field is used, and whether it can be deleted.
 *
 *   findFieldUsage({ objectApiName, field, sources, objectFields })
 *       searches Apex classes and triggers (bodies fetched from the org) and the object's own
 *       formula fields. The parser confirms writes and queries on the right object.
 *   fieldVerdict({ field, usage, values, flows, objectLabel })
 *       a plain-English "can I delete it?" answer that says what was and wasn't checked.
 *
 * Text search alone can't tell Invoice__c.Status__c from Order__c.Status__c, so every hit gets a
 * certainty: "sure" (the parser saw a write or query on this object), "likely" (the file also
 * names the object), "maybe" (same field name, object not named in the file) or "string" (the name
 * appears only inside text, such as a dynamic query or a test message: Salesforce doesn't check
 * text when a field is deleted, so it never blocks the delete).
 */
import { extractFacts } from "./apexFacts.mjs";
import { humanizeName } from "./summary.mjs";

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const uniq = (arr) => [...new Set(arr)];

/** Blanks out comments but keeps every line in place, so line numbers stay right. */
export function stripComments(src) {
  return String(src)
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
}

/**
 * Blanks out the contents of '…' string literals (the quotes stay), keeping every character in place.
 * Run it on code whose comments are already blanked. Handles \' escapes; a string ends at the line end.
 */
export function stripStrings(src) {
  let out = "";
  let inString = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (!inString) {
      out += c;
      if (c === "'") inString = true;
    } else if (c === "\\" && i + 1 < src.length && src[i + 1] !== "\n") {
      out += "  ";
      i += 1;
    } else if (c === "'" || c === "\n") {
      out += c;
      inString = false;
    } else {
      out += " ";
    }
  }
  return out;
}

/** Words that name the object in code: "Invoice__c", "Invoice__r" (relationship), "Account". */
function objectWords(objectApiName) {
  const base = String(objectApiName);
  const words = [base];
  if (/__c$/i.test(base)) words.push(base.replace(/__c$/i, "__r"));
  return words;
}

/**
 * @param {object} p
 * @param {string} p.objectApiName
 * @param {{apiName:string, custom:boolean}} p.field
 * @param {{name:string, kind:'class'|'trigger', body:string, triggerObject?:string}[]} p.sources
 * @param {{apiName:string, label:string, formula?:string}[]} [p.objectFields]
 * @returns {{apex:{name,kind,isTest,certainty,writes:number[],queries:number[],lines:{line,text}[]}[],
 *            formulas:{apiName,label}[], dynamicOnly:boolean, scanned:number}}
 */
export function findFieldUsage({ objectApiName, field, sources, objectFields = [] }) {
  const name = field.apiName;
  const fieldRe = new RegExp(`(?<![\\w])${esc(name)}(?![\\w])`, "i");
  const objRes = objectWords(objectApiName).map((w) => new RegExp(`(?<![\\w])${esc(w)}(?![\\w])`, "i"));
  const lowerName = name.toLowerCase();
  const lowerObj = objectApiName.toLowerCase();
  const apex = [];

  for (const s of sources || []) {
    if (!s.body || s.body === "(hidden)" || !s.body.toLowerCase().includes(lowerName)) continue;
    const code = stripComments(s.body);
    const lines = code.split("\n");
    const bareLines = stripStrings(code).split("\n");
    const hits = [];
    lines.forEach((text, i) => {
      if (fieldRe.test(text)) hits.push({ line: i + 1, text: text.trim().slice(0, 160), inString: !fieldRe.test(bareLines[i]) });
    });
    if (!hits.length) continue;
    const inCode = hits.some((h) => !h.inString);

    // The parser confirms writes and queries on this object
    let writes = [], queries = [];
    try {
      const r = extractFacts(s.body);
      for (const f of r.facts) {
        const onObject = (f.object || "").toLowerCase() === lowerObj;
        if (f.type === "fieldWrite" && onObject && (f.field || "").toLowerCase() === lowerName) writes.push(f.line);
        if (f.type === "soql" && onObject
            && ([...(f.fields || []), f.where || ""].some((x) => fieldRe.test(x)))) queries.push(f.line);
      }
    } catch (e) { /* unreadable code: the text hits still count */ }
    writes = uniq(writes);
    queries = uniq(queries);

    const triggerOnObject = s.kind === "trigger" && [lowerObj].includes(String(s.triggerObject || "").toLowerCase());
    const namesObject = triggerOnObject || objRes.some((re) => re.test(code));
    const certainty = writes.length || queries.length ? "sure" : !inCode ? "string" : namesObject ? "likely" : "maybe";
    // Standard field names (Name, Status, Amount) are everywhere: keep only what the parser confirmed
    if (!field.custom && certainty !== "sure") continue;

    apex.push({
      name: s.name,
      kind: s.kind,
      isTest: /@istest\b/i.test(code) || /\btestmethod\b/i.test(code),
      certainty,
      writes,
      queries,
      lines: hits.slice(0, 5),
      more: Math.max(0, hits.length - 5),
    });
  }
  const order = { sure: 0, likely: 1, maybe: 2, string: 3 };
  apex.sort((a, b) => order[a.certainty] - order[b.certainty] || Number(a.isTest) - Number(b.isTest)
    || (a.kind === b.kind ? 0 : a.kind === "trigger" ? -1 : 1) || a.name.localeCompare(b.name));

  // Formula fields on the same object that use it
  const formulas = objectFields
    .filter((f) => f.apiName.toLowerCase() !== lowerName && f.formula && fieldRe.test(f.formula))
    .map((f) => ({ apiName: f.apiName, label: f.label }));

  return { apex, formulas, scanned: (sources || []).length };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// MetadataComponentDependency types, in admin words (singular, plural)
const DEP_TYPES = {
  Flow: ["flow", "flows"],
  ValidationRule: ["validation rule", "validation rules"],
  CustomField: ["formula or field", "formulas or fields"],
  ApexClass: ["Apex class", "Apex classes"],
  ApexTrigger: ["Apex trigger", "Apex triggers"],
  ApexPage: ["Visualforce page", "Visualforce pages"],
  LightningComponentBundle: ["Lightning web component", "Lightning web components"],
  AuraDefinitionBundle: ["Aura component", "Aura components"],
  WorkflowRule: ["workflow rule", "workflow rules"],
  WorkflowFieldUpdate: ["workflow field update", "workflow field updates"],
  Layout: ["page layout", "page layouts"],
  FlexiPage: ["Lightning page", "Lightning pages"],
  EmailTemplate: ["email template", "email templates"],
  Report: ["report", "reports"],
};
// Shown, but they don't stop a delete: Salesforce takes the field off them
const NON_BLOCKING = new Set(["Layout", "FlexiPage", "Report"]);

/** Salesforce's own "where is this used?" rows, grouped: [{type, words, names[], blocking}] */
export function groupDependencies(items) {
  const groups = new Map();
  for (const d of items || []) {
    if (!groups.has(d.type)) groups.set(d.type, []);
    groups.get(d.type).push(d.name);
  }
  return [...groups].map(([type, names]) => {
    const w = DEP_TYPES[type] || [humanizeName(type).toLowerCase(), `${humanizeName(type).toLowerCase()} items`];
    return { type, words: names.length === 1 ? w[0] : w[1], names: [...new Set(names)].sort(), blocking: !NON_BLOCKING.has(type) };
  });
}

/**
 * @param {object} p
 * @param {{apiName,label,custom,namespacePrefix,required,unique,externalId,calculated}} p.field
 * @param {ReturnType<typeof findFieldUsage>} p.usage
 * @param {{count?:number, capped?:boolean, note?:string}} [p.values]   from countRecordsWithValue
 * @param {{label:string, active:boolean}[]} [p.flows]   record-triggered flows on this object
 * @param {string} [p.objectLabel]
 * @param {{connected:boolean, items:{type:string,name:string}[]}} [p.dependencies]
 *        Salesforce's MetadataComponentDependency rows (Tooling API), when the user is connected
 * @returns {{level:'cannot'|'blocked'|'caution'|'clear', headline:string, reasons:string[],
 *            data:string, unchecked:string[], advice:string}}
 */
/** "It's in 2 reports (A, B). …" for the verdict, or "" when no report scan ran or nothing was found. */
function reportNote(reports, deletable = true) {
  if (!reports || !reports.hits || !reports.hits.length) return "";
  const n = reports.hits.length;
  const names = reports.hits.slice(0, 5).map((r) => r.name).join(", ") + (n > 5 ? ` and ${n - 5} more` : "");
  const used = `It's used in ${plural(n, "report", "reports")} (${names}).`;
  return deletable ? `${used} Deleting the field removes it from them, and reports that filter or group by it will show different results.` : used;
}

export function fieldVerdict({ field, usage, values = {}, flows = [], objectLabel = "", dependencies, reports }) {
  const label = field.label || humanizeName(field.apiName);
  const obj = objectLabel || "this object";
  const tooling = !!(dependencies && dependencies.connected);
  const unchecked = tooling ? [
    reports
      ? `List views and dashboards (reports were checked: ${reports.checked} you can open${reports.unreadable && reports.unreadable.length ? `, ${reports.unreadable.length} you can't` : ""}).`
      : "Reports, list views and dashboards: Salesforce doesn't always list them, and they stop working when the field is gone.",
    "Code that builds a field name from pieces while it runs (for example from settings or by joining text) can't be found by any search. Names written out in full, even inside a dynamic query, are found.",
    "Integrations, data loads and other tools outside Salesforce that read or write it.",
  ] : [
    flows.length
      ? `Flows: ${plural(flows.length, "record-triggered flow runs", "record-triggered flows run")} on ${obj} (${flows.map((f) => f.label).join(", ")}), and other flows may use it too. Reading flow contents needs the Tooling API connection.`
      : "Flows: reading flow contents needs the Tooling API connection.",
    reports ? "Validation rules, page layouts and list views." : "Validation rules, page layouts, list views and reports.",
    `Formulas on other objects (for example a cross-object formula that reads ${label}).`,
    "Integrations, data loads and other tools outside Salesforce that read or write it.",
  ];

  let data = "";
  if (values.note) data = values.note;
  else if (typeof values.count === "number") {
    if (values.count === 0) data = `No ${obj} records have a value in ${label}, so no data would be lost.`;
    else {
      const n = values.capped ? `More than ${values.count.toLocaleString("en-US")}` : values.count.toLocaleString("en-US");
      data = `${n} ${obj} ${values.count === 1 && !values.capped ? "record has" : "records have"} a value in ${label}. Deleting the field deletes that data too (Salesforce keeps a deleted field for 15 days, so it can be restored).`;
    }
  }

  if (!field.custom) {
    return {
      level: "cannot",
      headline: `${label} is a standard field, so Salesforce doesn't let you delete it.`,
      reasons: [
        ...(usage.apex.length ? [`It's used by ${plural(usage.apex.length, "Apex class or trigger", "Apex classes and triggers")} (below).`] : []),
        ...(reportNote(reports, false) ? [reportNote(reports, false)] : []),
      ],
      data,
      unchecked: [],
      advice: "If nobody needs it, hide it with field-level security and remove it from page layouts instead.",
    };
  }
  if (field.namespacePrefix) {
    return {
      level: "cannot",
      headline: `${label} comes from the ${field.namespacePrefix} managed package, so only that package can remove it.`,
      reasons: [],
      data,
      unchecked: [],
      advice: "You can hide it with field-level security and page layouts.",
    };
  }

  const reasons = [];
  const sure = usage.apex.filter((a) => a.certainty === "sure" || a.certainty === "likely");
  const textOnly = usage.apex.filter((a) => a.certainty === "string");
  const maybe = usage.apex.filter((a) => a.certainty === "maybe");
  const code = sure.filter((a) => !a.isTest);
  const tests = sure.filter((a) => a.isTest);
  const names = (arr) => arr.slice(0, 5).map((a) => a.name).join(", ") + (arr.length > 5 ? ` and ${arr.length - 5} more` : "");
  if (code.length) reasons.push(`${plural(code.length, "Apex class or trigger uses", "Apex classes and triggers use")} it: ${names(code)}.`);
  if (tests.length) reasons.push(`${plural(tests.length, "test class uses", "test classes use")} it: ${names(tests)}. Tests count too: Salesforce won't delete a field that test code refers to.`);
  if (usage.formulas.length) reasons.push(`${plural(usage.formulas.length, "formula field", "formula fields")} on ${obj} ${usage.formulas.length === 1 ? "uses" : "use"} it: ${usage.formulas.map((f) => f.label).join(", ")}.`);

  // Salesforce's own list adds flows, validation rules, cross-object formulas, ...
  const groups = tooling ? groupDependencies(dependencies.items) : [];
  const apexNames = new Set(usage.apex.map((a) => a.name.toLowerCase()));
  const formulaNames = new Set(usage.formulas.map((f) => f.apiName.toLowerCase().replace(/__c$/, "")));
  const notes = [];
  for (const g of groups) {
    if (reports && g.type === "Report") continue; // our own report scan says it, with more detail
    // already told above from our own search
    const names = g.names.filter((n) => !(/^Apex(Class|Trigger)$/.test(g.type) && apexNames.has(n.toLowerCase()))
      && !(g.type === "CustomField" && formulaNames.has(n.toLowerCase().replace(/^.*\./, "").replace(/__c$/, ""))));
    if (!names.length) continue;
    const shown = names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");
    const words = names.length === g.names.length ? g.words : (DEP_TYPES[g.type] || [g.words, g.words])[names.length === 1 ? 0 : 1];
    if (g.blocking) reasons.push(`${names.length} ${words} ${names.length === 1 ? "uses" : "use"} it: ${shown}.`);
    else notes.push(`It's on ${names.length} ${words} (${shown}). Salesforce removes it from them when the field is deleted.`);
  }

  if (textOnly.length) {
    notes.push(`${plural(textOnly.length, "Apex class or trigger mentions", "Apex classes and triggers mention")} ${field.apiName} only inside text: ${names(textOnly)}. Salesforce doesn't check text when you delete a field, so this won't stop the delete, but code that builds a query or reads a field from that text will fail when it runs. In test classes it's usually just a message or a label.`);
  }
  if (reportNote(reports)) notes.push(reportNote(reports));

  const flags = [];
  if (field.required) flags.push("required");
  if (field.unique) flags.push("unique");
  if (field.externalId) flags.push("an external ID");

  if (reasons.length) {
    return {
      level: "blocked",
      headline: tooling
        ? `Not safe to delete yet. Salesforce will refuse to delete ${label} while the items below refer to it.`
        : `Not safe to delete yet. Salesforce will refuse to delete ${label} while code or formulas refer to it.`,
      reasons: [...reasons, ...notes],
      data,
      unchecked,
      advice: "Remove those references first (and deploy the change), then check the areas below before deleting.",
    };
  }
  if (maybe.length) {
    reasons.push(`${plural(maybe.length, "Apex class or trigger mentions", "Apex classes and triggers mention")} a field called ${field.apiName}, but doesn't name ${obj}, so it may be the same-named field on another object: ${names(maybe)}.`);
  }
  if (flags.length) reasons.push(`It's ${flags.join(" and ")}, which often means an integration or import relies on it.`);
  reasons.push(...notes);
  if (tooling && !maybe.length && !textOnly.length) {
    return {
      level: "clear",
      headline: `Nothing in Salesforce uses ${label}: no code, flows, validation rules or formulas. It looks safe to delete.`,
      reasons,
      data,
      unchecked,
      advice: "Still check the points below with the people who use this data, then delete it. You can restore it from Deleted Fields within 15 days.",
    };
  }
  return {
    level: "caution",
    headline: maybe.length
      ? `Probably not used by Apex, but check the classes below first.`
      : textOnly.length
      ? `Salesforce would let you delete ${label}, but its name appears only inside text in ${plural(textOnly.length, "Apex class or trigger", "Apex classes and triggers")} (below). Check those first.`
      : `No Apex code or formula on ${obj} uses ${label}. That's a good sign, but not everything has been checked yet.`,
    reasons,
    data,
    unchecked,
    advice: `Before deleting, open the field in Setup and click "Where is this used?", which also covers flows, layouts and reports.`,
  };
}

