// The business guide: business areas and user journeys, written for end users.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildOrgGuide } from "../orgGuide.mjs";
import { buildBusinessGuide, businessToMarkdown, businessToHtml, journeyFacts } from "../businessGuide.mjs";

const save = (object, events, stage) => ({ type: "save", object, events, stage });
const automations = [
  { id: "trigger:CaseTrigger:before", kind: "trigger", kindLabel: "Apex trigger", name: "CaseTrigger", object: "Case", objectLabel: "Case",
    start: save("Case", ["create"], 2), purpose: "Before a Case is saved, it sets Priority based on Origin and Subject.",
    example: { scenario: "A new Case comes in by Phone with the subject “Outage”.", steps: ["Priority becomes High, because Subject contains Outage."] },
    facts: [{ kind: "write", text: "Fills in or changes these Case fields: Priority." }], links: {}, active: true },
  { id: "flow:Case_Follow_Up", kind: "flow", kindLabel: "After-save flow", name: "Case_Follow_Up", label: "Case Follow Up", object: "Case", objectLabel: "Case",
    start: save("Case", ["create"], 6), purpose: "After a Case is created, it creates Task records and sends emails.", entry: "Only when Priority is “High”.",
    facts: [{ kind: "create", text: "Creates a Task: Subject “Call the customer” and linked to this Case." }, { kind: "email", text: "Sends an email (“Tell the team”)." }],
    links: { creates: ["Task"] }, active: true },
  { id: "validation:Case:Needs_Origin", kind: "validation", kindLabel: "Validation rule", name: "Needs_Origin", object: "Case", objectLabel: "Case",
    start: save("Case", ["create", "update"], 3), purpose: "Stops saving a Case when Origin is blank.", message: "Tell us how the case came in.", links: {}, active: true },
  { id: "trigger:TaskTrigger:after", kind: "trigger", kindLabel: "Apex trigger", name: "TaskTrigger", object: "Task", objectLabel: "Task",
    start: save("Task", ["create"], 4), purpose: "After a Task is created, it calls an outside system over the internet.", facts: [{ kind: "callout", text: "Calls an outside system over the internet." }], links: {}, active: true },
  { id: "trigger:Job__c:after", kind: "trigger", kindLabel: "Apex trigger", name: "JobTrigger", object: "Job_Posting__c", objectLabel: "Job Posting",
    start: save("Job_Posting__c", ["create"], 4), purpose: "After a Job Posting is created, it creates Opportunity records.", links: { creates: ["Opportunity"] }, active: true },
  { id: "flow:Opp", kind: "flow", kindLabel: "Before-save flow", name: "Opp", object: "Opportunity", objectLabel: "Opportunity",
    start: save("Opportunity", ["create"], 1), purpose: "Before an Opportunity is created, it fills in Next Step.", links: {}, active: true },
  { id: "trigger:Lonely__c", kind: "trigger", kindLabel: "Apex trigger", name: "LonelyTrigger", object: "Lonely_Thing__c", objectLabel: "Lonely Thing",
    start: save("Lonely_Thing__c", ["delete"], 2), purpose: "Before a Lonely Thing is deleted, it deletes Note records.", links: {}, active: true },
  { id: "approval:Big", kind: "approval", kindLabel: "Approval process", name: "Big", label: "Big Deal Approval", object: "Opportunity", objectLabel: "Opportunity",
    start: { type: "approval", object: "Opportunity" }, purpose: "Deals over 100,000 need approval.", links: {}, active: true },
  { id: "job:Nightly", kind: "job", kindLabel: "Scheduled Apex", name: "Nightly", start: { type: "schedule" }, purpose: "On its schedule, it deletes Log records.", links: {}, active: true },
  { id: "flow:Old", kind: "flow", kindLabel: "After-save flow", name: "Old", object: "Lead", objectLabel: "Lead", start: save("Lead", ["create"], 6), purpose: "Old.", links: {}, active: false },
  { id: "screen:Intake", kind: "flow", kindLabel: "Screen flow", name: "Intake", label: "Case Intake", start: { type: "screen" }, purpose: "As people go through its screens, it creates Case records.", links: {}, active: true },
];
const org = buildOrgGuide({ automations, generatedAt: "2026-12-07T10:00:00Z" });
const b = buildBusinessGuide(org);
const area = (name) => b.areas.find((a) => a.name === name);
const journey = (title) => b.areas.flatMap((a) => a.journeys).find((j) => j.title === title);

