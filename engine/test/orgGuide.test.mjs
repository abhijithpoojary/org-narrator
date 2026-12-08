// Org guide: workflow rules, flow kinds and links, connecting automations into business processes.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { explainWorkflowRule } from "../workflow.mjs";
import { explainFlow } from "../flow.mjs";
import { buildOrgGuide, guideToMarkdown, guideToHtml, linksFromFacts, jobEntryTrigger } from "../orgGuide.mjs";
import { traceTrigger } from "../trace.mjs";

// Shapes as the Tooling API returns them (seen in narrator-dev, 2026-12-07)
const CASE_RULE = {
  actions: [
    { name: "Nw_Escalated_Case_Priority_High", type: "FieldUpdate" },
    { name: "Nw_Call_Customer_About_Escalation", type: "Task" },
  ],
  booleanFilter: null,
  criteriaItems: [{ field: "Case.Status", operation: "equals", value: "Escalated", valueField: null }],
  formula: null,
  workflowTimeTriggers: [],
  active: true,
  description: "Northwind demo",
  triggerType: "onCreateOrTriggeringUpdate",
};
const FIELD_UPDATES = {
  "Case.Nw_Escalated_Case_Priority_High": { field: "Priority", literalValue: "High", operation: "Literal", reevaluateOnChange: true, targetObject: null },
};
const TASKS = { "Case.Nw_Call_Customer_About_Escalation": { subject: "Call customer about escalation" } };

describe("workflow rules", () => {
  test("criteria, field update and task in words, with links", () => {
    const r = explainWorkflowRule(CASE_RULE, { objectApiName: "Case", objectLabel: "Case", fieldUpdates: FIELD_UPDATES, tasks: TASKS });
    assert.equal(r.when, "Runs when a Case is created, or changed so that it now meets the rule.");
    assert.equal(r.entry, "Only when Status is “Escalated”.");
    assert.deepEqual(r.steps.map((s) => s.text), [
      "Sets Priority to “High”.",
      "The change can start other workflow rules on this record.",
      "Creates a task “Call customer about escalation”.",
    ]);
    assert.equal(r.purpose, "When a Case is saved and meets the rule, it sets Priority and creates a task.");
    assert.deepEqual(r.links.creates, ["Task"]);
    assert.equal(r.links.ownFieldUpdates, true);
    assert.deepEqual(r.writes, [{ object: "Case", field: "Priority", onRecord: true }]);
  });

  test("boolean filters, formulas and time triggers", () => {
    const r = explainWorkflowRule({
      triggerType: "onCreateOnly",
      criteriaItems: [
        { field: "Opportunity.Amount", operation: "greaterThan", value: "1000" },
        { field: "Opportunity.StageName", operation: "equals", value: "Prospecting" },
        { field: "Opportunity.Type", operation: "equals", value: "" },
      ],
      booleanFilter: "1 AND (2 OR 3)",
      actions: [{ name: "Big_Deal_Alert", type: "Alert" }],
      workflowTimeTriggers: [{ timeLength: "7", workflowTimeTriggerUnit: "Days", offsetFromField: "Opportunity.CloseDate", actions: [{ name: "Nudge", type: "OutboundMessage" }] }],
    }, { objectApiName: "Opportunity", alerts: { "Opportunity.Big_Deal_Alert": { description: "Tell the sales manager" } } });
    assert.equal(r.when, "Runs when an Opportunity is created.");
    assert.equal(r.entry, "Only when Amount is more than “1000” and (Stage Name is “Prospecting” or Type is blank).");
    assert.deepEqual(r.steps.map((s) => s.text), [
      "Sends the email alert “Tell the sales manager”.",
      "7 days after Close Date:",
      "Sends an outbound message “Nudge” to an outside system.",
    ]);
    assert.equal(r.links.emails, 1);
    assert.equal(r.links.callouts, 1);
    const f = explainWorkflowRule({ triggerType: "onAllChanges", formula: "ISPICKVAL(Status, 'Closed')", actions: [] }, { objectApiName: "Case" });
    assert.match(f.entry, /^Only when Status is/);
    assert.equal(f.steps[0].text, "It has no actions.");
  });
});

