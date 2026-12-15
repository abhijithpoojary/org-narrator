// The unused-field scan, run in this browser tab (the Salesforce app runs it as Batch Apex).
// Same facts and scoring as OrgNarratorFieldScan.cls; results are kept in the browser per org
// (chrome.storage.local), never sent anywhere. The scan runs while the Org Narrator tab is open.
import { SfError, connection, describe, globalDescribe, lit, mapLimit, query, rows, toolingRows } from '../sf.js';
import { describeOne, getReportIndex } from './automation.js';
import { resolver } from './guide.js';
import { LIKELY, POSSIBLY, score } from './score.js';

const COUNTS_PER_QUERY = 40;
const MAX_CHECKBOX_QUERIES = 25;
const MAX_OTHER_COUNT_QUERIES = 10;
const MAX_LAST_VALUE_QUERIES = 15;
const MAX_HIDDEN_DEFINITIONS = 25;
const MAX_RESULTS = 3000;
const HEARTBEAT_MS = 5000;

let active = null; // { scan, results, cancelled } of the scan running in this tab

const storeKey = () => `scan:${connection().orgId}`;

async function loadStored() {
    const key = storeKey();
    const got = await chrome.storage.local.get(key);
    return got[key] || null;
}

let lastSave = 0;
async function save(state, force = false) {
    if (!force && Date.now() - lastSave < 2000) return;
    lastSave = Date.now();
    state.scan.heartbeat = Date.now();
    await chrome.storage.local.set({ [storeKey()]: { scan: state.scan, results: state.results } });
}

function publicStatus(scan) {
    if (!scan) return null;
    const out = { ...scan };
    delete out.heartbeat;
    out.running = scan.status === 'Queued' || scan.status === 'Running';
    return out;
}

/** The latest scan in this browser for this org; a "running" one whose tab was closed is marked stopped. */
async function latest() {
    if (active) return active;
    const stored = await loadStored();
    if (stored && (stored.scan.status === 'Running' || stored.scan.status === 'Queued') &&
        Date.now() - (stored.scan.heartbeat || 0) > HEARTBEAT_MS * 4) {
        stored.scan.status = 'Cancelled';
        stored.scan.finished = stored.scan.finished || new Date(stored.scan.heartbeat || Date.now()).toISOString();
        stored.scan.notes = [stored.scan.notes, 'The scan stopped because its Org Narrator tab was closed. What was scanned is kept.']
            .filter(Boolean).join('\n');
        await chrome.storage.local.set({ [storeKey()]: stored });
    }
    return stored;
}

export async function getLatestScan() {
    const s = await latest();
    return s ? publicStatus(s.scan) : null;
}

export async function getScanResults({ scanId }) {
    const s = await latest();
    if (!s || s.scan.scanId !== scanId) throw new SfError('That scan was not found.');
    const sorted = [...s.results].sort((a, b) =>
        (b.Score__c - a.Score__c) ||
        String(a.Object_Label__c).localeCompare(String(b.Object_Label__c)) ||
        String(a.Field_Label__c).localeCompare(String(b.Field_Label__c)));
    return { scan: publicStatus(s.scan), results: sorted.slice(0, MAX_RESULTS), truncated: sorted.length > MAX_RESULTS };
}

export async function cancelScan({ scanId }) {
    const s = await latest();
    if (s && s.scan.scanId === scanId && (s.scan.status === 'Queued' || s.scan.status === 'Running')) {
        s.cancelled = true;
        s.scan.status = 'Cancelled';
        s.scan.finished = new Date().toISOString();
        await save(s, true);
    }
    return getLatestScan();
}

