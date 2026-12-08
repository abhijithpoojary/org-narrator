/**
 * story.mjs
 * Turns a traceTrigger() result into a functional explanation an admin can follow:
 *   - purpose:   one sentence on what the code is for
 *   - example:   a made-up but realistic save ("A user creates an Account with Annual Revenue
 *                12,000,000 and Type left blank.") and what happens to it, step by step
 *   - otherCases: the other branches of the same rule ("Otherwise, Rating becomes Cold.")
 *   - blocks:    when it stops the save, with the real message
 *   - notes:     the developer's own /** comments *\/ on the methods that ran
 * Rule-based only: example values are chosen so the code's own conditions come out true.
 */
import { humanize } from "./explain.mjs";
import { humanizeName, objectLabel } from "./summary.mjs";

const EVENT_VERB = { insert: "creates", update: "changes", delete: "deletes", undelete: "restores" };
const DML_VERB = { insert: "Creates", upsert: "Creates or updates", update: "Updates", merge: "Merges", delete: "Deletes", undelete: "Restores" };
const DML_PURPOSE = { insert: "creates", upsert: "creates or updates", update: "updates", merge: "merges", delete: "deletes", undelete: "restores" };

// Sample values by field name, for fields the code only needs to be "filled in" or "changed"
const SAMPLES = [
  [/country/i, "Germany"], [/city/i, "Berlin"], [/state/i, "Bavaria"], [/postal|zip/i, "10115"],
  [/street/i, "1 Main Street"], [/email/i, "jane@example.com"], [/phone|mobile|fax/i, "+1 555 0100"],
  [/website|url/i, "https://example.com"], [/subject|title/i, "Question about my order"],
  [/description|comment|notes?$/i, "Some text"], [/^name$|company/i, "Acme"], [/firstname/i, "Jane"],
  [/lastname/i, "Smith"], [/date/i, "next Monday"],
];

const uniq = (arr) => [...new Set(arr.filter(Boolean))];
const article = (w) => (/^[aeiou]/i.test(w || "") ? "an" : "a");
// Standard lookups whose API names read badly
const FIELD_LABELS = { whatid: "Related To", whoid: "Name", ownerid: "Owner", recordtypeid: "Record Type" };
const fieldLabel = (f) => FIELD_LABELS[String(f).toLowerCase()] || humanizeName(f);

function list(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Splits on a top-level operator (&& or ||), ignoring ones inside brackets. */
function splitTop(s, op) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (depth === 0 && s.startsWith(op, i)) { out.push(s.slice(start, i)); start = i + op.length; i += op.length - 1; }
  }
  out.push(s.slice(start));
  return out.map((x) => x.trim()).filter(Boolean);
}

/** Removes one pair of brackets around the whole text, if they belong together. */
function unwrap(s) {
  s = s.trim();
  while (s.startsWith("(") && s.endsWith(")")) {
    let depth = 0, wraps = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")") depth--;
      if (depth === 0 && i < s.length - 1) { wraps = false; break; }
    }
    if (!wraps) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

const num = (s) => Number(String(s).replace(/[lLdD]$/, ""));
const isNum = (s) => /^-?\d+(?:\.\d+)?[lLdD]?$/.test(String(s).trim());
const strLit = (s) => { const m = String(s).trim().match(/^'((?:[^'\\]|\\.)*)'$/); return m ? m[1] : null; };
const FLIP = { ">=": "<", ">": "<=", "<=": ">", "<": ">=" };

/**
 * One simple condition -> a constraint on a field of a record, or a marker:
 *   {var, field, kind:'blank'|'notBlank'|'eq'|'ne'|'cmp'|'bool'|'contains'|'changed', ...}
 *   {ignore:true}  phase checks, system checks and "list is not empty" plumbing
 *   {unknown:true} something we can't turn into an example value
 */
