/**
 * flow.mjs
 * Explains a record-triggered flow from its metadata (Tooling API Flow.Metadata, the same shape
 * as the flow's XML, as JSON).
 *
 *   explainFlow(meta, { objectLabel, fieldLabels })
 *     -> { kind, object, when, entry, purpose, steps[{depth, text, kind}], writes[{object, field, onRecord}],
 *          links{creates, updates, deletes, subflows, apex, emails, submitsForApproval, events}, counts }
 *
 * kind: record | scheduled | event | screen | process (Process Builder) | autolaunched. links hold API
 * names, so the org guide can connect this flow to what it starts (orgGuide.mjs).
 *
 * It walks the flow from the start element along its connectors, like the flow runs: decisions
 * become "When …:" branches (until the branches meet again), loops become "For each …:".
 * Rule-based only.
 */
import { humanizeName, objectLabel as objLabel } from "./summary.mjs";
import { explainFormula } from "./formula.mjs";

const ELEMENT_TYPES = [
  "decisions", "assignments", "recordUpdates", "recordCreates", "recordLookups", "recordDeletes",
  "actionCalls", "subflows", "loops", "customErrors", "screens", "waits", "collectionProcessors",
  "transforms", "recordRollbacks",
];
const OPS = {
  EqualTo: "is", NotEqualTo: "is not", GreaterThan: "is more than", LessThan: "is less than",
  GreaterThanOrEqualTo: "is at least", LessThanOrEqualTo: "is at most", StartsWith: "starts with",
  EndsWith: "ends with", Contains: "contains", In: "is one of", NotIn: "is not one of",
};
const uniq = (a) => [...new Set(a.filter(Boolean))];
const article = (w) => (/^[aeiou]/i.test(w || "") ? "an" : "a");
const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);

