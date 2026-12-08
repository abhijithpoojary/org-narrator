/**
 * businessGuide.mjs
 * The business guide: what the org does for its users, in business language. It is written from
 * the org guide (orgGuide.mjs): every process becomes a user journey ("Creating a Case"), grouped
 * into business areas (Sales, Service, …). No API names or automation types in the main text.
 *
 *   buildBusinessGuide(orgGuide, { areaOverrides, objectLabels }) -> businessGuide
 *   businessToMarkdown(businessGuide), businessToHtml(businessGuide)
 *
 * Each journey says what the user does, what Salesforce does for them (in save order), a worked
 * example when the code allows one, what can stop them, who is told or gets a follow-up, approvals,
 * connected systems, and which journeys it leads to. Rule-based; Einstein can polish it later
 * (the LWC sends only this text, never code).
 */
import { humanizeName } from "./summary.mjs";

/** Standard objects -> business area (custom objects follow the area they're most connected to). */
const AREAS = {
  Sales: ["Opportunity", "OpportunityLineItem", "OpportunityContactRole", "OpportunitySplit", "Quote", "QuoteLineItem", "ForecastingItem"],
  Customers: ["Account", "Contact", "AccountContactRelation", "Individual", "ContactPointEmail", "ContactPointPhone", "ContactPointAddress", "ContactRequest", "Person"],
  Marketing: ["Lead", "Campaign", "CampaignMember"],
  Service: ["Case", "CaseComment", "Entitlement", "ServiceContract", "WorkOrder", "WorkOrderLineItem", "ServiceAppointment", "LiveChatTranscript", "MessagingSession", "Incident", "Problem"],
  "Orders and products": ["Order", "OrderItem", "Product2", "Pricebook2", "PricebookEntry", "Contract", "Asset", "Invoice", "InvoiceLine"],
  "Activities and files": ["Task", "Event", "EmailMessage", "ContentDocument", "ContentVersion", "Note", "Attachment", "FeedItem", "FeedComment"],
  "People and access": ["User", "Group", "PermissionSetAssignment", "UserRole"],
};
const AREA_ORDER = ["Sales", "Customers", "Marketing", "Service", "Orders and products", "Activities and files", "People and access"];
const AREA_OF = new Map(Object.entries(AREAS).flatMap(([area, objs]) => objs.map((o) => [o.toLowerCase(), area])));
const SETTINGS_AREA = "Settings admins change";
const EVENTS_AREA = "Integrations and events";
const BACKGROUND_AREA = "Background work";

