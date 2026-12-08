// Engine tests. Run with: npm test
// Fixtures: demo-org/ (the Northwind pack deployed to the Dev org) and test/fixtures/framework/.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { buildStory, explainFlow, stripStrings, findReportUsage, matchToken, explainFormula, explainValidationRule, explainSettings, fieldVerdict, findFieldUsage, readableWhere, stripComments, settingsPurpose, settingsTypesOf, extractFacts, explainFact, humanize, humanizeName, inContext, objectLabel, summarizeTrace, traceTrigger } from "../index.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const DEMO = join(here, "..", "..", "demo-org", "main", "default");
const FRAMEWORK = join(here, "fixtures", "framework");

/** name -> source for every .cls / .trigger in a folder */
function loadFolder(dir) {
  const out = {};
  for (const f of readdirSync(dir)) {
    if (/\.(cls|trigger)$/.test(f)) out[basename(f).replace(/\.(cls|trigger)$/, "")] = readFileSync(join(dir, f), "utf8");
  }
  return out;
}
const demoClasses = loadFolder(join(DEMO, "classes"));
const demoTriggers = loadFolder(join(DEMO, "triggers"));
const fw = loadFolder(FRAMEWORK);

/** A fake getClassBodies: returns only the classes it knows, and counts calls. */
function fetcher(classes) {
  const f = async (names) => {
    f.calls += 1;
    const out = {};
    for (const n of names) if (classes[n] !== undefined) out[n] = classes[n];
    return out;
  };
  f.calls = 0;
  return f;
}

const eventsOf = (body) => extractFacts(body).triggerEvents;
const texts = (r) => r.lines.map((l) => l.text);
const has = (r, re) => texts(r).some((t) => re.test(t));

describe("extractFacts: calls", () => {
  test("finds static, instance, this and bare calls", () => {
    const r = extractFacts(fw.ShopOrderTrigger);
    const calls = r.facts.filter((f) => f.type === "calls").map((f) => `${f.via}:${f.className}.${f.methodName}`);
    assert.deepEqual(calls, ["instance:ShopOrderHandler.run", "static:LegacyOrderSync.push"]);

    const h = extractFacts(fw.ShopOrderHandler);
    assert.equal(h.superClass, "ShopBaseHandler");
    assert.deepEqual(h.methods, ["beforeinsert", "afterupdate", "notifywarehouse"]);
    assert.ok(h.facts.some((f) => f.type === "calls" && f.via === "this" && f.methodName === "notifyWarehouse"));

    const b = extractFacts(fw.ShopBaseHandler);
    assert.ok(b.facts.some((f) => f.type === "calls" && f.className === "this" && f.methodName === "beforeInsert"));
  });

  test("calls on variables of a user class type are followed, system types are not", () => {
    const src = `public class A { void go() {
      ShopOrderHandler h = new ShopOrderHandler(); h.run();
      HttpRequest req = new HttpRequest(); req.setMethod('GET');
      List<Account> accs = new List<Account>(); accs.add(new Account());
    } }`;
    const calls = extractFacts(src).facts.filter((f) => f.type === "calls").map((f) => `${f.className}.${f.methodName}`);
    assert.deepEqual(calls, ["ShopOrderHandler.run"]);
  });

  test("Apex is case-insensitive: new lowerCaseHandler().run() is still an instance call", () => {
    const r = extractFacts("trigger T on Account (after insert) { new shopOrderHandler().run(); Integer.valueOf('1'); }");
    const calls = r.facts.filter((f) => f.type === "calls").map((f) => `${f.via}:${f.className}.${f.methodName}`);
    assert.deepEqual(calls, ["instance:shopOrderHandler.run"], "Integer.valueOf is a system call");
  });

  test("properties are variables, custom settings are not classes, inner classes stay separate", () => {
    const src = `public virtual class Base {
      public Schema.DescribeSObjectResult SObjectDescribe { get; private set; }
      public virtual void onBeforeInsert() {
        SObjectDescribe.isCreateable();
        Shop_Settings__c.getInstance();
      }
      public class TestDomain extends Base {
        public override void onBeforeInsert() { insert new Task(Subject = 'inner only'); }
      }
    }`;
    const r = extractFacts(src);
    assert.deepEqual(r.facts.filter((f) => f.type === "calls"), [], "no calls: a property and a custom setting");
    assert.deepEqual(r.methods, ["onbeforeinsert"], "inner class methods are not the outer class's");
    const innerDml = r.facts.find((f) => f.type === "dml");
    assert.equal(innerDml.inner, "TestDomain");
  });

  test("addError is a save-blocking validation", () => {
    const src = `public class V { void go(Opportunity opp) {
      if (opp.AccountId == null) { opp.AccountId.addError('You must provide an Account.'); }
      Security.stripInaccessible(AccessType.READABLE, new List<Account>());
    } }`;
    const r = extractFacts(src);
    const err = r.facts.find((f) => f.type === "addError");
    assert.equal(err.message, "You must provide an Account.");
    assert.equal(explainFact(err), 'When opp.AccountId is blank, it blocks the save on AccountId with the error "You must provide an Account.".');
    assert.ok(!r.facts.some((f) => f.type === "calls"), "Security is a system class");
  });

  test("Type.forName is reported as dynamic dispatch", () => {
    const r = extractFacts("public class D { void go(String n) { Object h = Type.forName(n).newInstance(); } }");
    assert.ok(r.facts.some((f) => f.type === "dynamicDispatch" && f.expression === "n"));
  });
});

describe("switch / when conditions", () => {
  test("switch on Trigger.operationType becomes a condition", () => {
    const r = extractFacts(demoTriggers.NwOpportunityTrigger);
    const setProb = r.facts.find((f) => f.methodName === "setProbabilityFromStage");
    assert.deepEqual(setProb.conditions, ["Trigger.operationType is BEFORE_INSERT, BEFORE_UPDATE"]);
    assert.equal(humanize(setProb.conditions[0]), "the trigger is running before insert or before update");
  });

  test("when else is the negation of the other values", () => {
    const src = `public class S { void go(Account a) { switch on a.Type { when 'Customer' { a.Rating = 'Hot'; } when else { a.Rating = 'Cold'; } } } }`;
    const writes = extractFacts(src).facts.filter((f) => f.type === "fieldWrite");
    assert.deepEqual(writes.map((w) => w.conditions[0]), ["a.Type is 'Customer'", "NOT (a.Type is 'Customer')"]);
  });
});

describe("inContext", () => {
  const ev = ["before insert", "before update", "after insert", "after update"];
  test("operation tokens", () => {
    const c = ["Trigger.operationType is BEFORE_INSERT, BEFORE_UPDATE"];
    assert.equal(inContext(c, "before", ev), true);
    assert.equal(inContext(c, "after", ev), false);
    assert.equal(inContext(["context is AFTER_UPDATE"], "after", ["after insert"]), false, "event not registered");
  });
  test("Trigger.isBefore / isAfter / isInsert", () => {
    assert.equal(inContext(["Trigger.isBefore"], "after", ev), false);
    assert.equal(inContext(["NOT (Trigger.isBefore)"], "after", ev), true);
    assert.equal(inContext(["Trigger.isAfter && Trigger.isInsert"], "after", ["after update"]), false);
    assert.equal(inContext(["Trigger.isAfter && Trigger.isInsert"], "after", ["after insert"]), true);
    assert.equal(inContext(["Trigger.isBefore || Trigger.isAfter"], "after", ev), true, "|| is unclear, keep");
    assert.equal(inContext(["acc.Name != null"], "before", ev), true);
  });
});

