/**
 * summary.mjs
 * Turns a traceTrigger() result into a short, plain-English summary for people who don't read code:
 * one headline sentence plus a few bullet points (which fields it fills in, which other records it
 * creates or changes, what it looks up, when it can block the save, emails, outside systems,
 * background jobs). The step-by-step code explanation stays available separately.
 */

const DML_ORDER = ["insert", "upsert", "update", "merge", "delete", "undelete"];
const DML_VERB = {
  insert: "Creates", upsert: "Creates or updates", update: "Updates",
  merge: "Merges", delete: "Deletes", undelete: "Restores",
};
const DML_PHRASE = {
  insert: "creates other records", upsert: "creates or updates other records", update: "updates other records",
  merge: "merges records", delete: "deletes records", undelete: "restores records",
};

/** "DiscountType__c" -> "Discount Type", "FSL__Optimization_Data__c" -> "Optimization Data". */
export function humanizeName(api) {
  if (!api) return "";
  return String(api)
    .replace(/^[A-Za-z0-9]+__(?=[A-Za-z0-9_]+__[a-z]+$)/, "")    // namespace prefix of a namespaced custom name
    .replace(/__(c|r|e|b|x|mdt)$/i, "")
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

/** Object API name -> label people recognise; custom metadata and events say what they are. */
export function objectLabel(api) {
  const base = humanizeName(api);
  if (/__mdt$/i.test(api || "")) return `${base} (custom metadata)`;
  if (/__e$/i.test(api || "")) return `${base} (event)`;
  return base;
}

const uniq = (arr) => [...new Set(arr.filter(Boolean))];
const article = (word) => (/^[aeiou]/i.test(word || "") ? "an" : "a");

/** "A", "A and B", "A, B and C", "A, B, … and 3 more" */
function list(items, max = 6) {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  if (rest > 0) return `${shown.join(", ")} and ${rest} more`;
  if (shown.length <= 1) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/**
 * @param {object} trace  result of traceTrigger()
 * @param {object} opts
 * @param {'before'|'after'} opts.phase
 * @param {string} [opts.objectLabel]  label of the trigger's object (defaults to one made from its API name)
 * @returns {{headline:string, points:{kind:string, text:string}[], stats:{methods:number, classes:number}}}
 */
export function summarizeTrace(trace, opts) {
  const phase = opts.phase;
  const facts = trace.facts || [];
  const triggerObject = (trace.triggerObject || "").toLowerCase();
  const label = opts.objectLabel || objectLabel(trace.triggerObject) || "record";
  const points = [];
  const phrases = [];

  // 1. Fields set on the record being saved (not on a "new X(...)" record it builds)
  const own = uniq(facts
    .filter((f) => f.type === "fieldWrite" && (f.object || "").toLowerCase() === triggerObject && !/^new\s/.test(f.target || ""))
    .map((f) => humanizeName(f.field)));
  if (own.length) {
    points.push({
      kind: "write",
      text: `${phase === "before" ? "Fills in or changes" : "Changes"} these ${label} fields: ${list(own)}.`,
    });
    phrases.push(phase === "before" ? "fills in fields" : "changes fields");
  }

  // 2. Other records it saves (DML), grouped by what it does
  const dml = facts.filter((f) => f.type === "dml");
  for (const op of DML_ORDER) {
    const ofOp = dml.filter((f) => f.op === op);
    if (!ofOp.length) continue;
    const objects = uniq(ofOp.map((f) => (f.object ? `${objectLabel(f.object)} records` : "")));
    const unknown = ofOp.some((f) => !f.object);
    const what = [...objects, ...(unknown ? ["records whose type is decided while it runs"] : [])];
    points.push({ kind: op === "delete" ? "delete" : op === "insert" ? "create" : "update", text: `${DML_VERB[op]} ${list(what)}.` });
    phrases.push(DML_PHRASE[op]);
  }

  // 3. What it looks up
  const reads = uniq(facts.filter((f) => f.type === "soql").map((f) => objectLabel(f.object)));
  if (reads.length) {
    points.push({ kind: "read", text: `Looks up ${list(reads)} records.` });
    phrases.push("looks up data");
  }

  // 4. Validation: can block the save
  const messages = uniq(facts.filter((f) => f.type === "addError").map((f) => f.message || ""));
  const blocks = facts.some((f) => f.type === "addError");
  if (blocks) {
    const quoted = messages.slice(0, 2).map((m) => `“${m}”`);
    points.push({
      kind: "block",
      text: messages.length > 1
        ? `Can stop the save with ${messages.length} different messages, such as ${quoted.join(" and ")}`
        : quoted.length
          ? `Can stop the save with the message ${quoted[0]}`
          : "Can stop the save with an error message.",
    });
    phrases.push("can block the save");
  }

  // 5. Emails, outside systems, background work
  if (facts.some((f) => f.type === "email")) {
    points.push({ kind: "email", text: "Sends emails." });
    phrases.push("sends emails");
  }
  if (facts.some((f) => f.type === "callout")) {
    points.push({ kind: "callout", text: "Calls an outside system over the internet." });
    phrases.push("calls outside systems");
  }
  const asyncKinds = uniq(facts.filter((f) => f.type === "async").map((f) => f.kind));
  if (asyncKinds.length) {
    points.push({ kind: "async", text: `Starts background jobs that run a little later (${list(asyncKinds)}).` });
    phrases.push("starts background jobs");
  }

  // 6. Rules kept in custom metadata (admin-configured settings, e.g. apex-rollup's Rollup__mdt)
  const settings = uniq(facts
    .filter((f) => ["soql", "fieldWrite", "dml", "settingsRead"].includes(f.type) && /__mdt$/i.test(f.object || ""))
    .map((f) => objectLabel(f.object)));
  if (settings.length) {
    points.push({
      kind: "settings",
      text: `Follows rules that admins set up in ${list(settings)}, so what it does depends on those settings.`,
    });
    phrases.push(`follows the rules in ${list(settings.map((s) => s.replace(/ \(custom metadata\)$/, "")))} settings`);
  }

  // 7. Honesty about what can't be read
  const dynamic = facts.some((f) => ["dynamicSoql", "dynamicField", "dynamicDispatch"].includes(f.type));
  if (dynamic) {
    points.push({
      kind: "dynamic",
      text: "Some steps are decided while it runs (for example queries built from text, or classes picked from settings), so part of its work can't be read from the code.",
    });
  }

  const when = `${phase === "before" ? "Before" : "After"} ${article(label)} ${label} is saved`;
  let headline;
  if (phrases.length) headline = `${when}, it ${list(phrases, 99)}.`;
  else if (dynamic) headline = `${when}, its work is decided while it runs, so it can't be read from the code.`;
  else headline = `${when}, it doesn't change or check anything that can be read from the code.`;

  return { headline, points, stats: trace.stats || { methods: 0, classes: 0 } };
}