function parseAtom(raw, negate) {
  let a = unwrap(raw);
  while (a.startsWith("!") && !a.startsWith("!=")) { negate = !negate; a = unwrap(a.slice(1)); }
  const F = "([a-z_]\\w*)\\.([A-Za-z_]\\w*)";     // var.Field
  let m;

  // Phase/operation checks are already handled by the phase view; system and limit checks are plumbing
  if (/^(?:Trigger\.\w+|is(?:Before|After|Insert|Update|Delete|Undelete))$/i.test(a)) return { ignore: true };
  if (/operationType|\bcontext\b|^(?:System|Limits|Test|Schema)\./i.test(a) || /Trigger\.is|TriggerOperation\./.test(a)) return { ignore: true };
  // "!list.isEmpty()", "list != null", "map.containsKey(x)" on plain variables: assumed to work out
  if ((m = a.match(/^[a-z_]\w*\.isEmpty\(\)$/i))) return negate ? { ignore: true } : { unknown: true };
  if ((m = a.match(/^[a-z_]\w*\s*!=\s*null$/i))) return negate ? { unknown: true } : { ignore: true };

  if ((m = a.match(new RegExp(`^String\\.is(Not)?Blank\\(\\s*${F}\\s*\\)$`, "i")))) {
    const blank = !m[1] !== negate;
    return { var: m[2], field: m[3], kind: blank ? "blank" : "notBlank" };
  }
  if ((m = a.match(new RegExp(`^${F}\\.(contains|containsIgnoreCase|startsWith|startsWithIgnoreCase|endsWith)\\(\\s*('(?:[^'\\\\]|\\\\.)*')\\s*\\)$`)))) {
    return negate ? { unknown: true } : { var: m[1], field: m[2], kind: "contains", value: strLit(m[4]) };
  }
  // a.Field != old.Field  /  a.Field != oldMap.get(a.Id).Field
  if ((m = a.match(new RegExp(`^${F}\\s*(!=|==)\\s*([\\w.]+(?:\\([^)]*\\))?)\\.(\\w+)$`)))
      && /old/i.test(m[4]) && m[2].toLowerCase() === m[5].toLowerCase()) {
    const changed = (m[3] === "!=") !== negate;
    return changed ? { var: m[1], field: m[2], kind: "changed" } : { unknown: true };
  }
  if ((m = a.match(new RegExp(`^${F}\\s*(==|!=|>=|<=|>|<)\\s*(.+)$`)))) {
    let [, v, field, op, rhs] = m;
    rhs = rhs.trim();
    if (negate) op = op === "==" ? "!=" : op === "!=" ? "==" : FLIP[op];
    if (rhs === "null") return { var: v, field, kind: op === "==" ? "blank" : op === "!=" ? "notBlank" : "unknown" };
    if (/^(true|false)$/i.test(rhs) && (op === "==" || op === "!=")) {
      return { var: v, field, kind: "bool", value: (rhs.toLowerCase() === "true") === (op === "==") };
    }
    if (strLit(rhs) !== null || isNum(rhs)) {
      const value = strLit(rhs) !== null ? strLit(rhs) : num(rhs);
      if (op === "==") return { var: v, field, kind: "eq", value };
      if (op === "!=") return { var: v, field, kind: "ne", value };
      if (typeof value === "number") return { var: v, field, kind: "cmp", op, value };
    }
    return { unknown: true };
  }
  if ((m = a.match(new RegExp(`^${F}$`)))) return { var: m[1], field: m[2], kind: "bool", value: !negate };
  return { unknown: true };
}

/** A condition (from the code, maybe "NOT (...)") -> list of alternatives, each a list of atoms. */
function parseCondition(cond) {
  let c = cond.trim(), negate = false;
  const nm = c.match(/^NOT \(([\s\S]*)\)$/);
  if (nm) { negate = true; c = nm[1]; }
  c = unwrap(c);
  const ors = splitTop(c, "||");
  const ands = splitTop(c, "&&");
  if (!negate) {
    if (ors.length > 1) return ors.map((o) => splitTop(unwrap(o), "&&").map((x) => parseAtom(x, false)));
    return [ands.map((x) => parseAtom(x, false))];
  }
  // NOT (a || b) = not a and not b;  NOT (a && b) = not a, or not b
  if (ors.length > 1) {
    if (ors.some((o) => splitTop(unwrap(o), "&&").length > 1)) return [[{ unknown: true }]];
    return [ors.map((x) => parseAtom(x, true))];
  }
  if (ands.length > 1) return ands.map((x) => [parseAtom(x, true)]);
  return [[parseAtom(c, true)]];
}

