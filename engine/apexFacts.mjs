/**
 * apexFacts.mjs
 * Extracts admin-relevant "facts" from Apex source (classes and triggers):
 *   - SOQL queries (object, fields, filter)
 *   - DML (insert/update/upsert/delete/undelete/merge + Database.* calls)
 *   - Field writes (record.Field__c = value)
 *   - Dynamic code, callouts, emails, async jobs, calls to other classes
 * Every fact carries: method, line, and the if-conditions guarding it.
 *
 * Runs in Node or the browser (Chrome extension / LWC static resource).
 * Parser: @apexdevtools/apex-parser (BSD-3-Clause).
 */
import {
  ApexParserFactory,
  ApexParserBaseListener,
  ApexParseTreeWalker,
} from "@apexdevtools/apex-parser";

// A literal a constant can hold: number, 'string' or Boolean
const LITERAL = /^(?:-?\d+(?:\.\d+)?[lLdD]?|'(?:[^'\\]|\\.)*'|true|false)$/i;
// a.Field != b.Field (one side is the old record): a "did this field change?" check
const CHANGE_CHECK = /([\w.]+(?:\([^)]*\))?)\.(\w+)\s*!=\s*([\w.]+(?:\([^)]*\))?)\.(\w+)/g;
const DML_OPS = new Set(["insert", "update", "upsert", "delete", "undelete", "merge"]);
const PRIMITIVES = new Set([
  "string", "integer", "long", "decimal", "double", "boolean", "date", "datetime",
  "time", "id", "blob", "object", "void", "sobject", "list", "set", "map",
]);
// Classes that are never user code: calls on variables of these types are not followed.
const SYSTEM_TYPES = new Set([
  "system", "database", "string", "math", "json", "jsongenerator", "jsonparser", "schema", "test",
  "limits", "userinfo", "date", "datetime", "time", "trigger", "http", "httprequest", "httpresponse",
  "messaging", "encodingutil", "crypto", "url", "blob", "pattern", "matcher", "type", "exception",
  "pagereference", "apexpages", "queueablecontext", "schedulablecontext", "assert", "featuremanagement",
  "triggeroperation", "eventbus", "auth", "approval", "cache", "search", "site", "label",
  "integer", "long", "decimal", "double", "boolean", "id", "object", "sobject", "list", "set", "map",
  "security", "request", "logginglevel", "uuid", "formula", "dataweave", "connectapi", "flow", "process",
  "invocable", "comparator", "stubprovider", "httpcalloutmock", "quiddity", "organization",
]);
const STANDARD_SOBJECTS = new Set([
  "account", "contact", "lead", "opportunity", "case", "task", "event", "user",
  "campaign", "contract", "order", "product2", "pricebook2", "pricebookentry",
  "opportunitylineitem", "asset", "quote", "attachment", "contentversion",
  "contentdocumentlink", "emailmessage", "note", "group", "groupmember",
]);

/**
 * @param {string} source  Apex class or trigger source
 * @param {object} [opts]
 * @param {Set<string>} [opts.sobjectNames]  lower-cased SObject API names from
 *        Schema describe, so custom objects without __c heuristics resolve too
 * @returns {{kind:string, name:string, triggerObject?:string, triggerEvents?:string[], facts:object[], errors:string[]}}
 */