describe("traceTrigger: handler framework (instance call, inheritance, overrides)", () => {
  const trigger = { name: "ShopOrderTrigger", body: fw.ShopOrderTrigger, events: eventsOf(fw.ShopOrderTrigger) };

  test("before phase follows run() into the base class and the before-insert override only", async () => {
    const r = await traceTrigger(trigger, "before", { fetchBodies: fetcher(fw) });
    assert.ok(has(r, /^Inside ShopBaseHandler\.run\(\) \(inherited by ShopOrderHandler\)$/), texts(r).join("\n"));
    assert.ok(has(r, /inside ShopOrderHandler\.beforeInsert\(\)/));
    assert.ok(has(r, /sets Order\.Status to 'Draft'/));
    assert.ok(!has(r, /afterUpdate|sends an email/), "after-update logic must not appear before save");
    assert.ok(!has(r, /canRun/), "plumbing without facts is hidden");
  });

  test("after phase shows the after-update override and its own helper", async () => {
    const r = await traceTrigger(trigger, "after", { fetchBodies: fetcher(fw) });
    assert.ok(has(r, /inside ShopOrderHandler\.afterUpdate\(\)/));
    assert.ok(has(r, /inside ShopOrderHandler\.notifyWarehouse\(\)|Inside ShopOrderHandler\.notifyWarehouse\(\)/));
    assert.ok(has(r, /sends an email/));
    assert.ok(!has(r, /beforeInsert|'Draft'/));
  });

  test("a static call to a class that is not in the org says so", async () => {
    const r = await traceTrigger(trigger, "before", { fetchBodies: fetcher(fw) });
    assert.ok(has(r, /LegacyOrderSync\.push\(\) \(code not found in this org\)/));
  });

  test("a shared cache avoids fetching the same classes again", async () => {
    const f = fetcher(fw);
    const cache = new Map();
    await traceTrigger(trigger, "before", { fetchBodies: f, cache });
    const first = f.calls;
    await traceTrigger(trigger, "after", { fetchBodies: f, cache });
    assert.equal(f.calls, first, "second phase needs no new fetches");
  });

  test("onClass is awaited before each class is parsed, so a UI can repaint in between", async () => {
    const seen = [];
    let parsedBeforeResume = false;
    const cache = new Map();
    await traceTrigger(trigger, "before", {
      fetchBodies: fetcher(fw),
      cache,
      onClass: async (name) => {
        seen.push(name);
        const before = cache.size;
        await new Promise((r) => setTimeout(r, 1));
        if (cache.size !== before) parsedBeforeResume = true;
      },
    });
    assert.ok(seen.includes("ShopOrderHandler") && seen.includes("ShopBaseHandler"), seen.join(", "));
    assert.equal(new Set(seen).size, seen.length, "each class is announced once");
    assert.equal(parsedBeforeResume, false, "nothing is parsed while the hook is waiting");
    const again = [];
    await traceTrigger(trigger, "after", { fetchBodies: fetcher(fw), cache, onClass: (n) => { again.push(n); } });
    assert.ok(!again.includes("ShopOrderHandler"), "cached classes are not parsed or announced again");
  });

  test("a parse hook (e.g. a Web Worker) replaces in-thread parsing with the same result", async () => {
    const plain = await traceTrigger(trigger, "before", { fetchBodies: fetcher(fw) });
    const parsed = [];
    const viaHook = await traceTrigger(trigger, "before", {
      fetchBodies: fetcher(fw),
      parse: async (body, opts) => { await new Promise((r) => setTimeout(r, 1)); const r = extractFacts(body, opts); parsed.push(r.name); return structuredClone(r); },
    });
    assert.ok(parsed.includes("ShopOrderHandler"), parsed.join(", "));
    assert.deepEqual(texts(viaHook), texts(plain));
  });
});

describe("traceTrigger: domain layer (class literal dispatch, lower-case class, Boolean phase params)", () => {
  const trigger = { name: "ShopAccountsTrigger", body: fw.ShopAccountsTrigger, events: eventsOf(fw.ShopAccountsTrigger) };

  test("the lower-case static call is found and carries the class literal", () => {
    const call = extractFacts(fw.ShopAccountsTrigger).facts.find((f) => f.type === "calls");
    assert.equal(call.className, "shop_Domain");
    assert.equal(call.via, "static-guess");
    assert.equal(call.dispatchClass, "ShopAccounts");
  });

  test("before phase reaches the domain class's onApplyDefaults override", async () => {
    const r = await traceTrigger(trigger, "before", { fetchBodies: fetcher(fw) });
    assert.ok(has(r, /inside shop_Domain\.handleBeforeInsert\(\) \(inherited by ShopAccounts\)/), texts(r).join("\n"));
    assert.ok(has(r, /inside ShopAccounts\.onApplyDefaults\(\)|Inside ShopAccounts\.onApplyDefaults\(\)/));
    assert.ok(has(r, /sets Account\.Rating to 'Cold'/));
    assert.ok(!has(r, /handleAfter|Welcome call|creates Task/), "after logic must not show before save");
  });

  test("after phase reaches onAfterInsert and skips empty base methods", async () => {
    const r = await traceTrigger(trigger, "after", { fetchBodies: fetcher(fw) });
    assert.ok(has(r, /ShopAccounts\.onAfterInsert\(\)/), texts(r).join("\n"));
    assert.ok(has(r, /creates Task/));
    assert.ok(!has(r, /onValidate|onApplyDefaults|'Cold'/), "empty onValidate is plumbing; defaults are before-only");
  });
});

