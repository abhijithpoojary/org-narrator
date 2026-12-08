/**
 * formula.mjs
 * Reads Salesforce formulas (validation rules for now) and says what they check, in plain English.
 *
 *   parseFormula(text)                      -> AST (or throws on text it can't read)
 *   explainFormula(text, { fieldLabels })   -> "Stage is “Closed Won” and Next Step is blank"
 *   explainValidationRule(rule, opts)       -> { when, message, shownAt, sentence }
 *
 * Rule-based only. Functions it doesn't know are shown as written, with field names made readable.
 */
import { humanizeName } from "./summary.mjs";

// ---------- tokenizer ----------

function tokenize(src) {
  const tokens = [];
  let i = 0;
  const s = String(src);
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (s.startsWith("/*", i)) { const end = s.indexOf("*/", i + 2); i = end < 0 ? s.length : end + 2; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1, val = "";
      while (j < s.length && s[j] !== c) { if (s[j] === "\\" && j + 1 < s.length) { val += s[j + 1]; j += 2; continue; } val += s[j++]; }
      tokens.push({ t: "str", v: val });
      i = j + 1;
      continue;
    }
    const num = s.slice(i).match(/^\d+(\.\d+)?/);
    if (num) { tokens.push({ t: "num", v: Number(num[0]) }); i += num[0].length; continue; }
    const op = s.slice(i).match(/^(&&|\|\||==|!=|<>|<=|>=|[=<>+\-*/&!(),^])/);
    if (op) { tokens.push({ t: "op", v: op[0] }); i += op[0].length; continue; }
    const id = s.slice(i).match(/^\$?[A-Za-z_][\w]*(\.[A-Za-z_$][\w]*)*/);
    if (id) { tokens.push({ t: "id", v: id[0] }); i += id[0].length; continue; }
    throw new Error(`Can't read the formula near “${s.slice(i, i + 10)}”`);
  }
  return tokens;
}

// ---------- parser (precedence: || < && < comparison < + - & < * / < ^ < unary) ----------

export function parseFormula(text) {
  const tokens = tokenize(text);
  let p = 0;
  const peek = () => tokens[p];
  const isOp = (...vs) => peek() && peek().t === "op" && vs.includes(peek().v);
  const take = () => tokens[p++];
  const expect = (v) => { if (!isOp(v)) throw new Error(`Expected “${v}”`); take(); };

  function binary(next, ops, kind) {
    return () => {
      let left = next();
      while (isOp(...ops)) { const op = take().v; left = { k: kind, op, a: left, b: next() }; }
      return left;
    };
  }
  const primary = () => {
    const tok = take();
    if (!tok) throw new Error("The formula ends too early");
    if (tok.t === "num") return { k: "num", v: tok.v };
    if (tok.t === "str") return { k: "str", v: tok.v };
    if (tok.t === "op" && tok.v === "(") { const e = or(); expect(")"); return e; }
    if (tok.t === "op" && (tok.v === "!" || tok.v === "-")) return { k: "unary", op: tok.v, a: unary() };
    if (tok.t === "id") {
      const name = tok.v;
      if (isOp("(")) {
        take();
        const args = [];
        if (!isOp(")")) { do { args.push(or()); } while (isOp(",") && take()); }
        expect(")");
        return { k: "call", fn: name.toUpperCase(), args };
      }
      const u = name.toUpperCase();
      if (u === "TRUE" || u === "FALSE") return { k: "bool", v: u === "TRUE" };
      if (u === "NULL") return { k: "null" };
      return { k: "field", v: name };
    }
    throw new Error(`Unexpected “${tok.v}”`);
  };
  const unary = () => (isOp("!", "-") ? { k: "unary", op: take().v, a: unary() } : primary());
  const power = binary(unary, ["^"], "math");
  const mult = binary(power, ["*", "/"], "math");
  const add = binary(mult, ["+", "-", "&"], "math");
  const cmp = binary(add, ["=", "==", "!=", "<>", "<", ">", "<=", ">="], "cmp");
  const and = binary(cmp, ["&&"], "and");
  const or = binary(and, ["||"], "or");

  const ast = or();
  if (p < tokens.length) throw new Error(`Unexpected “${tokens[p].v}”`);
  return ast;
}

// ---------- English ----------

const CMP_WORDS = { "=": "is", "==": "is", "!=": "is not", "<>": "is not", "<": "is less than", ">": "is more than", "<=": "is at most", ">=": "is at least" };
const NEG_CMP = { "=": "!=", "==": "!=", "!=": "=", "<>": "=", "<": ">=", ">": "<=", "<=": ">", ">=": "<" };
const GLOBALS = {
  "$user": "the user's", "$profile": "the user's profile", "$userrole": "the user's role",
  "$organization": "the company's", "$setup": "the setting", "$customMetadata": "the custom metadata",
};

