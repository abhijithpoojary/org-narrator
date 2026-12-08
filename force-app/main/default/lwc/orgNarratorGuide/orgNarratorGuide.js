import { LightningElement, api } from 'lwc';
import { loadScript } from 'lightning/platformResourceLoader';
import APEX_NARRATOR from '@salesforce/resourceUrl/ApexNarrator';
import getInventory from '@salesforce/apex/OrgNarratorGuide.getInventory';
import getToolingMetadata from '@salesforce/apex/OrgNarratorGuide.getToolingMetadata';
import getObjectAutomation from '@salesforce/apex/OrgNarratorController.getObjectAutomation';
import getClassBodies from '@salesforce/apex/OrgNarratorController.getClassBodies';
import getValidationRules from '@salesforce/apex/OrgNarratorTooling.getValidationRules';
import getFlowMetadata from '@salesforce/apex/OrgNarratorTooling.getFlowMetadata';
import getFieldOptions from '@salesforce/apex/OrgNarratorFieldController.getFieldOptions';
import getAreaMap from '@salesforce/apex/OrgNarratorGuide.getAreaMap';
import saveAreaMap from '@salesforce/apex/OrgNarratorGuide.saveAreaMap';
import polish from '@salesforce/apex/OrgNarratorEinstein.polish';

/**
 * The org guide: every automation in the org, connected into business processes, for an admin
 * who is new to the org. Built in the browser, one object at a time (nothing leaves the org).
 * The engine (orgGuide.mjs) does the connecting and the writing; this component gathers the facts.
 */

const CLASS_BATCH = 50;     // getClassBodies accepts at most 50 names
const FLOW_BATCH = 30;      // getFlowMetadata reads at most 30 flow versions
const METADATA_BATCH = 40;  // getToolingMetadata reads at most 40 items
const MAX_CALL_DEPTH = 5;
const MAX_JOBS = 60;        // background job classes followed
const YIELD_EVERY_MS = 50;
const MAX_POINTS = 6;
const POLISH_BATCH = 5;     // OrgNarratorEinstein.polish takes at most 5 journeys per call

const TRIGGER_EVENTS = { insert: 'create', update: 'update', delete: 'delete' };
const RECORD_EVENTS = { Create: ['create'], Update: ['update'], CreateAndUpdate: ['create', 'update'], Delete: ['delete'] };
const FLOW_KIND_LABELS = {
    scheduled: 'Scheduled flow', event: 'Platform event flow', screen: 'Screen flow',
    process: 'Process Builder', autolaunched: 'Autolaunched flow'
};
const KIND_TONES = {
    'Apex trigger': 'violet', 'Before-save flow': 'teal', 'After-save flow': 'sky', 'Before-delete flow': 'teal',
    'Validation rule': 'amber', 'Workflow rule': 'indigo', 'Approval process': 'rose', 'Process Builder': 'indigo',
    'Scheduled flow': 'sky', 'Scheduled Apex': 'violet', 'Background job': 'violet', 'Platform event flow': 'sky',
    'Autolaunched flow': 'sky', 'Screen flow': 'teal'
};

// Kept for the page: switching views or tabs inside Org Narrator doesn't lose a built guide
let lastGuide = null;
let lastBusiness = null;
let lastPolished = {};
let lastAreaMap = {};
let lastPlurals = {};

function errorMessage(e) {
    if (!e) return 'Unknown error';
    if (Array.isArray(e.body)) return e.body.map((b) => b.message).join(', ');
    if (e.body && e.body.message) return e.body.message;
    return e.message || String(e);
}