describe("summarizeTrace: plain English for admins", () => {
  const trig = (name, body = demoTriggers[name]) => ({ name, body, events: eventsOf(body) });
  const sum = async (t, phase, classes = demoClasses, label) => {
    const r = await traceTrigger(t, phase, { fetchBodies: fetcher(classes) });
    return summarizeTrace(r, { phase, objectLabel: label });
  };
  const texts2 = (s) => s.points.map((p) => p.text);

  test("API names become readable labels", () => {
    assert.equal(humanizeName("DiscountType__c"), "Discount Type");
    assert.equal(humanizeName("Log_Data__c"), "Log Data");
    assert.equal(humanizeName("FSL__Optimization_Data__c"), "Optimization Data");
    assert.equal(humanizeName("AnnualRevenue"), "Annual Revenue");
    assert.equal(objectLabel("Rollup__mdt"), "Rollup (custom metadata)");
    assert.equal(objectLabel("Log__e"), "Log (event)");
  });

  test("before save: the fields it fills in on the record being saved", async () => {
    const s = await sum(trig("NwAccountTrigger"), "before");
    assert.equal(s.headline, "Before an Account is saved, it fills in fields.");
    assert.deepEqual(texts2(s), ["Fills in or changes these Account fields: Type, Description and Rating."]);
  });

  test("after save: lookups, other records and background work", async () => {
    const s = await sum(trig("NwAccountTrigger"), "after");
    assert.equal(s.headline, "After an Account is saved, it updates other records, looks up data and starts background jobs.");
    assert.deepEqual(texts2(s), [
      "Updates Contact records.",
      "Looks up Contact records.",
      "Starts background jobs that run a little later (Queueable).",
    ]);
  });

  test("creating records and sending emails", async () => {
    const s = await sum(trig("NwOpportunityTrigger"), "after");
    assert.ok(texts2(s).includes("Creates Case records."), texts2(s).join(" | "));
    assert.ok(texts2(s).includes("Sends emails."));
    assert.ok(s.headline.includes("creates other records") && s.headline.includes("sends emails"), s.headline);
  });

  test("dynamic queries are flagged honestly", async () => {
    const s = await sum(trig("NwCaseTrigger"), "after");
    assert.ok(texts2(s).includes("Updates Case records."), texts2(s).join(" | "));
    assert.ok(s.points.some((p) => p.kind === "dynamic"));
  });

  test("validation: it can block the save, with the real message", async () => {
    const body = "trigger NeedAmount on Opportunity (before insert) { for (Opportunity o : Trigger.new) { if (o.Amount == null) o.addError('Amount is required.'); } }";
    const s = await sum(trig("NeedAmount", body), "before", {}, "Opportunity");
    assert.equal(s.headline, "Before an Opportunity is saved, it can block the save.");
    assert.deepEqual(texts2(s), ["Can stop the save with the message “Amount is required.”"]);
  });

  test("framework code: the summary sees through the handler layers", async () => {
    const s = await sum(trig("ShopAccountsTrigger", fw.ShopAccountsTrigger), "after", fw);
    assert.equal(texts2(s)[0], "Creates Task records.");
    // shop_Domain builds the handler with Type.forName, so the summary must say part is decided at runtime
    assert.deepEqual(s.points.map((p) => p.kind), ["create", "dynamic"]);
    assert.ok(s.stats.methods >= 3, "dispatcher, handleAfterInsert and onAfterInsert");
  });

  test("rules kept in custom metadata are named, after-save wording says 'changes'", async () => {
    const classes = {
      RuleEngine: `public class RuleEngine {
        public static void run(List<Account> accs) {
          List<Scoring_Rule__mdt> rules = [SELECT Field__c, Points__c FROM Scoring_Rule__mdt];
          for (Account a : accs) { a.Rating = 'Warm'; }
          update accs;
        } }`,
    };
    const body = "trigger Scoring on Account (after update) { RuleEngine.run(Trigger.new); }";
    const s = await sum(trig("Scoring", body), "after", classes, "Account");
    assert.ok(s.headline.startsWith("After an Account is saved, it changes fields"), s.headline);
    assert.ok(s.headline.includes("follows the rules in Scoring Rule settings"), s.headline);
    assert.ok(texts2(s).includes("Follows rules that admins set up in Scoring Rule (custom metadata), so what it does depends on those settings."));
  });

  test("nothing visible", async () => {
    const s = await sum(trig("Empty", "trigger Empty on Lead (before insert) { }"), "before", {}, "Lead");
    assert.equal(s.headline, "Before a Lead is saved, it doesn't change or check anything that can be read from the code.");
    assert.deepEqual(s.points, []);
  });
});

describe("traceTrigger: Northwind demo org", () => {
  const trig = (name) => ({ name, body: demoTriggers[name], events: eventsOf(demoTriggers[name]) });

  test("NwOpportunityTrigger: switch phases are respected", async () => {
    const before = await traceTrigger(trig("NwOpportunityTrigger"), "before", { fetchBodies: fetcher(demoClasses) });
    const after = await traceTrigger(trig("NwOpportunityTrigger"), "after", { fetchBodies: fetcher(demoClasses) });
    assert.ok(has(before, /setProbabilityFromStage/));
    assert.ok(!has(before, /createOnboardingCases|notifyLargeDeals|sends an email/), texts(before).join("\n"));
    assert.ok(has(after, /after insert: inside NwOpportunityService\.createOnboardingCases/));
    assert.ok(has(after, /after update: inside NwOpportunityService\.notifyLargeDeals/));
    assert.ok(!has(after, /setProbabilityFromStage/));
  });

  test("NwContactTrigger: the isInsert guard is shown on the call", async () => {
    const r = await traceTrigger(trig("NwContactTrigger"), "before", { fetchBodies: fetcher(demoClasses) });
    assert.ok(has(r, /^When records are being inserted: inside NwContactService\.matchAccountByDomain\(\)$/), texts(r).join("\n"));
    assert.ok(has(r, /^Inside NwContactService\.normalize\(\)$/));
  });

  test("NwCaseTrigger: isAfter && isInsert keeps the insert part, drops the phase part", async () => {
    const r = await traceTrigger(trig("NwCaseTrigger"), "after", { fetchBodies: fetcher(demoClasses) });
    assert.ok(has(r, /^When records are being inserted: inside NwCaseService\.escalateBusyAccounts\(\)$/), texts(r).join("\n"));
    assert.ok(r.warnings.some((w) => /NwCaseService\.escalateBusyAccounts: Contains dynamic code/.test(w)));
  });

  test("NwAccountTrigger: writes are reported with their source for the Watch out list", async () => {
    const r = await traceTrigger(trig("NwAccountTrigger"), "before", { fetchBodies: fetcher(demoClasses) });
    assert.ok(r.writes.some((w) => w.field === "Account.Rating" && w.source === "NwAccountTrigger (via NwAccountService.scoreRating)"));
    assert.ok(!has(r, /syncContactCountry|requestCreditCheck/), "after-only calls stay out of before");
  });
});

describe("extractFacts: constants, doc comments, change checks", () => {
  test("static final literals, method docs and 'did it change?' checks are kept", () => {
    const r = extractFacts(demoClasses.NwAccountService);
    assert.equal(r.constants.hot_revenue, "10000000");
    assert.equal(r.docs.scorerating, "Rates accounts by annual revenue.");
    assert.deepEqual(r.changeChecks, [{ method: "synccontactcountry", field: "BillingCountry" }]);
  });

  test("comparisons read as words", () => {
    assert.equal(humanize("acc.AnnualRevenue >= 100"), "acc.AnnualRevenue is at least 100");
    assert.equal(humanize("x.Amount < 5"), "x.Amount is less than 5");
  });
});