/** Adds atoms to the assumptions about the record; null when they contradict what's assumed. */
function merge(assumed, atoms) {
  const next = new Map([...assumed].map(([k, v]) => [k, { ...v, ne: [...(v.ne || [])], contains: [...(v.contains || [])] }]));
  for (const at of atoms) {
    const key = at.field.toLowerCase();
    const cur = next.get(key) || { field: at.field, ne: [], contains: [] };
    switch (at.kind) {
      case "blank":
        if (cur.notBlank || cur.eq !== undefined || cur.min !== undefined || cur.max !== undefined
            || cur.contains.length || cur.changed || cur.bool !== undefined) return null;
        cur.blank = true; break;
      case "notBlank":
        if (cur.blank) return null;
        cur.notBlank = true; break;
      case "changed":
        if (cur.blank) return null;
        cur.changed = true; break;
      case "eq":
        if (cur.blank || (cur.eq !== undefined && cur.eq !== at.value) || cur.ne.includes(at.value)) return null;
        if (typeof at.value === "number" && !fits(cur, at.value)) return null;
        cur.eq = at.value; break;
      case "ne":
        if (cur.eq === at.value) return null;
        cur.ne.push(at.value); break;
      case "bool":
        if (cur.blank || (cur.bool !== undefined && cur.bool !== at.value)) return null;
        cur.bool = at.value; break;
      case "contains":
        if (cur.blank) return null;
        cur.contains.push(at.value); break;
      case "cmp": {
        if (cur.blank) return null;
        if (at.op === ">=" || at.op === ">") {
          if (cur.min === undefined || at.value > cur.min || (at.value === cur.min && at.op === ">")) {
            cur.min = at.value; cur.minIncl = at.op === ">=";
          }
        } else if (cur.max === undefined || at.value < cur.max || (at.value === cur.max && at.op === "<")) {
          cur.max = at.value; cur.maxIncl = at.op === "<=";
        }
        if (cur.min !== undefined && cur.max !== undefined
            && (cur.min > cur.max || (cur.min === cur.max && !(cur.minIncl && cur.maxIncl)))) return null;
        if (cur.eq !== undefined && !fits(cur, cur.eq)) return null;
        break;
      }
      default: break;
    }
    next.set(key, cur);
  }
  return next;
}

function fits(c, v) {
  if (c.min !== undefined && (v < c.min || (v === c.min && !c.minIncl))) return false;
  if (c.max !== undefined && (v > c.max || (v === c.max && !c.maxIncl))) return false;
  return true;
}

/** 12345678 -> 12000000: two significant figures, so example numbers look like real data. */
function round2(n) {
  if (n === 0) return 0;
  const p = Math.pow(10, Math.max(0, Math.floor(Math.log10(Math.abs(n))) - 1));
  return Math.round(n / p) * p;
}

function pickNumber(c) {
  let v;
  if (c.min !== undefined && c.max !== undefined) v = round2((c.min + c.max) / 2);
  else if (c.min !== undefined) v = c.min > 0 ? round2(c.min * 1.2) : c.min + 10;
  else if (c.max !== undefined) v = c.max > 0 ? round2(c.max / 2) : c.max - 10;
  if (v === undefined || !fits(c, v)) v = c.min !== undefined ? c.min + (c.minIncl ? 0 : 1) : c.max - (c.maxIncl ? 0 : 1);
  return v;
}

const sample = (field) => (SAMPLES.find(([re]) => re.test(field)) || [null, "a new value"])[1];

function fmt(v) {
  if (typeof v === "number") return v.toLocaleString("en-US");
  if (typeof v === "boolean") return v ? "true" : "false";
  return /\s/.test(String(v)) ? `“${v}”` : String(v);
}