export async function startScan({ scope }) {
    if (active && !active.cancelled) throw new SfError('A scan is already running. Wait for it to finish, or cancel it.');
    const customOnly = scope === 'custom';
    const entities = await rows(
        'SELECT QualifiedApiName FROM EntityDefinition WHERE IsApexTriggerable = true AND IsCustomizable = true ORDER BY QualifiedApiName LIMIT 2000'
    );
    let objects = entities.map((e) => e.QualifiedApiName)
        .filter((n) => !/^Narrator_/i.test(n) && (!customOnly || /__c$/i.test(n)));
    const notes = [];
    // One Tooling query lists the org's own custom fields: objects without any are skipped (each API
    // call counts against the org's daily limit), and it also names the fields this user's field-level
    // security hides, which describe and FieldDefinition leave out.
    let customFields = null;
    try {
        const names = resolver();
        customFields = new Map();
        for (const f of await toolingRows(
            'SELECT Id, DeveloperName, TableEnumOrId, Description, InlineHelpText, LastModifiedDate FROM CustomField WHERE NamespacePrefix = null', 50
        )) {
            const api = await names(f.TableEnumOrId);
            if (!api) continue;
            if (!customFields.has(api.toLowerCase())) customFields.set(api.toLowerCase(), []);
            customFields.get(api.toLowerCase()).push(f);
        }
        objects = objects.filter((o) => customFields.has(o.toLowerCase()));
    } catch (e) {
        if (e.status === 401) throw e;
        notes.push(`Every object was read, because the list of custom fields couldn't be read first (${e.message}).`);
    }
    const prev = await loadStored();
    const seq = ((prev && prev.scan.seq) || 0) + 1;
    const scan = {
        scanId: `scan-${Date.now()}`,
        seq,
        name: `SCAN-${String(seq).padStart(4, '0')}`,
        status: 'Running',
        scope: customOnly ? 'Custom objects' : 'All objects with custom fields',
        started: new Date().toISOString(),
        finished: null,
        objectsTotal: objects.length,
        objectsDone: 0,
        fieldsScanned: 0,
        likelyUnused: 0,
        possiblyUnused: 0,
        referencesStatus: 'Checked against Salesforce\'s "Where is this used?" data.',
        reportsStatus: null,
        notes: notes.join('\n') || null
    };
    active = { scan, results: [], cancelled: false };
    await save(active, true);
    run(active, objects, customFields).catch(async (e) => {
        active.scan.status = 'Failed';
        active.scan.notes = [active.scan.notes, e.message].filter(Boolean).join('\n');
        active.scan.finished = new Date().toISOString();
        await save(active, true);
    }).finally(() => {
        active = null;
    });
    return scan.scanId;
}

// ---------- the run ----------

async function run(state, objects, customFields) {
    const ctx = { referencesAvailable: true, notes: [], reports: null, customFields };
    const heartbeat = setInterval(() => save(state, true), HEARTBEAT_MS);
    try {
        ctx.reports = await readReports(state);
        for (const objectName of objects) {
            if (state.cancelled) break;
            try {
                const found = await scanObject(objectName, ctx, state);
                for (const r of found) {
                    state.results.push(r);
                    state.scan.fieldsScanned += 1;
                    if (r.Verdict__c === LIKELY) state.scan.likelyUnused += 1;
                    if (r.Verdict__c === POSSIBLY) state.scan.possiblyUnused += 1;
                }
            } catch (e) {
                if (e.status === 401) throw e;
                ctx.notes.push(`${objectName}: ${e.message}`);
            }
            state.scan.objectsDone += 1;
            state.scan.notes = [...(state.scan.notes ? [state.scan.notes] : []), ...ctx.notes].join('\n') || null;
            ctx.notes = [];
            await save(state);
        }
    } finally {
        clearInterval(heartbeat);
    }
    if (!state.cancelled) state.scan.status = 'Completed';
    state.scan.finished = state.scan.finished || new Date().toISOString();
    await save(state, true);
}

