// The extension's stand-ins for OrgNarratorController, OrgNarratorFieldController, OrgNarratorTooling
// and OrgNarratorReports: same inputs, same answers, read with the user's own session.
import { API, SfError, apiName, describe, displayType, lit, mapLimit, query, request, rows, toolingRows } from '../sf.js';

const RECORD_TRIGGER_TYPES = ['RecordBeforeSave', 'RecordAfterSave', 'RecordBeforeDelete'];
const SKIPPED_SETTINGS_FIELDS = new Set(['id', 'language', 'namespaceprefix', 'label', 'qualifiedapiname', 'systemmodstamp',
    'createddate', 'createdbyid', 'lastmodifieddate', 'lastmodifiedbyid', 'isdeleted']);
const CONNECTED = () => ({ connected: true, state: 'connected', message: null, connectUrl: null });

// ---------- objects and automation ----------

export async function getObjectOptions() {
    const list = await rows(
        'SELECT QualifiedApiName, Label FROM EntityDefinition WHERE IsApexTriggerable = true AND IsCustomizable = true ORDER BY Label LIMIT 2000'
    );
    return list.map((e) => ({ label: `${e.Label} (${e.QualifiedApiName})`, value: e.QualifiedApiName }));
}

const entities = new Map();
export function findEntity(objectApiName) {
    if (!objectApiName) return Promise.reject(new SfError('Choose an object first.'));
    const key = String(objectApiName).toLowerCase();
    if (!entities.has(key)) {
        const p = rows(`SELECT DurableId, QualifiedApiName, Label FROM EntityDefinition WHERE QualifiedApiName = ${lit(objectApiName)} LIMIT 1`)
            .then((found) => {
                if (!found.length) throw new SfError(`Object not found: ${objectApiName}`);
                return found[0];
            });
        p.catch(() => entities.delete(key));
        entities.set(key, p);
    }
    return entities.get(key);
}

/** TableEnumOrId / EntityDefinitionId form: the 01I id for custom objects, the API name for standard ones. */
export async function tableKeyOf(objectApiName) {
    const e = await findEntity(objectApiName);
    return e.DurableId && e.DurableId.startsWith('01I') ? e.DurableId : e.QualifiedApiName;
}

function toTriggerInfo(t) {
    const events = [];
    if (t.UsageBeforeInsert) events.push('before insert');
    if (t.UsageBeforeUpdate) events.push('before update');
    if (t.UsageBeforeDelete) events.push('before delete');
    if (t.UsageAfterInsert) events.push('after insert');
    if (t.UsageAfterUpdate) events.push('after update');
    if (t.UsageAfterDelete) events.push('after delete');
    if (t.UsageAfterUndelete) events.push('after undelete');
    return {
        id: t.Id,
        name: (t.NamespacePrefix ? `${t.NamespacePrefix}__` : '') + t.Name,
        status: t.Status,
        body: t.Body,
        hidden: t.Body == null || t.Body === '(hidden)',
        events,
        runsBefore: !!(t.UsageBeforeInsert || t.UsageBeforeUpdate || t.UsageBeforeDelete),
        runsAfter: !!(t.UsageAfterInsert || t.UsageAfterUpdate || t.UsageAfterDelete || t.UsageAfterUndelete)
    };
}

let recordFlowsPromise = null;
function recordFlows() {
    if (!recordFlowsPromise) {
        recordFlowsPromise = rows(
            'SELECT ApiName, Label, TriggerType, RecordTriggerType, TriggerOrder, IsActive, Description, NamespacePrefix, ' +
            'TriggerObjectOrEventId, TriggerObjectOrEventLabel, ActiveVersionId, LatestVersionId FROM FlowDefinitionView ' +
            `WHERE TriggerType IN (${RECORD_TRIGGER_TYPES.map(lit).join(',')}) ORDER BY Label LIMIT 2000`
        );
        recordFlowsPromise.catch(() => (recordFlowsPromise = null));
        // Fresh on the next object pick after a minute, so a Refresh sees new flows
        setTimeout(() => (recordFlowsPromise = null), 60000);
    }
    return recordFlowsPromise;
}