/** The value an assumed field takes in the example (undefined: blank / not shown). */
function valueOf(c) {
  if (c.blank) return undefined;
  if (c.eq !== undefined) return c.eq;
  if (c.min !== undefined || c.max !== undefined) return pickNumber(c);
  if (c.bool !== undefined) return c.bool;
  if (c.contains.length) return undefined;
  if (c.notBlank || c.changed) return sample(c.field);
  return undefined;
}

/** How one assumption reads in the example's opening sentence. */
function describeAssumption(c) {
  const name = fieldLabel(c.field);
  if (c.blank) return `${name} left blank`;
  if (c.bool !== undefined && c.eq === undefined) return c.bool ? `${name} ticked` : `${name} not ticked`;
  if (c.contains.length && c.eq === undefined) return `${name} containing ${c.contains.map((x) => `“${x}”`).join(" and ")}`;
  const v = valueOf(c);
  return v === undefined ? "" : `${name} ${fmt(v)}`;
}

/** A condition in admin words: field labels instead of rec.Field_Name__c, numbers with separators. */
function friendly(cond) {
  return humanize(cond.replace(/([\w.]+)\??\.length\(\)/g, "the length of $1"))
    .replace(/\b[a-z_]\w*\.([A-Za-z_]\w*)\b/g, (_, f) => fieldLabel(f))
    .replace(/'([^']*)'/g, "“$1”")
    .replace(/\b\d{4,}(?:\.\d+)?\b/g, (n) => Number(n).toLocaleString("en-US"));
}