/** Reads report definitions first: "object.field__c" -> Set of report ids. */
async function readReports(state) {
    let index;
    try {
        index = await getReportIndex();
    } catch (e) {
        if (e.status === 401) throw e;
        state.scan.reportsStatus = `Reports weren't checked: ${e.message}`;
        return null;
    }
    const reps = { byColumn: new Map(), names: new Map(), read: 0, unreadable: 0 };
    if (!index.reports.length) {
        state.scan.reportsStatus = 'There are no reports you can open.';
        return reps;
    }
    for (const r of index.reports) reps.names.set(r.id, r.name);
    state.scan.reportsStatus = `Reading ${index.reports.length} reports…`;
    await mapLimit(index.reports, 4, async (r) => {
        if (state.cancelled) return;
        const def = await describeOne(r.id);
        if (def.error) {
            reps.unreadable += 1;
            return;
        }
        reps.read += 1;
        for (const p of def.places) {
            const key = columnKey(p.token);
            if (!key) continue;
            if (!reps.byColumn.has(key)) reps.byColumn.set(key, new Set());
            reps.byColumn.get(key).add(r.id);
        }
    });
    state.scan.reportsStatus = `Checked ${reps.read} report${reps.read === 1 ? '' : 's'} you can open` +
        (reps.unreadable ? ` (${reps.unreadable} couldn't be read)` : '') +
        (index.truncated ? '; only the 2000 most recently changed' : '') + '.';
    return reps;
}

/** "Contact.Languages__c", "s!Application__c.Match_Score__c" -> "contact.languages__c" (custom fields only). */
export function columnKey(token) {
    if (!token) return null;
    const parts = token.replace(/^[a-z]+!/, '').split('.');
    if (parts.length < 2 || !/__c$/i.test(parts[parts.length - 1])) return null;
    return `${parts[parts.length - 2]}.${parts[parts.length - 1]}`.toLowerCase();
}

const isOwnCustom = (name) => /__c$/i.test(name) && name.split('__').length === 2;

