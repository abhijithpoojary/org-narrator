/**
 * trace.mjs
 * Follows a trigger's logic, for one phase (before or after save), into the classes it calls:
 *   - static calls          NwAccountService.applyDefaults(Trigger.new)
 *   - instance calls        new AccountTriggerHandler().run()   /   handler.run()
 *   - own-class calls       this.beforeInsert()   /   doWork(records)
 *   - inherited methods     run() declared in the base class TriggerHandler
 *   - overrides             this.beforeInsert() inside TriggerHandler lands in AccountTriggerHandler
 * Code is fetched through a callback, so this works in the LWC (Apex call), the Chrome extension
 * (REST call) and Node tests (fixtures). Nothing here talks to a server by itself.
 */
import { extractFacts } from "./apexFacts.mjs";
import { explainFact, humanize, inContext } from "./explain.mjs";

const HIDDEN = "(hidden)";
const DYNAMIC_WARNING = "Contains dynamic code, so some objects or fields can't be determined statically.";
const PHASE_ATOM = /^!?\s*\(?\s*(?:Trigger\.)?is(Before|After)\s*\)?$/;
// Framework phase methods: handleBeforeInsert, onAfterUpdate, beforeDelete, ...
const PHASE_METHOD = /^(?:handle|on)?(before|after)(insert|update|delete|undelete)$/i;

/** Removes plain Trigger.isBefore / isAfter parts: in a phase view they are already implied. */
function withoutPhase(conditions) {
  const out = [];
  for (const c of conditions || []) {
    if (/\|\|/.test(c)) { out.push(c); continue; }
    const negated = c.startsWith("NOT (") && c.endsWith(")");
    if (negated) {
      if (!PHASE_ATOM.test(c.slice(5, -1).trim())) out.push(c);
      continue;
    }
    const atoms = c.split("&&").map((a) => a.trim()).filter((a) => !PHASE_ATOM.test(a));
    if (atoms.length) out.push(atoms.join(" && "));
  }
  return out;
}

/**
 * @param {{name:string, body:string, events:string[]}} trigger
 * @param {'before'|'after'} phase
 * @param {object} opts
 * @param {(names:string[]) => Promise<Object<string,string>>} opts.fetchBodies
 *        Returns class name -> Apex body. Missing names = not in the org; "(hidden)" = managed package.
 * @param {Map} [opts.cache]   Reused between calls: lower-case class name -> parsed class (or null)
 * @param {number} [opts.maxDepth=5]  How many call levels to follow (fflib: trigger, dispatcher, handle*, on*, helper, service)
 * @param {Set<string>} [opts.sobjectNames]
 * @param {(className:string) => (void|Promise<void>)} [opts.onClass]
 *        Called (and awaited) before each class is parsed, e.g. to show progress and let the browser repaint.
 * @param {(body:string, opts:{sobjectNames?:Set<string>}) => Promise<object>} [opts.parse]
 *        Parses one class instead of extractFacts on this thread, e.g. in a Web Worker. Must return what extractFacts returns.
 * @returns {Promise<{lines:{depth:number,text:string,style:string,line?:number,type?:string}[],
 *                    writes:{field:string,source:string}[], warnings:string[],
 *                    facts:object[], triggerObject:string, stats:{methods:number, classes:number}}>}
 *          `facts` are the facts that run in this phase (for summarizeTrace); `stats` counts the
 *          methods and classes with something to say.
 */