/** "Mailing Country becomes Germany" / "Type is filled in as Prospect". */
function describeWrite(f, assumed, fillIn, label = "record") {
  const name = fieldLabel(f.field);
  const v = f.value.trim();
  if (strLit(v) !== null) return `${name} ${fillIn ? "is filled in as" : "becomes"} ${fmt(strLit(v))}`;
  if (isNum(v)) return `${name} ${fillIn ? "is filled in as" : "becomes"} ${fmt(num(v))}`;
  if (/^(true|false)$/i.test(v)) return `${name} becomes ${v.toLowerCase()}`;
  if (v === "null") return `${name} is cleared`;
  if (/Id$/.test(f.field) && /^[a-z_]\w*\.Id$/i.test(v)) return `${name.replace(/ Id$/, "")} is linked to the saved ${label}`;
  // copied from another field: "...BillingCountry" -> "is set from Billing Country (Germany)"
  const m = v.match(/\.([A-Za-z_]\w*)$/) || v.match(/^[a-z_]\w*\.([A-Za-z_]\w*)$/);
  if (m && !/\(/.test(m[1])) {
    const src = assumed.get(m[1].toLowerCase());
    const val = src && valueOf(src);
    return val !== undefined ? `${name} becomes ${fmt(val)} (copied from ${fieldLabel(m[1])})` : `${name} is copied from ${fieldLabel(m[1])}`;
  }
  return `${name} is worked out by the code`;
}

/** Every condition on a fact (the call path, then its own), parsed. */
function factAtoms(f) {
  return [...(f.path || []), ...(f.resolved || f.conditions || [])].map(parseCondition);
}

/**
 * Tries to make all of a fact's conditions true on top of what's already assumed.
 * Returns {assumed, unknown} or null when it can't happen in this example.
 * Atoms about the fact's own target (the other records it changes) don't describe the saved record.
 */
function satisfy(assumed, f, recordVars) {
  let acc = assumed, unknown = false;
  const targetVar = (f.target || "").match(/^[a-z_]\w*/i)?.[0]?.toLowerCase();
  for (const alternatives of factAtoms(f)) {
    let done = false;
    for (const atoms of alternatives) {
      if (atoms.some((a) => a.unknown)) { unknown = true; }
      const own = atoms.filter((a) => a.field && !a.ignore && !a.unknown
        && (recordVars.has(a.var.toLowerCase()) || a.var.toLowerCase() !== targetVar));
      const next = merge(acc, own);
      if (next) { acc = next; done = true; break; }
    }
    if (!done) return null;
  }
  return { assumed: acc, unknown };
}

/** Atoms that explain why a step happens ("Annual Revenue is at least 10,000,000"), skipping blank-fill checks. */
function reasonFor(f, skipField, positiveOnly = false) {
  const atoms = [];
  for (const c of f.resolved || f.conditions || []) {
    if (positiveOnly && c.startsWith("NOT (")) continue;     // "otherwise" already says the earlier branch didn't run
    const alts = parseCondition(c);
    if (alts.length !== 1) continue;
    for (const a of alts[0]) {
      if (!a.field || a.ignore || a.unknown) continue;
      if (a.field.toLowerCase() === (skipField || "").toLowerCase() && (a.kind === "blank")) continue;
      atoms.push(a);
    }
  }
  // "Subject is filled in and Subject contains 'outage'": the second says it all
  const precise = new Set(atoms.filter((a) => a.kind !== "notBlank").map((a) => a.field.toLowerCase()));
  return uniq(atoms.filter((a) => a.kind !== "notBlank" || !precise.has(a.field.toLowerCase())).map(atomText));
}

function atomText(a) {
  const n = fieldLabel(a.field);
  switch (a.kind) {
    case "blank": return `${n} is blank`;
    case "notBlank": return `${n} is filled in`;
    case "changed": return `${n} changes`;
    case "eq": return `${n} is ${fmt(a.value)}`;
    case "ne": return `${n} is not ${fmt(a.value)}`;
    case "bool": return a.value ? `${n} is ticked` : `${n} is not ticked`;
    case "contains": return `${n} contains “${a.value}”`;
    case "cmp": return `${n} is ${{ ">=": "at least", ">": "more than", "<=": "at most", "<": "less than" }[a.op]} ${fmt(a.value)}`;
    default: return "";
  }
}

/**
 * @param {object} trace   result of traceTrigger() (needs facts with path/resolved, events, notes)
 * @param {object} opts
 * @param {'before'|'after'} opts.phase
 * @param {string} [opts.objectLabel]
 * @returns {{purpose:string, scenario:string, steps:string[], otherCases:string[], blocks:string[],
 *            alsoRunsOn:string, notes:string[], caveat:string}|null}  null when the code shows nothing to tell
 */
export function buildStory(trace, opts) {
  const phase = opts.phase;
  const label = opts.objectLabel || objectLabel(trace.triggerObject) || "record";
  const triggerObject = (trace.triggerObject || "").toLowerCase();
  const all = (trace.facts || []).filter((f) => !/__mdt$/i.test(f.object || ""));   // settings bookkeeping isn't an effect
  const events = uniq((trace.events || []).map((e) => e.toLowerCase().split(/\s+/)[1]));
  const isOwnWrite = (f) => phase === "before" && f.type === "fieldWrite"
    && (f.object || "").toLowerCase() === triggerObject && !/^new\s/.test(f.target || "");
  const recordVars = new Set(all.filter(isOwnWrite).map((f) => (f.target || "").toLowerCase()));

  // Which facts run for one event (insert/update/...)
  const runsOn = (ev) => all.filter((f) => {
    if (f.event && f.event !== ev) return false;                       // inside afterUpdate() etc.
    const condList = [...(f.path || []), ...(f.resolved || [])];
    // switch on Trigger.operationType / a handler's context: AFTER_UPDATE etc.
    for (const c of condList) {
      if (c.startsWith("NOT (")) continue;
      const ops = [...c.matchAll(/\b(?:BEFORE|AFTER)_(INSERT|UPDATE|DELETE|UNDELETE)\b/g)].map((m) => m[1].toLowerCase());
      if (ops.length && !ops.includes(ev)) return false;
    }
    const conds = condList.join(" && ");
    if (/Trigger\.isInsert|\bisInsert\b/.test(conds) && ev !== "insert" && !/!\s*(?:Trigger\.)?isInsert/.test(conds)) return false;
    if (/Trigger\.isUpdate|\bisUpdate\b/.test(conds) && ev !== "update" && !/!\s*(?:Trigger\.)?isUpdate/.test(conds)) return false;
    if (/Trigger\.isDelete|\bisDelete\b/.test(conds) && ev !== "delete" && !/!\s*(?:Trigger\.)?isDelete/.test(conds)) return false;
    return true;
  });
  const order = ["insert", "update", "delete", "undelete"];
  const PAST = { insert: "created", update: "edited", delete: "deleted", undelete: "restored" };
  // Events that run exactly the same code share one example ("The same steps run when ... is edited.")
  const groups = [];
  for (const ev of events.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b))) {
    const facts = runsOn(ev);
    const sig = facts.map((x) => all.indexOf(x)).join(",");
    const g = groups.find((x) => x.sig === sig);
    if (g) g.events.push(ev); else groups.push({ sig, events: [ev], facts });
  }
  if (!groups.length) groups.push({ sig: "", events: ["update"], facts: all });

  const effectsOf = (facts) => facts.filter((x) => ["fieldWrite", "dml", "email", "callout", "async"].includes(x.type));
  const allEffects = uniq(groups.flatMap((g) => effectsOf(g.facts)));
  const blocks = uniq(groups.flatMap((g) => g.facts.filter((x) => x.type === "addError")));
  if (!allEffects.length && !blocks.length) return null;

  const examples = [];
  for (const g of groups) {
    const ex = exampleFor(g.events[0], effectsOf(g.facts), { label, isOwnWrite, recordVars });
    if (!ex) continue;
    const others = g.events.slice(1);
    ex.events = g.events;
    ex.title = groups.length > 1 ? `When ${article(label)} ${label} is ${list(g.events.map((e) => PAST[e]))}` : "";
    ex.alsoRunsOn = groups.length === 1 && others.length
      ? `The same steps run when ${article(label)} ${label} is ${list(others.map((e) => PAST[e]))}.`
      : "";
    examples.push(ex);
  }
  if (examples.length === 1) examples[0].title = "";      // one example needs no "When ..." heading
  const shownEvents = new Set(examples.flatMap((e) => e.events));

  const blockTexts = uniq(blocks.map((b) => {
    const when = (b.resolved || b.conditions || []).map(friendly).filter(Boolean);
    const msg = b.message ? `“${b.message}”` : "an error";
    return when.length ? `Stops the save with ${msg} when ${list(when)}.` : `Stops the save with ${msg}.`;
  }));

  const dynamic = (trace.facts || []).some((x) => ["dynamicSoql", "dynamicField", "dynamicDispatch"].includes(x.type));
  const first = examples[0] || { scenario: "", steps: [], otherCases: [], alsoRunsOn: "" };
  return {
    purpose: purposeOf(allEffects, blocks, label, phase, isOwnWrite),
    lead: phase === "before" ? "Before it's saved" : "After it's saved",
    examples,
    // the first example, for callers that show just one
    scenario: first.scenario,
    steps: first.steps,
    otherCases: first.otherCases,
    alsoRunsOn: first.alsoRunsOn,
    blocks: blockTexts,
    notes: uniq((trace.notes || []).filter((n) => !n.event || shownEvents.has(n.event)).map((n) => n.text)).slice(0, 4),
    caveat: dynamic ? "Part of its work is decided while it runs, so the example may leave some steps out." : "",
  };
}