export function extractFacts(source, opts = {}) {
  const known = opts.sobjectNames || new Set();
  const isSObject = (t) => {
    if (!t) return false;
    const l = t.toLowerCase();
    if (PRIMITIVES.has(l)) return false;
    return known.has(l) || STANDARD_SOBJECTS.has(l) || /__(c|mdt|e|x|b)$/i.test(t);
  };

  const isTrigger = /^\s*(\/\/.*\n|\/\*[\s\S]*?\*\/|\s)*trigger\s/i.test(source);
  const parser = ApexParserFactory.createParser(source);
  const errors = [];
  parser.removeErrorListeners();
  parser.addErrorListener({
    syntaxError: (_r, _s, line, col, msg) => errors.push(`line ${line}:${col} ${msg}`),
    reportAmbiguity() {}, reportAttemptingFullContext() {}, reportContextSensitivity() {},
  });
  const tree = isTrigger ? parser.triggerUnit() : parser.compilationUnit();

  const text = (ctx) => (ctx && ctx.start && ctx.stop)
    ? source.substring(ctx.start.start, ctx.stop.stop + 1).replace(/\s+/g, " ").trim()
    : "";

  // Element type of List<X>, Set<X>, Map<K,X>, X[]  ->  X
  const elementType = (typeText) => {
    let t = typeText.replace(/\s+/g, "");
    const m = t.match(/^(?:list|set)<(.+)>$/i);
    if (m) return elementType(m[1]);
    const mp = t.match(/^map<[^,]+,(.+)>$/i);
    if (mp) return elementType(mp[1]);
    return t.replace(/\[\]$/, "");
  };

  // The /** ... */ comment right before a declaration (annotations may sit between), as plain text.
  const docBefore = (startIndex) => {
    // Search backwards with indexOf: a regex over everything before each method is quadratic on big classes.
    const end = source.lastIndexOf("*/", startIndex);
    if (end < 0) return "";
    if (!/^\s*(?:@\w+(?:\([^)]*\))?\s*)*$/.test(source.slice(end + 2, startIndex))) return "";
    const begin = source.lastIndexOf("/**", end);
    if (begin < 0 || source.lastIndexOf("*/", end - 1) > begin) return "";
    const m = [null, source.slice(begin + 3, end)];
    // Keep the description (plain text, or ApexDoc's @description), drop other @tags and ``` code samples.
    const out = [];
    let inCode = false, tag = null;
    for (const raw of m[1].split(/\r?\n/)) {
      const l = raw.replace(/^\s*\*?\s?/, "").trim();
      if (l.startsWith("```")) { inCode = !inCode; continue; }
      if (inCode) continue;
      const t = l.match(/^@(\w+)\s*(.*)$/);
      if (t) { tag = t[1].toLowerCase(); if (tag === "description" && t[2]) out.push(t[2]); continue; }
      if (l && (tag === null || tag === "description")) out.push(l);
    }
    // "Note: this method has a PMD false positive..." is for developers
    let doc = out.join(" ").replace(/\s+/g, " ").replace(/\s*\bNote:.*$/i, "").trim();
    // Admins need the gist: the first two sentences, at most ~240 characters
    const sentences = doc.match(/[^.!?]+[.!?]+(?=\s|$)/g);
    if (sentences && sentences.length > 2) doc = sentences.slice(0, 2).join("").trim();
    if (doc.length > 240) doc = `${doc.slice(0, 237).replace(/\s+\S*$/, "")}…`;
    return doc;
  };

  const result = {
    kind: isTrigger ? "trigger" : "class",
    name: "",
    superClass: null,   // "extends X" of the top-level class
    methods: [],        // names of methods declared in this class (lower-case)
    constants: {},      // static final literals: lower-case name -> literal text ("10000000", "'Hot'")
    docs: {},           // /** doc comment */ of top-level methods: lower-case method -> plain text
    changeChecks: [],   // "has this field changed?" checks: {method (lower-case), field}
    facts: [],
    errors,
  };
  // A user class we might be able to follow: a simple declared type name (any case: Apex is
  // case-insensitive, e.g. fflib_SObjectDomain), not an SObject or system type.
  const isUserClassType = (t) => !!t && /^[A-Za-z_]\w*$/.test(t) && !isSObject(t) && !SYSTEM_TYPES.has(t.toLowerCase());
  const classVars = new Map();   // field name -> type
  let methodVars = new Map();    // param/local name -> type
  let currentMethod = isTrigger ? "(trigger body)" : "(class body)";
  const conditions = [];         // stack of guarding conditions

  const typeOfVar = (name) => {
    const k = name.toLowerCase();
    return methodVars.get(k) || classVars.get(k) || null;
  };

  // Work out which SObject an expression refers to: a variable, Trigger.new, new X(), or [SELECT ... FROM X]
  const objectOfExpr = (exprText) => {
    const e = exprText.trim();
    let m;
    if ((m = e.match(/^new\s+([\w.]+)\s*\(/i))) return isSObject(m[1]) ? m[1] : null;
    if ((m = e.match(/^new\s+(?:list|set)<\s*([\w.]+)\s*>/i))) return m[1];
    if ((m = e.match(/\bfrom\s+([\w.]+)/i)) && e.startsWith("[")) return m[1];
    if (/^trigger\.(new|old|newmap|oldmap)/i.test(e)) return result.triggerObject || null;
    if ((m = e.match(/^([A-Za-z_]\w*)/))) {
      const t = typeOfVar(m[1]);
      if (t) {
        const el = elementType(t);
        return isSObject(el) ? el : null;
      }
    }
    return null;
  };

  const classStack = [];          // outer class, then inner classes we are inside
  const push = (ctx, fact) => result.facts.push({
    ...fact,
    method: currentMethod,
    // facts inside an inner class (e.g. a test domain class nested in the file) are marked, so a
    // same-named method of the inner class is never mixed into the outer class's method
    ...(classStack.length > 1 ? { inner: classStack.slice(1).join(".") } : {}),
    line: ctx.start.line,
    conditions: [...conditions],
  });

  class Listener extends ApexParserBaseListener {
    // ---- containers ----
    enterTriggerUnit(ctx) {
      const ids = ctx.id_list().map((i) => i.getText());
      result.name = ids[0];
      result.triggerObject = ids[1];
      result.triggerEvents = ctx.triggerCase_list().map((c) => text(c).toLowerCase());
    }
    enterClassDeclaration(ctx) {
      classStack.push(ctx.id().getText());
      if (!result.name) {
        result.name = ctx.id().getText();
        if (ctx.EXTENDS() && ctx.typeRef()) result.superClass = text(ctx.typeRef());
      }
    }
    exitClassDeclaration() {
      classStack.pop();
    }
    // Properties (public Schema.DescribeSObjectResult SObjectDescribe { get; set; }) are variables too
    enterPropertyDeclaration(ctx) {
      if (ctx.id && ctx.id() && ctx.typeRef && ctx.typeRef()) {
        classVars.set(ctx.id().getText().toLowerCase(), text(ctx.typeRef()));
      }
    }
    enterFieldDeclaration(ctx) {
      const t = text(ctx.typeRef());
      const decl = ctx.parentCtx && ctx.parentCtx.parentCtx;     // ClassBodyDeclaration, with modifiers
      const isConstant = classStack.length <= 1 && decl && /\bstatic\b/i.test(text(decl).split("=")[0])
        && /\bfinal\b/i.test(text(decl).split("=")[0]);
      ctx.variableDeclarators().variableDeclarator_list().forEach((v) => {
        classVars.set(v.id().getText().toLowerCase(), t);
        const init = isConstant && v.expression ? text(v.expression()) : "";
        if (LITERAL.test(init)) result.constants[v.id().getText().toLowerCase()] = init;
      });
    }
    enterMethodDeclaration(ctx) {
      currentMethod = ctx.id().getText();
      methodVars = new Map();
      const lower = currentMethod.toLowerCase();
      // only the top-level class's own methods count for "is this method declared here?"
      if (classStack.length <= 1 && !result.methods.includes(lower)) {
        result.methods.push(lower);
        const decl = ctx.parentCtx && ctx.parentCtx.parentCtx;
        const doc = docBefore(decl && decl.start ? decl.start.start : ctx.start.start);
        if (doc && !result.docs[lower]) result.docs[lower] = doc;
      }
    }
    exitMethodDeclaration() {
      currentMethod = isTrigger ? "(trigger body)" : "(class body)";
    }
    enterConstructorDeclaration(ctx) {
      currentMethod = "constructor";
      methodVars = new Map();
    }
    enterFormalParameter(ctx) {
      methodVars.set(ctx.id().getText().toLowerCase(), text(ctx.typeRef()));
    }
    enterLocalVariableDeclaration(ctx) {
      const t = text(ctx.typeRef());
      ctx.variableDeclarators().variableDeclarator_list()
        .forEach((v) => methodVars.set(v.id().getText().toLowerCase(), t));
    }
    enterEnhancedForControl(ctx) {               // for (Account a : accs)
      methodVars.set(ctx.id().getText().toLowerCase(), text(ctx.typeRef()));
    }

    // ---- conditions: track which if/else branch we are in ----
    enterStatement(ctx) {
      const p = ctx.parentCtx;
      if (p && p.constructor.name === "IfStatementContext") {
        const cond = text(p.parExpression().expression());
        const isElse = p.statement(1) === ctx;
        conditions.push(isElse ? `NOT (${cond})` : cond);
        ctx._pushedCond = true;
        // if (acc.BillingCountry != old.BillingCountry): the method reacts to a field changing
        if (!isElse && classStack.length <= 1) {
          for (const m of cond.matchAll(CHANGE_CHECK)) {
            const [, a, f1, b, f2] = m;
            if (f1.toLowerCase() === f2.toLowerCase() && (/old/i.test(a) || /old/i.test(b))) {
              result.changeChecks.push({ method: currentMethod.toLowerCase(), field: f1 });
            }
          }
        }
      }
    }
    exitStatement(ctx) {
      if (ctx._pushedCond) conditions.pop();
    }

    // ---- conditions: switch on X { when A, B { ... } when else { ... } } ----
    enterWhenControl(ctx) {
      const sw = ctx.parentCtx;
      if (!sw || sw.constructor.name !== "SwitchStatementContext") return;
      const subject = text(sw.expression());
      const value = ctx.whenValue();
      if (value.ELSE()) {
        const others = sw.whenControl_list()
          .map((w) => w.whenValue())
          .filter((v) => !v.ELSE() && v.whenLiteral_list().length)
          .map((v) => v.whenLiteral_list().map(text).join(", "));
        conditions.push(others.length ? `NOT (${subject} is ${others.join(", ")})` : `${subject} is anything`);
      } else if (value.whenLiteral_list().length) {
        conditions.push(`${subject} is ${value.whenLiteral_list().map(text).join(", ")}`);
      } else if (value.typeRef()) {                       // when Account acc
        conditions.push(`${subject} is a ${text(value.typeRef())}`);
      } else {
        conditions.push(`${subject} is ${text(value)}`);
      }
      ctx._pushedCond = true;
    }
    exitWhenControl(ctx) {
      if (ctx._pushedCond) conditions.pop();
    }

    // ---- SOQL ----
    enterSoqlLiteral(ctx) {
      const q = ctx.query();
      const object = q.fromNameList().fieldName(0) ? text(q.fromNameList().fieldName(0)) : "?";
      const fields = q.selectList().selectEntry_list()
        .map((s) => (s.subQuery() ? `(subquery)` : text(s)));
      push(ctx, {
        type: "soql",
        object,
        fields,
        where: q.whereClause() ? text(q.whereClause()).replace(/^where\s+/i, "") : null,
      });
    }

    // ---- DML statements ----
    enterInsertStatement(ctx) { this.dml(ctx, "insert", ctx.expression()); }
    enterUpdateStatement(ctx) { this.dml(ctx, "update", ctx.expression()); }
    enterDeleteStatement(ctx) { this.dml(ctx, "delete", ctx.expression()); }
    enterUndeleteStatement(ctx) { this.dml(ctx, "undelete", ctx.expression()); }
    enterUpsertStatement(ctx) { this.dml(ctx, "upsert", ctx.expression()); }
    enterMergeStatement(ctx) { this.dml(ctx, "merge", ctx.expression(0)); }
    dml(ctx, op, expr) {
      const target = text(expr);
      push(ctx, { type: "dml", op, target, object: objectOfExpr(target) });
    }

    // ---- field writes: rec.Field = value ----
    enterAssignExpression(ctx) {
      const lhs = ctx.expression(0);
      // new Project__c(Name = opp.Name): field set inside an SObject constructor
      if (lhs.constructor.name === "PrimaryExpressionContext") {
        let p = ctx.parentCtx;
        while (p && p.constructor.name !== "CreatorContext") p = p.parentCtx;
        const m = p && text(p).match(/^([\w.]+)\s*\(/);
        if (m && isSObject(m[1])) {
          push(ctx, { type: "fieldWrite", object: m[1], field: text(lhs), value: text(ctx.expression(1)), target: "new " + m[1] });
        }
        return;
      }
      if (lhs.constructor.name !== "DotExpressionContext" || !lhs.anyId()) return;
      const field = lhs.anyId().getText();
      const ownerText = text(lhs.expression());
      const object = objectOfExpr(ownerText);
      if (!object && !/__c$/i.test(field)) return;   // not clearly an SObject field
      push(ctx, {
        type: "fieldWrite",
        object: object || "(unknown)",
        field,
        value: text(ctx.expression(1)),
        target: ownerText,
      });
    }

    // ---- method calls: Database.*, callouts, emails, async, other classes ----
    enterDotExpression(ctx) {
      const call = ctx.dotMethodCall();
      if (!call) return;
      const owner = text(ctx.expression());
      const method = call.anyId().getText();
      const args = call.expressionList() ? call.expressionList().expression_list().map(text) : [];
      const o = owner.toLowerCase(), m = method.toLowerCase();

      if (o === "database" && DML_OPS.has(m)) {
        push(ctx, { type: "dml", op: m, target: args[0] || "", object: objectOfExpr(args[0] || "") , via: "Database" });
      } else if (o === "database" && /^(query|querywithbinds|countquery)$/.test(m)) {
        push(ctx, { type: "dynamicSoql", expression: args[0] || "" });
      } else if (o === "messaging" && m === "sendemail") {
        push(ctx, { type: "email" });
      } else if (m === "adderror") {
        // record.addError('...') / record.Field.addError(...): blocks the save with an error
        const quoted = (args[0] || "").match(/'((?:[^'\\]|\\.)*)'/);
        push(ctx, { type: "addError", target: owner, message: quoted ? quoted[1] : args[0] || "" });
      } else if (o === "type" && m === "forname") {
        // Type.forName(...).newInstance(): the class to run is picked at runtime (e.g. from custom metadata)
        push(ctx, { type: "dynamicDispatch", expression: args.join(", ") });
      } else if (o === "system" && m === "enqueuejob") {
        push(ctx, { type: "async", kind: "Queueable", target: args[0] || "" });
      } else if (/__mdt$/i.test(owner) && /^(getall|getinstance)$/.test(m)) {
        // Rule__mdt.getAll() / getInstance('X'): reads custom metadata records admins set up
        push(ctx, { type: "settingsRead", object: owner });
      } else if (o === "database" && m === "executebatch") {
        push(ctx, { type: "async", kind: "Batch", target: args[0] || "" });
      } else if (m === "send" && /http/i.test(typeOfVar(owner) || owner)) {
        push(ctx, { type: "callout" });
      } else if (m === "get" && args.length === 1 && isSObject(typeOfVar(owner) || "")
                 && !/^'/.test(args[0])) {
        push(ctx, { type: "dynamicField", target: owner, field: args[0] });
      } else if (/^[A-Za-z_]\w*$/.test(owner) && o !== "this" && o !== "super" && !typeOfVar(owner)
                 && !SYSTEM_TYPES.has(o) && !isSObject(owner)) {   // MySetting__c.getInstance() is not a class
        // static call: NwAccountService.applyDefaults(...), fflib_SObjectDomain.triggerHandler(...)
        // Apex is case-insensitive, so a lower-case owner can be a class too. Capitalised owners are
        // surely classes ("static"); lower-case ones might be inherited fields ("static-guess").
        // A class literal argument (X.class) says which class the callee will run, e.g. fflib domains.
        const literal = args.map((a) => a.match(/^([A-Za-z_]\w*)\.class$/i)).find(Boolean);
        push(ctx, {
          type: "calls", className: owner, methodName: method,
          via: /^[A-Z]/.test(owner) ? "static" : "static-guess",
          ...(literal ? { dispatchClass: literal[1] } : {}),
        });
      } else if (o === "this") {
        // this.beforeInsert(): resolved later against the running object's class (overrides first)
        push(ctx, { type: "calls", className: "this", methodName: method, via: "this" });
      } else {
        let m;
        // Apex is case-insensitive, so "new logTriggerHandler()" is a class too.
        if ((m = owner.match(/^new\s+([A-Za-z_]\w*)\s*\(/)) && !isSObject(m[1]) && !SYSTEM_TYPES.has(m[1].toLowerCase())) {
          // new AccountTriggerHandler().run()
          push(ctx, { type: "calls", className: m[1], methodName: method, via: "instance" });
        } else if (/^[a-z_]\w*$/i.test(owner) && isUserClassType(typeOfVar(owner))) {
          // AccountTriggerHandler handler = ...; handler.run();
          push(ctx, { type: "calls", className: typeOfVar(owner), methodName: method, via: "instance" });
        }
      }
    }

    // ---- bare calls to a method of the same class: doWork(records) ----
    enterMethodCall(ctx) {
      if (!ctx.id()) return;                       // this(...) / super(...) constructor chaining
      push(ctx, { type: "calls", className: "this", methodName: ctx.id().getText(), via: "this" });
    }
  }

  ApexParseTreeWalker.DEFAULT.walk(new Listener(), tree);
  // Field and property names of the class (lower-case): a subclass calling SObjectDescribe.x()
  // is using an inherited property, not a class called SObjectDescribe.
  result.fields = [...classVars.keys()];
  return result;
}