describe("buildStory: what it does, with an example", () => {
  const trig = (name, body = demoTriggers[name]) => ({ name, body, events: eventsOf(body) });
  const story = async (t, phase, classes = demoClasses) =>
    buildStory(await traceTrigger(t, phase, { fetchBodies: fetcher(classes) }), { phase });

  test("before save: example values make the code's own conditions come true", async () => {
    const s = await story(trig("NwAccountTrigger"), "before");
    assert.equal(s.purpose, "Before an Account is saved, it fills in Type and Description when they're blank and sets Rating based on Annual Revenue.");
    assert.equal(s.scenario, "A user creates an Account with Type left blank, Description left blank and Annual Revenue 12,000,000.");
    assert.deepEqual(s.steps, [
      "Type is filled in as Prospect.",
      "Description is filled in as “Account managed by the Northwind sales team.”",
      "Rating becomes Hot, because Annual Revenue is at least 10,000,000.",
    ]);
    assert.deepEqual(s.otherCases, [
      "Otherwise, if Annual Revenue is at least 1,000,000, Rating becomes Warm.",
      "Otherwise, Rating becomes Cold.",
    ]);
    assert.equal(s.alsoRunsOn, "The same steps run when an Account is edited.");
    assert.ok(s.notes.includes("Rates accounts by annual revenue."));
  });

  test("after save: a field change drives updates to related records and a background job", async () => {
    const s = await story(trig("NwAccountTrigger"), "after");
    assert.equal(s.scenario, "A user changes an Account's Billing Country to Germany.");
    assert.deepEqual(s.steps, [
      "It updates related Contact records: Mailing Country becomes Germany (copied from Billing Country).",
      "It queues “Nw Credit Check Job” to run in the background a little later.",
    ]);
    assert.ok(s.purpose.includes("updates related Contact records when Billing Country changes"), s.purpose);
  });

  test("text checks become example text; picklist branches become other cases", async () => {
    const c = await story(trig("NwCaseTrigger"), "before");
    assert.equal(c.scenario, "A user creates a Case with Origin Phone and Subject containing “outage”.");
    assert.deepEqual(c.steps, ["Priority becomes High, because Origin is Phone and Subject contains “outage”."]);

    const o = await story(trig("NwOpportunityTrigger"), "before");
    assert.deepEqual(o.steps, ["Probability becomes 10, because Stage Name is Prospecting."]);
    assert.equal(o.otherCases.length, 2);
  });

  test("a new record's fields are told as one creation", async () => {
    const s = await story(trig("NwOpportunityTrigger"), "after");
    const create = s.steps.find((x) => x.includes("creates a Case"));
    assert.ok(create && create.includes("Origin Web") && create.includes("Status New"), s.steps.join(" | "));
    assert.equal(s.steps.filter((x) => x.includes("creates a Case")).length, 1);
  });

  test("blocking rules keep their real message", async () => {
    const body = "trigger NeedAmount on Opportunity (before insert) { for (Opportunity o : Trigger.new) { if (o.Amount == null) o.addError('Amount is required.'); } }";
    const s = await story(trig("NeedAmount", body), "before", {});
    assert.deepEqual(s.blocks, ["Stops the save with “Amount is required.” when Amount is blank."]);
    assert.ok(s.purpose.endsWith("stops the save when the data isn't right."));
  });

  test("each event that runs different code gets its own example", async () => {
    const classes = {
      TicketHandler: `public class TicketHandler {
        public void afterInsert(List<Account> accs) { insert new Task(Subject = 'Welcome call'); }
        public void afterDelete(List<Account> accs) { insert new Task(Subject = 'Check deletion'); }
      }`,
    };
    const body = `trigger Tickets on Account (after insert, after delete) {
      TicketHandler h = new TicketHandler();
      switch on Trigger.operationType {
        when AFTER_INSERT { h.afterInsert(Trigger.new); }
        when AFTER_DELETE { h.afterDelete(Trigger.old); }
      } }`;
    const s = await story(trig("Tickets", body), "after", classes);
    assert.deepEqual(s.examples.map((e) => e.title), ["When an Account is created", "When an Account is deleted"]);
    assert.deepEqual(s.examples.map((e) => e.steps), [["It creates a Task: Subject “Welcome call”."], ["It creates a Task: Subject “Check deletion”."]]);
  });

  test("writes to custom metadata copies are not reported as field writes", async () => {
    const classes = { Cfg: "public class Cfg { public static void run(List<Account> accs) { Rule__mdt m = new Rule__mdt(); m.Label__c = 'x'; for (Account a : accs) { a.Rating = 'Hot'; } } }" };
    const r = await traceTrigger(trig("CfgT", "trigger CfgT on Account (before insert) { Cfg.run(Trigger.new); }"), "before", { fetchBodies: fetcher(classes) });
    assert.deepEqual(r.writes.map((w) => w.field), ["Account.Rating"]);
  });

  test("settings bookkeeping alone gives no story", async () => {
    const classes = { Cfg: "public class Cfg { public static void run() { Rule__mdt m = new Rule__mdt(); m.Label__c = 'x'; } }" };
    const s = await story(trig("Cfg", "trigger CfgT on Account (before insert) { Cfg.run(); }"), "before", classes);
    assert.equal(s, null);
  });
});
describe("settings: rules admins set up in custom metadata", () => {
  // Shaped like what getSettingsRecords returns (our own made-up records)
  const result = {
    objectKeys: ["Invoice__c", "01I000000000001"],
    types: [
      {
        typeName: "Rollup__mdt",
        typeLabel: "Rollup",
        records: [
          { DeveloperName: "InvoiceTotal", MasterLabel: "Invoice Total", CalcItem__c: "Invoice__c",
            RollupFieldOnCalcItem__c: "Invoice__c.Amount__c", LookupObject__c: "Account",
            RollupFieldOnLookupObject__c: "Account.Invoiced_Total__c", LookupFieldOnCalcItem__c: "Invoice__c.Account__c",
            RollupOperation__c: "SUM", IsDisabled__c: false, RollupControl__c: "m0BdL00001Q3NyMUAV" },
          { DeveloperName: "OldCount", MasterLabel: "Old Count", CalcItemText__c: "Invoice__c",
            LookupObjectText__c: "Account", RollupFieldOnLookupObjectText__c: "Invoice_Count__c",
            RollupOperation__c: "COUNT", IsDisabled__c: true, CalcItemWhereClause__c: "Status__c = 'Paid'" },
          { DeveloperName: "Unrelated", MasterLabel: "Unrelated", CalcItem__c: "Opportunity",
            RollupFieldOnCalcItem__c: "Opportunity.Amount", LookupObject__c: "Account", RollupOperation__c: "MAX" },
        ],
      },
      {
        typeName: "Routing_Rule__mdt",
        typeLabel: "Routing Rule",
        fieldLabels: { Target_Object__c: "Target Object", Queue__c: "Queue", Active__c: "Active" },
        records: [{ DeveloperName: "R1", MasterLabel: "Big invoices", Target_Object__c: "Invoice__c", Queue__c: "Finance", Active__c: true }],
      },
    ],
  };

  test("finds the custom metadata types the code touches", () => {
    const trace = { facts: [
      { type: "fieldWrite", object: "Rollup__mdt" }, { type: "soql", object: "Account" },
      { type: "settingsRead", object: "Routing_Rule__mdt" }, { type: "soql", object: "rollup__mdt" },
    ] };
    assert.deepEqual(settingsTypesOf(trace), ["Rollup__mdt", "Routing_Rule__mdt"]);
    const src = "public class R { void go() { Map<String, Routing_Rule__mdt> m = Routing_Rule__mdt.getAll(); } }";
    assert.ok(extractFacts(src).facts.some((f) => f.type === "settingsRead" && f.object === "Routing_Rule__mdt"));
  });

  test("roll-up rules become a sentence with a worked example; unrelated records are left out", () => {
    const [rollup] = explainSettings(result);
    assert.equal(rollup.kind, "rollup");
    assert.equal(rollup.total, 3);
    assert.equal(rollup.rules.length, 2, "only the records that mention Invoice__c");
    const [active, off] = rollup.rules;
    assert.equal(active.title, "Invoice Total");
    assert.equal(active.text, "Keeps Invoiced Total on the Account up to date: the total of Amount across its Invoice records (linked by Account).");
    assert.equal(active.example, "Example: an Account with 3 Invoice records whose Amount is 100, 200 and 300 gets Invoiced Total = 100 + 200 + 300 = 600.");
    assert.equal(off.disabled, true, "turned-off rules come last");
    assert.ok(off.text.includes("counting only records where Status is “Paid”"), off.text);
    assert.equal(readableWhere("ParentApplication__r.Name = 'Parent' AND Amount__c >= 10 AND Owner.Name != null"),
      "Parent Application's Name is “Parent” and Amount is at least 10 and Owner's Name is filled in");
  });

  test("other custom metadata is listed field by field; purpose counts active rules", () => {
    const explained = explainSettings(result);
    const routing = explained[1];
    assert.equal(routing.kind, "generic");
    assert.deepEqual(routing.rules.map((r) => r.text), ["Target Object: Invoice__c; Queue: Finance; Active: yes."]);
    assert.equal(settingsPurpose([explained[0]], { phase: "after", objectLabel: "Invoice" }),
      "After an Invoice is saved, it recalculates roll-up values on related records, following 1 rule admins set up.");
    assert.equal(settingsPurpose(explained, { phase: "before", objectLabel: "Invoice" }),
      "Before an Invoice is saved, it follows 2 rules admins set up in custom metadata.");
    assert.equal(settingsPurpose([], { phase: "after" }), "");
  });
});
describe("field story: where a field is used, and can it be deleted", () => {
  const sources = [
    { name: "InvoiceTrigger", kind: "trigger", triggerObject: "Invoice__c",
      body: "trigger InvoiceTrigger on Invoice__c (before insert) {\n  for (Invoice__c i : Trigger.new) {\n    i.Status__c = 'Draft';\n  }\n}" },
    { name: "InvoiceReport", kind: "class",
      body: "public class InvoiceReport {\n  // Status__c is mentioned in a comment only here\n  public static List<Invoice__c> open() {\n    return [SELECT Id FROM Invoice__c WHERE Status__c = 'Open'];\n  }\n}" },
    { name: "InvoiceHelper", kind: "class",
      body: "public class InvoiceHelper {\n  public static String label(Invoice__c inv) {\n    return inv.Status__c + '!';\n  }\n}" },
    { name: "OrderSync", kind: "class",
      body: "public class OrderSync {\n  public static void go(Order__c o) {\n    o.Status__c = 'Sent';\n  }\n}" },
    { name: "InvoiceTests", kind: "class",
      body: "@IsTest\nprivate class InvoiceTests {\n  @IsTest static void t() {\n    Invoice__c i = new Invoice__c(Status__c = 'Draft');\n  }\n}" },
    { name: "Unrelated", kind: "class", body: "public class Unrelated { void x() { /* Status__c */ } }" },
  ];
  const field = { apiName: "Status__c", label: "Status", custom: true };
  const usage = () => findFieldUsage({
    objectApiName: "Invoice__c", field, sources,
    objectFields: [
      { apiName: "Status__c", label: "Status" },
      { apiName: "Is_Open__c", label: "Is Open", formula: "ISPICKVAL(Status__c, 'Open')" },
      { apiName: "Total__c", label: "Total", formula: "Amount__c * 2" },
    ],
  });

  test("comments are blanked without moving lines", () => {
    assert.equal(stripComments("a // x\n/* y\nz */ b"), "a     \n    \n     b");
  });

  test("finds Apex uses with a certainty, and formulas on the object", () => {
    const u = usage();
    const by = Object.fromEntries(u.apex.map((a) => [a.name, a]));
    assert.deepEqual(by.InvoiceTrigger.writes, [3]);
    assert.equal(by.InvoiceTrigger.certainty, "sure");
    assert.deepEqual(by.InvoiceReport.queries, [4]);
    assert.deepEqual(by.InvoiceReport.lines.map((l) => l.line), [4], "the comment line is not a hit");
    assert.equal(by.InvoiceHelper.certainty, "likely", "names Invoice__c but the parser saw no write or query");
    assert.equal(by.OrderSync.certainty, "maybe", "same field name on another object");
    assert.equal(by.InvoiceTests.isTest, true);
    assert.equal(by.Unrelated, undefined, "only mentioned in a comment");
    assert.deepEqual(u.apex.map((a) => a.name), ["InvoiceTrigger", "InvoiceReport", "InvoiceTests", "InvoiceHelper", "OrderSync"]);
    assert.deepEqual(u.formulas, [{ apiName: "Is_Open__c", label: "Is Open" }]);
  });

  test("verdict: blocked while code, tests or formulas refer to it", () => {
    const v = fieldVerdict({ field, usage: usage(), values: { count: 1200 }, flows: [{ label: "Invoice Defaults", active: true }], objectLabel: "Invoice" });
    assert.equal(v.level, "blocked");
    assert.ok(v.reasons[0].startsWith("3 Apex classes and triggers use it: InvoiceTrigger, InvoiceReport, InvoiceHelper."), v.reasons[0]);
    assert.ok(v.reasons[1].includes("InvoiceTests"));
    assert.ok(v.reasons[2].startsWith("1 formula field on Invoice uses it: Is Open."), v.reasons[2]);
    assert.ok(v.data.startsWith("1,200 Invoice records have a value in Status."), v.data);
    assert.ok(v.unchecked[0].includes("Invoice Defaults"));
  });

  test("verdict: caution when nothing is found, never an all-clear", () => {
    const empty = { apex: [], formulas: [], scanned: 10 };
    const v = fieldVerdict({ field: { ...field, externalId: true }, usage: empty, values: { count: 0 }, objectLabel: "Invoice" });
    assert.equal(v.level, "caution");
    assert.ok(v.headline.startsWith("No Apex code or formula on Invoice uses Status."));
    assert.equal(v.data, "No Invoice records have a value in Status, so no data would be lost.");
    assert.ok(v.reasons[0].includes("an external ID"));
    assert.ok(v.unchecked.length >= 3);

    const maybeOnly = { apex: [{ name: "OrderSync", certainty: "maybe", isTest: false }], formulas: [] };
    assert.ok(fieldVerdict({ field, usage: maybeOnly, objectLabel: "Invoice" }).reasons[0].includes("OrderSync"));
  });

  test("with the Tooling connection: flows and validation rules block, layouts don't, nothing found is 'clear'", () => {
    const deps = { connected: true, items: [
      { type: "Flow", name: "Invoice_Defaults" },
      { type: "ValidationRule", name: "Invoice__c.Status_Required" },
      { type: "ApexClass", name: "InvoiceReport" },          // already found by our own search: not repeated
      { type: "Layout", name: "Invoice__c-Invoice Layout" },
    ] };
    const none = { apex: [], formulas: [], scanned: 5 };
    const v = fieldVerdict({ field, usage: none, dependencies: deps, objectLabel: "Invoice" });
    assert.equal(v.level, "blocked");
    assert.deepEqual(v.reasons, [
      "1 flow uses it: Invoice_Defaults.",
      "1 validation rule uses it: Invoice__c.Status_Required.",
      "1 Apex class uses it: InvoiceReport.",
      "It's on 1 page layout (Invoice__c-Invoice Layout). Salesforce removes it from them when the field is deleted.",
    ]);
    assert.ok(!v.unchecked.some((u) => u.startsWith("Flows")), "flows are checked now");

    const usageWithApex = { apex: [{ name: "InvoiceReport", certainty: "sure", isTest: false }], formulas: [] };
    const v2 = fieldVerdict({ field, usage: usageWithApex, dependencies: deps, objectLabel: "Invoice" });
    assert.equal(v2.reasons.filter((r) => r.includes("InvoiceReport")).length, 1, "told once");

    const clear = fieldVerdict({ field, usage: none, dependencies: { connected: true, items: [{ type: "Layout", name: "L" }] }, objectLabel: "Invoice" });
    assert.equal(clear.level, "clear");
    assert.ok(clear.headline.startsWith("Nothing in Salesforce uses Status"));
    assert.equal(fieldVerdict({ field, usage: none, dependencies: { connected: false, items: [] } }).level, "caution");
  });

  test("standard and managed fields can't be deleted", () => {
    const none = { apex: [], formulas: [] };
    assert.equal(fieldVerdict({ field: { apiName: "Industry", label: "Industry", custom: false }, usage: none }).level, "cannot");
    const managed = fieldVerdict({ field: { apiName: "acme__Score__c", label: "Score", custom: true, namespacePrefix: "acme" }, usage: none });
    assert.equal(managed.level, "cannot");
    assert.ok(managed.headline.includes("acme managed package"));
  });

  test("standard field text hits only count when the parser confirms them", () => {
    const u = findFieldUsage({
      objectApiName: "Account", field: { apiName: "Name", custom: false },
      sources: [
        { name: "A", kind: "class", body: "public class A { void x(Account a) { a.Name = 'X'; } }" },
        { name: "B", kind: "class", body: "public class B { void x(Contact c) { String n = c.Name; } }" },
      ],
    });
    assert.deepEqual(u.apex.map((a) => a.name), ["A"]);
  });

  test("strings are blanked without moving anything; escaped quotes stay inside the string", () => {
    assert.equal(stripStrings("a = 'x.Status__c'; b = 'it\\'s';"), "a = '           '; b = '     ';");
    assert.equal(stripStrings("[SELECT Id FROM X WHERE S = 'Open']"), "[SELECT Id FROM X WHERE S = '    ']");
  });

  test("a name that only appears inside text is a softer 'string' hit, not a use", () => {
    const u = findFieldUsage({
      objectApiName: "Invoice__c", field,
      sources: [
        { name: "InvoiceReportTest", kind: "class",
          body: `@IsTest
private class InvoiceReportTest {
  @IsTest static void t() {
    Object p = find('Invoice__c.Status__c');
  }
}` },
        { name: "DynamicInvoices", kind: "class",
          body: `public class DynamicInvoices {
  public static List<SObject> open() {
    return Database.query('SELECT Id FROM Invoice__c WHERE Status__c = \\'Open\\'');
  }
}` },
        { name: "Mixed", kind: "class",
          body: `public class Mixed {
  static String s(Invoice__c i) {
    String note = 'Status__c changed';
    return i.Status__c;
  }
}` },
      ],
    });
    const by = Object.fromEntries(u.apex.map((x) => [x.name, x]));
    assert.equal(by.InvoiceReportTest.certainty, "string");
    assert.equal(by.DynamicInvoices.certainty, "string", "a dynamic query is text too");
    assert.deepEqual(by.DynamicInvoices.lines.map((l) => l.inString), [true]);
    assert.equal(by.Mixed.certainty, "likely", "real code wins");
    assert.deepEqual(by.Mixed.lines.map((l) => [l.line, l.inString]), [[3, true], [4, false]]);
    assert.deepEqual(u.apex.map((x) => x.name), ["Mixed", "DynamicInvoices", "InvoiceReportTest"], "text-only hits come last");

    const v = fieldVerdict({ field, usage: { apex: u.apex.filter((x) => x.certainty === "string"), formulas: [] },
      objectLabel: "Invoice", dependencies: { connected: true, items: [] } });
    assert.equal(v.level, "caution", "text never blocks a delete, but it isn't an all-clear either");
    assert.ok(v.headline.includes("only inside text"), v.headline);
    assert.ok(v.reasons.some((r) => /2 Apex classes and triggers mention Status__c only inside text/.test(r) && /DynamicInvoices/.test(r)), v.reasons.join("\n"));

    const std = findFieldUsage({ objectApiName: "Account", field: { apiName: "Name", custom: false },
      sources: [{ name: "Q", kind: "class", body: "public class Q { String q = 'SELECT Name FROM Account'; }" }] });
    assert.deepEqual(std.apex, [], "standard fields still keep only parser-confirmed hits");
  });
});
describe("formulas: validation rules in plain English", () => {
  const ex = (f, labels) => explainFormula(f, { fieldLabels: labels });

  test("ANDs, picklists and blanks", () => {
    assert.equal(ex("AND(ISPICKVAL(StageName, 'Closed Won'), ISBLANK(NextStep))", { StageName: "Stage" }),
      "Stage is “Closed Won” and Next Step is blank");
    assert.equal(ex("ISBLANK(CloseDate) && ISPICKVAL(StageName,'Closed Won')"), "Close Date is blank and Stage Name is “Closed Won”");
  });

  test("NOT flips the wording instead of saying 'not'", () => {
    assert.equal(ex("NOT(ISBLANK(Website)) && NOT(BEGINS(Website, 'http'))"), "Website is filled in and Website doesn't start with “http”");
    assert.equal(ex("NOT(AND(Amount > 0, IsActive__c))"), "Amount is at most 0 or Is Active is not ticked");
  });

  test("comparisons, changes, OR groups and numbers", () => {
    assert.equal(ex("FSL__ColorLevel__c < 4 || FSL__ColorLevel__c > 15"), "Color Level is less than 4 or Color Level is more than 15");
    assert.equal(ex("AND(ISCHANGED(Rating), ISPICKVAL(Rating, 'Hot'), AnnualRevenue < 1000000)"),
      "Rating is changed, Rating is “Hot” and Annual Revenue is less than 1,000,000");
    assert.equal(ex("AND(OR(ISPICKVAL(Type,'A'), ISPICKVAL(Type,'B')), Amount = null)"), "(Type is “A” or Type is “B”) and Amount is blank");
    assert.equal(ex("PRIORVALUE(Amount) > Amount"), "the old Amount is more than Amount");
  });

  test("cross-object fields, $User and unknown functions", () => {
    assert.equal(ex("Account.Owner.IsActive = false"), "Account's Owner's Is Active is false");
    assert.equal(ex("Parent__r.Status__c <> 'Open'"), "Parent's Status is not “Open”");
    assert.equal(ex("$Profile.Name <> 'System Administrator'"), "the user's profile is not “System Administrator”");
    assert.equal(ex("$Permission.Can_Edit_Closed"), "the user has the Can Edit Closed permission");
    assert.equal(ex("HYPERLINK(Website, Name) = ''"), "HYPERLINK(Website, Name) is “”");
  });

  test("a whole rule: sentence, message and where it shows", () => {
    const v = explainValidationRule(
      { name: "Next_Step", active: true, formula: "AND(ISPICKVAL(StageName,'Negotiation/Review'), ISBLANK(NextStep))", errorMessage: "Add a next step first.", errorDisplayField: "NextStep" },
      { fieldLabels: { StageName: "Stage", NextStep: "Next Step" }, objectLabel: "Opportunity" });
    assert.equal(v.sentence, "Stops saving an Opportunity when Stage is “Negotiation/Review” and Next Step is blank.");
    assert.equal(v.message, "Add a next step first.");
    assert.equal(v.shownAt, "Next Step");
    assert.equal(explainValidationRule({ formula: "AND(", errorMessage: "x" }).readable, false);
    assert.equal(explainValidationRule({ formula: "1=1" }).shownAt, "the top of the page");
  });
});
describe("flow explainer", () => {
  const caseFlow = {
    start: { object: "Case", triggerType: "RecordAfterSave", recordTriggerType: "Create", filterLogic: "and",
      filters: [{ field: "Priority", operator: "EqualTo", value: { stringValue: "High" } }],
      connector: { targetReference: "Is_Outage" } },
    decisions: [{ name: "Is_Outage", label: "Is Outage?", defaultConnectorLabel: "Not an outage",
      defaultConnector: { targetReference: "Create_Follow_Up_Task" },
      rules: [{ name: "Outage", label: "Outage", conditionLogic: "and",
        conditions: [{ leftValueReference: "$Record.Subject", operator: "Contains", rightValue: { stringValue: "outage" } }],
        connector: { targetReference: "Create_Outage_Task" } }] }],
    recordCreates: [
      { name: "Create_Follow_Up_Task", label: "Create Follow-Up Task", object: "Task", inputAssignments: [
        { field: "Subject", value: { stringValue: "Follow up" } }, { field: "WhatId", value: { elementReference: "$Record.Id" } }] },
      { name: "Create_Outage_Task", label: "Create Outage Task", object: "Task", inputAssignments: [
        { field: "Priority", value: { stringValue: "High" } }, { field: "OwnerId", value: { elementReference: "$User.Id" } }] },
    ],
  };

  test("trigger, entry conditions, decision branches and creates", () => {
    const r = explainFlow(caseFlow, { objectLabel: "Case" });
    assert.equal(r.when, "Runs after a Case is created.");
    assert.equal(r.entry, "Only when Priority is “High”.");
    assert.equal(r.purpose, "After a Case is created, it creates Task records.");
    const texts = r.steps.map((s) => `${s.depth}:${s.text}`);
    assert.deepEqual(texts, [
      "0:Checks “Is Outage?”:",
      "1:When Subject contains “outage” (“Outage”):",
      "2:Creates a Task: Priority “High” and Owner the running user.",
      "1:Otherwise (“Not an outage”):",
      "2:Creates a Task: Subject “Follow up” and linked to this Case.",
    ]);
    assert.deepEqual(r.writes, []);
  });

  test("before-save field updates, branches that meet again, labels from describe", () => {
    const flow = {
      start: { object: "Opportunity", triggerType: "RecordBeforeSave", recordTriggerType: "CreateAndUpdate", connector: { targetReference: "Check" } },
      decisions: [{ name: "Check", label: "Big deal?", defaultConnector: { targetReference: "Set_Step" },
        rules: [{ name: "Big", label: "Big", conditionLogic: "and",
          conditions: [{ leftValueReference: "$Record.Amount", operator: "GreaterThanOrEqualTo", rightValue: { numberValue: 100000 } },
            { leftValueReference: "$Record.NextStep", operator: "IsNull", rightValue: { booleanValue: true } }],
          connector: { targetReference: "Mark_Big" } }] }],
      assignments: [{ name: "Mark_Big", label: "Mark big", connector: { targetReference: "Set_Step" },
        assignmentItems: [{ assignToReference: "$Record.Probability", operator: "Assign", value: { numberValue: 20 } }] }],
      recordUpdates: [{ name: "Set_Step", label: "Set step", inputReference: "$Record",
        inputAssignments: [{ field: "NextStep", value: { stringValue: "Call" } }] }],
    };
    const r = explainFlow(flow, { objectLabel: "Opportunity", fieldLabels: { NextStep: "Next Step" } });
    assert.equal(r.when, "Runs before a Opportunity is created or updated.".replace("a Opp", "an Opp"));
    assert.deepEqual(r.steps.map((s) => `${s.depth}:${s.text}`), [
      "0:Checks “Big deal?”:",
      "1:When Amount is at least 100,000 and Next Step is blank (“Big”):",
      "2:Sets Probability to 20.",
      "1:Otherwise (“Default”):",
      "2:nothing more happens here.",
      "0:Sets Next Step to “Call”.",
    ]);
    assert.deepEqual(r.writes.map((w) => w.field), ["Probability", "NextStep"]);
    assert.equal(r.purpose, "Before an Opportunity is created or updated, it fills in Probability and Next Step.");
  });

  test("related updates, lookups, loops, errors and formula entry", () => {
    const flow = {
      start: { object: "Account", triggerType: "RecordAfterSave", recordTriggerType: "Update",
        filterFormula: "ISCHANGED({!$Record.Rating})", connector: { targetReference: "Find" } },
      recordLookups: [{ name: "Find", label: "Find contacts", object: "Contact", getFirstRecordOnly: false,
        filters: [{ field: "AccountId", operator: "EqualTo", value: { elementReference: "$Record.Id" } }], connector: { targetReference: "Each" } }],
      loops: [{ name: "Each", collectionReference: "Find", nextValueConnector: { targetReference: "Note" }, noMoreValuesConnector: { targetReference: "Upd" } }],
      assignments: [{ name: "Note", connector: { targetReference: "Each" },
        assignmentItems: [{ assignToReference: "Names", operator: "Add", value: { elementReference: "Each.LastName" } }] }],
      variables: [{ name: "Names" }],
      recordUpdates: [{ name: "Upd", label: "Upd", object: "Opportunity", connector: { targetReference: "Stop" },
        filters: [{ field: "AccountId", operator: "EqualTo", value: { elementReference: "$Record.Id" } }],
        inputAssignments: [{ field: "Description", value: { stringValue: "Rating changed" } }] }],
      customErrors: [{ name: "Stop", customErrorMessages: [{ errorMessage: "No!" }] }],
    };
    const r = explainFlow(flow, { objectLabel: "Account" });
    assert.match(r.entry, /^Only when Rating /);
    assert.deepEqual(r.steps.map((s) => `${s.depth}:${s.text}`), [
      "0:Looks up Contact records where Account is this Account.",
      "0:For each item in the Contact found by “Find contacts”:",
      "1:Adds the current item's Last Name to the variable Names.",
      "0:Updates Opportunity records where Account is this Account: Description “Rating changed”.",
      "0:Stops the save with “No!”.",
    ]);
    assert.deepEqual(r.writes, [{ object: "Opportunity", field: "Description", onRecord: false }]);
    assert.equal(r.purpose, "After an Account is updated, it updates Opportunity records and can stop the save.");
  });
});