async function scanObject(objectName, ctx, state) {
    const d = await describe(objectName);
    if (!d) {
        ctx.notes.push(`${objectName}: not found.`);
        return [];
    }
    if (!d.queryable) return [];
    const obj = d.name;

    // Field definitions list every field, also the ones this user's field-level security hides
    // (REST describe leaves those out); those get a data note instead of counts.
    const defs = new Map();
    for (const fd of await rows(
        'SELECT QualifiedApiName, Label, DataType, DurableId, Description, IsFieldHistoryTracked, LastModifiedDate, BusinessStatus ' +
        `FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = ${lit(obj)}`
    )) {
        if (isOwnCustom(fd.QualifiedApiName)) defs.set(fd.QualifiedApiName.toLowerCase(), fd);
    }
    const described = new Map(d.fields.filter((f) => f.custom && isOwnCustom(f.name)).map((f) => [f.name.toLowerCase(), f]));
    const tooling = new Map(((ctx.customFields && ctx.customFields.get(obj.toLowerCase())) || [])
        .map((cf) => [`${cf.DeveloperName}__c`.toLowerCase(), cf]));
    const keys = [...new Set([...described.keys(), ...defs.keys(), ...tooling.keys()])];
    const idOf = (key) => {
        const fd = defs.get(key);
        if (fd && fd.DurableId && fd.DurableId.includes('.')) return fd.DurableId.split('.')[1].slice(0, 15);
        const cf = tooling.get(key);
        return cf ? cf.Id.slice(0, 15) : null;
    };
    if (!keys.length) return [];

    // Fields the user's field-level security hides: their definition (label, type, formula) comes
    // from Tooling, one record per query, so formulas and roll-ups are still recognised.
    const hidden = new Map();
    await mapLimit(keys.filter((k) => !described.has(k) && !defs.has(k) && tooling.has(k)).slice(0, MAX_HIDDEN_DEFINITIONS), 4, async (key) => {
        try {
            const r = await toolingRows(`SELECT Metadata FROM CustomField WHERE Id = ${lit(tooling.get(key).Id)}`);
            if (r.length && r[0].Metadata) hidden.set(key, r[0].Metadata);
        } catch (e) {
            if (e.status === 401) throw e;
        }
    });

    const hasModified = d.fields.some((f) => f.name === 'LastModifiedDate');
    const total = (await query(`SELECT COUNT() FROM ${obj}`)).totalSize;
    const filled = new Map();
    const recent = new Map();
    const dataNotes = new Map();
    await countValues(obj, keys, described, hasModified, filled, recent, dataNotes);
    const [lastValue, lastHistory, readable, deps] = await Promise.all([
        lastValueDates(obj, keys, described, filled, recent, hasModified),
        historyDates(obj, keys, defs, ctx),
        readableBy(obj),
        dependencies(keys.map(idOf).filter(Boolean), ctx, state)
    ]);

    const out = [];
    for (const key of keys) {
        const f0 = described.get(key);
        const fd = defs.get(key);
        const cf = tooling.get(key);
        const meta = hidden.get(key);
        const apiName = f0 ? f0.name : fd ? fd.QualifiedApiName : `${cf.DeveloperName}__c`;
        const label = f0 ? f0.label : fd ? fd.Label : (meta && meta.label) || cf.DeveloperName.replace(/_/g, ' ');
        const dataType = fd ? fd.DataType || '' : meta ? String(meta.type || '') + (meta.formula ? ' (formula)' : '') : '';
        const isCheckbox = f0 ? f0.type === 'boolean' : /checkbox/i.test(dataType);
        const f = {
            objectLabel: d.label,
            fieldLabel: label,
            apiName,
            description: fd ? fd.Description : cf ? cf.Description : null,
            helpText: f0 ? f0.inlineHelpText : cf ? cf.InlineHelpText : null,
            isCheckbox,
            calculated: f0 ? !!f0.calculated : /formula|roll-up summary|^summary/i.test(dataType),
            alwaysFilled: f0 ? (!!f0.autoNumber || (!f0.nillable && !isCheckbox)) : false,
            total,
            filled: filled.has(key) ? filled.get(key) : null,
            filledRecently: recent.has(key) ? recent.get(key) : null,
            lastValue: lastValue.get(key) || null,
            historyTracked: !!(fd && fd.IsFieldHistoryTracked),
            lastHistory: lastHistory.get(key) || null,
            readableBy: readable == null ? null : (readable.get(key) || 0),
            refsChecked: false,
            references: 0,
            layouts: 0,
            refSummary: null,
            reportsChecked: false,
            reports: 0,
            reportNames: null,
            businessStatus: fd ? fd.BusinessStatus : null,
            fieldModified: fd ? fd.LastModifiedDate : cf ? cf.LastModifiedDate : null,
            now: Date.now()
        };
        const fieldId = idOf(key);
        if (deps && fieldId && deps.has(fieldId)) describeReferences(f, deps.get(fieldId));
        addReports(f, obj, ctx.reports);
        const r = score(f);
        out.push({
            Id: `${obj}.${apiName}`,
            Object_Api_Name__c: obj,
            Object_Label__c: d.label.slice(0, 80),
            Field_Api_Name__c: apiName,
            Field_Label__c: String(label).slice(0, 80),
            Field_Type__c: (f0 ? displayTypeOf(f0) : dataType).slice(0, 40),
            Field_Description__c: f.description ? f.description.slice(0, 255) : null,
            Records_Total__c: total,
            Records_Filled__c: f.filled,
            Filled_Recently__c: f.filledRecently,
            Last_Value_Date__c: iso(f.lastValue),
            History_Tracked__c: f.historyTracked,
            Last_History_Change__c: iso(f.lastHistory),
            Readable_By__c: f.readableBy,
            References_Checked__c: f.refsChecked,
            References__c: f.refsChecked ? f.references : null,
            Reference_Summary__c: f.refSummary ? f.refSummary.slice(0, 255) : null,
            Reports__c: f.reportsChecked ? f.reports : null,
            Report_Names__c: f.reportNames ? abbreviate(f.reportNames, 255) : null,
            Business_Status__c: f.businessStatus,
            Name_Hint__c: r.nameHint ? r.nameHint.slice(0, 255) : null,
            Field_Modified__c: iso(f.fieldModified),
            Data_Note__c: dataNotes.get(key) || null,
            Score__c: r.score,
            Verdict__c: r.verdict,
            Reasons__c: r.reasons.join('\n')
        });
    }
    return out;
}