export async function traceTrigger(trigger, phase, opts) {
  const { fetchBodies, maxDepth = 5, sobjectNames, onClass, parse } = opts;
  const cache = opts.cache || new Map();
  const events = (trigger.events || []).filter((e) => e.toLowerCase().startsWith(phase));
  const writes = [];
  const warnings = [];
  const reached = [];                 // facts that run in this phase, for the plain-English summary
  const notes = [];                   // the developer's /** doc comments */ on methods that ran
  const methodsUsed = new Set();
  const classesUsed = new Set();
  const warn = (text) => { if (!warnings.includes(text)) warnings.push(text); };

  async function loadClasses(names) {
    const wanted = [...new Set(names.filter(Boolean))].filter((n) => !cache.has(n.toLowerCase()));
    if (!wanted.length) return;
    const bodies = (await fetchBodies(wanted)) || {};
    const byLower = new Map(Object.entries(bodies).map(([k, v]) => [k.toLowerCase(), { name: k, body: v }]));
    for (const n of wanted) {
      const hit = byLower.get(n.toLowerCase());
      if (!hit || hit.body == null) { cache.set(n.toLowerCase(), null); continue; }
      if (hit.body === HIDDEN) { cache.set(n.toLowerCase(), { name: hit.name, hidden: true }); continue; }
      // Parsing is synchronous and can take a second on big classes: let the caller repaint first
      if (onClass) await onClass(hit.name);
      const result = parse ? await parse(hit.body, { sobjectNames }) : extractFacts(hit.body, { sobjectNames });
      cache.set(n.toLowerCase(), { name: result.name || hit.name, hidden: false, result });
      if (result.errors.length) warn(`${hit.name}: Parser could not read part of this code (${result.errors[0]}).`);
    }
  }

  async function getClass(name) {
    if (!name) return null;
    await loadClasses([name]);
    return cache.get(name.toLowerCase()) || null;
  }

  /** Finds where a method is declared, starting at a class and walking up "extends". */
  async function resolveMethod(className, methodName) {
    const m = methodName.toLowerCase();
    let cls = await getClass(className);
    if (!cls) return { missing: true };
    for (let hops = 0; cls && hops < 10; hops++) {
      if (cls.hidden) return { cls, hidden: true };
      if (cls.result.methods.includes(m)) return { cls };
      if (!cls.result.superClass) return null;
      cls = await getClass(cls.result.superClass);
    }
    return null;
  }

  /** Constants of a loaded class and its loaded parents: lower-case name -> literal. */
  function constantsOf(className) {
    const out = {};
    let cls = className ? cache.get(className.toLowerCase()) : null;
    for (let hops = 0; cls && !cls.hidden && hops < 10; hops++) {
      for (const [k, v] of Object.entries(cls.result.constants || {})) if (!(k in out)) out[k] = v;
      cls = cls.result.superClass ? cache.get(cls.result.superClass.toLowerCase()) : null;
    }
    return out;
  }

  /** "x >= HOT_REVENUE" -> "x >= 10000000", "y == Limits_X.MAX" -> literal, when the constant is known. */
  function resolveConstants(cond, frame) {
    const own = constantsOf(frame.current);
    return cond.replace(/(?<![\w.'])([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?(?![\w(])/g, (whole, a, b) => {
      if (b) {
        const lit = constantsOf(a)[b.toLowerCase()];
        return lit !== undefined ? lit : whole;
      }
      const lit = own[a.toLowerCase()];
      return lit !== undefined ? lit : whole;
    });
  }

  /** Facts at one level: sentences at `depth`, followed calls nested one level deeper. */
  async function walk(facts, depth, frame, seen) {
    await loadClasses(facts.filter((f) => f.type === "calls" && f.className !== "this").map((f) => f.className));
    const lines = [];
    const followedHere = new Set();   // overloads (onValidate() and onValidate(map)) share one story
    for (let f of facts) {
      if (!inContext(f.conditions, phase, events)) continue;
      if (f.type === "calls") {
        // handleBeforeInsert / onAfterUpdate / beforeDelete: the name says which phase and event it is for
        const pm = f.methodName.match(PHASE_METHOD);
        if (pm) {
          const p = pm[1].toLowerCase();
          if (p !== phase) continue;
          if (events.length && !events.some((e) => e.toLowerCase() === `${p} ${pm[2].toLowerCase()}`)) continue;
        }
        const key = `${f.className}.${f.methodName}`.toLowerCase();
        f = pm ? { ...f, event: pm[2].toLowerCase() } : f;
        if (followedHere.has(key)) continue;
        followedHere.add(key);
        lines.push(...(await follow(f, depth + 1, frame, seen)));
        continue;
      }
      lines.push({ depth, text: explainFact(f), style: "", line: f.line, type: f.type });
      reached.push({
        ...f,
        depth,
        className: frame.current || trigger.name,
        // every condition on the way here: the calls that led to this method, then the fact's own
        path: (frame.path || []).map((c) => resolveConstants(c, frame)),
        resolved: (f.conditions || []).map((c) => resolveConstants(c, frame)),
        changes: frame.changes || [],
        ...(frame.event ? { event: frame.event } : {}),
      });
      // writes to custom metadata are in-memory copies of settings, not saved fields: no clash warnings
      if (f.type === "fieldWrite" && f.object !== "(unknown)" && !/__mdt$/i.test(f.object || "")) writes.push({ field: `${f.object}.${f.field}`, source: frame.source });
      if (f.type === "dynamicSoql" || f.type === "dynamicField" || f.type === "dynamicDispatch") warn(`${frame.label}: ${DYNAMIC_WARNING}`);
    }
    return lines;
  }

  /** Is `name` a field or property declared in this class or one of its parents? */
  async function isFieldOnChain(className, name) {
    if (!className || !name) return false;
    let cls = await getClass(className);
    for (let hops = 0; cls && !cls.hidden && hops < 10; hops++) {
      if ((cls.result.fields || []).includes(name.toLowerCase())) return true;
      if (!cls.result.superClass) return false;
      cls = await getClass(cls.result.superClass);
    }
    return false;
  }

  /** Is `base` the class itself or one of its ancestors (walking "extends")? */
  async function inheritsFrom(className, base) {
    let cls = await getClass(className);
    for (let hops = 0; cls && !cls.hidden && hops < 10; hops++) {
      if (cls.name.toLowerCase() === base.toLowerCase()) return true;
      if (!cls.result.superClass) return false;
      cls = await getClass(cls.result.superClass);
    }
    return false;
  }

  async function follow(call, depth, frame, seen) {
    const sentence = { depth: depth - 1, text: explainFact(call), style: "", line: call.line, type: "calls" };
    const isThis = call.className === "this";
    let self = isThis ? frame.self : call.className;
    // Class-literal dispatch (fflib: triggerHandler(OpportunitiesTriggerHandler.class)): inside the
    // dispatcher, an object typed as the framework base class is really the dispatch class at runtime.
    if (!isThis && call.via === "instance" && frame.dispatch && await inheritsFrom(frame.dispatch, call.className)) {
      self = frame.dispatch;
    }
    if (!self) return [];                       // a bare call at trigger level: nothing to follow
    if (depth > maxDepth) return [sentence];

    let res = await resolveMethod(self, call.methodName);
    // Not on the object's own class chain: maybe a helper in the class we are reading right now.
    if ((!res || res.missing) && isThis && frame.current && frame.current !== self) {
      res = await resolveMethod(frame.current, call.methodName);
    }
    if (!res || res.missing) {
      // "SObjectDescribe.isCreateable()" may be a field or property inherited from a parent class.
      if (await isFieldOnChain(frame.current, call.className)) return [];
      // Only static calls are surely user classes; instance/this calls to unknown types are often system types.
      return call.via === "static"
        ? [{ ...sentence, text: `${sentence.text.replace(/\.$/, "")} (code not found in this org).`, style: "is-muted" }]
        : [];
    }

    const owner = res.cls.name;
    const id = `${owner}.${call.methodName}`;
    if (seen.has(id)) return [];                 // recursion guard
    const selfName = ((await getClass(self)) || {}).name || self;   // real casing from the org
    const label = owner.toLowerCase() === selfName.toLowerCase() ? `${id}()` : `${id}() (inherited by ${selfName})`;
    const conds = withoutPhase(call.conditions);
    const head = {
      depth,
      text: conds.length ? `When ${conds.map(humanize).join(" and ")}: inside ${label}` : `Inside ${label}`,
      style: "is-call",
      line: call.line,
    };
    if (res.hidden) {
      return [head, { depth, text: "Managed code: you don't have access to read this code, so its logic can't be explained.", style: "is-locked" }];
    }

    // Only the class's own method, not a same-named method of a class nested inside it.
    const lowerMethod = call.methodName.toLowerCase();
    const methodFacts = res.cls.result.facts.filter((x) => !x.inner && (x.method || "").toLowerCase() === lowerMethod);
    const children = await walk(methodFacts, depth, {
      self,
      current: owner,
      dispatch: call.dispatchClass || frame.dispatch,
      source: `${trigger.name} (via ${id})`,
      label: id,
      path: [...(frame.path || []), ...call.conditions.map((c) => resolveConstants(c, frame))],
      event: call.event || frame.event,
      changes: (res.cls.result.changeChecks || []).filter((c) => c.method === lowerMethod).map((c) => c.field),
    }, new Set([...seen, id]));
    // Framework plumbing with nothing to say (empty virtual methods, loop counters) is left out.
    if (!children.length) return [];
    methodsUsed.add(id.toLowerCase());
    classesUsed.add(owner.toLowerCase());
    const doc = (res.cls.result.docs || {})[lowerMethod];
    if (doc && !notes.some((n) => n.text === doc)) notes.push({ method: id, text: doc, ...(call.event || frame.event ? { event: call.event || frame.event } : {}) });
    return [head, ...children];
  }

  const root = extractFacts(trigger.body || "", { sobjectNames });
  if (root.errors.length) warn(`${trigger.name}: Parser could not read part of this code (${root.errors[0]}).`);
  const lines = await walk(root.facts, 0, {
    self: null, current: null, source: trigger.name, label: trigger.name, path: [],
    changes: root.changeChecks.map((c) => c.field),
  }, new Set());
  return {
    lines,
    writes,
    warnings,
    notes,
    events,
    facts: reached,
    triggerObject: root.triggerObject || null,
    stats: { methods: methodsUsed.size, classes: classesUsed.size },
  };
}