const lc = (s) => String(s || "").toLowerCase();
const uniq = (a) => [...new Set(a.filter(Boolean))];
const article = (w) => (/^[aeiou]/i.test(w || "") ? "an" : "a");
const upperFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const lowerFirst = (s) => (s && !/^[A-Z]{2}/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const noDot = (s) => String(s || "").trim().replace(/\.$/, "");
const slug = (s) => lc(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** The first “quoted” part of a sentence: a task subject or an email name. */
const quoted = (s) => { const m = String(s || "").match(/“([^”]+)”/); return m ? m[1] : ""; };
const plural = (label) => (/[^aeiou]y$/i.test(label) ? `${label.slice(0, -1)}ies` : /(s|x|ch|sh)$/i.test(label) ? `${label}es` : `${label}s`);

/** "Before a Case is saved, it sets Priority …" -> "sets Priority …" */
function action(purpose) {
  const p = noDot(purpose);
  const m = p.match(/^(?:before|after|when|on its schedule|in the background|as people go through its screens)\b[^,]*,\s*it\s+(.*)$/i);
  return m ? m[1] : null;
}

/** "Only when Status is “Escalated”." -> "when Status is “Escalated”" */
const condition = (entry) => noDot(entry).replace(/^only when\s+/i, "when ").replace(/\s*\(and only when the record has just been changed to meet this\)/i, " (just changed to meet this)");

/**
 * The business area of an object: overrides, standard objects, then custom objects by their links.
 * Custom objects linked to nothing share an area with others whose label starts with the same
 * word ("Application", "Application Log", "Parent Application"? no: "Application …" only), named
 * with Salesforce's plural label when there is one.
 */
function areaFinder(guide, overrides, plurals = {}) {
  const pluralOf = (label) => plurals[lc(label)] || plural(label);
  const firstWord = (label) => String(label || "").split(/\s+/)[0];
  const firstWordCount = new Map();
  for (const label of uniq(guide.processes.filter((p) => /__c$/i.test(p.object || "")).map((p) => p.objectLabel))) {
    firstWordCount.set(lc(firstWord(label)), (firstWordCount.get(lc(firstWord(label))) || 0) + 1);
  }
  const neighbours = new Map(); // object -> Map(object -> count)
  const add = (a, b) => {
    if (!a || !b || lc(a) === lc(b)) return;
    if (!neighbours.has(lc(a))) neighbours.set(lc(a), new Map());
    const m = neighbours.get(lc(a));
    m.set(lc(b), (m.get(lc(b)) || 0) + 1);
  };
  const byId = new Map(guide.processes.map((p) => [p.id, p]));
  for (const p of guide.processes) {
    for (const n of p.next) {
      const t = n.processId && byId.get(n.processId);
      if (t) { add(p.object, t.object); add(t.object, p.object); }
    }
  }
  const over = Object.fromEntries(Object.entries(overrides || {}).filter(([, v]) => v).map(([k, v]) => [lc(k), v]));
  const cache = new Map();
  return function areaOf(object, label) {
    const k = lc(object);
    if (over[k]) return over[k];
    if (cache.has(k)) return cache.get(k);
    let area = AREA_OF.get(k);
    if (!area && /__mdt$/.test(k)) area = SETTINGS_AREA;
    if (!area && /__e$/.test(k)) area = EVENTS_AREA;
    if (!area) {
      const best = [...(neighbours.get(k) || new Map()).entries()]
        .map(([o, n]) => [over[o] || AREA_OF.get(o), n]).filter(([a]) => a)
        .sort((x, y) => y[1] - x[1])[0];
      const name = label || humanizeName(object || "Other");
      const word = firstWord(name);
      area = best ? best[0] : (firstWordCount.get(lc(word)) || 0) > 1 ? pluralOf(word) : pluralOf(name);
    }
    cache.set(k, area);
    return area;
  };
}

/** Journey title from the process. */
function journeyTitle(p) {
  const label = p.objectLabel || humanizeName(p.object || "");
  if (p.kind === "save") {
    if (/is created or changed$/.test(p.title)) return `Creating or changing ${article(label)} ${label}`;
    if (/is created$/.test(p.title)) return `Creating ${article(label)} ${label}`;
    if (/is changed$/.test(p.title)) return `Changing ${article(label)} ${label}`;
    if (/is deleted$/.test(p.title)) return `Deleting ${article(label)} ${label}`;
  }
  if (p.kind === "approval") return p.title.replace(/^When (an?) (.+) is submitted for approval: (.+)$/, "Getting approval: $3");
  if (p.kind === "schedule") return p.title.replace(/^On a schedule: /, "Scheduled: ");
  if (p.kind === "event") return `When ${article(label)} ${label} message arrives`;
  return p.title;
}

function youDo(p) {
  const label = p.objectLabel || humanizeName(p.object || "");
  const how = "on its page, through a list or an import, or through an integration";
  if (p.kind === "save") {
    if (/created or changed$/.test(p.title)) return `You create ${article(label)} ${label} or change one (${how}).`;
    if (/created$/.test(p.title)) return `You create ${article(label)} ${label} (${how}).`;
    if (/changed$/.test(p.title)) return `You change ${article(label)} ${label} (${how}).`;
    if (/deleted$/.test(p.title)) return `You delete ${article(label)} ${label}.`;
  }
  if (p.kind === "approval") return `Someone submits ${article(label)} ${label} for approval.`;
  if (p.kind === "schedule") return "Nobody: Salesforce runs this on a schedule.";
  if (p.kind === "event") return `Another system or process sends ${article(label)} ${label} message (a platform event).`;
  return "";
}

export function buildBusinessGuide(guide, opts = {}) {
  // objectPlurals: label -> plural label (from describe), e.g. "Rollup Child" -> "Rollup Children"
  const plurals = Object.fromEntries(Object.entries(opts.objectPlurals || {}).map(([k, v]) => [lc(k), v]));
  const areaOf = areaFinder(guide, opts.areaOverrides, plurals);
  const journeyAnchor = (pid) => `j-${slug(pid)}`;
  const byId = new Map(guide.processes.map((p) => [p.id, p]));
  const approvalsByObject = new Map();
  for (const p of guide.processes) if (p.kind === "approval") {
    if (!approvalsByObject.has(lc(p.object))) approvalsByObject.set(lc(p.object), []);
    approvalsByObject.get(lc(p.object)).push(p);
  }
  const titleOf = (pid) => journeyTitle(byId.get(pid));

  const areas = new Map();
  const areaFor = (name) => {
    if (!areas.has(name)) areas.set(name, { id: `area-${slug(name)}`, name, objects: new Map(), journeys: [] });
    return areas.get(name);
  };

  for (const p of guide.processes) {
    const items = p.stages.flatMap((s) => s.items).filter((it) => !it.inactive);
    if (!items.length) continue;
    const areaName = p.kind === "schedule" ? BACKGROUND_AREA : areaOf(p.object, p.objectLabel);
    const area = areaFor(areaName);
    if (p.object) area.objects.set(lc(p.object), { apiName: p.object, label: p.objectLabel || humanizeName(p.object) });

    const does = [];
    const stops = [];
    const notifies = [];
    const connects = [];
    const later = [];
    let example = null;
    let packaged = false;
    for (const it of items) {
      if (it.managed) { packaged = true; continue; }
      if (it.kind === "validation") {
        const m = noDot(it.purpose).match(/^Stops saving (?:an? )?(.+?) when (.+)$/i);
        stops.push({ text: m ? `You can't save the ${m[1]} when ${m[2]}.` : it.purpose, message: it.message || "" });
        continue;
      }
      if (it.kind === "approval") continue;
      // "…and stops the save when the data isn't right": the checks are listed under "What can stop you"
      const act = (action(it.purpose) || "")
        .replace(/(?:,\s*|\s+and\s+)?stops the save when the data isn't right/i, "")
        .replace(/^(?:and\s+)/i, "").trim() || null;
      if (act && !/doesn't change anything|does nothing that can be read/.test(act)) {
        const when = it.entry ? ` (${condition(it.entry)})` : "";
        const timing = it.stage === 1 || it.stage === 2 ? "before" : it.stage ? "after" : "";
        does.push({ text: `Salesforce ${act}${when}.`, timing });
      } else if (it.kind === "approval" || (!act && it.purpose && it.kind !== "trigger")) {
        does.push({ text: upperFirst(noDot(it.purpose)) + ".", timing: "" });
      }
      for (const f of it.facts || []) {
        const t = noDot(f.text);
        if (f.kind === "block") stops.push({ text: `Salesforce may stop the save: ${lowerFirst(t.replace(/^(can )?stops? the save with /i, "")).replace(/^the message /i, "")}.`, message: "" });
        else if (f.kind === "email") notifies.push(quoted(t) ? `An email is sent: “${quoted(t)}”.` : "Emails are sent.");
        else if (f.kind === "create" && /\btasks?\b/i.test(t)) notifies.push(quoted(t) ? `A follow-up task is created: “${quoted(t)}”.` : "A follow-up task is created.");
        else if (f.kind === "callout") connects.push("It talks to an outside system over the internet, so that system must be reachable.");
        else if (f.kind === "async") later.push("Part of the work finishes a little later, in the background.");
      }
      if (!example && it.example && it.example.steps && it.example.steps.length) example = it.example;
    }
    const approvals = p.kind === "save" && !/deleted$/.test(p.title)
      ? (approvalsByObject.get(lc(p.object)) || []).map((a) => ({ text: noDot(a.stages[0].items[0].purpose) + ".", title: journeyTitle(a), anchor: journeyAnchor(a.id) }))
      : [];
    const next = uniq(p.next.map((n) => `${n.processId || n.title || ""}|${n.text}`)).map((k) => {
      const n = p.next.find((x) => `${x.processId || x.title || ""}|${x.text}` === k);
      const target = n.processId && byId.get(n.processId);
      return {
        text: upperFirst(`${n.text}.`).replace(/^Runs the flow /, "It runs the step ").replace(/^Starts the background job /, "It starts background work: "),
        title: target ? journeyTitle(target) : "",
        anchor: target ? journeyAnchor(target.id) : "",
      };
    });
    const from = uniq(p.from.map((f) => f.processId)).map((pid) => ({ title: titleOf(pid), anchor: journeyAnchor(pid) }));
    const counts = [does.length && `${does.length} automatic step${does.length === 1 ? "" : "s"}`, stops.length && `${stops.length} check${stops.length === 1 ? "" : "s"}`].filter(Boolean);
    area.journeys.push({
      id: p.id,
      anchor: journeyAnchor(p.id),
      title: journeyTitle(p),
      kind: p.kind,
      youDo: youDo(p),
      summary: counts.length ? `${upperFirst(counts.join(" and "))}.` : "",
      does: does.map((d) => d.text),
      example,
      stops,
      notifies: uniq(notifies),
      approvals,
      connects: uniq([...connects, ...later]),
      packaged,
      next,
      from,
      weight: does.length + stops.length + next.length,
    });
  }

  // Screens people use
  const screens = guide.screens.filter((s) => !s.inactive).map((s) => ({ name: s.label, text: (action(s.purpose) ? `It ${action(s.purpose)}.` : s.purpose) }));

  // Order areas: known order, then by size; journeys: create, change, delete, approval, event, schedule
  const rank = { create: 0, "create+update": 0, update: 1, delete: 2 };
  const journeyRank = (j) => (j.kind === "save" ? rank[j.id.split(":").pop()] ?? 3 : { approval: 4, event: 5, schedule: 6 }[j.kind] ?? 7);
  const list = [...areas.values()].map((a) => ({
    ...a,
    objects: [...a.objects.values()].sort((x, y) => x.label.localeCompare(y.label)),
    journeys: a.journeys.sort((x, y) => journeyRank(x) - journeyRank(y) || x.title.localeCompare(y.title)),
  }));
  const areaRank = (a) => {
    const i = AREA_ORDER.indexOf(a.name);
    if (i >= 0) return i;
    if (a.name === SETTINGS_AREA) return 200;
    if (a.name === EVENTS_AREA) return 201;
    if (a.name === BACKGROUND_AREA) return 202;
    return 100;
  };
  list.sort((x, y) => areaRank(x) - areaRank(y) || y.journeys.length - x.journeys.length || x.name.localeCompare(y.name));
  list.forEach((a) => {
    a.summary = `${a.journeys.length} journey${a.journeys.length === 1 ? "" : "s"}${a.objects.length ? `, around ${a.objects.map((o) => o.label).join(", ")}` : ""}.`;
  });

  const busiest = list.flatMap((a) => a.journeys.map((j) => ({ ...j, area: a.name }))).sort((x, y) => y.weight - x.weight).slice(0, 5);
  const intro = [
    `This guide explains what Salesforce does for people in this org: ${list.length} business area${list.length === 1 ? "" : "s"} (${list.map((a) => a.name).join(", ")}) with ${list.reduce((n, a) => n + a.journeys.length, 0)} everyday journeys.`,
    "Each journey says what you do, what Salesforce then does for you automatically, what can stop you, who is told, and what it leads to.",
  ];
  if (busiest.length) intro.push(`The journeys with the most going on are ${busiest.map((j) => `“${j.title}” (${j.area})`).join(", ")}.`);

  const objectAreas = list.flatMap((a) => a.objects.map((o) => ({ apiName: o.apiName, label: o.label, area: a.name })))
    .sort((x, y) => x.label.localeCompare(y.label));

  return {
    title: "What this org does",
    generatedAt: guide.generatedAt,
    intro,
    areas: list,
    screens,
    objectAreas,
    areaNames: uniq([...AREA_ORDER, SETTINGS_AREA, EVENTS_AREA, ...list.map((a) => a.name)]),
    notes: guide.notes || [],
  };
}

// ---------- Markdown ----------

export function businessToMarkdown(b, opts = {}) {
  const out = [];
  const md = (s) => String(s || "").replace(/\r?\n/g, " ");
  out.push(`# ${b.title}`, "", `_Written by Org Narrator on ${String(b.generatedAt).slice(0, 10)} from the org's automation. It describes what the system does, not company policy._`, "");
  b.intro.forEach((l) => out.push(md(l), ""));
  out.push("## Contents", "");
  b.areas.forEach((a, i) => {
    out.push(`${i + 1}. [${a.name}](#${a.id})`);
    a.journeys.forEach((j, k) => out.push(`   ${i + 1}.${k + 1}. [${md(j.title)}](#${j.anchor})`));
  });
  out.push("");
  b.areas.forEach((a, i) => {
    out.push(`<a id="${a.id}"></a>`, `## ${i + 1}. ${a.name}`, "", `_${md(a.summary)}_`, "");
    a.journeys.forEach((j, k) => {
      out.push(`<a id="${j.anchor}"></a>`, `### ${i + 1}.${k + 1}. ${md(j.title)}`, "");
      if (j.polished) out.push(md(j.polished), "", "_Written with Einstein from the facts below; check it before you share it._", "");
      if (j.youDo) out.push(`**What you do:** ${md(j.youDo)}`, "");
      if (j.does.length) { out.push("**What Salesforce does for you:**"); j.does.forEach((d) => out.push(`- ${md(d)}`)); out.push(""); }
      if (j.packaged) out.push("_An installed package also runs its own steps here._", "");
      if (j.example) {
        out.push(`**For example:** ${md(j.example.scenario)}`);
        j.example.steps.forEach((s) => out.push(`- ${md(s)}`));
        out.push("");
      }
      if (j.stops.length) { out.push("**What can stop you:**"); j.stops.forEach((s) => out.push(`- ${md(s.text)}${s.message ? ` You'll see: “${md(s.message)}”` : ""}`)); out.push(""); }
      if (j.notifies.length) { out.push("**Who is told, and follow-ups:**"); j.notifies.forEach((n) => out.push(`- ${md(n)}`)); out.push(""); }
      if (j.approvals.length) { out.push("**Approvals:**"); j.approvals.forEach((ap) => out.push(`- ${md(ap.text)} See [${md(ap.title)}](#${ap.anchor}).`)); out.push(""); }
      if (j.connects.length) { out.push("**Good to know:**"); j.connects.forEach((c) => out.push(`- ${md(c)}`)); out.push(""); }
      if (j.next.length) { out.push("**What it leads to:**"); j.next.forEach((n) => out.push(`- ${md(n.text)}${n.anchor ? ` See [${md(n.title)}](#${n.anchor}).` : ""}`)); out.push(""); }
      if (j.from.length) out.push(`**Also happens after:** ${j.from.map((f) => `[${md(f.title)}](#${f.anchor})`).join(", ")}`, "");
    });
  });
  if (b.screens.length) {
    out.push("## Guided screens", "", "Step-by-step screens people can run from buttons, pages or apps.", "");
    b.screens.forEach((s) => out.push(`- **${md(s.name)}**: ${md(s.text)}`));
    out.push("");
  }
  if (b.notes.length) {
    out.push("## What this guide could not read", "");
    b.notes.forEach((n) => out.push(`- ${md(n)}`));
    out.push("");
  }
  if (opts.appendix) out.push("---", "", "# Technical appendix", "", opts.appendix.replace(/^# .*\n/, ""));
  return out.join("\n");
}

// ---------- HTML (opens in Word) ----------

const esc = (s) => String(s === null || s === undefined ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function businessToHtml(b, opts = {}) {
  const h = [];
  const ul = (items) => `<ul>${items.map((x) => `<li>${x}</li>`).join("")}</ul>`;
  h.push(`<html><head><meta charset="utf-8"><title>${esc(b.title)}</title><style>
body{font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#1f2937;line-height:1.4}
h1{font-size:24pt;color:#312e81}h2{font-size:17pt;color:#3730a3;border-bottom:1px solid #c7d2fe;padding-bottom:2pt;margin-top:22pt}
h3{font-size:13pt;color:#1e3a8a;margin-top:14pt}.meta{color:#6b7280;font-style:italic}.lbl{font-weight:bold;color:#374151;margin:8pt 0 2pt}
.ex{background:#f1f5f9;border-left:3pt solid #6366f1;padding:4pt 8pt}.ai{background:#eef2ff;padding:6pt 8pt}
</style></head><body>`);
  h.push(`<h1>${esc(b.title)}</h1><p class="meta">Written by Org Narrator on ${esc(String(b.generatedAt).slice(0, 10))} from the org's automation. It describes what the system does, not company policy.</p>`);
  b.intro.forEach((l) => h.push(`<p>${esc(l)}</p>`));
  h.push("<h2>Contents</h2><ol>");
  b.areas.forEach((a) => h.push(`<li><a href="#${a.id}">${esc(a.name)}</a><ol>${a.journeys.map((j) => `<li><a href="#${j.anchor}">${esc(j.title)}</a></li>`).join("")}</ol></li>`));
  h.push("</ol>");
  b.areas.forEach((a, i) => {
    h.push(`<h2><a name="${a.id}" id="${a.id}"></a>${i + 1}. ${esc(a.name)}</h2><p class="meta">${esc(a.summary)}</p>`);
    a.journeys.forEach((j, k) => {
      h.push(`<h3><a name="${j.anchor}" id="${j.anchor}"></a>${i + 1}.${k + 1}. ${esc(j.title)}</h3>`);
      if (j.polished) h.push(`<p class="ai">${esc(j.polished)}</p><p class="meta">Written with Einstein from the facts below; check it before you share it.</p>`);
      if (j.youDo) h.push(`<p><b>What you do:</b> ${esc(j.youDo)}</p>`);
      if (j.does.length) h.push(`<p class="lbl">What Salesforce does for you</p>${ul(j.does.map(esc))}`);
      if (j.packaged) h.push("<p class=\"meta\">An installed package also runs its own steps here.</p>");
      if (j.example) h.push(`<div class="ex"><p><b>For example:</b> ${esc(j.example.scenario)}</p>${ul(j.example.steps.map(esc))}</div>`);
      if (j.stops.length) h.push(`<p class="lbl">What can stop you</p>${ul(j.stops.map((s) => `${esc(s.text)}${s.message ? ` You'll see: “${esc(s.message)}”` : ""}`))}`);
      if (j.notifies.length) h.push(`<p class="lbl">Who is told, and follow-ups</p>${ul(j.notifies.map(esc))}`);
      if (j.approvals.length) h.push(`<p class="lbl">Approvals</p>${ul(j.approvals.map((ap) => `${esc(ap.text)} See <a href="#${ap.anchor}">${esc(ap.title)}</a>.`))}`);
      if (j.connects.length) h.push(`<p class="lbl">Good to know</p>${ul(j.connects.map(esc))}`);
      if (j.next.length) h.push(`<p class="lbl">What it leads to</p>${ul(j.next.map((n) => `${esc(n.text)}${n.anchor ? ` See <a href="#${n.anchor}">${esc(n.title)}</a>.` : ""}`))}`);
      if (j.from.length) h.push(`<p><b>Also happens after:</b> ${j.from.map((f) => `<a href="#${f.anchor}">${esc(f.title)}</a>`).join(", ")}</p>`);
    });
  });
  if (b.screens.length) h.push(`<h2>Guided screens</h2><p>Step-by-step screens people can run from buttons, pages or apps.</p>${ul(b.screens.map((s) => `<b>${esc(s.name)}</b>: ${esc(s.text)}`))}`);
  if (b.notes.length) h.push(`<h2>What this guide could not read</h2>${ul(b.notes.map(esc))}`);
  if (opts.appendixHtml) {
    const body = String(opts.appendixHtml).replace(/^[\s\S]*?<body>/, "").replace(/<\/body>[\s\S]*$/, "").replace(/<h1>[\s\S]*?<\/h1>/, "");
    h.push(`<br style="page-break-before:always"><h1>Technical appendix</h1>${body}`);
  }
  h.push("</body></html>");
  return h.join("\n");
}

/** The facts of one journey as plain text, for Einstein (no code, no API names beyond labels). */
export function journeyFacts(j, areaName) {
  const lines = [`Business area: ${areaName}`, `Journey: ${j.title}`];
  if (j.youDo) lines.push(`What the user does: ${j.youDo}`);
  j.does.forEach((d) => lines.push(`Automatic: ${d}`));
  if (j.example) lines.push(`Example: ${j.example.scenario} ${j.example.steps.join(" ")}`);
  j.stops.forEach((s) => lines.push(`Check: ${s.text}${s.message ? ` Message: ${s.message}` : ""}`));
  j.notifies.forEach((n) => lines.push(`Notification: ${n}`));
  j.approvals.forEach((a) => lines.push(`Approval: ${a.text}`));
  j.connects.forEach((c) => lines.push(`Note: ${c}`));
  j.next.forEach((n) => lines.push(`Leads to: ${n.text}${n.title ? ` (${n.title})` : ""}`));
  return lines.join("\n");
}
