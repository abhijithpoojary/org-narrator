/**
 * orgGuide.mjs
 * The org guide: every automation in the org, connected into business processes, written for an
 * admin who is new to the org. Rule-based; nothing is guessed beyond what the automation says.
 *
 *   buildOrgGuide({ automations, objectLabels, generatedAt, notes }) -> guide
 *   guideToMarkdown(guide), guideToHtml(guide)  (the HTML opens in Word)
 *
 * An automation (built by the caller from the other engine modules) looks like:
 *   { id, kind, kindLabel, name, label, object, objectLabel,
 *     start: { type: 'save', object, events: ['create'|'update'|'delete'], stage }   // stage = save order
 *          | { type: 'approval', object } | { type: 'schedule', text } | { type: 'event', object }
 *          | { type: 'called' } | { type: 'screen' },
 *     when, entry, purpose, points: [text], steps: [{depth, text}],
 *     links: { creates, updates, deletes, subflows, apex, jobs, events, emails, callouts, submitsForApproval },
 *     active, managed, notes: [text] }
 *
 * How automations connect (edges), from links:
 *   creates/updates/deletes X  -> the processes that run when X is created/changed/deleted
 *   subflows / apex / jobs     -> the flow, invocable class or background job with that name
 *   events (__e)               -> what runs when that event is published
 *   submitsForApproval         -> the object's approval processes
 *
 * Processes:
 *   - "When a Case is created", "… is changed", "… is deleted" (merged into "created or changed" when
 *     the same automations run for both), members in Salesforce's order of execution;
 *   - "When an Opportunity is submitted for approval: <name>";
 *   - "On a schedule: <name>"; "When a <event> event is published".
 *   Flows and classes that only run when something else starts them are "building blocks"; screen
 *   flows are "screens people use". Chains ("Case created -> Task created") come from following edges.
 */
import { humanizeName } from "./summary.mjs";

