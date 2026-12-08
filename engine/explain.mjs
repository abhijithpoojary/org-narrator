/**
 * explain.mjs
 * Turns facts from extractFacts() into plain-English sentences, rule-based, with no AI and no data leaving the browser.
 */
const VERB = {
  insert: "creates", update: "updates", upsert: "creates or updates",
  delete: "deletes", undelete: "restores", merge: "merges",
};

const TRIGGER_IS = {
  before: "the trigger is running before save",
  after: "the trigger is running after save",
  insert: "records are being inserted",
  update: "records are being updated",
  delete: "records are being deleted",
  undelete: "records are being restored",
};
const OP_TOKEN = /\b(?:TriggerOperation\.|System\.TriggerOperation\.)?(BEFORE|AFTER)_(INSERT|UPDATE|DELETE|UNDELETE)\b/g;
const opWords = (s) => s.replace(OP_TOKEN, (_, p, o) => `${p.toLowerCase()} ${o.toLowerCase()}`);

// Make code conditions read like English
export function humanize(c) {
  return c
    .replace(/^NOT \((.*)\)$/, "not ($1)")
    // switch on Trigger.operationType / a handler's "context" field: when BEFORE_INSERT, BEFORE_UPDATE
    .replace(/(?:Trigger\.operationType|\b(?:this\.)?\w*context)\s+(?:is|==)\s+((?:(?:TriggerOperation\.)?(?:BEFORE|AFTER)_[A-Z]+(?:,\s*)?)+)/gi,
      (_, list) => `the trigger is running ${opWords(list).replace(/,\s*/g, " or ")}`)
    .replace(OP_TOKEN, (_, p, o) => `${p.toLowerCase()} ${o.toLowerCase()}`)
    .replace(/Trigger\.is(Before|After|Insert|Update|Delete|Undelete)/gi, (_, w) => TRIGGER_IS[w.toLowerCase()])
    // frameworks pass the trigger context on as plain Booleans: if (isBefore) { if (isInsert) ... }
    .replace(/(^|[^.\w])is(Before|After|Insert|Update|Delete|Undelete)\b/g, (_, pre, w) => `${pre}${TRIGGER_IS[w.toLowerCase()]}`)
    .replace(/!\s*([\w.]+)\.isEmpty\(\)/g, "$1 is not empty")
    .replace(/([\w.]+)\.isEmpty\(\)/g, "$1 is empty")
    .replace(/String\.isBlank\(([^)]+)\)/gi, "$1 is blank")
    .replace(/String\.isNotBlank\(([^)]+)\)/gi, "$1 is not blank")
    .replace(/\s*==\s*null/g, " is blank").replace(/\s*!=\s*null/g, " is not blank")
    .replace(/\s*==\s*/g, " is ").replace(/\s*!=\s*/g, " is not ")
    .replace(/\s*>=\s*/g, " is at least ").replace(/\s*<=\s*/g, " is at most ")
    .replace(/\s+>\s+/g, " is more than ").replace(/\s+<\s+/g, " is less than ")
    .replace(/\s*&&\s*/g, " and ").replace(/\s*\|\|\s*/g, " or ")
    .replace(/oldMap\.get\((\w+)\.Id\)\.(\w+)/g, "the old $2");
}
const when = (conds) => (conds.length ? `When ${conds.map(humanize).join(" and ")}, ` : "");

/**
 * Does code guarded by these conditions run in this trigger phase?
 * Understands Trigger.isBefore/isAfter/isInsert/..., Trigger.operationType checks and
 * switch/when blocks on the operation type (including a trigger handler's own "context" field).
 * Only rules out code when the conditions clearly say so; anything unclear counts as "runs".
 * @param {string[]} conditions  guarding conditions of a fact (from extractFacts)
 * @param {'before'|'after'} phase
 * @param {string[]} [events]    the trigger's events, e.g. ['before insert', 'after update']
 */