export async function getObjectAutomation({ objectApiName }) {
    const entity = await findEntity(objectApiName);
    const keys = [entity.DurableId, entity.QualifiedApiName];
    const [triggers, flows] = await Promise.all([
        rows(
            'SELECT Id, Name, Status, Body, NamespacePrefix, TableEnumOrId, UsageBeforeInsert, UsageAfterInsert, ' +
            'UsageBeforeUpdate, UsageAfterUpdate, UsageBeforeDelete, UsageAfterDelete, UsageAfterUndelete ' +
            `FROM ApexTrigger WHERE TableEnumOrId IN (${keys.map(lit).join(',')}) ORDER BY Name`
        ),
        recordFlows()
    ]);
    return {
        objectApiName: entity.QualifiedApiName,
        objectLabel: entity.Label,
        triggers: triggers.map(toTriggerInfo),
        flows: flows
            .filter((f) => keys.includes(f.TriggerObjectOrEventId) ||
                (f.TriggerObjectOrEventId == null && f.TriggerObjectOrEventLabel === entity.Label))
            .map((f) => ({
                apiName: f.ApiName,
                label: f.Label,
                triggerType: f.TriggerType,
                recordTriggerType: f.RecordTriggerType,
                triggerOrder: f.TriggerOrder,
                isActive: f.IsActive,
                description: f.Description,
                namespacePrefix: f.NamespacePrefix,
                activeVersionId: f.ActiveVersionId,
                latestVersionId: f.LatestVersionId
            }))
    };
}

async function bodiesOf(sobject, names, onlyUnmanaged) {
    const out = {};
    if (!names || !names.length) return out;
    if (names.length > 50) throw new SfError('Too many names requested at once (max 50).');
    const valid = names.filter((n) => /^[A-Za-z][A-Za-z0-9_]*$/.test(n));
    if (!valid.length) return out;
    for (const r of await rows(
        `SELECT Name, Body FROM ${sobject} WHERE Name IN (${valid.map(lit).join(',')})${onlyUnmanaged ? ' AND NamespacePrefix = null' : ''}`
    )) {
        out[r.Name] = r.Body;
    }
    return out;
}

export function getClassBodies({ classNames }) {
    return bodiesOf('ApexClass', classNames, false);
}

export async function getSettingsRecords({ typeNames, objectApiName }) {
    const entity = await findEntity(objectApiName);
    const result = { objectKeys: [entity.QualifiedApiName, entity.DurableId], types: [] };
    if (!typeNames || !typeNames.length) return result;
    if (typeNames.length > 10) throw new SfError('Too many settings types requested at once (max 10).');
    for (const name of typeNames) {
        if (!name || !name.toLowerCase().endsWith('__mdt')) continue;
        const d = await describe(name).catch(() => null);
        if (d) result.types.push(await readSettings(d, 200));
    }
    return result;
}

async function readSettings(d, maxRows) {
    const info = { typeName: d.name, typeLabel: d.label, fieldLabels: {}, records: [], truncated: false, error: null };
    const fields = [];
    for (const f of d.fields) {
        if (SKIPPED_SETTINGS_FIELDS.has(f.name.toLowerCase()) || f.type === 'address' || f.type === 'location') continue;
        fields.push(f.name);
        info.fieldLabels[f.name] = f.label;
    }
    try {
        const list = await rows(`SELECT ${fields.join(', ')} FROM ${d.name} LIMIT ${maxRows + 1}`);
        for (const r of list) {
            if (info.records.length === maxRows) {
                info.truncated = true;
                break;
            }
            const populated = {};
            for (const [k, v] of Object.entries(r)) if (v !== null && v !== undefined) populated[k] = v;
            info.records.push(populated);
        }
    } catch (e) {
        info.error = e.message;
    }
    return info;
}

// ---------- fields ----------

function namespaceOf(f) {
    const without = f.name.replace(/__c$/i, '');
    return f.custom && without.includes('__') ? without.split('__')[0] : null;
}

export function toFieldInfo(f) {
    return {
        apiName: f.name,
        label: f.label,
        type: displayType(f.type),
        custom: f.custom,
        namespacePrefix: namespaceOf(f),
        calculated: f.calculated,
        formula: f.calculatedFormula,
        length: f.length,
        required: !f.nillable && f.createable && !f.defaultedOnCreate,
        unique: f.unique,
        externalId: f.externalId,
        referenceTo: f.referenceTo || [],
        relationshipName: f.relationshipName,
        helpText: f.inlineHelpText
    };
}

async function describeOrFail(objectApiName) {
    if (!objectApiName) throw new SfError('Choose an object first.');
    const d = await describe(objectApiName);
    if (!d) throw new SfError(`Object not found: ${objectApiName}`);
    return d;
}