describe("business guide", () => {
  test("areas from standard objects, custom objects by their links, settings and background", () => {
    assert.deepEqual(b.areas.map((a) => a.name), ["Sales", "Service", "Activities and files", "Lonely Things", "Background work"]);
    assert.ok(area("Sales").objects.some((o) => o.apiName === "Job_Posting__c"), "Job Posting creates Opportunities: Sales");
    assert.equal(area("Sales").journeys.map((j) => j.title).join(" | "), "Creating a Job Posting | Creating an Opportunity | Getting approval: Big Deal Approval");
    assert.ok(!b.areas.some((a) => a.name === "Marketing"), "Only switched-off automation: no journey");
  });

  test("a journey in business words: what you do, what Salesforce does, example, checks, follow-ups", () => {
    const j = journey("Creating a Case");
    assert.match(j.youDo, /^You create a Case/);
    assert.deepEqual(j.does, [
      "Salesforce sets Priority based on Origin and Subject.",
      "Salesforce creates Task records and sends emails (when Priority is “High”).",
    ]);
    assert.equal(j.example.steps[0], "Priority becomes High, because Subject contains Outage.");
    assert.deepEqual(j.stops, [{ text: "You can't save the Case when Origin is blank.", message: "Tell us how the case came in." }]);
    assert.deepEqual(j.notifies, [
      "A follow-up task is created: “Call the customer”.",
      "An email is sent: “Tell the team”.",
    ]);
    assert.deepEqual(j.next.map((n) => [n.text, n.title]), [["Creates Task records.", "Creating a Task"]]);
    assert.equal(j.summary, "2 automatic steps and 1 check.");
    assert.ok(!JSON.stringify(j).includes("Apex trigger"), "No automation types in the business text");
  });

  test("approvals, connected systems, links back, background work and screens", () => {
    assert.deepEqual(journey("Creating an Opportunity").approvals.map((a) => a.title), ["Getting approval: Big Deal Approval"]);
    assert.equal(journey("Creating an Opportunity").from[0].title, "Creating a Job Posting");
    assert.deepEqual(journey("Creating a Task").connects, ["It talks to an outside system over the internet, so that system must be reachable."]);
    assert.deepEqual(journey("Scheduled: Nightly").does, ["Salesforce deletes Log records."]);
    assert.equal(journey("Scheduled: Nightly").youDo, "Nobody: Salesforce runs this on a schedule.");
    assert.deepEqual(b.screens, [{ name: "Case Intake", text: "It creates Case records." }]);
  });

  test("unconnected custom objects sharing a first word share an area, with Salesforce's plural labels", () => {
    const one = (name, label) => ({ id: `t:${name}`, kind: "trigger", kindLabel: "Apex trigger", name, object: name, objectLabel: label,
      start: save(name, ["create"], 2), purpose: `Before a ${label} is saved, it fills in Status.`, links: {}, active: true });
    const g2 = buildOrgGuide({ automations: [one("Application__c", "Application"), one("Application_Log__c", "Application Log"), one("Rollup_Child__c", "Rollup Child")] });
    const b2 = buildBusinessGuide(g2, { objectPlurals: { "Rollup Child": "Rollup Children", Application: "Applications" } });
    assert.deepEqual(b2.areas.map((a) => a.name), ["Applications", "Rollup Children"]);
    assert.deepEqual(b2.areas[0].objects.map((o) => o.label), ["Application", "Application Log"]);
  });

  test("save checks are listed once, under what can stop you", () => {
    const g3 = buildOrgGuide({ automations: [{ id: "t:Opp", kind: "trigger", kindLabel: "Apex trigger", name: "OppTrigger", object: "Opportunity", objectLabel: "Opportunity",
      start: save("Opportunity", ["create"], 2), purpose: "Before an Opportunity is saved, it sets Probability and stops the save when the data isn't right.",
      facts: [{ kind: "block", text: "Can stop the save with the message “Add an Account”" }], links: {}, active: true }] });
    const j = buildBusinessGuide(g3).areas[0].journeys[0];
    assert.deepEqual(j.does, ["Salesforce sets Probability."]);
    assert.equal(j.stops.length, 1);
  });

  test("admins can move objects to their own areas", () => {
    const moved = buildBusinessGuide(org, { areaOverrides: { Job_Posting__c: "Recruiting", Lonely_Thing__c: "Recruiting" } });
    assert.deepEqual(moved.areas.find((a) => a.name === "Recruiting").objects.map((o) => o.label), ["Job Posting", "Lonely Thing"]);
    assert.ok(moved.areaNames.includes("Recruiting"));
    assert.equal(moved.objectAreas.find((o) => o.apiName === "Job_Posting__c").area, "Recruiting");
  });

  test("Markdown, Word HTML with a technical appendix, and Einstein facts", () => {
    const md = businessToMarkdown(b, { appendix: "# How this org works\n\nTechnical text" });
    assert.match(md, /^# What this org does/);
    assert.match(md, /   1\.2\. \[Creating an Opportunity\]\(#j-save-opportunity-create\)/);
    assert.match(md, /\*\*What can stop you:\*\*\n- You can't save the Case when Origin is blank\. You'll see: “Tell us how the case came in\.”/);
    assert.match(md, /# Technical appendix\n\n\nTechnical text/);
    const html = businessToHtml(b, { appendixHtml: "<html><body><h1>How this org works</h1><p>Tech</p></body></html>" });
    assert.match(html, /<h1>Technical appendix<\/h1><p>Tech<\/p>/);
    const facts = journeyFacts(journey("Creating a Case"), "Service");
    assert.match(facts, /^Business area: Service\nJourney: Creating a Case\n/);
    assert.match(facts, /Check: You can't save the Case when Origin is blank\. Message: Tell us how the case came in\./);
  });
});