test("flow: other objects' fields don't borrow this object's labels; ' ID' is dropped", () => {
  const r = explainFlow({
    start: { object: "Case", triggerType: "RecordAfterSave", recordTriggerType: "Create", connector: { targetReference: "T" },
      filters: [{ field: "OwnerId", operator: "IsNull", value: { booleanValue: false } }] },
    recordCreates: [{ name: "T", object: "Task", inputAssignments: [{ field: "Status", value: { stringValue: "Open" } }] }],
  }, { objectLabel: "Case", fieldLabels: { OwnerId: "Owner ID", Status: "Case Status" } });
  assert.equal(r.entry, "Only when Owner is filled in.");
  assert.equal(r.steps[0].text, "Creates a Task: Status “Open”.");
});

describe("reports that use a field", () => {
  test("token styles: custom fields, legacy standard names, summaries, parents", () => {
    assert.equal(matchToken("Contact.Languages__c", "ContactList", "Contact", "Languages__c"), "sure");
    assert.equal(matchToken("Account.Languages__c", "ContactList", "Contact", "Languages__c"), null, "another object's field");
    assert.equal(matchToken("Opportunity.Primary__r.Languages__c", "X__c", "Contact", "Languages__c"), "maybe");
    assert.equal(matchToken("AMOUNT", "Opportunity", "Opportunity", "Amount"), "likely");
    assert.equal(matchToken("s!AMOUNT", "Opportunity", "Opportunity", "Amount"), "likely");
    assert.equal(matchToken("AMOUNT", "ContactList", "Opportunity", "Amount"), null, "legacy names only count on the object's own report type");
    assert.equal(matchToken("NEXT_STEP", "Opportunity", "Opportunity", "NextStep"), "likely");
    assert.equal(matchToken("CLOSED", "Opportunity", "Opportunity", "IsClosed"), "likely");
    assert.equal(matchToken("OPPORTUNITY_NAME", "Opportunity", "Opportunity", "Name"), "likely");
    assert.equal(matchToken("ACCOUNT.NAME", "ContactList", "Account", "Name"), "sure");
    assert.equal(matchToken("ACCOUNT_NAME", "Opportunity", "Account", "Name"), "likely");
    assert.equal(matchToken("ACCOUNT.NAME", "ContactList", "Contact", "Name"), null);
    assert.equal(matchToken("WorkCapacityAvailability.ServiceTerritory.Name", "X", "ServiceTerritory", "Name"), "sure");
  });

  test("hits name the report, its API name and every place the field appears", () => {
    const reports = [
      { id: "00O1", name: "Nw Contacts by Language", developerName: "Nw_Contacts_by_Language", folderName: "Org Narrator Demo", format: "Tabular" },
      { id: "00O2", name: "Nw Open Pipeline by Stage", developerName: "Nw_Open_Pipeline_by_Stage", folderName: "Org Narrator Demo", format: "Summary" },
      { id: "00O3", name: "Secret", developerName: "Secret", folderName: "Private" },
    ];
    const definitions = {
      "00O1": { reportType: "ContactList", reportTypeLabel: "Contacts & Accounts", places: [
        { kind: "column", token: "FIRST_NAME", label: "First Name" },
        { kind: "column", token: "Contact.Languages__c", label: "Languages" },
        { kind: "filter", token: "Contact.Languages__c", detail: "notEqual " } ] },
      "00O2": { reportType: "Opportunity", places: [
        { kind: "column", token: "AMOUNT", label: "Amount" },
        { kind: "grouping", token: "STAGE_NAME", label: "Stage" },
        { kind: "summary", token: "s!AMOUNT" } ] },
      "00O3": { error: "You don't have sufficient privileges to perform this operation." },
    };
    const langs = findReportUsage({ objectApiName: "Contact", field: { apiName: "Languages__c" }, reports, definitions });
    assert.equal(langs.checked, 2);
    assert.equal(langs.unreadable.length, 1);
    assert.equal(langs.hits.length, 1);
    const hit = langs.hits[0];
    assert.equal(hit.developerName, "Nw_Contacts_by_Language");
    assert.equal(hit.certainty, "sure");
    assert.deepEqual(hit.places.map((p) => p.text), ["shown as a column", "filters the report (notEqual)"]);
    const amount = findReportUsage({ objectApiName: "Opportunity", field: { apiName: "Amount" }, reports, definitions });
    assert.deepEqual(amount.hits.map((h) => h.name), ["Nw Open Pipeline by Stage"]);
    assert.deepEqual(amount.hits[0].places.map((p) => p.text), ["shown as a column", "summarised (sum)"]);
  });

  test("the delete verdict mentions reports and stops listing them as unchecked", () => {
    const usage = { apex: [], formulas: [], scanned: 0 };
    const field = { apiName: "Languages__c", label: "Languages", custom: true };
    const reports = { checked: 40, unreadable: [{}], hits: [{ name: "Nw Contacts by Language" }] };
    const v = fieldVerdict({ field, usage, objectLabel: "Contact", dependencies: { connected: true, items: [] }, reports });
    assert.equal(v.level, "clear", "reports don't stop a delete");
    assert.ok(v.reasons.some((r) => /used in 1 report \(Nw Contacts by Language\)/.test(r)), v.reasons.join("\n"));
    assert.ok(v.unchecked.some((u) => /reports were checked: 40 you can open, 1 you can't/.test(u)), v.unchecked.join("\n"));
    assert.ok(!v.unchecked.some((u) => /^Reports,/.test(u)));
    const std = fieldVerdict({ field: { apiName: "Amount", label: "Amount", custom: false }, usage, objectLabel: "Opportunity", reports });
    assert.deepEqual(std.reasons, ["It's used in 1 report (Nw Contacts by Language)."], "no talk of deleting a standard field");
  });
});