function list(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * @param {object} meta  Flow.Metadata
 * @param {{objectLabel?: string, fieldLabels?: Object<string,string>}} [opts]
 */
export function explainFlow(meta, opts = {}) {
  const start = meta.start || {};
  const pbObject = arr(meta.processMetadataValues).find((p) => p.name === "ObjectType");
  const object = start.object || (pbObject && pbObject.value && pbObject.value.stringValue) || "";
  const kind = /^Record/.test(start.triggerType || "") ? "record"
    : start.triggerType === "Scheduled" ? "scheduled"
    : start.triggerType === "PlatformEvent" ? "event"
    : meta.processType === "Flow" ? "screen"
    : meta.processType === "Workflow" ? "process"
    : "autolaunched";
  const label = opts.objectLabel || objLabel(object) || "record";
  const labels = Object.fromEntries(Object.entries(opts.fieldLabels || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const ID_LABELS = { whatid: "Related To", whoid: "Name", recordtypeid: "Record Type" };
  const fieldLabel = (f, foreign = false) => (!foreign && (labels[String(f).toLowerCase()] || "").replace(/ ID$/, "")) || ID_LABELS[String(f).toLowerCase()]
    || humanizeName(/^[A-Z][A-Za-z]+Id$/.test(f) ? String(f).slice(0, -2) : f);

  // ---------- values, references and conditions ----------

  const elements = new Map();
  for (const type of ELEMENT_TYPES) for (const e of arr(meta[type])) elements.set(e.name, { ...e, _type: type });
  const formulas = new Map(arr(meta.formulas).map((f) => [f.name, f]));
  const variables = new Map(arr(meta.variables).map((v) => [v.name, v]));

  function ref(r) {
    if (!r) return "";
    if (/^\$Record\.Id$/i.test(r)) return `this ${label}`;
    let m;
    if ((m = r.match(/^\$Record__Prior\.(.+)$/i))) return `the old ${path(m[1], false)}`;
    if ((m = r.match(/^\$Record\.(.+)$/i))) return path(m[1], false);
    if (/^\$Record$/i.test(r)) return `the ${label}`;
    if (/^\$User\.Id$/i.test(r)) return "the running user";
    if ((m = r.match(/^\$User\.(.+)$/i))) return `the running user's ${humanizeName(m[1])}`;
    if (/^\$Flow\.CurrentDate$/i.test(r)) return "today";
    if (/^\$Flow\.CurrentDateTime$/i.test(r)) return "now";
    if (/^\$Api\./i.test(r)) return "a Salesforce API value";
    if ((m = r.match(/^\$Label\.(.+)$/i))) return `the text label ${humanizeName(m[1])}`;
    const [head, ...rest] = r.split(".");
    if (formulas.has(head)) {
      const f = formulas.get(head);
      const words = f.expression ? explainFormula(flowFormula(f.expression), { fieldLabels: labels }) : "";
      return words ? `(${words})` : `the formula ${humanizeName(head)}`;
    }
    const el = elements.get(head);
    if (el && el._type === "recordLookups") {
      const what = objLabel(el.object || "") || "record";
      return rest.length ? `the ${what}'s ${path(rest.join("."))}` : `the ${what} found by “${el.label || head}”`;
    }
    if (el && el._type === "recordCreates") return rest.length ? `the new ${objLabel(el.object || "")}'s ${path(rest.join("."))}` : `the new ${objLabel(el.object || "record")}`;
    if (el && el._type === "loops") return rest.length ? `the current item's ${path(rest.join("."))}` : "the current item";
    if (variables.has(head)) return rest.length ? `${humanizeName(head)}'s ${path(rest.join("."))}` : `the variable ${humanizeName(head)}`;
    return rest.length ? `${humanizeName(head)}'s ${path(rest.join("."))}` : humanizeName(head);
  }
  /** "Account.Owner.Name" -> "Account's Owner's Name" (last part uses the object's field labels) */
  function path(p, foreign = true) {
    const parts = p.split(".");
    return parts.map((x, i) => (i === parts.length - 1 ? fieldLabel(x, foreign) : humanizeName(x.replace(/__r$/i, "")))).join("'s ");
  }
  function value(v) {
    if (!v) return "blank";
    if (v.stringValue != null) return `“${v.stringValue}”`;
    if (v.numberValue != null) return Number(v.numberValue).toLocaleString("en-US");
    if (v.booleanValue != null) return v.booleanValue ? "true" : "false";
    if (v.dateValue != null) return String(v.dateValue);
    if (v.dateTimeValue != null) return String(v.dateTimeValue);
    if (v.elementReference != null) return ref(v.elementReference);
    if (v.formulaExpression != null) return explainFormula(flowFormula(v.formulaExpression), { fieldLabels: labels }) || "a formula";
    return "blank";
  }
  function condition(c, foreign = false) {
    const left = c.leftValueReference || c.field;
    const l = c.leftValueReference ? ref(left) : fieldLabel(left, foreign);
    const v = c.rightValue || c.value;
    const isTrue = v && v.booleanValue !== false;
    switch (c.operator) {
      case "IsNull": case "IsBlank": return `${l} ${isTrue ? "is blank" : "is filled in"}`;
      case "IsChanged": return `${l} ${isTrue ? "is changed" : "is not changed"}`;
      case "WasSet": return `${l} ${isTrue ? "was set" : "was not set"}`;
      default: return `${l} ${OPS[c.operator] || humanizeName(c.operator || "").toLowerCase()} ${value(v)}`;
    }
  }
  /** conditions + "and" / "or" / "1 AND (2 OR 3)" -> one phrase */
  function conditions(conds, logic, foreign = false) {
    const parts = arr(conds).map((c) => condition(c, foreign));
    if (!parts.length) return "";
    const l = String(logic || "and").toLowerCase();
    if (l === "and" || parts.length === 1) return list(parts);
    if (l === "or") return parts.length <= 2 ? parts.join(" or ") : `${parts.slice(0, -1).join(", ")} or ${parts[parts.length - 1]}`;
    // custom logic: replace the numbers with the conditions
    return String(logic).replace(/\d+/g, (n) => `(${parts[Number(n) - 1] || n})`).replace(/\bAND\b/gi, "and").replace(/\bOR\b/gi, "or").replace(/\bNOT\b/gi, "not");
  }
  /** Flow formulas use {!$Record.Field}: turn them into plain formula syntax first. */
  function flowFormula(expr) {
    return String(expr)
      .replace(/\{!\$Record__Prior\.([\w.]+)\}/g, "PRIORVALUE($1)")
      .replace(/\{!\$Record\.([\w.]+)\}/g, "$1")
      .replace(/\{!([\w.$]+)\}/g, "$1");
  }
  const assignmentsText = (items) => items.map((a) => `${fieldLabel(a.field, true)} ${value(a.value)}`);

  // ---------- trigger and entry conditions ----------

  const timing = { RecordBeforeSave: "before", RecordAfterSave: "after", RecordBeforeDelete: "before" }[start.triggerType] || "when";
  const event = { Create: "created", Update: "updated", CreateAndUpdate: "created or updated", Delete: "deleted" }[start.recordTriggerType] || "saved";
  const eventLabel = opts.objectLabel || humanizeName(object); // without objectLabel's "(event)"
  const sched = start.schedule || {};
  const scheduleText = [sched.frequency && String(sched.frequency).toLowerCase(), sched.startDate && `from ${sched.startDate}`,
    sched.startTime && `at ${String(sched.startTime).slice(0, 5)}`].filter(Boolean).join(" ");
  const when = kind === "record"
    ? (start.triggerType === "RecordBeforeDelete" ? `Runs before ${article(label)} ${label} is deleted.` : `Runs ${timing} ${article(label)} ${label} is ${event}.`)
    : kind === "scheduled" ? `Runs on a schedule${scheduleText ? ` (${scheduleText})` : ""}${object ? `, once for each ${label} record that matches its filters` : ""}.`
    : kind === "event" ? `Runs when ${article(eventLabel)} ${eventLabel} event is published.`
    : kind === "screen" ? "A screen flow: people run it from a button, a page or an app, and step through its screens."
    : kind === "process" ? `A Process Builder process: runs when ${article(label)} ${label} is created or changed.`
    : "Runs when another flow, Apex code, a button or an integration starts it.";
  let entry = "";
  if (start.filterFormula) entry = explainFormula(flowFormula(start.filterFormula), { fieldLabels: labels }) || "a formula is true";
  else if (arr(start.filters).length) entry = conditions(start.filters, start.filterLogic);
  if (entry) entry = `Only when ${entry}${start.doesRequireRecordChangedToMeetCriteria ? " (and only when the record has just been changed to meet this)" : ""}.`;

  // ---------- walk the graph ----------

  const steps = [];
  const writes = [];
  const effects = { setFields: [], creates: [], updates: [], deletes: [], lookups: [], emails: 0, apex: [], subflows: [], errors: [], other: [] };
  // API names, for the org guide
  const links = { creates: [], updates: [], deletes: [], subflows: [], apex: [], emails: 0, submitsForApproval: false, events: [] };
  const step = (depth, text, kind) => steps.push({ depth, text, kind });
  const targetOf = (c) => (c && c.targetReference) || null;

  /** Element names reachable from `name`, in walk order (used to find where branches meet). */
  function reach(name, seen = new Set()) {
    const out = [];
    const stack = [name];
    while (stack.length) {
      const n = stack.pop();
      if (!n || seen.has(n)) continue;
      seen.add(n);
      out.push(n);
      const e = elements.get(n);
      if (!e) continue;
      const next = [];
      if (e._type === "decisions") { arr(e.rules).forEach((r) => next.push(targetOf(r.connector))); next.push(targetOf(e.defaultConnector)); }
      else if (e._type === "loops") { next.push(targetOf(e.nextValueConnector)); next.push(targetOf(e.noMoreValuesConnector)); }
      else next.push(targetOf(e.connector));
      next.reverse().forEach((x) => stack.push(x));
    }
    return out;
  }

  const done = new Set();
  function walk(name, depth, stopAt) {
    let current = name;
    while (current && current !== stopAt && !done.has(current)) {
      const e = elements.get(current);
      if (!e) return;
      done.add(current);
      current = visit(e, depth);
    }
  }

  function visit(e, depth) {
    const name = e.label || humanizeName(e.name);
    switch (e._type) {
      case "decisions": {
        const branches = [...arr(e.rules).map((r) => ({ label: r.label || r.name, cond: conditions(r.conditions, r.conditionLogic), to: targetOf(r.connector) })),
          { label: e.defaultConnectorLabel || "Default", cond: null, to: targetOf(e.defaultConnector) }];
        // where the branches meet again: the first element every branch reaches
        const reaches = branches.map((b) => (b.to ? reach(b.to) : []));
        const meet = (reaches[0] || []).find((n) => reaches.every((r) => r.includes(n))) || null;
        step(depth, `Checks “${name}”:`, "decision");
        for (const b of branches) {
          const leads = b.to && b.to !== meet;
          step(depth + 1, b.cond ? `When ${b.cond} (“${b.label}”):` : `Otherwise (“${b.label}”):`, "branch");
          if (leads) walk(b.to, depth + 2, meet);
          else step(depth + 2, "nothing more happens here.", "none");
        }
        return meet;
      }
      case "assignments": {
        for (const a of arr(e.assignmentItems)) {
          const to = a.assignToReference || "";
          const m = to.match(/^\$Record\.(\w+)$/i);
          if (m) {
            step(depth, `Sets ${fieldLabel(m[1])} to ${value(a.value)}.`, "write");
            writes.push({ object, field: m[1], onRecord: true });
            effects.setFields.push(fieldLabel(m[1]));
            if (kind !== "record") links.updates.push(object);
          } else if (a.operator === "Add") {
            step(depth, `Adds ${value(a.value)} to ${ref(to)}.`, "assign");
          } else {
            step(depth, `Stores ${value(a.value)} in ${ref(to)}.`, "assign");
          }
        }
        return targetOf(e.connector);
      }
      case "recordUpdates": {
        const fields = arr(e.inputAssignments);
        if (/^\$Record$/i.test(e.inputReference || "")) {
          const verb = start.triggerType === "RecordBeforeSave" ? "Sets" : `Updates this ${label}:`;
          const parts = fields.map((a) => (verb === "Sets" ? `${fieldLabel(a.field)} to ${value(a.value)}` : `${fieldLabel(a.field)} ${value(a.value)}`));
          step(depth, verb === "Sets" ? `Sets ${list(parts)}.` : `${verb} ${list(parts)}.`, "write");
          fields.forEach((a) => { writes.push({ object, field: a.field, onRecord: true }); effects.setFields.push(fieldLabel(a.field)); });
          if (kind !== "record") links.updates.push(object);
        } else if (e.object) {
          const where = conditions(e.filters, e.filterLogic, true);
          const what = `${objLabel(e.object)} records${where ? ` where ${where}` : ""}`;
          step(depth, `Updates ${what}: ${list(assignmentsText(fields))}.`, "update");
          fields.forEach((a) => writes.push({ object: e.object, field: a.field, onRecord: false }));
          effects.updates.push(objLabel(e.object));
          links.updates.push(e.object);
        } else {
          step(depth, `Updates the records in ${ref(e.inputReference)}.`, "update");
          effects.updates.push("other records");
        }
        return targetOf(e.connector);
      }
      case "recordCreates": {
        const fields = arr(e.inputAssignments).map((a) => (/Id$/.test(a.field) && a.value && /^\$Record\.Id$/i.test(a.value.elementReference || "")
          ? `linked to this ${label}` : `${fieldLabel(a.field, true)} ${value(a.value)}`));
        const what = e.object ? objLabel(e.object) : "record";
        step(depth, fields.length ? `Creates ${article(what)} ${what}: ${list(fields)}.` : `Creates ${article(what)} ${what} from ${ref(e.inputReference)}.`, "create");
        effects.creates.push(what);
        if (e.object) (/__e$/i.test(e.object) ? links.events : links.creates).push(e.object);
        return targetOf(e.connector);
      }
      case "recordLookups": {
        const where = conditions(e.filters, e.filterLogic, true);
        const what = objLabel(e.object || "") || "records";
        step(depth, `Looks up ${e.getFirstRecordOnly ? `the first ${what}` : `${what} records`}${where ? ` where ${where}` : ""}.`, "read");
        effects.lookups.push(what);
        return targetOf(e.connector);
      }
      case "recordDeletes": {
        const where = conditions(e.filters, e.filterLogic, true);
        const what = e.object ? `${objLabel(e.object)} records${where ? ` where ${where}` : ""}` : `the records in ${ref(e.inputReference)}`;
        step(depth, `Deletes ${what}.`, "delete");
        effects.deletes.push(e.object ? objLabel(e.object) : "records");
        if (e.object) links.deletes.push(e.object);
        return targetOf(e.connector);
      }
      case "actionCalls": {
        const t = String(e.actionType || "").toLowerCase();
        if (t === "emailsimple" || t === "emailalert") { step(depth, `Sends an email (“${name}”).`, "email"); effects.emails++; links.emails++; }
        else if (t === "apex") { step(depth, `Runs the Apex action ${e.actionName} (“${name}”).`, "apex"); effects.apex.push(e.actionName); links.apex.push(e.actionName); }
        else if (t === "submit") { step(depth, `Submits the record for approval (“${name}”).`, "action"); effects.other.push("submits for approval"); links.submitsForApproval = true; }
        else if (t === "chatterpost") { step(depth, `Posts to Chatter (“${name}”).`, "action"); effects.other.push("posts to Chatter"); }
        else { step(depth, `Runs the action “${name}” (${e.actionName || e.actionType}).`, "action"); effects.other.push(`runs “${name}”`); }
        return targetOf(e.connector);
      }
      case "subflows":
        step(depth, `Runs the flow ${humanizeName(e.flowName || name)}.`, "subflow");
        effects.subflows.push(humanizeName(e.flowName || name));
        if (e.flowName) links.subflows.push(e.flowName);
        return targetOf(e.connector);
      case "loops": {
        step(depth, `For each item in ${ref(e.collectionReference)}:`, "loop");
        if (targetOf(e.nextValueConnector)) walk(targetOf(e.nextValueConnector), depth + 1, e.name);
        return targetOf(e.noMoreValuesConnector);
      }
      case "customErrors": {
        const msgs = arr(e.customErrorMessages).map((m) => m.errorMessage).filter(Boolean);
        step(depth, `Stops the save with ${msgs.length ? msgs.map((m) => `“${m}”`).join(" / ") : "an error"}.`, "block");
        effects.errors.push(...msgs);
        return targetOf(e.connector);
      }
      default:
        step(depth, `${humanizeName(e._type.replace(/s$/, ""))}: “${name}”.`, "other");
        return targetOf(e.connector);
    }
  }

  walk(targetOf(start.connector) || meta.startElementReference, 0, null); // Process Builder: startElementReference
  for (const p of arr(start.scheduledPaths)) {
    const timingText = p.pathType === "AsyncAfterCommit" ? "Later, in the background" : `Scheduled (${p.label || p.name})`;
    step(0, `${timingText}:`, "async");
    walk(targetOf(p.connector), 1, null);
  }
  if (!steps.length) step(0, "It has no steps after the start.", "none");

  // ---------- purpose ----------

  const clauses = [];
  const set = uniq(effects.setFields);
  if (set.length) clauses.push(`${start.triggerType === "RecordBeforeSave" ? "fills in" : "updates"} ${list(set)}`);
  if (effects.creates.length) clauses.push(`creates ${list(uniq(effects.creates).map((x) => (x === "record" ? "records" : `${x} records`)))}`);
  if (effects.updates.length) clauses.push(`updates ${list(uniq(effects.updates).map((x) => (x === "other records" ? x : `${x} records`)))}`);
  if (effects.deletes.length) clauses.push(`deletes ${list(uniq(effects.deletes))} records`);
  if (effects.emails) clauses.push("sends emails");
  if (effects.apex.length) clauses.push(`runs Apex (${list(uniq(effects.apex))})`);
  if (effects.subflows.length) clauses.push(`runs other flows (${list(uniq(effects.subflows))})`);
  clauses.push(...uniq(effects.other));
  if (effects.errors.length) clauses.push("can stop the save");
  const lead = kind === "scheduled" ? "On its schedule"
    : kind === "event" ? `When ${article(eventLabel)} ${eventLabel} event is published`
    : kind === "screen" ? "As people go through its screens"
    : kind === "process" ? `When ${article(label)} ${label} is saved`
    : kind === "autolaunched" ? "When it is started"
    : start.triggerType === "RecordBeforeDelete" ? `Before ${article(label)} ${label} is deleted`
    : `${timing === "before" ? "Before" : "After"} ${article(label)} ${label} is ${event === "saved" ? "saved" : event}`;
  const purpose = clauses.length ? `${lead}, it ${list(clauses)}.` : `${lead}, it doesn't change anything that can be read from its steps.`;

  for (const k of ["creates", "updates", "deletes", "subflows", "apex", "events"]) links[k] = uniq(links[k]);
  return {
    kind,
    object,
    links,
    when,
    entry,
    purpose,
    steps,
    writes,
    counts: { elements: elements.size, steps: steps.length },
  };
}