const STAGES = [
  { stage: 1, title: "Before it's saved: before-save flows" },
  { stage: 2, title: "Before it's saved: Apex triggers" },
  { stage: 3, title: "Checks that can stop the save: validation rules" },
  { stage: 4, title: "After it's saved: Apex triggers" },
  { stage: 5, title: "After it's saved: workflow rules" },
  { stage: 6, title: "After it's saved: flows" },
];
const EVENT_WORDS = { create: "created", update: "changed", delete: "deleted" };
const article = (w) => (/^[aeiou]/i.test(w || "") ? "an" : "a");
const lc = (s) => String(s || "").toLowerCase();
const uniq = (a) => [...new Set(a)];
const list = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const slug = (s) => lc(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function buildOrgGuide(input = {}) {
  const automations = (input.automations || []).filter(Boolean);
  const labelsByObject = Object.fromEntries(Object.entries(input.objectLabels || {}).map(([k, v]) => [lc(k), v]));
  const objLabel = (api) => labelsByObject[lc(api)] || humanizeName(api || "") || "record";

  // ---------- processes ----------

  const processes = new Map(); // id -> process
  const addProcess = (id, props) => {
    if (!processes.has(id)) processes.set(id, { id, anchor: `p-${slug(id)}`, members: [], next: [], from: [], ...props });
    return processes.get(id);
  };

  // save processes, per object and event
  const saveMembers = new Map(); // "object|event" -> automations
  for (const a of automations) {
    if (!a.start || a.start.type !== "save") continue;
    for (const ev of a.start.events || []) {
      const k = `${lc(a.start.object)}|${ev}`;
      if (!saveMembers.has(k)) saveMembers.set(k, []);
      saveMembers.get(k).push(a);
    }
  }
  const saveProcessOf = new Map(); // "object|event" -> process id
  const objects = uniq([...saveMembers.keys()].map((k) => k.split("|")[0]));
  for (const o of objects) {
    const members = (ev) => saveMembers.get(`${o}|${ev}`) || [];
    const sameIds = (x, y) => x.length === y.length && x.every((m) => y.includes(m));
    const sample = (members("create")[0] || members("update")[0] || members("delete")[0]);
    const apiName = sample.start.object;
    const label = sample.objectLabel || objLabel(apiName);
    const groups = [];
    if (members("create").length && sameIds(members("create"), members("update"))) groups.push({ events: ["create", "update"], words: "created or changed" });
    else {
      if (members("create").length) groups.push({ events: ["create"], words: "created" });
      if (members("update").length) groups.push({ events: ["update"], words: "changed" });
    }
    if (members("delete").length) groups.push({ events: ["delete"], words: "deleted" });
    for (const g of groups) {
      const id = `save:${o}:${g.events.join("+")}`;
      const p = addProcess(id, { kind: "save", object: apiName, objectLabel: label, title: `When ${article(label)} ${label} is ${g.words}` });
      p.members = members(g.events[0]);
      g.events.forEach((ev) => saveProcessOf.set(`${o}|${ev}`, id));
    }
  }

  // approvals, schedules, events; building blocks and screens
  const blockOf = new Map(); // lower-case flow or class name -> automation (called flows, jobs, invocables)
  const eventProcessOf = new Map();
  const buildingBlocks = [];
  const screens = [];
  const processOfAutomation = new Map();
  for (const a of automations) {
    const s = a.start || {};
    if (s.type === "save") continue;
    if (s.type === "approval") {
      const label = a.objectLabel || objLabel(s.object);
      const p = addProcess(`approval:${lc(a.name)}`, { kind: "approval", object: s.object, objectLabel: label, title: `When ${article(label)} ${label} is submitted for approval: ${a.label || a.name}` });
      p.members.push(a);
      processOfAutomation.set(a.id, p.id);
    } else if (s.type === "schedule") {
      const p = addProcess(`schedule:${lc(a.name)}`, { kind: "schedule", title: `On a schedule: ${a.label || a.name}` });
      p.members.push(a);
      processOfAutomation.set(a.id, p.id);
      blockOf.set(lc(a.name), a);
    } else if (s.type === "event") {
      const label = a.objectLabel || objLabel(s.object);
      const id = `event:${lc(s.object)}`;
      const p = addProcess(id, { kind: "event", object: s.object, objectLabel: label, title: `When ${article(label)} ${label} event is published` });
      p.members.push(a);
      eventProcessOf.set(lc(s.object), id);
      processOfAutomation.set(a.id, id);
    } else if (s.type === "screen") {
      screens.push(a);
      blockOf.set(lc(a.name), a);
    } else {
      buildingBlocks.push(a);
      blockOf.set(lc(a.name), a);
    }
  }
  for (const p of processes.values()) for (const m of p.members) if (!processOfAutomation.has(m.id)) processOfAutomation.set(m.id, p.id);

  // ---------- edges ----------

  const approvalsByObject = new Map();
  for (const p of processes.values()) if (p.kind === "approval") {
    const k = lc(p.object);
    if (!approvalsByObject.has(k)) approvalsByObject.set(k, []);
    approvalsByObject.get(k).push(p.id);
  }
  const edges = []; // { from: automation, toProcess?, toBlock?, text }
  for (const a of automations) {
    if (a.active === false) continue;
    const l = a.links || {};
    const own = a.start && a.start.type === "save" ? lc(a.start.object) : null;
    const toSave = (objects, ev, verb) => {
      const seenObjects = new Set();
      for (const name of objects || []) {
        const o = lc(name);
        if (seenObjects.has(o) || (ev === "update" && o === own)) continue; // its own record: not a new process
        seenObjects.add(o);
        const pid = saveProcessOf.get(`${o}|${ev}`);
        if (pid) edges.push({ from: a, toProcess: pid, text: `${verb} ${processes.get(pid).objectLabel || objLabel(name)} records` });
      }
    };
    toSave(l.creates, "create", "creates");
    toSave(l.updates, "update", "updates");
    toSave(l.deletes, "delete", "deletes");
    for (const f of l.subflows || []) {
      const b = blockOf.get(lc(f));
      edges.push(b ? { from: a, toBlock: b, text: `runs the flow ${b.label || b.name}` } : { from: a, text: `runs the flow ${humanizeName(f)} (not found or not active)` });
    }
    for (const c of uniq([...(l.apex || []), ...(l.jobs || [])])) {
      const b = blockOf.get(lc(c));
      if (b) edges.push({ from: a, toBlock: b, text: `${b.kindLabel === "Background job" || b.start.type === "schedule" ? "starts the background job" : "runs"} ${b.label || b.name}` });
    }
    for (const e of l.events || []) {
      const pid = eventProcessOf.get(lc(e));
      if (pid) edges.push({ from: a, toProcess: pid, text: `publishes ${objLabel(e)} events` });
    }
    if (l.submitsForApproval && a.object) {
      // approvals on the automation's own object
      for (const pid of approvalsByObject.get(lc(a.object)) || []) edges.push({ from: a, toProcess: pid, text: `submits the ${objLabel(a.object)} for approval` });
    }
  }
  // blocks run inside whatever starts them: their own links count for their callers
  const blockEdges = (b, seen = new Set()) => {
    if (seen.has(b.id)) return [];
    seen.add(b.id);
    return edges.filter((e) => e.from === b).flatMap((e) => (e.toBlock ? [e, ...blockEdges(e.toBlock, seen)] : [e]));
  };

  // process-level links
  for (const p of processes.values()) {
    const seen = new Set();
    for (const m of p.members) {
      for (const e of edges.filter((x) => x.from === m).flatMap((x) => (x.toBlock ? [x, ...blockEdges(x.toBlock)] : [x]))) {
        const target = e.toProcess || (e.toBlock && processOfAutomation.get(e.toBlock.id)) || null;
        if (target === p.id) continue;
        const key = `${m.id}|${e.text}|${target}`;
        if (seen.has(key)) continue;
        seen.add(key);
        p.next.push({ by: m.label || m.name, text: e.text, processId: target, block: e.toBlock ? e.toBlock.id : null });
        if (target && processes.has(target)) processes.get(target).from.push({ processId: p.id, by: m.label || m.name, text: e.text });
      }
    }
  }

  // ---------- chains ----------

  const chainSet = new Map();
  const walk = (pid, path) => {
    const p = processes.get(pid);
    const nexts = uniq(p.next.map((n) => n.processId).filter((t) => t && !path.includes(t)));
    if (!nexts.length || path.length >= 6) {
      if (path.length > 1) chainSet.set(path.join(">"), path);
      return;
    }
    nexts.forEach((t) => walk(t, [...path, t]));
  };
  for (const p of processes.values()) if (!p.from.length) walk(p.id, [p.id]);
  // keep the longest chains that aren't part of a longer one
  const all = [...chainSet.values()].sort((x, y) => y.length - x.length);
  const chains = [];
  for (const c of all) {
    const k = c.join(">");
    if (chains.some((d) => d.join(">").includes(k))) continue;
    chains.push(c);
    if (chains.length === 20) break;
  }

  // ---------- order and text ----------

  const reach = (pid, seen = new Set()) => {
    if (seen.has(pid)) return 0;
    seen.add(pid);
    const p = processes.get(pid);
    return uniq(p.next.map((n) => n.processId).filter(Boolean)).reduce((n, t) => n + 1 + reach(t, seen), 0);
  };
  const ordered = [...processes.values()].sort((x, y) =>
    reach(y.id) - reach(x.id) || y.members.length - x.members.length || x.title.localeCompare(y.title));

  const item = (a) => ({
    id: a.id,
    anchor: `a-${slug(a.id)}`,
    name: a.name,
    label: a.label || a.name,
    kindLabel: a.kindLabel,
    when: a.when || "",
    entry: a.entry || "",
    purpose: a.purpose || "",
    points: a.points || [],
    steps: a.steps || [],
    notes: a.notes || [],
    inactive: a.active === false,
    managed: !!a.managed,
    // for the business guide (businessGuide.mjs)
    kind: a.kind,
    object: a.object || null,
    stage: a.start && a.start.stage,
    facts: a.facts || [],        // [{kind, text}]: write, create, update, delete, email, block, callout, async, …
    example: a.example || null,  // {scenario, steps[]} from buildStory
    message: a.message || "",    // validation rule error message
  });

  const out = ordered.map((p) => {
    const active = p.members.filter((m) => m.active !== false);
    let stages;
    if (p.kind === "save") {
      stages = STAGES.map((s) => ({ title: s.title, items: p.members.filter((m) => m.start.stage === s.stage).map(item) })).filter((s) => s.items.length);
    } else {
      stages = [{ title: "What runs", items: p.members.map(item) }];
    }
    const effects = uniq(active.map((m) => m.purpose).filter(Boolean));
    const nextProcesses = uniq(p.next.map((n) => n.processId).filter(Boolean));
    const summaryParts = [`${active.length} active automation${active.length === 1 ? "" : "s"}`];
    if (p.members.length > active.length) summaryParts.push(`${p.members.length - active.length} switched off`);
    if (nextProcesses.length) summaryParts.push(`starts ${nextProcesses.length} other process${nextProcesses.length === 1 ? "" : "es"}`);
    if (p.from.length) summaryParts.push(`started by ${uniq(p.from.map((f) => f.processId)).length} other process${uniq(p.from.map((f) => f.processId)).length === 1 ? "" : "es"}`);
    const fieldUpdateNote = p.kind === "save" && p.members.some((m) => m.start.stage === 5 && m.active !== false && (m.links && m.links.ownFieldUpdates))
      ? "A workflow field update saves the record again, so its before and after update triggers run once more." : "";
    return {
      id: p.id,
      anchor: p.anchor,
      kind: p.kind,
      title: p.title,
      object: p.object || null,
      objectLabel: p.objectLabel || null,
      summary: `${summaryParts.join(", ")}.`,
      highlights: effects.slice(0, 6),
      stages,
      note: fieldUpdateNote,
      next: p.next.map((n) => {
        if (n.processId) return { ...n, title: processes.get(n.processId).title, anchor: processes.get(n.processId).anchor };
        const b = n.block ? automations.find((x) => x.id === n.block) : null;
        return { ...n, title: b ? `Building block: ${b.label || b.name}` : null, anchor: b ? `a-${slug(b.id)}` : null };
      }),
      from: uniq(p.from.map((f) => `${f.processId}|${f.by}|${f.text}`)).map((k) => {
        const [pid, by, text] = k.split("|");
        return { processId: pid, title: processes.get(pid).title, anchor: processes.get(pid).anchor, by, text };
      }),
    };
  });

  const titleOf = (pid) => processes.get(pid).title.replace(/^When /, "").replace(/^On a schedule: /, "Schedule: ");
  const chainOut = chains.map((c) => ({
    steps: c.map((pid) => ({ processId: pid, anchor: processes.get(pid).anchor, title: processes.get(pid).title })),
    text: c.map(titleOf).join(" → "),
  }));

  // ---------- overview ----------

  const counts = {};
  for (const a of automations) counts[a.kindLabel] = (counts[a.kindLabel] || 0) + 1;
  const perObject = new Map(); // object label -> automation ids that run when its records are saved
  for (const p of processes.values()) if (p.kind === "save") {
    if (!perObject.has(p.objectLabel)) perObject.set(p.objectLabel, new Set());
    p.members.forEach((m) => perObject.get(p.objectLabel).add(m.id));
  }
  const busiest = [...perObject.entries()].sort((x, y) => y[1].size - x[1].size || x[0].localeCompare(y[0])).slice(0, 5)
    .map(([label, ids]) => `${label} (${ids.size})`);
  const overview = [];
  overview.push(`This guide describes ${automations.length} automation${automations.length === 1 ? "" : "s"}, grouped into ${processes.size} business process${processes.size === 1 ? "" : "es"}: what happens, in order, when people work with records.`);
  if (busiest.length) overview.push(`The busiest objects are ${list(uniq(busiest))}.`);
  if (chainOut.length) overview.push(`${chainOut.length} chain${chainOut.length === 1 ? "" : "s"} connect processes: one automation creates or changes records that start another process.`);
  if (buildingBlocks.length) overview.push(`${buildingBlocks.length === 1 ? "1 flow or class runs" : `${buildingBlocks.length} flows and classes run`} only when something else starts them; see “Building blocks”.`);

  return {
    title: "How this org works",
    generatedAt: input.generatedAt || new Date().toISOString(),
    overview,
    counts: Object.entries(counts).sort((x, y) => y[1] - x[1]).map(([label, n]) => ({ label, n })),
    chains: chainOut,
    processes: out,
    buildingBlocks: buildingBlocks.map((b) => ({
      ...item(b),
      usedBy: uniq(edges.filter((e) => e.toBlock === b).map((e) => e.from.label || e.from.name)),
    })),
    screens: screens.map(item),
    notes: input.notes || [],
  };
}

// ---------- links from an Apex trace ----------

/**
 * What a traced trigger or job starts, from its facts (traceTrigger's `facts`).
 * insert -> creates, update -> updates, upsert -> both, delete -> deletes; insert of an __e -> events;
 * System.enqueueJob / Database.executeBatch(new X(...)) -> jobs ["X"].
 */
export function linksFromFacts(facts = []) {
  const links = { creates: [], updates: [], deletes: [], subflows: [], apex: [], jobs: [], events: [], emails: 0, callouts: 0, submitsForApproval: false };
  for (const f of facts) {
    if (f.type === "dml" && f.object) {
      const op = lc(f.op);
      if (op === "insert" || op === "upsert") (/__e$/i.test(f.object) ? links.events : links.creates).push(f.object);
      if (op === "update" || op === "upsert") links.updates.push(f.object);
      if (op === "delete") links.deletes.push(f.object);
    } else if (f.type === "async") {
      const m = String(f.target || "").match(/new\s+([A-Za-z_]\w*)/);
      if (m) links.jobs.push(m[1]);
    } else if (f.type === "email") {
      links.emails++;
    } else if (f.type === "callout") {
      links.callouts++;
    }
  }
  for (const k of ["creates", "updates", "deletes", "jobs", "events"]) links[k] = uniq(links[k]);
  return links;
}

/**
 * A stand-in trigger that runs a job class, so traceTrigger can follow it like a trigger:
 * Queueable/Schedulable execute(), Batch start/execute/finish.
 */
export function jobEntryTrigger(className) {
  const n = String(className).replace(/[^\w]/g, "");
  return {
    name: n,
    events: ["after insert"],
    body: `trigger OrgNarratorJobEntry on Org_Narrator_Job_Entry__c (after insert) {\n  ${n} job = new ${n}();\n  job.start(null);\n  job.execute(null);\n  job.execute(null, null);\n  job.finish(null);\n}`,
  };
}

// ---------- Markdown ----------

export function guideToMarkdown(g) {
  const out = [];
  const md = (s) => String(s || "").replace(/\r?\n/g, " ");
  const itemLines = (it, indent = "") => {
    out.push(`${indent}- **${md(it.label)}** (${it.kindLabel}${it.inactive ? ", switched off" : ""}${it.managed ? ", from a package" : ""})${it.purpose ? `: ${md(it.purpose)}` : ""}`);
    if (it.entry) out.push(`${indent}  - ${md(it.entry)}`);
    for (const p of it.points) out.push(`${indent}  - ${md(p)}`);
    for (const n of it.notes) out.push(`${indent}  - ${md(n)}`);
  };
  out.push(`# ${g.title}`, "", `_Generated by Org Narrator on ${g.generatedAt.slice(0, 10)}. Rule-based: it describes what the automation says, not what people intended._`, "");
  out.push("## Overview", "");
  g.overview.forEach((l) => out.push(l, ""));
  if (g.counts.length) {
    out.push("| Automation | Count |", "| --- | --- |");
    g.counts.forEach((c) => out.push(`| ${c.label} | ${c.n} |`));
    out.push("");
  }
  if (g.chains.length) {
    out.push("## How processes connect", "");
    g.chains.forEach((c) => out.push(`- ${c.steps.map((s) => `[${md(s.title.replace(/^When /, ""))}](#${s.anchor})`).join(" → ")}`));
    out.push("");
  }
  out.push("## Business processes", "");
  for (const p of g.processes) {
    out.push(`<a id="${p.anchor}"></a>`, `### ${p.title}`, "", `_${p.summary}_`, "");
    if (p.from.length) {
      out.push("**Started by:**");
      p.from.forEach((f) => out.push(`- [${md(f.title)}](#${f.anchor}): ${md(f.by)} ${md(f.text)}`));
      out.push("");
    }
    for (const s of p.stages) {
      out.push(`**${s.title}**`, "");
      s.items.forEach((it) => itemLines(it));
      out.push("");
    }
    if (p.note) out.push(`> ${p.note}`, "");
    if (p.next.length) {
      out.push("**What it starts next:**");
      p.next.forEach((n) => out.push(`- ${md(n.by)} ${md(n.text)}${n.anchor ? `: see [${md(n.title)}](#${n.anchor})` : ""}`));
      out.push("");
    }
  }
  if (g.buildingBlocks.length) {
    out.push("## Building blocks", "", "Flows and Apex that run only when something else starts them.", "");
    g.buildingBlocks.forEach((b) => {
      out.push(`<a id="${b.anchor}"></a>`);
      itemLines(b);
      out.push(`  - ${b.usedBy.length ? `Started by ${md(list(b.usedBy))}.` : "Nothing in this guide starts it: a button, a page, code or an integration may."}`);
    });
    out.push("");
  }
  if (g.screens.length) {
    out.push("## Screens people use", "");
    g.screens.forEach((s) => itemLines(s));
    out.push("");
  }
  if (g.notes.length) {
    out.push("## What this guide could not read", "");
    g.notes.forEach((n) => out.push(`- ${md(n)}`));
    out.push("");
  }
  return out.join("\n");
}

// ---------- HTML (opens in Word) ----------

const esc = (s) => String(s === null || s === undefined ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function guideToHtml(g) {
  const h = [];
  const itemHtml = (it) => {
    h.push(`<li><b>${esc(it.label)}</b> <span class="k">(${esc(it.kindLabel)}${it.inactive ? ", switched off" : ""}${it.managed ? ", from a package" : ""})</span>${it.purpose ? `: ${esc(it.purpose)}` : ""}`);
    const sub = [it.entry, ...it.points, ...it.notes].filter(Boolean);
    if (sub.length) h.push(`<ul>${sub.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`);
    h.push("</li>");
  };
  h.push(`<html><head><meta charset="utf-8"><title>${esc(g.title)}</title><style>
body{font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#1f2937}
h1{font-size:22pt;color:#312e81}h2{font-size:16pt;color:#3730a3;border-bottom:1px solid #c7d2fe;padding-bottom:2pt;margin-top:18pt}
h3{font-size:13pt;color:#1e3a8a;margin-top:14pt}.k{color:#6b7280}.meta{color:#6b7280;font-style:italic}
.stage{font-weight:bold;color:#374151;margin:8pt 0 2pt}.note{border-left:3pt solid #f59e0b;padding-left:6pt;color:#92400e}
table{border-collapse:collapse}td,th{border:1px solid #d1d5db;padding:3pt 8pt;text-align:left}
</style></head><body>`);
  h.push(`<h1>${esc(g.title)}</h1><p class="meta">Generated by Org Narrator on ${esc(g.generatedAt.slice(0, 10))}. Rule-based: it describes what the automation says, not what people intended.</p>`);
  h.push("<h2>Overview</h2>");
  g.overview.forEach((l) => h.push(`<p>${esc(l)}</p>`));
  if (g.counts.length) h.push(`<table><tr><th>Automation</th><th>Count</th></tr>${g.counts.map((c) => `<tr><td>${esc(c.label)}</td><td>${c.n}</td></tr>`).join("")}</table>`);
  if (g.chains.length) {
    h.push("<h2>How processes connect</h2><ul>");
    g.chains.forEach((c) => h.push(`<li>${c.steps.map((s) => `<a href="#${s.anchor}">${esc(s.title.replace(/^When /, ""))}</a>`).join(" → ")}</li>`));
    h.push("</ul>");
  }
  h.push("<h2>Business processes</h2>");
  for (const p of g.processes) {
    h.push(`<h3><a name="${p.anchor}" id="${p.anchor}"></a>${esc(p.title)}</h3><p class="meta">${esc(p.summary)}</p>`);
    if (p.from.length) h.push(`<p><b>Started by:</b></p><ul>${p.from.map((f) => `<li><a href="#${f.anchor}">${esc(f.title)}</a>: ${esc(f.by)} ${esc(f.text)}</li>`).join("")}</ul>`);
    for (const s of p.stages) {
      h.push(`<p class="stage">${esc(s.title)}</p><ul>`);
      s.items.forEach(itemHtml);
      h.push("</ul>");
    }
    if (p.note) h.push(`<p class="note">${esc(p.note)}</p>`);
    if (p.next.length) h.push(`<p><b>What it starts next:</b></p><ul>${p.next.map((n) => `<li>${esc(n.by)} ${esc(n.text)}${n.anchor ? `: see <a href="#${n.anchor}">${esc(n.title)}</a>` : ""}</li>`).join("")}</ul>`);
  }
  if (g.buildingBlocks.length) {
    h.push("<h2>Building blocks</h2><p>Flows and Apex that run only when something else starts them.</p><ul>");
    g.buildingBlocks.forEach((b) => {
      h.push(`<a name="${b.anchor}" id="${b.anchor}"></a>`);
      itemHtml(b);
      h.push(`<p class="meta">${esc(b.usedBy.length ? `Started by ${list(b.usedBy)}.` : "Nothing in this guide starts it: a button, a page, code or an integration may.")}</p>`);
    });
    h.push("</ul>");
  }
  if (g.screens.length) {
    h.push("<h2>Screens people use</h2><ul>");
    g.screens.forEach(itemHtml);
    h.push("</ul>");
  }
  if (g.notes.length) h.push(`<h2>What this guide could not read</h2><ul>${g.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`);
  h.push("</body></html>");
  return h.join("\n");
}