function fieldName(ref, labels) {
  const parts = ref.split(".");
  const first = parts[0].toLowerCase();
  if (first.startsWith("$")) {
    if (first === "$permission") return `the user has the ${humanizeName(parts[1] || "")} permission`;
    const who = GLOBALS[first] || `${humanizeName(first.slice(1))}`;
    const rest = parts.slice(1).map((x) => humanizeName(x)).join(" ");
    if (first === "$profile" || first === "$userrole") return rest.toLowerCase() === "name" || !rest ? who : `${who} ${rest}`;
    return rest ? `${who} ${rest}` : who;
  }
  if (parts.length === 1) return labels[ref.toLowerCase()] || humanizeName(ref);
  // Account.Owner.Name / Parent__r.Status__c -> "Account's Owner's Name"
  return parts.map((x, i) => (i === parts.length - 1 ? labels[x.toLowerCase()] || humanizeName(x) : humanizeName(x.replace(/__r$/i, "")))).join("'s ");
}

function value(node) {
  if (node.k === "str") return `“${node.v}”`;
  if (node.k === "num") return node.v.toLocaleString("en-US");
  if (node.k === "bool") return node.v ? "true" : "false";
  return null;
}

/** Flattens a chain of the same logical operator (AND(a, AND(b, c)) / a && b && c). */
function flatten(node, kind) {
  if (node.k === kind) return [...flatten(node.a, kind), ...flatten(node.b, kind)];
  if (node.k === "call" && node.fn === (kind === "and" ? "AND" : "OR")) return node.args.flatMap((a) => flatten(a, kind));
  return [node];
}

function render(node, labels, negate = false) {
  const r = (n, neg = false) => render(n, labels, neg);
  const f = (n) => (n.k === "field" ? fieldName(n.v, labels) : r(n));
  const not = (text) => (negate ? `not (${text})` : text);

  switch (node.k) {
    case "num": case "str": case "bool": return value(node);
    case "null": return "blank";
    case "field": {
      // a checkbox on its own: "Is Closed" -> "Is Closed is ticked"
      const name = fieldName(node.v, labels);
      if (node.v.toLowerCase().startsWith("$permission")) return negate ? name.replace("the user has", "the user doesn't have") : name;
      return negate ? `${name} is not ticked` : `${name} is ticked`;
    }
    case "unary":
      if (node.op === "!") return r(node.a, !negate);
      return `minus ${r(node.a)}`;
    case "and": case "or": {
      const kind = negate ? (node.k === "and" ? "or" : "and") : node.k;
      const parts = flatten(node, node.k).map((x) => r(x, negate));
      return join(parts, kind);
    }
    case "cmp": {
      let op = negate ? NEG_CMP[node.op] : node.op;
      const lv = node.b.k === "null" ? null : value(node.b);
      if (node.b.k === "null") return `${f(node.a)} ${op === "=" || op === "==" ? "is blank" : "is filled in"}`;
      return `${f(node.a)} ${CMP_WORDS[op]} ${lv !== null ? lv : f(node.b)}`;
    }
    case "math": {
      const opWord = { "+": "plus", "-": "minus", "*": "times", "/": "divided by", "^": "to the power of", "&": "followed by" }[node.op];
      return `${f(node.a)} ${opWord} ${f(node.b)}`;
    }
    case "call": return renderCall(node, labels, negate);
    default: return "?";
  }
}

function join(parts, kind) {
  const word = kind === "and" ? "and" : "or";
  // wrap parts that already contain the other connective, so "a and (b or c)" stays clear
  const other = kind === "and" ? " or " : " and ";
  const shown = parts.map((p) => (p.includes(other) ? `(${p})` : p));
  if (shown.length <= 2) return shown.join(` ${word} `);
  return `${shown.slice(0, -1).join(", ")} ${word} ${shown[shown.length - 1]}`;
}