const displayTypeOf = (f) => (f.type === 'int' ? 'INTEGER' : String(f.type).toUpperCase());
const iso = (d) => (d ? new Date(d).toISOString() : null);
const abbreviate = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 3)}...`);

async function countValues(obj, keys, described, hasModified, filled, recent, dataNotes) {
    const aggregatable = [];
    const single = []; // [key, soql]
    let checkboxQueries = 0;
    let otherQueries = 0;
    for (const key of keys) {
        const d = described.get(key);
        if (!d) {
            dataNotes.set(key, "You can't read this field, so its data wasn't counted.");
        } else if (d.aggregatable) {
            aggregatable.push(d);
        } else if (d.type === 'boolean' && d.filterable) {
            if (checkboxQueries++ < MAX_CHECKBOX_QUERIES) single.push([key, `SELECT COUNT() FROM ${obj} WHERE ${d.name} = true`]);
            else dataNotes.set(key, 'Not counted: too many checkboxes on this object for one pass.');
        } else if (d.filterable) {
            if (otherQueries++ < MAX_OTHER_COUNT_QUERIES) single.push([key, `SELECT COUNT() FROM ${obj} WHERE ${d.name} != null`]);
            else dataNotes.set(key, 'Not counted: too many fields of this kind on this object for one pass.');
        } else {
            dataNotes.set(key, "Salesforce can't count this field type (long text, rich text, location) in a query.");
        }
    }
    await mapLimit(single, 4, async ([key, soql]) => {
        filled.set(key, (await query(soql)).totalSize);
    });
    const chunks = [];
    for (let i = 0; i < aggregatable.length; i += COUNTS_PER_QUERY) chunks.push(aggregatable.slice(i, i + COUNTS_PER_QUERY));
    await mapLimit(chunks, 2, async (chunk) => {
        const soql = `SELECT ${chunk.map((d, j) => `COUNT(${d.name}) c${j}`).join(', ')} FROM ${obj}`;
        const [all, last] = await Promise.all([
            rows(soql),
            hasModified ? rows(`${soql} WHERE LastModifiedDate = LAST_N_DAYS:365`) : Promise.resolve(null)
        ]);
        chunk.forEach((d, j) => {
            const key = d.name.toLowerCase();
            filled.set(key, Number(all[0][`c${j}`] || 0));
            if (last) recent.set(key, Number(last[0][`c${j}`] || 0));
        });
    });
}

async function lastValueDates(obj, keys, described, filled, recent, hasModified) {
    const out = new Map();
    if (!hasModified) return out;
    const todo = keys.filter((key) => {
        const d = described.get(key);
        return d && d.filterable && filled.get(key) > 0 && recent.get(key) === 0;
    }).slice(0, MAX_LAST_VALUE_QUERIES);
    await mapLimit(todo, 4, async (key) => {
        const d = described.get(key);
        const r = await rows(`SELECT LastModifiedDate FROM ${obj} WHERE ${d.name} != null ORDER BY LastModifiedDate DESC LIMIT 1`);
        if (r.length) out.set(key, r[0].LastModifiedDate);
    });
    return out;
}

async function historyObjectOf(obj) {
    const g = await globalDescribe();
    const candidates = /__c$/i.test(obj) ? [`${obj.replace(/__c$/i, '')}__History`] : [`${obj}FieldHistory`, `${obj}History`];
    for (const c of candidates) {
        const s = g.get(c.toLowerCase());
        if (s) return s.name;
    }
    return null;
}

async function historyDates(obj, keys, defs, ctx) {
    const out = new Map();
    const tracked = keys.filter((k) => defs.get(k) && defs.get(k).IsFieldHistoryTracked).map((k) => defs.get(k).QualifiedApiName);
    const history = await historyObjectOf(obj);
    if (!tracked.length || !history) return out;
    try {
        for (const ar of await rows(`SELECT Field, MAX(CreatedDate) d FROM ${history} WHERE Field IN (${tracked.map(lit).join(',')}) GROUP BY Field`)) {
            out.set(String(ar.Field).toLowerCase(), ar.d);
        }
    } catch (e) {
        if (e.status === 401) throw e;
        ctx.notes.push(`${obj}: field history couldn't be read (${e.message}).`);
    }
    return out;
}