export async function getFieldOptions({ objectApiName }) {
    const d = await describeOrFail(objectApiName);
    return d.fields.map(toFieldInfo).sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
}

export async function getApexInventory() {
    const [triggers, classes] = await Promise.all([
        rows('SELECT Name, LengthWithoutComments, TableEnumOrId FROM ApexTrigger WHERE NamespacePrefix = null ORDER BY Name LIMIT 5000'),
        rows('SELECT Name, LengthWithoutComments FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name LIMIT 10000')
    ]);
    return [
        ...triggers.map((t) => ({ name: t.Name, kind: 'trigger', length: t.LengthWithoutComments, triggerObject: t.TableEnumOrId })),
        ...classes.map((c) => ({ name: c.Name, kind: 'class', length: c.LengthWithoutComments }))
    ];
}

export function getApexBodies({ names, kind }) {
    if (kind === 'trigger') return bodiesOf('ApexTrigger', names, true);
    if (kind === 'class') return bodiesOf('ApexClass', names, true);
    return Promise.reject(new SfError(`Unknown kind: ${kind}`));
}

export async function countRecordsWithValue({ objectApiName, fieldApiName }) {
    const d = await describeOrFail(objectApiName);
    const f = d.fields.find((x) => x.name.toLowerCase() === String(fieldApiName || '').toLowerCase());
    const result = { count: null, capped: false, note: null };
    if (!f) {
        // REST describe leaves out fields the user's field-level security hides
        result.note = "Your field-level security doesn't let you read this field, so its values weren't counted.";
        return result;
    }
    if (!f.filterable) {
        result.note = "This kind of field can't be filtered in a query, so its values can't be counted.";
        return result;
    }
    const condition = f.type === 'boolean' ? `${f.name} = true` : `${f.name} != null`;
    try {
        const r = await query(`SELECT COUNT() FROM ${d.name} WHERE ${condition} LIMIT 50000`);
        result.count = r.totalSize;
        result.capped = r.totalSize >= 50000;
    } catch (e) {
        result.note = `Couldn't count the records: ${e.message}`;
    }
    return result;
}

// ---------- Tooling ----------

function toolingFailure(e) {
    if (e.status === 401) throw e; // session expired: the page says so
    return { connected: false, state: 'error', message: e.message, connectUrl: null };
}

export async function getFieldDependencies({ objectApiName, fieldApiName }) {
    if (!objectApiName || !fieldApiName) throw new SfError('Choose an object and a field first.');
    const d = await describeOrFail(objectApiName);
    const f = d.fields.find((x) => x.name.toLowerCase() === String(fieldApiName).toLowerCase());
    if (!f) throw new SfError(`Field not found: ${fieldApiName}`);
    const result = { status: CONNECTED(), fieldId: null, items: [], truncated: false, note: null };
    if (!f.custom) {
        result.note = 'Salesforce only tracks "where is this used?" for custom fields.';
        return result;
    }
    const without = f.name.replace(/__c$/i, '');
    const devName = without.includes('__') ? without.slice(without.indexOf('__') + 2) : without;
    try {
        const key = await tableKeyOf(objectApiName);
        const fields = await toolingRows(`SELECT Id FROM CustomField WHERE TableEnumOrId = ${lit(key)} AND DeveloperName = ${lit(devName)}`);
        if (!fields.length) {
            result.note = `Salesforce has no CustomField record for ${f.name}.`;
            return result;
        }
        result.fieldId = fields[0].Id;
        const r = await query(
            'SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType FROM MetadataComponentDependency ' +
            `WHERE RefMetadataComponentId = ${lit(result.fieldId)}`, { tooling: true, maxPages: 5 }
        );
        result.items = r.records.map((x) => ({ id: x.MetadataComponentId, name: x.MetadataComponentName, type: x.MetadataComponentType }));
        result.truncated = r.truncated;
    } catch (e) {
        result.status = toolingFailure(e);
    }
    return result;
}

