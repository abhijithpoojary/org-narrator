// The extension's stand-in for OrgNarratorGuide: the org's automation inventory, workflow metadata,
// and the business areas admins rename (kept in this browser, per org).
import { SfError, connection, globalDescribe, lit, mapLimit, rows, toolingRows } from '../sf.js';

const RECORD_TRIGGER_TYPES = new Set(['RecordBeforeSave', 'RecordAfterSave', 'RecordBeforeDelete']);
const METADATA_TYPES = new Set(['WorkflowRule', 'WorkflowFieldUpdate', 'WorkflowTask', 'WorkflowOutboundMessage']);

/** TableEnumOrId / TriggerObjectOrEventId hold the API name for standard objects, the 01I id for custom ones. */
export function resolver() {
    let byDurableId = null;
    return async function apiNameOf(key) {
        if (!key) return null;
        if (!key.startsWith('01I')) return key;
        if (!byDurableId) {
            byDurableId = new Map();
            for (const e of await rows('SELECT DurableId, QualifiedApiName FROM EntityDefinition WHERE IsCustomizable = true LIMIT 2000')) {
                if (e.DurableId && e.DurableId.startsWith('01I')) byDurableId.set(e.DurableId.slice(0, 15), e.QualifiedApiName);
            }
        }
        return byDurableId.get(key.slice(0, 15)) || key;
    };
}