function nextFrame() {
    return new Promise((resolve) => {
        if (document.hidden) {
            resolve();
            return;
        }
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        requestAnimationFrame(() => setTimeout(resolve, 0));
    });
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sentence = (text) => String(text || '').replace(/\.$/, '');
const lowerFirst = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const list = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

function download(component, href, filename) {
    const link = document.createElement('a');
    link.href = href;
    link.download = filename;
    link.style.display = 'none';
    component.template.querySelector('.nr-g').appendChild(link);
    link.click();
    link.remove();
}

export default class OrgNarratorGuide extends LightningElement {
    /** Org setting from the parent: polish the business guide with Einstein as soon as it's built. */
    @api einsteinAuto = false;
    /** The Einstein add-on is installed; without it the Polish button is hidden. */
    @api einsteinAvailable = false;
    engine;
    guide = lastGuide;
    business = lastBusiness;      // the business guide (businessGuide.mjs), rebuilt when areas change
    mode = 'business';           // 'business' | 'technical'
    areaMap = lastAreaMap;        // admin choices: object API name -> area
    objectPlurals = lastPlurals;  // object label -> plural label (describe)
    editingAreas = false;
    areaDraft = {};
    savingAreas = false;
    polished = lastPolished;      // journey id -> Einstein paragraph
    polishing = false;
    confirmPolish = false;
    polishText = '';
    openAreas = new Set();
    building = false;
    stopRequested = false;
    error;
    progressText = '';
    progressDetail = '';
    progressDone = 0;
    progressTotal = 0;
    filter = '';
    openProcesses = new Set();
    keySeq = 0;

    classCache = new Map();
    lastYield = 0;

    /** A guide built earlier on this page: load the engine again for downloads, areas and Einstein. */
    async connectedCallback() {
        if (this.guide && !this.engine) {
            try {
                await loadScript(this, APEX_NARRATOR);
                this.engine = window.ApexNarrator;
            } catch (e) {
                this.error = errorMessage(e);
            }
        }
    }

    nextKey() {
        this.keySeq += 1;
        return `g${this.keySeq}`;
    }

    // ---------- build ----------

    handleStop() {
        this.stopRequested = true;
        this.progressText = 'Stopping: finishing the current object…';
    }

    async handleBuild() {
        if (this.building) return;
        this.building = true;
        this.stopRequested = false;
        this.error = undefined;
        this.classCache = new Map();
        const notes = [];
        const automations = [];
        const objectLabels = {};
        this.objectPlurals = {};
        lastPlurals = this.objectPlurals;
        try {
            if (!this.engine) {
                await loadScript(this, APEX_NARRATOR);
                this.engine = window.ApexNarrator;
            }
            this.setProgress('Finding every automation in the org', '', 0, 1);
            const inv = await getInventory();
            if (inv.toolingState !== 'connected') {
                notes.push(`Flows, validation rules and workflow rules need the Tooling API connection (${inv.toolingMessage || inv.toolingState}). Connect it in your personal settings, then build the guide again.`);
            }
            if (inv.packagedFlows || inv.packagedTriggers) {
                notes.push(`${plural(inv.packagedFlows, 'flow')} and ${plural(inv.packagedTriggers, 'trigger')} come from installed packages and aren't described here.`);
            }
            const workflow = await this.readWorkflow(inv, notes);

            // Objects, one at a time
            const total = inv.objects.length + (inv.flows.length ? 1 : 0) + 1;
            let done = 0;
            for (const obj of inv.objects) {
                if (this.stopRequested) break;
                objectLabels[obj.apiName] = obj.label;
                if (obj.pluralLabel) this.objectPlurals[obj.label] = obj.pluralLabel;
                this.setProgress(`Reading ${obj.label}`, '', done, total);
                await nextFrame();
                try {
                    automations.push(...await this.readObject(obj, workflow, inv.toolingState === 'connected', notes));
                } catch (e) {
                    notes.push(`${obj.label}: ${errorMessage(e)}`);
                }
                done += 1;
            }

            // Approval processes (their steps aren't readable from Apex)
            for (const a of inv.approvals) {
                automations.push({
                    id: `approval:${a.developerName}`,
                    kind: 'approval',
                    kindLabel: 'Approval process',
                    name: a.developerName,
                    label: a.name,
                    object: a.objectApiName,
                    objectLabel: objectLabels[a.objectApiName],
                    start: { type: 'approval', object: a.objectApiName },
                    purpose: a.description || 'It has no description.',
                    points: ['Its entry criteria, approvers and actions are in Setup → Approval Processes.'],
                    links: {},
                    active: a.active
                });
            }

            // Flows that don't run on a record save
            if (inv.flows.length && !this.stopRequested) {
                this.setProgress('Reading other flows', `${plural(inv.flows.length, 'flow')}`, done, total);
                automations.push(...await this.readOtherFlows(inv.flows, objectLabels, notes));
                done += 1;
            }

            // Background and scheduled Apex jobs, followed from what started them
            if (!this.stopRequested) {
                this.setProgress('Following background jobs', '', done, total);
                automations.push(...await this.readJobs(inv.scheduledClasses, automations, notes));
            }
            if (this.stopRequested) notes.unshift('The guide was stopped before every object was read, so it is incomplete.');

            this.guide = this.engine.buildOrgGuide({ automations, objectLabels, notes, generatedAt: new Date().toISOString() });
            lastGuide = this.guide;
            this.openProcesses = new Set(this.guide.processes.slice(0, 3).map((p) => p.id));
            this.areaMap = await getAreaMap().catch(() => ({}));
            lastAreaMap = this.areaMap;
            this.polished = {};
            lastPolished = {};
            this.rebuildBusiness();
            this.openAreas = new Set(this.business.areas.slice(0, 2).map((a) => a.id));
        } catch (e) {
            this.error = errorMessage(e);
        } finally {
            this.building = false;
            this.stopRequested = false;
        }
        if (this.einsteinAuto && this.business && !this.error) this.runPolish();
    }

    setProgress(text, detail, done, total) {
        this.progressText = text;
        this.progressDetail = detail;
        this.progressDone = done;
        this.progressTotal = total;
    }

    /** One object: its triggers (traced), record-triggered flows, validation rules and workflow rules. */
    async readObject(obj, workflow, connected, notes) {
        const out = [];
        const [data, fields] = await Promise.all([
            getObjectAutomation({ objectApiName: obj.apiName }),
            getFieldOptions({ objectApiName: obj.apiName }).catch(() => [])
        ]);
        // Custom metadata types (e.g. apex-rollup's Rollup__mdt) are settings admins edit in Setup
        const label = /__mdt$/i.test(obj.apiName) ? `${data.objectLabel || obj.label} setting` : (data.objectLabel || obj.label);
        const fieldLabels = Object.fromEntries((fields || []).map((f) => [f.apiName, f.label]));
        // Triggers on a platform event (__e) run when the event is published, not when a record is saved
        const isEvent = /__e$/i.test(obj.apiName);
        const save = (events, stage) => (isEvent ? { type: 'event', object: obj.apiName } : { type: 'save', object: obj.apiName, events, stage });
        const base = { object: obj.apiName, objectLabel: label };

        // Triggers, per phase
        for (const t of data.triggers) {
            for (const phase of ['before', 'after']) {
                if (!(phase === 'before' ? t.runsBefore : t.runsAfter)) continue;
                if (this.stopRequested) return out;
                const events = [...new Set((t.events || [])
                    .filter((e) => e.startsWith(phase))
                    .map((e) => TRIGGER_EVENTS[e.split(' ')[1]])
                    .filter(Boolean))];
                if (!events.length) continue;
                const a = {
                    ...base,
                    id: `trigger:${t.name}:${phase}`,
                    kind: 'trigger',
                    kindLabel: 'Apex trigger',
                    name: t.name,
                    label: t.name,
                    start: save(events, phase === 'before' ? 2 : 4),
                    active: t.status === 'Active',
                    links: {},
                    points: []
                };
                if (t.hidden) {
                    a.managed = true;
                    a.purpose = 'Code from an installed package: Salesforce hides it, so it can\'t be explained.';
                } else {
                    this.progressDetail = `${t.name} (${phase})`;
                    await nextFrame();
                    const trace = await this.engine.traceTrigger({ name: t.name, body: t.body, events: t.events }, phase, {
                        fetchBodies: (names) => this.fetchClassBodies(names),
                        cache: this.classCache,
                        maxDepth: MAX_CALL_DEPTH,
                        onClass: (className) => this.onClass(className)
                    });
                    const summary = this.engine.summarizeTrace(trace, { phase, objectLabel: label });
                    const story = this.engine.buildStory ? this.engine.buildStory(trace, { phase, objectLabel: label }) : null;
                    a.purpose = (story && story.purpose) || summary.headline;
                    a.points = summary.points.map((p) => p.text).slice(0, MAX_POINTS);
                    a.facts = summary.points.map((p) => ({ kind: p.kind, text: p.text }));
                    const ex = story && story.examples && story.examples[0];
                    if (ex) a.example = { scenario: ex.scenario, steps: ex.steps || [] };
                    a.links = this.engine.linksFromFacts(trace.facts);
                }
                out.push(a);
            }
        }

        // Record-triggered flows
        if (data.flows.length) {
            const versionIds = data.flows.map((f) => f.activeVersionId || f.latestVersionId).filter(Boolean);
            const meta = connected && versionIds.length ? await this.flowMetadata(versionIds) : {};
            for (const f of data.flows) {
                if (f.namespacePrefix) continue; // from an installed package: counted in the notes
                const kindLabel = f.triggerType === 'RecordBeforeSave' ? 'Before-save flow'
                    : f.triggerType === 'RecordBeforeDelete' ? 'Before-delete flow' : 'After-save flow';
                const a = {
                    ...base,
                    id: `flow:${f.apiName}`,
                    kind: 'flow',
                    kindLabel,
                    name: f.apiName,
                    label: f.label,
                    start: save(RECORD_EVENTS[f.recordTriggerType] || ['create', 'update'], f.triggerType === 'RecordAfterSave' ? 6 : 1),
                    active: f.isActive,
                    links: {},
                    points: []
                };
                const json = meta[f.activeVersionId || f.latestVersionId];
                if (json) {
                    const x = this.engine.explainFlow(JSON.parse(json), { objectLabel: label, fieldLabels });
                    a.purpose = x.purpose;
                    a.entry = x.entry;
                    a.points = x.steps.filter((s) => s.depth <= 1).map((s) => s.text).slice(0, MAX_POINTS);
                    a.facts = x.steps.map((s) => ({ kind: s.kind, text: s.text }));
                    a.links = x.links;
                } else {
                    a.purpose = f.description || 'Its steps need the Tooling API connection to be read.';
                }
                out.push(a);
            }
        }

        // Validation rules
        if (connected && obj.sources.includes('validation')) {
            const rules = await getValidationRules({ objectApiName: obj.apiName }).catch(() => null);
            for (const r of (rules && rules.rules) || []) {
                if (r.namespacePrefix) continue;
                const v = this.engine.explainValidationRule(r, { fieldLabels, objectLabel: label });
                out.push({
                    ...base,
                    id: `validation:${obj.apiName}:${r.name}`,
                    kind: 'validation',
                    kindLabel: 'Validation rule',
                    name: r.name,
                    label: r.name,
                    start: save(['create', 'update'], 3),
                    purpose: v.sentence,
                    points: [r.errorMessage ? `Message: “${r.errorMessage}”` : ''].filter(Boolean),
                    message: r.errorMessage || '',
                    links: {},
                    active: r.active
                });
            }
            if (rules && rules.total > rules.rules.length) notes.push(`${label}: only the first ${rules.rules.length} of ${rules.total} validation rules were read.`);
        }

        // Workflow rules
        for (const rule of workflow.rules.filter((r) => r.objectApiName === obj.apiName)) {
            if (!rule.metadata) continue;
            const x = this.engine.explainWorkflowRule(rule.metadata, {
                objectApiName: obj.apiName, objectLabel: label, fieldLabels,
                fieldUpdates: workflow.fieldUpdates, tasks: workflow.tasks, alerts: workflow.alerts, outbound: workflow.outbound
            });
            out.push({
                ...base,
                id: `workflow:${obj.apiName}:${rule.name}`,
                kind: 'workflow',
                kindLabel: 'Workflow rule',
                name: rule.name,
                label: rule.name,
                start: save(rule.metadata.triggerType === 'onCreateOnly' ? ['create'] : ['create', 'update'], 5),
                purpose: x.purpose,
                entry: x.entry,
                points: x.steps.map((s) => s.text).slice(0, MAX_POINTS),
                facts: x.steps.map((s) => ({ kind: s.kind, text: s.text })),
                links: x.links,
                active: x.active
            });
        }
        return out;
    }

    /** Workflow rules and their actions' details (Tooling, one item per query, in batches). */
    async readWorkflow(inv, notes) {
        const result = { rules: [], fieldUpdates: {}, tasks: {}, alerts: {}, outbound: {} };
        if (!inv.workflowRules.length) return result;
        this.setProgress('Reading workflow rules', plural(inv.workflowRules.length, 'rule'), 0, 1);
        const read = async (type, items) => {
            const byId = {};
            for (let i = 0; i < items.length; i += METADATA_BATCH) {
                // eslint-disable-next-line no-await-in-loop
                const rows = await getToolingMetadata({ toolingType: type, ids: items.slice(i, i + METADATA_BATCH).map((x) => x.id) });
                rows.forEach((r) => { byId[r.id] = r; });
            }
            return byId;
        };
        try {
            const rules = await read('WorkflowRule', inv.workflowRules);
            result.rules = inv.workflowRules.map((r) => {
                const m = rules[r.id];
                return { ...r, metadata: m && m.metadata ? JSON.parse(m.metadata) : null };
            });
            const objects = new Set(inv.workflowRules.map((r) => r.objectApiName));
            const fu = await read('WorkflowFieldUpdate', inv.fieldUpdates.filter((x) => objects.has(x.objectApiName)));
            Object.values(fu).forEach((r) => { if (r.fullName && r.metadata) result.fieldUpdates[r.fullName] = JSON.parse(r.metadata); });
            const tasks = await read('WorkflowTask', inv.tasks.filter((x) => objects.has(x.objectApiName)));
            Object.values(tasks).forEach((r) => { if (r.fullName && r.metadata) result.tasks[r.fullName] = JSON.parse(r.metadata); });
            const ob = await read('WorkflowOutboundMessage', inv.outboundMessages.filter((x) => objects.has(x.objectApiName)));
            Object.values(ob).forEach((r) => { if (r.fullName && r.metadata) result.outbound[r.fullName] = (JSON.parse(r.metadata) || {}).name || r.fullName; });
            inv.alerts.forEach((a) => { result.alerts[`${a.objectApiName}.${a.name}`] = { description: a.description || a.name }; });
            const unread = result.rules.filter((r) => !r.metadata).length;
            if (unread) notes.push(`${plural(unread, 'workflow rule')} couldn't be read.`);
        } catch (e) {
            notes.push(`Workflow rules couldn't be read: ${errorMessage(e)}`);
        }
        return result;
    }

    async flowMetadata(versionIds) {
        const out = {};
        for (let i = 0; i < versionIds.length; i += FLOW_BATCH) {
            // eslint-disable-next-line no-await-in-loop
            const r = await getFlowMetadata({ versionIds: versionIds.slice(i, i + FLOW_BATCH) });
            Object.assign(out, r.metadata || {});
        }
        return out;
    }

    /** Scheduled, platform event, screen, autolaunched and Process Builder flows. */
    async readOtherFlows(flows, objectLabels, notes) {
        const meta = await this.flowMetadata(flows.map((f) => f.versionId).filter(Boolean)).catch((e) => {
            notes.push(`Flows that don't run on a record save couldn't be read: ${errorMessage(e)}`);
            return {};
        });
        return flows.map((f) => {
            const json = meta[f.versionId];
            const x = json ? this.engine.explainFlow(JSON.parse(json), { objectLabel: objectLabels[f.objectApiName] }) : null;
            const kind = x ? x.kind
                : f.processType === 'Flow' ? 'screen'
                : f.triggerType === 'Scheduled' ? 'scheduled'
                : f.triggerType === 'PlatformEvent' ? 'event'
                : f.processType === 'Workflow' ? 'process' : 'autolaunched';
            const object = (x && x.object) || f.objectApiName;
            const start = kind === 'scheduled' ? { type: 'schedule' }
                : kind === 'event' ? { type: 'event', object }
                : kind === 'screen' ? { type: 'screen' }
                : kind === 'process' && object ? { type: 'save', object, events: ['create', 'update'], stage: 6 }
                : { type: 'called' };
            return {
                id: `flow:${f.apiName}`,
                kind: 'flow',
                kindLabel: FLOW_KIND_LABELS[kind],
                name: f.apiName,
                label: f.label,
                object,
                objectLabel: objectLabels[object],
                start,
                when: x ? x.when : '',
                purpose: x ? x.purpose : (f.description || 'Its steps need the Tooling API connection to be read.'),
                entry: x ? x.entry : '',
                points: x ? x.steps.filter((s) => s.depth <= 1).map((s) => s.text).slice(0, MAX_POINTS) : [],
                facts: x ? x.steps.map((s) => ({ kind: s.kind, text: s.text })) : [],
                links: x ? x.links : {},
                active: true
            };
        });
    }

    /** Scheduled Apex and the background jobs automation starts (and the jobs they start). */
    async readJobs(scheduledClasses, automations, notes) {
        const out = [];
        const scheduled = new Set(scheduledClasses.map((c) => c.toLowerCase()));
        const queue = [...scheduledClasses];
        automations.forEach((a) => (a.links && a.links.jobs ? a.links.jobs : []).forEach((j) => queue.push(j)));
        const seen = new Set();
        while (queue.length && out.length < MAX_JOBS && !this.stopRequested) {
            const name = queue.shift();
            if (seen.has(name.toLowerCase())) continue;
            seen.add(name.toLowerCase());
            this.progressDetail = name;
            // eslint-disable-next-line no-await-in-loop
            await nextFrame();
            // eslint-disable-next-line no-await-in-loop
            const trace = await this.engine.traceTrigger(this.engine.jobEntryTrigger(name), 'after', {
                fetchBodies: (names) => this.fetchClassBodies(names),
                cache: this.classCache,
                maxDepth: MAX_CALL_DEPTH,
                onClass: (className) => this.onClass(className)
            });
            if (!trace.stats || !trace.stats.classes) continue; // code not found (e.g. a packaged class)
            const summary = this.engine.summarizeTrace(trace, { phase: 'after', objectLabel: 'record' });
            const links = this.engine.linksFromFacts(trace.facts);
            links.jobs.forEach((j) => queue.push(j));
            const isScheduled = scheduled.has(name.toLowerCase());
            const points = summary.points.map((p) => p.text);
            const what = points.length ? list(points.slice(0, 4).map((p) => lowerFirst(sentence(p)))) : 'does nothing that can be read from its code';
            out.push({
                id: `job:${name}`,
                kind: 'job',
                kindLabel: isScheduled ? 'Scheduled Apex' : 'Background job',
                name,
                label: name,
                start: isScheduled ? { type: 'schedule' } : { type: 'called' },
                purpose: `${isScheduled ? 'On its schedule' : 'In the background'}, it ${what}.`,
                points: points.slice(0, MAX_POINTS),
                facts: summary.points.map((p) => ({ kind: p.kind, text: p.text })),
                links,
                active: true
            });
        }
        if (queue.length && out.length >= MAX_JOBS) notes.push(`Only the first ${MAX_JOBS} background jobs were followed.`);
        return out;
    }

    async onClass(className) {
        this.progressDetail = `reading ${className}`;
        if (performance.now() - this.lastYield > YIELD_EVERY_MS) {
            await nextFrame();
            this.lastYield = performance.now();
        }
    }

    async fetchClassBodies(names) {
        const bodies = {};
        for (let i = 0; i < names.length; i += CLASS_BATCH) {
            // eslint-disable-next-line no-await-in-loop
            Object.assign(bodies, await getClassBodies({ classNames: names.slice(i, i + CLASS_BATCH) }));
        }
        return bodies;
    }

    // ---------- downloads ----------

    downloadWord() {
        if (!this.guide) return;
        const technical = this.engine.guideToHtml(this.guide);
        const html = this.isBusiness ? this.engine.businessToHtml(this.businessWithPolish(), { appendixHtml: technical }) : technical;
        download(this, `data:application/msword;charset=utf-8,${encodeURIComponent('﻿' + html)}`, `Org-Narrator-Org-Guide-${this.guide.generatedAt.slice(0, 10)}.doc`);
    }

    downloadMarkdown() {
        if (!this.guide) return;
        const technical = this.engine.guideToMarkdown(this.guide);
        const md = this.isBusiness ? this.engine.businessToMarkdown(this.businessWithPolish(), { appendix: technical }) : technical;
        download(this, `data:text/markdown;charset=utf-8,${encodeURIComponent(md)}`, `Org-Narrator-Org-Guide-${this.guide.generatedAt.slice(0, 10)}.md`);
    }

    // ---------- business guide ----------

    rebuildBusiness() {
        if (!this.guide || !this.engine) return;
        this.business = this.engine.buildBusinessGuide(this.guide, { areaOverrides: this.areaMap, objectPlurals: this.objectPlurals });
        lastBusiness = this.business;
    }

    businessWithPolish() {
        return {
            ...this.business,
            areas: this.business.areas.map((a) => ({ ...a, journeys: a.journeys.map((j) => ({ ...j, polished: this.polished[j.id] || '' })) }))
        };
    }

    handleMode(event) {
        this.mode = event.currentTarget.dataset.mode;
    }

    toggleArea(event) {
        const id = event.currentTarget.dataset.id;
        const next = new Set(this.openAreas);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        this.openAreas = next;
    }

    // Areas: admins rename and move objects; saved in the org (Narrator_Area__c) for everyone
    startEditAreas() {
        this.areaDraft = Object.fromEntries(this.business.objectAreas.map((o) => [o.apiName, o.area]));
        this.editingAreas = true;
    }

    cancelEditAreas() {
        this.editingAreas = false;
    }

    handleAreaInput(event) {
        this.areaDraft = { ...this.areaDraft, [event.target.dataset.api]: event.target.value };
    }

    async saveAreas() {
        const changes = {};
        for (const o of this.business.objectAreas) {
            const want = (this.areaDraft[o.apiName] || '').trim();
            if (want !== o.area) changes[o.apiName] = want; // blank: back to the automatic area
        }
        this.savingAreas = true;
        try {
            if (Object.keys(changes).length) {
                this.areaMap = await saveAreaMap({ areas: changes });
                lastAreaMap = this.areaMap;
                this.rebuildBusiness();
            }
            this.editingAreas = false;
        } catch (e) {
            this.error = `Areas couldn't be saved: ${errorMessage(e)}`;
        } finally {
            this.savingAreas = false;
        }
    }

    // Einstein (opt-in): only the guide's own text is sent, never code or records
    askPolish() {
        this.confirmPolish = true;
    }

    cancelPolish() {
        this.confirmPolish = false;
    }

    async runPolish() {
        this.confirmPolish = false;
        this.polishing = true;
        const jobs = this.business.areas.flatMap((a) => a.journeys.map((j) => ({ id: j.id, facts: this.engine.journeyFacts(j, a.name) })));
        const result = { ...this.polished };
        let failed = 0;
        try {
            for (let i = 0; i < jobs.length; i += POLISH_BATCH) {
                const batch = jobs.slice(i, i + POLISH_BATCH);
                this.polishText = `Einstein is writing: ${i} of ${plural(jobs.length, 'journey')} done`;
                // eslint-disable-next-line no-await-in-loop
                const out = await polish({ facts: batch.map((b) => b.facts) });
                out.forEach((r, k) => {
                    if (r.text) result[batch[k].id] = r.text;
                    else failed += 1;
                });
                this.polished = { ...result };
            }
            lastPolished = this.polished;
            this.polishText = failed ? `Einstein couldn't write ${plural(failed, 'journey')}; the facts are still there.` : '';
        } catch (e) {
            this.polishText = `Einstein couldn't write the guide: ${errorMessage(e)}`;
        } finally {
            this.polishing = false;
        }
    }

    clearPolish() {
        this.polished = {};
        lastPolished = {};
    }

    get showPolishNote() {
        return !!this.polishText && !this.polishing;
    }

    get isBusiness() {
        return this.mode === 'business';
    }

    get isTechnical() {
        return this.mode === 'technical';
    }

    get businessTabClass() {
        return this.isBusiness ? 'nr-g-mode is-active' : 'nr-g-mode';
    }

    get technicalTabClass() {
        return this.isTechnical ? 'nr-g-mode is-active' : 'nr-g-mode';
    }

    get showBusiness() {
        return this.hasGuide && this.isBusiness && !!this.business;
    }

    get showTechnical() {
        return this.hasGuide && this.isTechnical;
    }

    get hasPolish() {
        return Object.keys(this.polished || {}).length > 0;
    }

    get polishDisabled() {
        return this.polishing || this.editingAreas;
    }

    get businessIntro() {
        return this.business ? this.business.intro.map((text) => ({ key: this.nextKey(), text })) : [];
    }

    get toc() {
        return this.business ? this.business.areas.map((a, i) => ({
            key: a.id,
            id: a.id,
            label: `${i + 1}. ${a.name}`,
            count: plural(a.journeys.length, 'journey')
        })) : [];
    }

    get areas() {
        if (!this.business) return [];
        return this.business.areas.map((a, i) => {
            const open = this.openAreas.has(a.id);
            const rows = (arr) => (arr || []).map((text) => ({ key: this.nextKey(), text }));
            return {
                key: a.id,
                id: a.id,
                title: `${i + 1}. ${a.name}`,
                summary: a.summary,
                open,
                toggleIcon: open ? 'utility:chevrondown' : 'utility:chevronright',
                journeys: a.journeys.map((j, k) => ({
                    key: j.id,
                    anchor: j.anchor,
                    title: `${i + 1}.${k + 1}. ${j.title}`,
                    summary: j.summary,
                    polished: this.polished[j.id] || '',
                    youDo: j.youDo,
                    does: rows(j.does),
                    hasDoes: j.does.length > 0,
                    packaged: j.packaged,
                    example: j.example ? { scenario: j.example.scenario, steps: rows(j.example.steps) } : null,
                    stops: j.stops.map((s) => ({ key: this.nextKey(), text: s.text, message: s.message })),
                    hasStops: j.stops.length > 0,
                    notifies: rows(j.notifies),
                    hasNotifies: j.notifies.length > 0,
                    approvals: j.approvals.map((ap) => ({ key: this.nextKey(), text: ap.text, title: ap.title, anchor: ap.anchor })),
                    hasApprovals: j.approvals.length > 0,
                    connects: rows(j.connects),
                    hasConnects: j.connects.length > 0,
                    next: j.next.map((n) => ({ key: this.nextKey(), text: n.text, title: n.title, anchor: n.anchor, hasLink: !!n.anchor })),
                    hasNext: j.next.length > 0,
                    from: j.from.map((f) => ({ key: this.nextKey(), title: f.title, anchor: f.anchor })),
                    hasFrom: j.from.length > 0
                }))
            };
        });
    }

    get areaRows() {
        if (!this.business) return [];
        return this.business.objectAreas.map((o) => ({
            key: o.apiName,
            apiName: o.apiName,
            label: o.label,
            value: this.areaDraft[o.apiName] ?? o.area,
            chosen: !!this.areaMap[o.apiName]
        }));
    }

    get areaNamesText() {
        return this.business ? this.business.areas.map((a) => a.name).join(', ') : '';
    }

    get businessScreens() {
        return this.business ? this.business.screens.map((s) => ({ key: this.nextKey(), name: s.name, text: s.text })) : [];
    }

    get hasBusinessScreens() {
        return this.businessScreens.length > 0;
    }

    /** A link to a journey (business) or a process (technical): open its area, then scroll. */
    goToJourney(event) {
        const anchor = event.currentTarget.dataset.anchor;
        const area = this.business && this.business.areas.find((a) => a.journeys.some((j) => j.anchor === anchor) || a.id === anchor);
        if (area && !this.openAreas.has(area.id)) this.openAreas = new Set([...this.openAreas, area.id]);
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        requestAnimationFrame(() => {
            const el = this.template.querySelector(`[data-anchor="${anchor}"]`);
            if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    }

    // ---------- view ----------

    handleFilter(event) {
        this.filter = event.target.value || '';
    }

    toggleProcess(event) {
        const id = event.currentTarget.dataset.id;
        const next = new Set(this.openProcesses);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        this.openProcesses = next;
    }

    expandAll() {
        this.openProcesses = new Set(this.guide ? this.guide.processes.map((p) => p.id) : []);
    }

    collapseAll() {
        this.openProcesses = new Set();
    }

    /** A link to another process (open it) or to a building block, then scroll to it. */
    goTo(event) {
        const anchor = event.currentTarget.dataset.anchor;
        if (!anchor || !this.guide) return;
        const p = this.guide.processes.find((x) => x.anchor === anchor);
        this.filter = '';
        if (p && !this.openProcesses.has(p.id)) this.openProcesses = new Set([...this.openProcesses, p.id]);
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        requestAnimationFrame(() => {
            const el = this.template.querySelector(`[data-anchor="${anchor}"]`);
            if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    }

    get hasGuide() {
        return !!this.guide && !this.building;
    }

    get showIntro() {
        return !this.guide && !this.building;
    }

    get buildLabel() {
        return this.guide ? 'Build again' : 'Build the org guide';
    }

    get progressPct() {
        return this.progressTotal ? Math.round((this.progressDone * 100) / this.progressTotal) : 0;
    }

    get progressStyle() {
        return `width: ${Math.max(4, this.progressPct)}%`;
    }

    get progressCount() {
        return this.progressTotal > 1 ? `${this.progressDone} of ${this.progressTotal - 1} steps` : '';
    }

    get generatedText() {
        if (!this.guide) return '';
        const d = new Date(this.guide.generatedAt);
        return `Built ${d.toLocaleString()} from what you can see in Setup.`;
    }

    get overview() {
        return this.guide ? this.guide.overview.map((text) => ({ key: this.nextKey(), text })) : [];
    }

    get counts() {
        return this.guide ? this.guide.counts.map((c) => ({ key: c.label, label: c.label, n: c.n, cssClass: `nr-g-count is-${KIND_TONES[c.label] || 'indigo'}` })) : [];
    }

    get chains() {
        return this.guide ? this.guide.chains.map((c, i) => ({
            key: `c${i}`,
            steps: c.steps.map((s, j) => ({ key: `c${i}s${j}`, anchor: s.anchor, title: s.title.replace(/^When /, ''), arrow: j > 0 }))
        })) : [];
    }

    get hasChains() {
        return this.chains.length > 0;
    }

    item(it) {
        return {
            key: this.nextKey(),
            anchor: it.anchor,
            label: it.label,
            kindLabel: it.kindLabel,
            tagClass: `nr-g-tag is-${KIND_TONES[it.kindLabel] || 'indigo'}`,
            purpose: it.purpose,
            entry: it.entry,
            points: (it.points || []).map((text) => ({ key: this.nextKey(), text })),
            hasPoints: (it.points || []).length > 0,
            status: it.inactive ? 'Switched off' : it.managed ? 'Package' : '',
            cssClass: it.inactive ? 'nr-g-item is-off' : 'nr-g-item'
        };
    }

    get processes() {
        if (!this.guide) return [];
        const term = this.filter.trim().toLowerCase();
        const matches = (p) => !term || p.title.toLowerCase().includes(term)
            || p.stages.some((s) => s.items.some((it) => `${it.label} ${it.name} ${it.purpose}`.toLowerCase().includes(term)));
        return this.guide.processes.filter(matches).map((p) => {
            const open = this.openProcesses.has(p.id) || !!term;
            return {
                key: p.id,
                id: p.id,
                anchor: p.anchor,
                title: p.title,
                summary: p.summary,
                open,
                toggleIcon: open ? 'utility:chevrondown' : 'utility:chevronright',
                cssClass: `nr-g-process is-${p.kind}${open ? ' is-open' : ''}`,
                stages: p.stages.map((s) => ({ key: this.nextKey(), title: s.title, items: s.items.map((it) => this.item(it)) })),
                note: p.note,
                from: p.from.map((f) => ({ key: this.nextKey(), anchor: f.anchor, title: f.title, text: `${f.by} ${f.text}` })),
                hasFrom: p.from.length > 0,
                next: p.next.map((n) => ({ key: this.nextKey(), text: `${n.by} ${n.text}`, anchor: n.anchor, title: n.title, hasLink: !!n.anchor })),
                hasNext: p.next.length > 0
            };
        });
    }

    get processCountText() {
        if (!this.guide) return '';
        const shown = this.processes.length;
        const all = this.guide.processes.length;
        // "process" needs "es", which plural() doesn't do
        const processes = (n) => `${n} business process${n === 1 ? '' : 'es'}`;
        return shown === all ? processes(all) : `${shown} of ${processes(all)}`;
    }

    get buildingBlocks() {
        return this.guide ? this.guide.buildingBlocks.map((b) => ({
            ...this.item(b),
            usedBy: b.usedBy.length ? `Started by ${list(b.usedBy)}.` : 'Nothing in this guide starts it: a button, a page, code or an integration may.'
        })) : [];
    }

    get hasBuildingBlocks() {
        return this.buildingBlocks.length > 0;
    }

    get screens() {
        return this.guide ? this.guide.screens.map((s) => this.item(s)) : [];
    }

    get hasScreens() {
        return this.screens.length > 0;
    }

    get notes() {
        return this.guide ? this.guide.notes.map((text) => ({ key: this.nextKey(), text })) : [];
    }

    get hasNotes() {
        return this.notes.length > 0;
    }
}