export async function getValidationRules({ objectApiName }) {
    if (!objectApiName) throw new SfError('Choose an object first.');
    const result = { status: CONNECTED(), rules: [], total: 0 };
    try {
        const key = await tableKeyOf(objectApiName);
        const list = await toolingRows(
            'SELECT Id, ValidationName, Active, ErrorMessage, Description, NamespacePrefix FROM ValidationRule ' +
            `WHERE EntityDefinitionId = ${lit(key)} ORDER BY Active DESC, ValidationName`
        );
        result.total = list.length;
        // Tooling returns Metadata one record per query; formulas are read for the first 40 rules
        result.rules = await mapLimit(list, 5, async (r, i) => {
            const v = {
                id: r.Id, name: r.ValidationName, active: r.Active === true, errorMessage: r.ErrorMessage,
                description: r.Description, namespacePrefix: r.NamespacePrefix, formula: null, errorDisplayField: null
            };
            if (i < 40) {
                const meta = await toolingRows(`SELECT Metadata FROM ValidationRule WHERE Id = ${lit(r.Id)}`);
                if (meta.length && meta[0].Metadata) {
                    v.formula = meta[0].Metadata.errorConditionFormula;
                    v.errorDisplayField = meta[0].Metadata.errorDisplayField;
                }
            }
            return v;
        });
    } catch (e) {
        result.status = toolingFailure(e);
    }
    return result;
}

export async function getFlowMetadata({ versionIds }) {
    const result = { status: CONNECTED(), metadata: {}, errors: {}, truncated: false };
    const ids = [...new Set((versionIds || []).filter((id) => /^301[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(id || '')))];
    if (ids.length > 30) result.truncated = true;
    await mapLimit(ids.slice(0, 30), 5, async (id) => {
        try {
            const r = await toolingRows(`SELECT Metadata FROM Flow WHERE Id = ${lit(id)}`);
            if (!r.length || !r[0].Metadata) result.errors[id] = 'This flow version could not be read.';
            else result.metadata[id] = JSON.stringify(r[0].Metadata);
        } catch (e) {
            if (e.status === 401) throw e;
            result.errors[id] = e.message;
        }
    });
    return result;
}

// ---------- reports ----------

export async function getReportIndex() {
    const list = await rows(
        'SELECT Id, Name, DeveloperName, FolderName, Format, NamespacePrefix, LastRunDate FROM Report ORDER BY LastModifiedDate DESC LIMIT 2001'
    );
    return {
        reports: list.slice(0, 2000).map((r) => ({
            id: r.Id, name: r.Name, developerName: r.DeveloperName, folderName: r.FolderName,
            format: r.Format, namespacePrefix: r.NamespacePrefix, lastRunDate: r.LastRunDate
        })),
        truncated: list.length > 2000
    };
}

const place = (kind, token, label, detail) => ({ kind, token, label: label || null, detail: detail || null });

/** One report's definition (Analytics REST API describe), as the user. */
export async function describeOne(reportId) {
    const def = { id: reportId, reportType: null, reportTypeLabel: null, places: [], error: null };
    if (!/^00O[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(reportId || '')) {
        def.error = 'Not a report id.';
        return def;
    }
    try {
        const d = await request(`/services/data/${API}/analytics/reports/${reportId}/describe`);
        const m = d.reportMetadata || {};
        const x = d.reportExtendedMetadata || {};
        const cols = x.detailColumnInfo || {};
        const groups = x.groupingColumnInfo || {};
        def.reportType = m.reportType && m.reportType.type;
        def.reportTypeLabel = m.reportType && m.reportType.label;
        for (const col of m.detailColumns || []) def.places.push(place('column', col, cols[col] && cols[col].label));
        for (const g of [...(m.groupingsDown || []), ...(m.groupingsAcross || [])]) {
            def.places.push(place('grouping', g.name, groups[g.name] && groups[g.name].label));
        }
        for (const f of m.reportFilters || []) def.places.push(place('filter', f.column, null, `${f.operator} ${f.value}`));
        for (const cf of m.crossFilters || []) {
            const related = `${cf.includesObject ? 'with ' : 'without '}${cf.relatedEntity}`;
            for (const f of cf.criteria || []) def.places.push(place('crossFilter', f.column, null, `${related}: ${f.operator} ${f.value}`));
        }
        for (const agg of m.aggregates || []) if (agg !== 'RowCount') def.places.push(place('summary', agg));
        for (const b of m.buckets || []) def.places.push(place('bucket', b.sourceColumnName, b.label));
    } catch (e) {
        if (e.status === 401) throw e;
        def.error = e.message;
        def.places = [];
    }
    return def;
}

export async function describeReports({ reportIds }) {
    if (!reportIds) return [];
    if (reportIds.length > 20) throw new SfError('Ask for at most 20 reports at a time.');
    return mapLimit(reportIds, 4, describeOne);
}

export { apiName };