export async function getInventory() {
    const inv = {
        objects: [], flows: [], approvals: [], scheduledClasses: [], workflowRules: [], fieldUpdates: [],
        tasks: [], alerts: [], outboundMessages: [], packagedFlows: 0, packagedTriggers: 0, toolingState: null, toolingMessage: null
    };
    const objects = new Map();
    const names = resolver();
    const addObject = (api, source) => {
        if (!api) return;
        const k = api.toLowerCase();
        if (!objects.has(k)) objects.set(k, { apiName: api, label: null, pluralLabel: null, sources: [] });
        if (!objects.get(k).sources.includes(source)) objects.get(k).sources.push(source);
    };

    const [triggers, flows, approvals, jobs] = await Promise.all([
        rows('SELECT Name, TableEnumOrId, NamespacePrefix, Status FROM ApexTrigger'),
        rows('SELECT ApiName, Label, Description, ProcessType, TriggerType, TriggerObjectOrEventId, NamespacePrefix, ActiveVersionId ' +
            'FROM FlowDefinitionView WHERE IsActive = true ORDER BY Label LIMIT 2000'),
        rows("SELECT Name, DeveloperName, TableEnumOrId, Description, State FROM ProcessDefinition WHERE Type = 'Approval' ORDER BY Name LIMIT 500"),
        rows("SELECT ApexClass.Name, ApexClass.NamespacePrefix FROM AsyncApexJob WHERE JobType = 'ScheduledApex' " +
            "AND Status IN ('Queued', 'Holding', 'Preparing', 'Processing') LIMIT 500")
    ]);
    for (const t of triggers) {
        if (t.NamespacePrefix != null) inv.packagedTriggers++;
        else addObject(await names(t.TableEnumOrId), 'trigger');
    }
    for (const f of flows) {
        if (f.NamespacePrefix != null) {
            inv.packagedFlows++;
            continue;
        }
        if (RECORD_TRIGGER_TYPES.has(f.TriggerType)) {
            addObject(await names(f.TriggerObjectOrEventId), 'flow');
            continue;
        }
        inv.flows.push({
            apiName: f.ApiName, label: f.Label, description: f.Description, processType: f.ProcessType,
            triggerType: f.TriggerType, objectApiName: await names(f.TriggerObjectOrEventId), versionId: f.ActiveVersionId
        });
    }
    for (const p of approvals) {
        const a = { name: p.Name, developerName: p.DeveloperName, objectApiName: await names(p.TableEnumOrId), description: p.Description, active: p.State === 'Active' };
        inv.approvals.push(a);
        addObject(a.objectApiName, 'approval');
    }
    const scheduled = new Set();
    for (const j of jobs) if (j.ApexClass && j.ApexClass.NamespacePrefix == null) scheduled.add(j.ApexClass.Name);
    inv.scheduledClasses = [...scheduled].sort();

    const item = async (r, nameField, objectKey, description) => ({
        id: r.Id, name: r[nameField], objectApiName: await names(objectKey), description: description || null
    });
    try {
        for (const r of await toolingRows('SELECT EntityDefinitionId FROM ValidationRule WHERE Active = true AND NamespacePrefix = null')) {
            addObject(await names(r.EntityDefinitionId), 'validation');
        }
        for (const r of await toolingRows('SELECT Id, Name, TableEnumOrId FROM WorkflowRule WHERE NamespacePrefix = null')) {
            const i = await item(r, 'Name', r.TableEnumOrId);
            inv.workflowRules.push(i);
            addObject(i.objectApiName, 'workflow');
        }
        if (inv.workflowRules.length) {
            for (const r of await toolingRows('SELECT Id, Name, SourceTableEnumOrId FROM WorkflowFieldUpdate WHERE NamespacePrefix = null')) {
                inv.fieldUpdates.push(await item(r, 'Name', r.SourceTableEnumOrId));
            }
            for (const r of await toolingRows('SELECT Id, Subject, EntityDefinitionId FROM WorkflowTask WHERE NamespacePrefix = null')) {
                inv.tasks.push(await item(r, 'Subject', r.EntityDefinitionId));
            }
            for (const r of await toolingRows('SELECT Id, DeveloperName, Description, EntityDefinitionId FROM WorkflowAlert WHERE NamespacePrefix = null')) {
                inv.alerts.push(await item(r, 'DeveloperName', r.EntityDefinitionId, r.Description));
            }
            for (const r of await toolingRows('SELECT Id, Name, EntityDefinitionId FROM WorkflowOutboundMessage WHERE NamespacePrefix = null')) {
                inv.outboundMessages.push(await item(r, 'Name', r.EntityDefinitionId));
            }
        }
        inv.toolingState = 'connected';
    } catch (e) {
        if (e.status === 401) throw e;
        inv.toolingState = 'error';
        inv.toolingMessage = e.message;
    }

    const g = await globalDescribe();
    for (const [k, o] of objects) {
        const s = g.get(k);
        o.label = s ? s.label : o.apiName;
        o.pluralLabel = s ? s.labelPlural : o.label;
    }
    inv.objects = [...objects.values()].sort((a, b) => {
        const ka = `${a.label.toLowerCase()}\t${a.apiName.toLowerCase()}`;
        const kb = `${b.label.toLowerCase()}\t${b.apiName.toLowerCase()}`;
        return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    return inv;
}

export async function getToolingMetadata({ toolingType, ids }) {
    if (!METADATA_TYPES.has(toolingType)) throw new SfError(`Not a type the guide reads: ${toolingType}`);
    if (!ids) return [];
    if (ids.length > 40) throw new SfError('Ask for at most 40 items at a time.');
    return mapLimit(ids, 5, async (id) => {
        const m = { id, fullName: null, metadata: null, error: null };
        if (!/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(id || '')) {
            m.error = 'Not an id.';
            return m;
        }
        try {
            const r = await toolingRows(`SELECT FullName, Metadata FROM ${toolingType} WHERE Id = ${lit(id)}`);
            if (!r.length) m.error = 'Not found.';
            else {
                m.fullName = r[0].FullName;
                m.metadata = JSON.stringify(r[0].Metadata);
            }
        } catch (e) {
            if (e.status === 401) throw e;
            m.error = e.message;
        }
        return m;
    });
}

// ---------- business areas: kept in this browser, per org ----------

const areaKey = () => `areas:${connection().orgId}`;

export async function getAreaMap() {
    const key = areaKey();
    const stored = await chrome.storage.local.get(key);
    return stored[key] || {};
}

export async function saveAreaMap({ areas }) {
    const current = await getAreaMap();
    const byLower = new Map(Object.keys(current).map((k) => [k.toLowerCase(), k]));
    if (areas && Object.keys(areas).length > 500) throw new SfError('Save at most 500 objects at a time.');
    for (const [objectName, value] of Object.entries(areas || {})) {
        if (!objectName || objectName.length > 80) continue;
        const area = (value == null ? '' : String(value)).trim().slice(0, 80);
        const existing = byLower.get(objectName.toLowerCase());
        if (existing) delete current[existing];
        if (area) current[objectName] = area;
    }
    await chrome.storage.local.set({ [areaKey()]: current });
    return current;
}