export function inContext(conditions, phase, events) {
  const evts = new Set((events || []).map((e) => e.toLowerCase()));
  const opRuns = (p, o) => p === phase && (evts.size === 0 || evts.has(`${p} ${o}`));
  for (const c of conditions || []) {
    const negated = c.startsWith("NOT (") && c.endsWith(")");
    const body = (negated ? c.slice(5, -1) : c).trim();

    // Operation tokens: BEFORE_INSERT, TriggerOperation.AFTER_UPDATE, ...
    const tokens = [...body.matchAll(new RegExp(OP_TOKEN.source, "g"))].map((m) => [m[1].toLowerCase(), m[2].toLowerCase()]);
    if (tokens.length && !negated && !/\|\||&&/.test(body.replace(/,/g, ""))) {
      if (!tokens.some(([p, o]) => opRuns(p, o))) return false;
      continue;
    }

    // Trigger.isBefore / isAfter / isInsert ... joined by && (an || makes it unclear, so skip)
    if (/\|\|/.test(body)) continue;
    const atoms = negated ? (/&&/.test(body) ? [] : [`!${body}`]) : body.split("&&").map((a) => a.trim());
    for (const atom of atoms) {
      // Trigger.isBefore, or a framework's own Boolean parameter named isBefore / isInsert / ...
      const m = atom.replace(/^\(|\)$/g, "").match(/^(!?)\s*(?:Trigger\.)?is(Before|After|Insert|Update|Delete|Undelete)$/);
      if (!m) continue;
      const not = m[1] === "!";
      const w = m[2].toLowerCase();
      if (w === "before" || w === "after") {
        if ((w === phase) === not) return false;
      } else if (!not && evts.size && !evts.has(`${phase} ${w}`)) {
        return false;
      }
    }
  }
  return true;
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function explainFact(f) {
  const w = when(f.conditions);
  const it = w ? "it " : "It ";
  switch (f.type) {
    case "soql":
      return `${w}${it}reads ${f.object} records (${f.fields.join(", ")})` +
        (f.where ? ` where ${f.where}.` : ".");
    case "dml":
      return `${w}${it}${VERB[f.op] || f.op} ${f.object || "records"}` +
        (f.object ? "" : ` (${f.target})`) + (f.via ? " using Database methods." : ".");
    case "fieldWrite":
      return `${w}${it}sets ${f.object}.${f.field} to ${f.value}.`;
    case "dynamicSoql":
      return `${w}${it}runs a dynamic query built at runtime (${f.expression}). The object can't be determined statically.`;
    case "addError": {
      const field = (f.target.match(/\.(\w+)$/) || [])[1];
      return `${w}${it}blocks the save${field ? ` on ${field}` : ""} with the error "${f.message}".`;
    }
    case "dynamicDispatch":
      return `${w}${it}picks which class to run at runtime (Type.forName(${f.expression})), often from custom metadata. That code can't be followed statically.`;
    case "settingsRead":
      return `${w}${it}reads the ${f.object} records (custom metadata) that admins set up.`;
    case "dynamicField":
      return `${w}${it}reads a field chosen at runtime (${f.target}.get(${f.field})).`;
    case "email":
      return `${w}${it}sends an email.`;
    case "callout":
      return `${w}${it}calls an external system (HTTP callout).`;
    case "async":
      return `${w}${it}starts a ${f.kind} job (${f.target}).`;
    case "calls":
      return f.className === "this"
        ? `${w}${it}runs its own ${f.methodName}() step.`
        : `${w}${it}calls ${f.className}.${f.methodName}().`;
    default:
      return "";
  }
}

export function explain(result) {
  const out = [];
  if (result.kind === "trigger") {
    out.push(`Trigger "${result.name}" runs on ${result.triggerObject} (${result.triggerEvents.join(", ")}).`);
  } else {
    out.push(`Class "${result.name}".`);
  }
  const byMethod = new Map();
  for (const f of result.facts) {
    if (!byMethod.has(f.method)) byMethod.set(f.method, []);
    byMethod.get(f.method).push(f);
  }
  for (const [method, facts] of byMethod) {
    out.push(`\n${cap(method)}:`);
    facts.forEach((f) => out.push(`  • ${explainFact(f)}  [line ${f.line}]`));
  }
  // Warning: the same field written more than once
  const writes = new Map();
  result.facts.filter((f) => f.type === "fieldWrite").forEach((f) => {
    const k = `${f.object}.${f.field}`;
    writes.set(k, (writes.get(k) || 0) + 1);
  });
  for (const [k, n] of writes) if (n > 1) out.push(`\n⚠️ ${k} is set in ${n} places. The last one to run wins.`);
  if (result.facts.some((f) => f.type === "dynamicSoql" || f.type === "dynamicField")) {
    out.push(`⚠️ Contains dynamic code, so some objects or fields can't be determined statically.`);
  }
  return out.join("\n");
}

/**
 * narrate(): structured output for the UI.
 * @param {object} result  output of extractFacts()
 * @param {object} [opts]
 * @param {string} [opts.onlyMethod]  keep only facts from this method (used when following a call)
 * @returns {{items: {method:string, line:number, sentence:string, type:string}[], calls: {className:string, methodName:string}[], fieldWrites: string[], warnings: string[]}}
 */
export function narrate(result, opts = {}) {
  const only = opts.onlyMethod ? opts.onlyMethod.toLowerCase() : null;
  const facts = result.facts.filter((f) => !only || (f.method || "").toLowerCase() === only);
  const items = facts.map((f) => ({ method: f.method, line: f.line, type: f.type, conditions: f.conditions,
    field: f.type === "fieldWrite" && f.object !== "(unknown)" ? `${f.object}.${f.field}` : undefined,
    sentence: explainFact(f) }));
  const calls = facts.filter((f) => f.type === "calls").map((f) => ({ className: f.className, methodName: f.methodName, via: f.via, conditions: f.conditions }));
  const fieldWrites = facts.filter((f) => f.type === "fieldWrite" && f.object !== "(unknown)").map((f) => `${f.object}.${f.field}`);
  const warnings = [];
  const counts = new Map();
  fieldWrites.forEach((k) => counts.set(k, (counts.get(k) || 0) + 1));
  for (const [k, n] of counts) if (n > 1) warnings.push(`${k} is set in ${n} places. The last one to run wins.`);
  if (facts.some((f) => f.type === "dynamicSoql" || f.type === "dynamicField")) {
    warnings.push("Contains dynamic code, so some objects or fields can't be determined statically.");
  }
  if (result.errors && result.errors.length) warnings.push(`Parser could not read part of this code (${result.errors[0]}).`);
  return { items, calls, fieldWrites, warnings };
}