async function readableBy(obj) {
    try {
        const out = new Map();
        for (const ar of await rows(
            `SELECT Field, COUNT(Id) n FROM FieldPermissions WHERE SobjectType = ${lit(obj)} AND PermissionsRead = true GROUP BY Field`
        )) {
            out.set(String(ar.Field).split('.').slice(1).join('.').toLowerCase(), ar.n);
        }
        return out;
    } catch (e) {
        if (e.status === 401) throw e;
        return null;
    }
}

/** One Tooling query per object; after the first failure the rest of the scan skips it. */
async function dependencies(fieldIds, ctx, state) {
    if (!ctx.referencesAvailable) return null;
    const ids = [...new Set(fieldIds.filter((id) => /^[a-zA-Z0-9]{15}$/.test(id)))];
    const out = new Map(ids.map((id) => [id, []]));
    try {
        for (let i = 0; i < ids.length; i += 200) {
            const chunk = ids.slice(i, i + 200);
            for (const r of await toolingRows(
                'SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType, RefMetadataComponentId ' +
                `FROM MetadataComponentDependency WHERE RefMetadataComponentId IN (${chunk.map(lit).join(',')})`
            )) {
                const ref = String(r.RefMetadataComponentId).slice(0, 15);
                if (out.has(ref)) out.get(ref).push({ id: r.MetadataComponentId, name: r.MetadataComponentName, type: r.MetadataComponentType });
            }
        }
        return out;
    } catch (e) {
        if (e.status === 401) throw e;
        ctx.referencesAvailable = false;
        state.scan.referencesStatus = `Code, flows and layouts weren't checked: ${e.message}`.slice(0, 255);
        return null;
    }
}

const TYPE_WORDS = {
    ApexClass: ['Apex class', 'Apex classes'],
    ApexTrigger: ['Apex trigger', 'Apex triggers'],
    Flow: ['flow', 'flows'],
    ValidationRule: ['validation rule', 'validation rules'],
    CustomField: ['formula or field', 'formulas or fields'],
    Report: ['report', 'reports'],
    FlexiPage: ['Lightning page', 'Lightning pages'],
    WorkflowRule: ['workflow rule', 'workflow rules'],
    ApexPage: ['Visualforce page', 'Visualforce pages'],
    LightningComponentBundle: ['Lightning web component', 'Lightning web components']
};

function describeReferences(f, deps) {
    f.refsChecked = true;
    const byType = new Map();
    for (const d of deps) {
        if (d.type === 'Layout') {
            f.layouts += 1;
            continue;
        }
        f.references += 1;
        byType.set(d.type, (byType.get(d.type) || 0) + 1);
    }
    const parts = [...byType].map(([type, n]) => {
        const w = TYPE_WORDS[type] || [type, type];
        return `${n} ${n === 1 ? w[0] : w[1]}`;
    });
    f.refSummary = parts.sort().join(', ');
}

function addReports(f, obj, reps) {
    if (!reps) return;
    f.reportsChecked = true;
    const ids = reps.byColumn.get(`${obj}.${f.apiName}`.toLowerCase());
    if (!ids || !ids.size) return;
    f.reports = ids.size;
    f.reportNames = [...ids].map((id) => reps.names.get(id) || id).sort().join(', ');
}