/** One realistic save for one event: the opening sentence, the steps, and other branches of the same rules. */
function exampleFor(event, effects, { label, isOwnWrite, recordVars }) {
  // A method that checks "did X change?" reacts to that change: assume it changed (on update).
  let assumed = new Map();
  if (event === "update") {
    const changed = uniq(effects.flatMap((x) => x.changes || []));
    assumed = merge(assumed, changed.map((field) => ({ field, kind: "changed", var: "" }))) || new Map();
  }

  const steps = [];
  const conditional = [];
  const applied = [];       // own-record writes that happen in the example
  const skipped = [];       // own-record writes that don't (other branches)
  const consumed = new Set();

  for (const f of effects) {
    if (consumed.has(f)) continue;
    const r = satisfy(assumed, f, recordVars);
    if (isOwnWrite(f)) {
      if (!r) { skipped.push(f); continue; }
      const blankBefore = (r.assumed.get(f.field.toLowerCase()) || {}).blank;
      assumed = r.assumed;
      applied.push(f);
      let text = describeWrite(f, assumed, blankBefore, label);
      const why = reasonFor(f, f.field);
      if (why.length) text += `, because ${list(why)}`;
      (r.unknown ? conditional : steps).push(`${text}.`);
      continue;
    }
    if (!r) continue;
    assumed = r.assumed;
    const text = effectText(f, effects, consumed, assumed, label);
    if (!text) continue;
    (r.unknown ? conditional : steps).push(text);
  }
  if (!steps.length && !conditional.length) return null;

  // Other branches of a rule that did run in the example ("Otherwise, Rating becomes Cold.")
  const otherCases = [];
  for (const f of skipped) {
    if (!applied.some((a) => a.field.toLowerCase() === f.field.toLowerCase())) continue;
    const why = reasonFor(f, f.field, true);
    const write = describeWrite(f, new Map(), false, label);
    otherCases.push(why.length ? `Otherwise, if ${list(why)}, ${lowerFirst(write)}.` : `Otherwise, ${lowerFirst(write)}.`);
  }

  const verb = EVENT_VERB[event] || "saves";
  const values = [...assumed.values()];
  const changedParts = values.filter((c) => c.changed).map((c) => `${fieldLabel(c.field)} to ${fmt(valueOf(c))}`);
  const otherParts = values.filter((c) => !c.changed).map(describeAssumption).filter(Boolean);
  const scenario = event === "update" && changedParts.length
    ? `A user changes ${article(label)} ${label}'s ${list(changedParts)}${otherParts.length ? ` (with ${list(otherParts)})` : ""}.`
    : `A user ${verb} ${article(label)} ${label}${otherParts.length ? ` with ${list(otherParts)}` : ""}.`;
  return {
    scenario,
    steps: [...steps, ...conditional.map((t) => `Depending on other checks: ${lowerFirst(t)}`)].map(tidy),
    otherCases: otherCases.map(tidy),
  };
}

