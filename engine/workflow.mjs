/**
 * workflow.mjs
 * Explains a workflow rule from its Tooling metadata (WorkflowRule.Metadata), with the details of
 * its actions (WorkflowFieldUpdate.Metadata, WorkflowTask subject, WorkflowAlert description).
 *
 *   explainWorkflowRule(meta, { objectApiName, objectLabel, fieldLabels, fieldUpdates, tasks, alerts, outbound })
 *     -> { when, entry, purpose, steps[{depth, text, kind}], writes[{object, field, onRecord}],
 *          links{creates, updates, deletes, subflows, apex, emails, callouts, events, submitsForApproval}, active }
 *
 * Actions are looked up by "<Object>.<ActionName>" (their FullName). Rule-based only.
 */
import { humanizeName, objectLabel as objLabel } from "./summary.mjs";
import { explainFormula } from "./formula.mjs";

const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);
const article = (w) => (/^[aeiou]/i.test(w || "") ? "an" : "a");
const list = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

const OPS = {
  equals: "is", notequal: "is not", lessthan: "is less than", greaterthan: "is more than",
  lessorequal: "is at most", greaterorequal: "is at least", contains: "contains", notcontain: "doesn't contain",
  startswith: "starts with", includes: "includes", excludes: "doesn't include", within: "is within",
};

export function explainWorkflowRule(meta, opts = {}) {
  const object = opts.objectApiName || "";
  const label = opts.objectLabel || objLabel(object) || "record";
  const labels = Object.fromEntries(Object.entries(opts.fieldLabels || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const fieldLabel = (f) => {
    const name = String(f || "").replace(/^[^.]+\./, (m) => (m.toLowerCase() === `${object.toLowerCase()}.` ? "" : m));
    if (name.includes(".")) return name.split(".").map((p) => humanizeName(p)).join("'s ");
    return (labels[name.toLowerCase()] || "").replace(/ ID$/, "") || humanizeName(name);
  };
  const key = (name) => `${object}.${name}`.toLowerCase();
  const lower = (m) => Object.fromEntries(Object.entries(m || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const fieldUpdates = lower(opts.fieldUpdates);
  const tasks = lower(opts.tasks);
  const alerts = lower(opts.alerts);
  const outbound = lower(opts.outbound);

  // ---------- when and entry ----------

  const when = {
    onCreateOnly: `Runs when ${article(label)} ${label} is created.`,
    onCreateOrTriggeringUpdate: `Runs when ${article(label)} ${label} is created, or changed so that it now meets the rule.`,
    onAllChanges: `Runs every time ${article(label)} ${label} is created or changed and meets the rule.`,
  }[meta.triggerType] || `Runs when ${article(label)} ${label} is saved.`;

  let entry = "";
  if (meta.formula) {
    entry = explainFormula(meta.formula, { fieldLabels: opts.fieldLabels }) || "a formula is true";
  } else if (arr(meta.criteriaItems).length) {
    const parts = arr(meta.criteriaItems).map((c) => {
      const op = OPS[String(c.operation || "").toLowerCase()] || c.operation;
      const value = c.valueField ? fieldLabel(c.valueField) : c.value === null || c.value === undefined || c.value === "" ? "blank" : `“${c.value}”`;
      return `${fieldLabel(c.field)} ${op} ${value}`;
    });
    if (meta.booleanFilter) {
      entry = String(meta.booleanFilter).replace(/\d+/g, (n) => parts[Number(n) - 1] || n).replace(/\bAND\b/gi, "and").replace(/\bOR\b/gi, "or").replace(/\bNOT\b/gi, "not");
    } else {
      entry = list(parts);
    }
  }
  if (entry) entry = `Only when ${entry}.`;

  // ---------- actions ----------

  const steps = [];
  const writes = [];
  const links = { creates: [], updates: [], deletes: [], subflows: [], apex: [], emails: 0, callouts: 0, events: [], submitsForApproval: false };
  const effects = [];
  const step = (depth, text, kind) => steps.push({ depth, text, kind });

  function action(a, depth) {
    const t = String(a.type || "");
    const k = key(a.name);
    if (t === "FieldUpdate") {
      const fu = fieldUpdates[k] || {};
      const f = fu.field ? fieldLabel(fu.field) : humanizeName(a.name);
      const op = String(fu.operation || "").toLowerCase();
      const what = op === "literal" ? `to “${fu.literalValue === null || fu.literalValue === undefined ? "" : fu.literalValue}”`
        : op === "null" ? "to blank"
        : op === "formula" ? "with a formula"
        : op === "lookupvalue" ? "to a chosen record"
        : op === "nextvalue" ? "to its next picklist value"
        : op === "previousvalue" ? "to its previous picklist value"
        : "";
      const where = fu.targetObject ? ` on the related ${humanizeName(fu.targetObject)}` : "";
      step(depth, `Sets ${f}${where}${what ? ` ${what}` : ""}.`, "write");
      if (fu.field) writes.push({ object: fu.targetObject || object, field: fu.field, onRecord: !fu.targetObject });
      if (!fu.targetObject) links.ownFieldUpdates = true; // saves the record again: update triggers run once more
      effects.push(`sets ${f}`);
      if (fu.reevaluateOnChange) step(depth + 1, "The change can start other workflow rules on this record.", "note");
    } else if (t === "Task") {
      const task = tasks[k] || {};
      step(depth, `Creates a task “${task.subject || humanizeName(a.name)}”.`, "create");
      links.creates.push("Task");
      effects.push("creates a task");
    } else if (t === "Alert") {
      const al = alerts[k] || {};
      step(depth, `Sends the email alert “${al.description || humanizeName(a.name)}”.`, "email");
      links.emails++;
      effects.push("sends an email");
    } else if (t === "OutboundMessage") {
      step(depth, `Sends an outbound message “${outbound[k] || humanizeName(a.name)}” to an outside system.`, "callout");
      links.callouts++;
      effects.push("sends an outbound message");
    } else if (t === "FlowAction") {
      step(depth, `Runs the flow ${humanizeName(a.name)}.`, "subflow");
      links.subflows.push(a.name);
      effects.push("runs a flow");
    } else {
      step(depth, `${humanizeName(t)}: “${humanizeName(a.name)}”.`, "other");
    }
  }

  arr(meta.actions).forEach((a) => action(a, 0));
  for (const tt of arr(meta.workflowTimeTriggers)) {
    const unit = String(tt.workflowTimeTriggerUnit || "").toLowerCase();
    const n = Number(tt.timeLength);
    const amount = `${Math.abs(n)} ${unit.replace(/s$/, "")}${Math.abs(n) === 1 ? "" : "s"}`;
    const field = String(tt.offsetFromField || "").replace(/^[^.]+\./, "");
    const at = field === "CreatedDate" ? "it was created" : field ? fieldLabel(field) : "the rule was met";
    step(0, `${amount} ${n < 0 ? "before" : "after"} ${at}:`, "async");
    arr(tt.actions).forEach((a) => action(a, 1));
  }
  if (!steps.length) step(0, "It has no actions.", "none");

  const purpose = effects.length
    ? `When ${article(label)} ${label} is saved${entry ? " and meets the rule" : ""}, it ${list([...new Set(effects)])}.`
    : `When ${article(label)} ${label} is saved, it does nothing that can be read from its actions.`;
  for (const k of ["creates", "subflows"]) links[k] = [...new Set(links[k])];
  return { kind: "workflow", object, when, entry, purpose, steps, writes, links, active: meta.active !== false };
}