function renderCall(node, labels, negate) {
  const r = (n, neg = false) => render(n, labels, neg);
  const f = (n) => (n.k === "field" ? fieldName(n.v, labels) : r(n));
  const a = node.args;
  const is = negate ? "is not" : "is";
  switch (node.fn) {
    case "AND": return join(a.map((x) => r(x, negate)), negate ? "or" : "and");
    case "OR": return join(a.map((x) => r(x, negate)), negate ? "and" : "or");
    case "NOT": return r(a[0], !negate);
    case "ISBLANK": case "ISNULL": return `${f(a[0])} ${negate ? "is filled in" : "is blank"}`;
    case "ISPICKVAL": return `${f(a[0])} ${is} ${value(a[1]) ?? f(a[1])}`;
    case "ISCHANGED": return `${f(a[0])} ${negate ? "is not changed" : "is changed"}`;
    case "ISNEW": return negate ? "the record already exists" : "the record is new";
    case "ISCLONE": return negate ? "the record is not a copy" : "the record is a copy";
    case "PRIORVALUE": return `the old ${f(a[0])}`;
    case "TEXT": return f(a[0]);
    case "VALUE": return f(a[0]);
    case "LEN": return `the length of ${f(a[0])}`;
    case "TODAY": return "today";
    case "NOW": return "now";
    case "TRIM": case "UPPER": case "LOWER": return f(a[0]);
    case "INCLUDES": return `${f(a[0])} ${negate ? "doesn't include" : "includes"} ${value(a[1]) ?? f(a[1])}`;
    case "CONTAINS": return `${f(a[0])} ${negate ? "doesn't contain" : "contains"} ${value(a[1]) ?? f(a[1])}`;
    case "BEGINS": return `${f(a[0])} ${negate ? "doesn't start with" : "starts with"} ${value(a[1]) ?? f(a[1])}`;
    case "REGEX": return `${f(a[0])} ${negate ? "doesn't match" : "matches"} the pattern ${value(a[1]) ?? f(a[1])}`;
    case "ISNUMBER": return `${f(a[0])} ${negate ? "is not a number" : "is a number"}`;
    case "IF": {
      const text = `if ${r(a[0])} then ${r(a[1])}, otherwise ${r(a[2])}`;
      return negate ? `not (${text})` : text;
    }
    case "YEAR": case "MONTH": case "DAY": return `the ${node.fn.toLowerCase()} of ${f(a[0])}`;
    case "ADDMONTHS": return `${f(a[0])} plus ${f(a[1])} months`;
    case "DATEVALUE": case "DATETIMEVALUE": return f(a[0]);
    case "ABS": return `the size of ${f(a[0])}`;
    case "MAX": case "MIN": return `the ${node.fn === "MAX" ? "larger" : "smaller"} of ${a.map(f).join(" and ")}`;
    case "BLANKVALUE": case "NULLVALUE": return `${f(a[0])} (or ${f(a[1])} when blank)`;
    case "CASE": return `the result of a CASE on ${f(a[0])}`;
    default: {
      const text = `${node.fn}(${a.map(f).join(", ")})`;
      return negate ? `not ${text}` : text;
    }
  }
}

/**
 * @param {string} text  the formula
 * @param {{fieldLabels?: Object<string,string>}} [opts]  lower-case API name -> label
 * @returns {string} what the formula checks, or "" when it can't be read
 */
export function explainFormula(text, opts = {}) {
  const labels = Object.fromEntries(Object.entries(opts.fieldLabels || {}).map(([k, v]) => [k.toLowerCase(), v]));
  try {
    return render(parseFormula(text), labels);
  } catch (e) {
    return "";
  }
}

/**
 * @param {{name:string, active:boolean, formula?:string, errorMessage?:string, errorDisplayField?:string}} rule
 * @param {{fieldLabels?: Object<string,string>, objectLabel?: string}} [opts]
 * @returns {{when:string, message:string, shownAt:string, sentence:string, readable:boolean}}
 */
export function explainValidationRule(rule, opts = {}) {
  const labels = Object.fromEntries(Object.entries(opts.fieldLabels || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const when = rule.formula ? explainFormula(rule.formula, { fieldLabels: labels }) : "";
  const shownAt = rule.errorDisplayField ? labels[rule.errorDisplayField.toLowerCase()] || humanizeName(rule.errorDisplayField) : "";
  const record = opts.objectLabel ? `${/^[aeiou]/i.test(opts.objectLabel) ? "an" : "a"} ${opts.objectLabel}` : "the record";
  let sentence;
  if (when) sentence = `Stops saving ${record} when ${when}.`;
  else if (rule.formula) sentence = `Stops saving ${record} when its formula is true (it couldn't be put into words: see the formula).`;
  else sentence = `Stops saving ${record} when its formula is true (the formula wasn't read).`;
  return {
    when,
    message: rule.errorMessage || "",
    shownAt: shownAt || "the top of the page",
    sentence,
    readable: !!when,
  };
}