describe("flow kinds and links", () => {
  test("scheduled, event, screen, autolaunched and Process Builder flows say how they start", () => {
    assert.match(explainFlow({ start: { triggerType: "Scheduled", object: "Account", schedule: { frequency: "Daily", startDate: "2026-01-01", startTime: "06:00:00.000Z" } } }).when,
      /^Runs on a schedule \(daily from 2026-01-01 at 06:00\), once for each Account record/);
    assert.equal(explainFlow({ start: { triggerType: "PlatformEvent", object: "Order_Event__e" } }).when, "Runs when an Order Event event is published.");
    assert.equal(explainFlow({ processType: "Flow", start: {} }).kind, "screen");
    const auto = explainFlow({ processType: "AutoLaunchedFlow", start: {} });
    assert.equal(auto.kind, "autolaunched");
    assert.match(auto.when, /another flow, Apex code/);
    const pb = explainFlow({
      processType: "Workflow",
      processMetadataValues: [{ name: "ObjectType", value: { stringValue: "Case" } }],
      startElementReference: "myRule_1",
      recordCreates: [{ name: "myRule_1", label: "Create task", object: "Task", inputAssignments: [] }],
    });
    assert.equal(pb.kind, "process");
    assert.equal(pb.when, "A Process Builder process: runs when a Case is created or changed.");
    assert.deepEqual(pb.links.creates, ["Task"], "Process Builder starts at startElementReference");
  });

  test("links hold API names of what a flow starts", () => {
    const r = explainFlow({
      start: { triggerType: "RecordAfterSave", recordTriggerType: "Create", object: "Case", connector: { targetReference: "a" } },
      recordCreates: [
        { name: "a", object: "Task", inputAssignments: [], connector: { targetReference: "b" } },
        { name: "b", object: "Order_Event__e", inputAssignments: [], connector: { targetReference: "c" } },
      ],
      recordUpdates: [{ name: "c", object: "Account", inputAssignments: [{ field: "Rating", value: { stringValue: "Hot" } }], connector: { targetReference: "d" } }],
      subflows: [{ name: "d", flowName: "Nw_Notify_Team", connector: { targetReference: "e" } }],
      actionCalls: [
        { name: "e", actionType: "apex", actionName: "NwCreditCheck", connector: { targetReference: "f" } },
        { name: "f", actionType: "submit", actionName: "submit" },
      ],
    });
    assert.deepEqual(r.links.creates, ["Task"]);
    assert.deepEqual(r.links.events, ["Order_Event__e"]);
    assert.deepEqual(r.links.updates, ["Account"]);
    assert.deepEqual(r.links.subflows, ["Nw_Notify_Team"]);
    assert.deepEqual(r.links.apex, ["NwCreditCheck"]);
    assert.equal(r.links.submitsForApproval, true);
  });
});

describe("Apex links", () => {
  test("DML, events and background jobs from trace facts", () => {
    const links = linksFromFacts([
      { type: "dml", op: "insert", object: "Task" },
      { type: "dml", op: "upsert", object: "Contact" },
      { type: "dml", op: "delete", object: "Note" },
      { type: "dml", op: "insert", object: "Order_Event__e" },
      { type: "async", kind: "Queueable", target: "new NwCreditCheckJob(ids)" },
      { type: "email" },
      { type: "callout" },
    ]);
    assert.deepEqual(links.creates, ["Task", "Contact"]);
    assert.deepEqual(links.updates, ["Contact"]);
    assert.deepEqual(links.deletes, ["Note"]);
    assert.deepEqual(links.events, ["Order_Event__e"]);
    assert.deepEqual(links.jobs, ["NwCreditCheckJob"]);
    assert.equal(links.emails, 1);
    assert.equal(links.callouts, 1);
  });

  test("a job class is traced from its execute method", async () => {
    const bodies = {
      nwfollowupjob: `public class NwFollowUpJob implements Queueable {
        public void execute(QueueableContext ctx) {
          insert new Task(Subject = 'Follow up');
        }
      }`,
    };
    const trace = await traceTrigger(jobEntryTrigger("NwFollowUpJob"), "after", {
      fetchBodies: async (names) => Object.fromEntries(names.map((n) => [n, bodies[n.toLowerCase()]]).filter(([, b]) => b)),
    });
    assert.deepEqual(linksFromFacts(trace.facts).creates, ["Task"]);
  });
});