// “...value.”. -> “...value.”
const tidy = (s) => s.replace(/([.!?])”\.$/, "$1”");
const lowerFirst = (s) => (/^It\s/.test(s) ? "it" + s.slice(2) : s);

/** One step for a non-own effect; groups the field writes that belong to the same records. */
function effectText(f, effects, consumed, assumed, label) {
  if (f.type === "email") return "It sends an email.";
  if (f.type === "callout") return "It calls an outside system over the internet.";
  if (f.type === "async") {
    const cls = (f.target || "").match(/^new\s+([\w.]+)/i);
    return `It queues ${cls ? `“${humanizeName(cls[1])}”` : "a background job"} to run in the background a little later.`;
  }
  const writesOf = (obj, pred) => effects.filter((w) => w.type === "fieldWrite" && !consumed.has(w)
    && (w.object || "").toLowerCase() === obj.toLowerCase() && pred(w));
  if (f.type === "fieldWrite") {
    // new Case(Subject = ..., Origin = ...): one creation with all its fields, if it is inserted
    if (/^new\s/.test(f.target || "")) {
      // the fields of one constructor: the unbroken run of writes to the same "new X" in one method
      const same = [];
      for (let i = effects.indexOf(f); i < effects.length; i++) {
        const w = effects[i];
        if (w.type !== "fieldWrite" || w.target !== f.target || w.method !== f.method || consumed.has(w)) break;
        same.push(w);
      }
      if (!effects.some((d) => d.type === "dml" && /insert|upsert/.test(d.op) && (d.object || "").toLowerCase() === f.object.toLowerCase())) return "";
      same.forEach((w) => consumed.add(w));
      const fields = same.map((w) => describeWrite(w, assumed, false, label)
        .replace(/ becomes (.*) \(copied from (.*)\)$/, " $1 (from $2)").replace(/ is copied from /, " from ").replace(/^.* is linked to /, "linked to ")
        .replace(/ becomes /, " ").replace(/ is filled in as /, " "));
      return `It creates ${article(objectLabel(f.object))} ${objectLabel(f.object)}: ${list(fields)}.`;
    }
    return "";      // set on records the code saves later: told with that save (dml)
  }
  if (f.type === "dml") {
    const obj = f.object;
    if (!obj) return `It ${DML_PURPOSE[f.op] || "saves"} other records (which ones is decided while it runs).`;
    if (/insert|upsert/.test(f.op) && effects.some((w) => w.type === "fieldWrite" && /^new\s/.test(w.target || "") && (w.object || "").toLowerCase() === obj.toLowerCase())) {
      return "";    // already told as "It creates a Case: ..."
    }
    const fields = writesOf(obj, (w) => !/^new\s/.test(w.target || "") && w.line < f.line);
    fields.forEach((w) => consumed.add(w));
    const what = `${objectLabel(obj)} records`;
    const related = obj.toLowerCase() !== (label || "").toLowerCase() ? `related ${what}` : `other ${what}`;
    if (!fields.length) return `It ${DML_PURPOSE[f.op] || "saves"} ${related}.`;
    return `It ${DML_PURPOSE[f.op] || "saves"} ${related}: ${list(fields.map((w) => describeWrite(w, assumed, false, label)))}.`;
  }
  return "";
}

/** "Fills in Type and Description when they're blank, and sets Rating based on Annual Revenue." */
function purposeOf(effects, blocks, label, phase, isOwnWrite) {
  const clauses = [];
  const byField = new Map();
  for (const f of effects.filter(isOwnWrite)) {
    const k = f.field.toLowerCase();
    if (!byField.has(k)) byField.set(k, { field: f.field, facts: [] });
    byField.get(k).facts.push(f);
  }
  const fillIns = [], basedOn = new Map(), plain = [];
  for (const { field, facts } of byField.values()) {
    const atoms = facts.flatMap((f) => (f.resolved || f.conditions || []).flatMap((c) => parseCondition(c).flat()))
      .filter((a) => a.field && !a.ignore && !a.unknown);
    const others = uniq(atoms.filter((a) => a.field.toLowerCase() !== field.toLowerCase()).map((a) => fieldLabel(a.field)));
    const selfBlank = atoms.some((a) => a.field.toLowerCase() === field.toLowerCase() && a.kind === "blank");
    if (others.length) {
      const key = others.join("|");
      if (!basedOn.has(key)) basedOn.set(key, { fields: [], on: others });
      basedOn.get(key).fields.push(fieldLabel(field));
    } else if (selfBlank) fillIns.push(fieldLabel(field));
    else plain.push(fieldLabel(field));
  }
  if (fillIns.length) clauses.push(`fills in ${list(fillIns)} when ${fillIns.length > 1 ? "they're" : "it's"} blank`);
  for (const { fields, on } of basedOn.values()) clauses.push(`sets ${list(fields)} based on ${list(on)}`);
  if (plain.length) clauses.push(`sets ${list(plain)}`);

  const dmlByOp = new Map();
  for (const f of effects.filter((x) => x.type === "dml")) {
    const what = f.object ? (f.object.toLowerCase() === label.toLowerCase() ? `other ${objectLabel(f.object)} records` : `related ${objectLabel(f.object)} records`) : "other records";
    if (!dmlByOp.has(f.op)) dmlByOp.set(f.op, []);
    dmlByOp.get(f.op).push(what);
  }
  const changed = uniq(effects.flatMap((f) => f.changes || [])).map(fieldLabel);
  for (const [op, whats] of dmlByOp) {
    clauses.push(`${DML_PURPOSE[op] || op} ${list(uniq(whats))}${op === "update" && changed.length ? ` when ${list(changed)} changes` : ""}`);
  }
  if (effects.some((f) => f.type === "email")) clauses.push("sends emails");
  if (effects.some((f) => f.type === "callout")) clauses.push("calls an outside system");
  if (effects.some((f) => f.type === "async")) clauses.push("starts a background job");
  if (blocks.length) clauses.push("stops the save when the data isn't right");
  if (!clauses.length) return "";
  const when = phase === "before" ? `Before ${article(label)} ${label} is saved` : `After ${article(label)} ${label} is saved`;
  return `${when}, it ${list(clauses)}.`;
}