describe("buildOrgGuide", () => {
  const save = (object, events, stage) => ({ type: "save", object, events, stage });
  const automations = [
    { id: "flow:Case_Follow_Up", kind: "flow", kindLabel: "Record-triggered flow", name: "Case_Follow_Up", label: "Case Follow Up", object: "Case", objectLabel: "Case",
      start: save("Case", ["create"], 6), purpose: "After a Case is created, it creates Task records.", links: { creates: ["Task"], subflows: ["Notify_Team"] }, active: true },
    { id: "wf:Escalation", kind: "workflow", kindLabel: "Workflow rule", name: "Escalation", object: "Case", objectLabel: "Case",
      start: save("Case", ["create", "update"], 5), purpose: "Sets Priority.", links: { ownFieldUpdates: true }, active: true },
    { id: "trigger:TaskTrigger:after", kind: "trigger", kindLabel: "Apex trigger", name: "TaskTrigger", object: "Task", objectLabel: "Task",
      start: save("Task", ["create"], 4), purpose: "After a Task is created, it updates Account records.", links: { updates: ["Account"] }, active: true },
    { id: "trigger:AccountTrigger:before", kind: "trigger", kindLabel: "Apex trigger", name: "AccountTrigger", object: "Account", objectLabel: "Account",
      start: save("Account", ["create", "update"], 2), purpose: "Fills in Rating.", links: {}, active: true },
    { id: "flow:Old", kind: "flow", kindLabel: "Record-triggered flow", name: "Old", object: "Account", objectLabel: "Account",
      start: save("Account", ["create", "update"], 6), purpose: "Old rule.", links: { creates: ["Case"] }, active: false },
    { id: "flow:Notify_Team", kind: "flow", kindLabel: "Autolaunched flow", name: "Notify_Team", label: "Notify Team",
      start: { type: "called" }, purpose: "When it is started, it creates Contact records.", links: { creates: ["Contact"] }, active: true },
    { id: "trigger:ContactTrigger:before", kind: "trigger", kindLabel: "Apex trigger", name: "ContactTrigger", object: "Contact", objectLabel: "Contact",
      start: save("Contact", ["create"], 2), purpose: "Fills in Language.", links: {}, active: true },
    { id: "approval:Big_Deal", kind: "approval", kindLabel: "Approval process", name: "Big_Deal", label: "Big Deal Approval", object: "Opportunity", objectLabel: "Opportunity",
      start: { type: "approval", object: "Opportunity" }, purpose: "Deals over 100,000 need approval.", links: {}, active: true },
    { id: "flow:Opp_Submit", kind: "flow", kindLabel: "Record-triggered flow", name: "Opp_Submit", object: "Opportunity", objectLabel: "Opportunity",
      start: save("Opportunity", ["update"], 6), purpose: "Submits big deals.", links: { submitsForApproval: true }, active: true },
    { id: "screen:Intake", kind: "flow", kindLabel: "Screen flow", name: "Intake", start: { type: "screen" }, purpose: "Collects a case.", links: { creates: ["Case"] }, active: true },
  ];
  const g = buildOrgGuide({ automations, generatedAt: "2026-12-07T10:00:00Z" });
  const byTitle = Object.fromEntries(g.processes.map((p) => [p.title, p]));

  test("save processes per object and event, in save order, merged when the same things run", () => {
    assert.ok(byTitle["When a Case is created"], Object.keys(byTitle).join(" | "));
    assert.ok(byTitle["When a Case is changed"]);
    assert.ok(byTitle["When an Account is created or changed"], "Same automations for create and update: one process");
    const created = byTitle["When a Case is created"];
    assert.deepEqual(created.stages.map((s) => s.title), ["After it's saved: workflow rules", "After it's saved: flows"]);
    assert.match(created.note, /saves the record again/);
    assert.equal(byTitle["When an Account is created or changed"].stages.at(-1).items[0].inactive, true);
  });

  test("links between processes, through building blocks, with who starts what", () => {
    const created = byTitle["When a Case is created"];
    const texts = created.next.map((n) => `${n.by}: ${n.text} -> ${n.title}`);
    assert.ok(texts.includes("Case Follow Up: creates Task records -> When a Task is created"), texts.join("\n"));
    assert.ok(texts.includes("Case Follow Up: runs the flow Notify Team -> Building block: Notify Team"), "A building block links to its entry, not a process");
    assert.ok(texts.includes("Case Follow Up: creates Contact records -> When a Contact is created"), "The subflow's own links count for its caller");
    assert.deepEqual(byTitle["When a Task is created"].from.map((f) => f.title), ["When a Case is created"]);
    assert.ok(byTitle["When an Opportunity is changed"].next.some((n) => n.title === "When an Opportunity is submitted for approval: Big Deal Approval"));
    assert.equal(byTitle["When an Account is created or changed"].next.length, 0, "Switched-off automation starts nothing");
  });

  test("chains, ordering, building blocks and screens", () => {
    assert.ok(g.chains.some((c) => c.text === "a Case is created → a Task is created → an Account is created or changed"), g.chains.map((c) => c.text).join("\n"));
    assert.equal(g.processes[0].title, "When a Case is created", "The process that starts the most comes first");
    assert.deepEqual(g.buildingBlocks.map((b) => [b.label, b.usedBy]), [["Notify Team", ["Case Follow Up"]]]);
    assert.deepEqual(g.screens.map((s) => s.name), ["Intake"]);
    assert.equal(g.overview[0], "This guide describes 10 automations, grouped into 7 business processes: what happens, in order, when people work with records.");
  });

  test("a building block links to its own entry; event triggers form an event process", () => {
    const next = byTitle["When a Case is created"].next.find((n) => n.text === "runs the flow Notify Team");
    assert.equal(next.title, "Building block: Notify Team");
    assert.equal(next.anchor, g.buildingBlocks[0].anchor);
    const ev = buildOrgGuide({ automations: [
      { id: "trigger:LogTrigger:after", kindLabel: "Apex trigger", name: "LogTrigger", object: "Log__e", objectLabel: "Log", start: { type: "event", object: "Log__e" }, purpose: "Saves logs.", links: {}, active: true },
      { id: "flow:Raise", kindLabel: "After-save flow", name: "Raise", object: "Case", start: { type: "save", object: "Case", events: ["create"], stage: 6 }, purpose: "Publishes.", links: { events: ["Log__e"] }, active: true },
    ] });
    assert.deepEqual(ev.processes.map((p) => p.title).sort(), ["When a Case is created", "When a Log event is published"]);
    assert.equal(ev.processes.find((p) => p.kind === "save").next[0].text, "publishes Log events");
  });

  test("a job's own writes are other records, and flows creating from a variable read well", async () => {
    const bodies = { nwjob: "public class NwJob implements Queueable { public void execute(QueueableContext c) { Account a = [SELECT Id FROM Account LIMIT 1]; a.Rating = 'Hot'; update a; } }" };
    const trace = await traceTrigger(jobEntryTrigger("NwJob"), "after", {
      fetchBodies: async (names) => Object.fromEntries(names.map((n) => [n, bodies[n.toLowerCase()]]).filter(([, b]) => b)),
    });
    assert.deepEqual(linksFromFacts(trace.facts).updates, ["Account"]);
    assert.equal(trace.triggerObject, "Org_Narrator_Job_Entry__c");
    const f = explainFlow({ processType: "AutoLaunchedFlow", start: { connector: { targetReference: "c" } }, recordCreates: [{ name: "c", inputReference: "newCase" }] });
    assert.equal(f.purpose, "When it is started, it creates records.");
  });

  test("Markdown and Word HTML", () => {
    const md = guideToMarkdown(g);
    assert.match(md, /^# How this org works/);
    assert.match(md, /### When a Case is created/);
    assert.match(md, /\[a Task is created\]\(#p-save-task-create\)/);
    assert.match(md, /- Case Follow Up creates Task records: see \[When a Task is created\]\(#p-save-task-create\)/);
    const html = guideToHtml(buildOrgGuide({ automations: [{ ...automations[0], label: "A <b> & C" }] }));
    assert.match(html, /A &lt;b&gt; &amp; C/);
    assert.match(html, /<a name="p-save-case-create" id="p-save-case-create"><\/a>When a Case is created/);
  });
});
