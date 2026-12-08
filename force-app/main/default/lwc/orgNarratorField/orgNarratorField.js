import { LightningElement, api } from 'lwc';
import { loadScript } from 'lightning/platformResourceLoader';
import APEX_NARRATOR from '@salesforce/resourceUrl/ApexNarrator';
import getFieldOptions from '@salesforce/apex/OrgNarratorFieldController.getFieldOptions';
import getApexInventory from '@salesforce/apex/OrgNarratorFieldController.getApexInventory';
import getApexBodies from '@salesforce/apex/OrgNarratorFieldController.getApexBodies';
import countRecordsWithValue from '@salesforce/apex/OrgNarratorFieldController.countRecordsWithValue';
import getFieldDependencies from '@salesforce/apex/OrgNarratorTooling.getFieldDependencies';
import getReportIndex from '@salesforce/apex/OrgNarratorReports.getReportIndex';
import describeReports from '@salesforce/apex/OrgNarratorReports.describeReports';

// Body requests: at most 50 names (server limit) and roughly 1.5 MB of code per call, 3 calls at a time
const BODY_BATCH = 50;
const BODY_BUDGET = 1500000;
const PARALLEL_CALLS = 3;
const MAX_MATCHES = 100;

// Kept for the whole page: Apex doesn't change while someone reads, and fetching it is the slow part.
// "Rescan Apex" clears them.
let inventoryPromise = null;
const bodyCache = new Map(); // "class:Name" / "trigger:Name" -> body
// Reports the user can see, and their definitions (columns, filters, groupings), also kept for the page
let reportIndexPromise = null;
const reportDefCache = new Map(); // report id -> OrgNarratorReports.ReportDefinition
const REPORT_BATCH = 20; // server limit per describeReports call

const VERDICT_STYLE = {
    cannot: { cls: 'nr-f-verdict is-cannot', icon: 'utility:lock', title: "Can't be deleted" },
    blocked: { cls: 'nr-f-verdict is-blocked', icon: 'utility:ban', title: 'Not safe to delete' },
    caution: { cls: 'nr-f-verdict is-caution', icon: 'utility:warning', title: 'Check before deleting' },
    clear: { cls: 'nr-f-verdict is-clear', icon: 'utility:success', title: 'Safe to delete' }
};
// Tooling connection banner, by OrgNarratorTooling.Status.state
const CONNECTION = {
    connected: { cls: 'nr-f-conn is-ok', text: "Checked against Salesforce's own \"Where is this used?\" data (Tooling API, as you)." },
    not_connected: { cls: 'nr-f-conn is-warn', text: 'Connect to the Tooling API to also check flows, validation rules, layouts and cross-object formulas. You only do this once.' },
    not_set_up: { cls: 'nr-f-conn is-warn', text: "The Tooling API connection isn't set up in this org yet, so flows and validation rules aren't checked. An admin can follow docs/setup-tooling-connection.md." },
    error: { cls: 'nr-f-conn is-err', text: "Couldn't read Salesforce's \"Where is this used?\" data." }
};
const CERTAINTY = {
    sure: { label: 'Confirmed', cls: 'nr-f-badge is-sure', title: 'The code reads or writes this field on this object' },
    likely: { label: 'Uses it', cls: 'nr-f-badge is-likely', title: 'The code names this field and this object' },
    maybe: { label: 'Maybe another object', cls: 'nr-f-badge is-maybe', title: 'Same field name, but the code never names this object' },
    string: { label: 'Only in text', cls: 'nr-f-badge is-text', title: "The name appears only inside text (a string), such as a dynamic query or a message. Salesforce doesn't check text when a field is deleted." }
};

const REPORT_CERTAINTY = {
    sure: { label: 'Confirmed', cls: 'nr-f-badge is-sure', title: 'The report names this object and this field' },
    likely: { label: 'Uses it', cls: 'nr-f-badge is-likely', title: "The report's own column name for this field, on a report type for this object" },
    maybe: { label: 'Maybe another object', cls: 'nr-f-badge is-maybe', title: 'Same field name, reached through a custom relationship' }
};

function errorMessage(e) {
    if (!e) return 'Unknown error';
    if (e.body && e.body.message) return e.body.message;
    return e.message || String(e);
}

function filterFields(fields, term) {
    const words = (term || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return fields;
    const first = words[0];
    const ranked = [];
    fields.forEach((f, index) => {
        const label = f.label.toLowerCase();
        const api = f.apiName.toLowerCase();
        if (!words.every((w) => `${label} ${api}`.includes(w))) return;
        let rank = 3;
        if (label.startsWith(first)) rank = 0;
        else if (api.startsWith(first)) rank = 1;
        else if (label.includes(` ${first}`)) rank = 2;
        ranked.push({ f, rank, index });
    });
    ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
    return ranked.map((r) => r.f);
}

export default class OrgNarratorField extends LightningElement {
    @api objectLabel;
    @api flows = [];
    /** A field to open (deep link, or "Open Field Story" on Unused fields): now, or once the fields load. */
    @api
    get initialField() {
        return this._initialField;
    }
    set initialField(value) {
        this._initialField = value;
        // After this render's other properties are set (a new object empties the field list first)
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        if (value) Promise.resolve().then(() => this.openInitialField());
    }
    _initialField;

    _objectApiName;
    fields = [];
    fieldsLoading = false;
    fieldsError;
    searchTerm = '';
    filterTerm = '';
    dropdownOpen = false;
    activeIndex = 0;
    customOnly = false;

    field; // the chosen FieldInfo
    scanning = false;
    slowLevel = 0; // 1 after 3 s, 2 after 7 s of searching
    slowTimers = [];
    progress = '';
    reportProgress = ''; // "Reading reports: 20 of 45" while report definitions load
    error;
    view; // what the result panel shows
    engine;
    keySeq = 0;

    @api
    get objectApiName() {
        return this._objectApiName;
    }
    set objectApiName(value) {
        if (value === this._objectApiName) return;
        this._objectApiName = value;
        this.field = undefined;
        this.view = undefined;
        this.searchTerm = '';
        this.filterTerm = '';
        this.fields = [];
        if (value) this.loadFields();
    }

    async loadFields() {
        const forObject = this._objectApiName;
        this.fieldsLoading = true;
        this.fieldsError = undefined;
        try {
            const fields = await getFieldOptions({ objectApiName: forObject });
            if (forObject === this._objectApiName) {
                this.fields = fields;
                this.openInitialField();
            }
        } catch (e) {
            this.fieldsError = errorMessage(e);
        } finally {
            this.fieldsLoading = false;
        }
    }

    /** Deep link: pick the requested field and bring the Field Story into view. */
    openInitialField() {
        if (!this.initialField || !this.fields || !this.fields.length) return;
        const want = this.initialField.toLowerCase();
        const match = this.fields.find((x) => x.apiName.toLowerCase() === want);
        if (!match) return;
        if (!this.field || this.field.apiName !== match.apiName) this.pick(match.apiName);
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        requestAnimationFrame(() => {
            const panel = this.template.querySelector('.nr-f');
            if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    }

    // ---------- picker ----------

    get baseFields() {
        return this.customOnly ? this.fields.filter((f) => f.custom) : this.fields;
    }

    get filteredFields() {
        return filterFields(this.baseFields, this.filterTerm);
    }

    get matches() {
        return this.filteredFields.slice(0, MAX_MATCHES).map((f, i) => ({
            key: f.apiName,
            value: f.apiName,
            label: f.label,
            meta: `${f.apiName} · ${f.type.toLowerCase()}`,
            isActive: i === this.activeIndex ? 'true' : 'false',
            cssClass: i === this.activeIndex ? 'nr-f-opt is-active' : 'nr-f-opt'
        }));
    }

    get pickerNote() {
        const n = this.filteredFields.length;
        if (!n) return 'No field matches. Try part of the label or API name.';
        if (n > MAX_MATCHES) return `Showing ${MAX_MATCHES} of ${n}. Keep typing to narrow it down.`;
        return '';
    }

    get countLabel() {
        return `${this.baseFields.length} ${this.customOnly ? 'custom ' : ''}fields`;
    }

    get customToggleClass() {
        return this.customOnly ? 'nr-f-toggle is-on' : 'nr-f-toggle';
    }

    get customOnlyPressed() {
        return this.customOnly ? 'true' : 'false';
    }

    get dropdownOpenText() {
        return this.dropdownOpen ? 'true' : 'false';
    }

    get placeholder() {
        return this.fieldsLoading ? 'Loading fields…' : `Search ${this.objectLabel || ''} fields by label or API name`;
    }

    handleFocus() {
        this.filterTerm = '';
        this.searchTerm = '';
        this.activeIndex = 0;
        this.dropdownOpen = true;
    }

    handleBlur() {
        this.dropdownOpen = false;
        this.searchTerm = this.field ? `${this.field.label} (${this.field.apiName})` : '';
    }

    handleInput(event) {
        this.searchTerm = event.target.value;
        this.filterTerm = this.searchTerm;
        this.activeIndex = 0;
        this.dropdownOpen = true;
    }

    handleKeydown(event) {
        const count = Math.min(this.filteredFields.length, MAX_MATCHES);
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            this.dropdownOpen = true;
            this.activeIndex = count ? (this.activeIndex + 1) % count : 0;
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            this.activeIndex = count ? (this.activeIndex - 1 + count) % count : 0;
        } else if (event.key === 'Enter') {
            event.preventDefault();
            const f = this.filteredFields[this.activeIndex];
            if (f) this.pick(f.apiName);
        } else if (event.key === 'Escape') {
            this.dropdownOpen = false;
            event.target.blur();
        }
    }

    keepFocus(event) {
        event.preventDefault();
    }

    toggleCustomOnly() {
        this.customOnly = !this.customOnly;
        this.activeIndex = 0;
    }

    handleOptionPick(event) {
        event.preventDefault();
        this.pick(event.currentTarget.dataset.value);
    }

    pick(apiName) {
        const f = this.fields.find((x) => x.apiName === apiName);
        if (!f) return;
        this.field = f;
        this.dropdownOpen = false;
        this.searchTerm = `${f.label} (${f.apiName})`;
        const input = this.template.querySelector('.nr-f-input');
        if (input) input.blur();
        this.analyze();
    }

    // ---------- analysis ----------

    async ensureEngine() {
        if (this.engine) return this.engine;
        await loadScript(this, APEX_NARRATOR);
        this.engine = window.ApexNarrator;
        return this.engine;
    }

    get slowText() {
        if (this.slowLevel >= 2) return 'This org has a lot of Apex, so the search is taking longer than usual. Nothing leaves your org: the code is searched here in your browser.';
        if (this.slowLevel === 1) return 'Still working. Org Narrator searches every Apex class and trigger in the org for this field. The first search takes longest; after that the code is remembered for this page.';
        return '';
    }

    get slowCls() {
        return this.slowLevel >= 2 ? 'nr-f-slow is-very-slow' : 'nr-f-slow';
    }

    async analyze() {
        const field = this.field;
        const objectApiName = this._objectApiName;
        this.slowTimers.forEach((id) => clearTimeout(id));
        this.slowLevel = 0;
        /* eslint-disable @lwc/lwc/no-async-operation */
        this.slowTimers = [
            setTimeout(() => { if (this.scanning) this.slowLevel = 1; }, 3000),
            setTimeout(() => { if (this.scanning) this.slowLevel = 2; }, 7000)
        ];
        /* eslint-enable @lwc/lwc/no-async-operation */
        this.scanning = true;
        this.error = undefined;
        this.view = undefined;
        try {
            const engine = await this.ensureEngine();
            const valuesPromise = countRecordsWithValue({ objectApiName, fieldApiName: field.apiName })
                .catch((e) => ({ note: `Couldn't count the records: ${errorMessage(e)}` }));
            const depsPromise = getFieldDependencies({ objectApiName, fieldApiName: field.apiName })
                .catch((e) => ({ status: { connected: false, state: 'error', message: errorMessage(e) }, items: [] }));
            const reportsPromise = this.loadReports().catch((e) => ({ error: errorMessage(e) }));
            const sources = await this.loadApex();
            const usage = engine.findFieldUsage({ objectApiName, field, sources, objectFields: this.fields });
            const values = await valuesPromise;
            const deps = await depsPromise;
            const dependencies = { connected: !!(deps.status && deps.status.connected), items: deps.items || [] };
            const reportData = await reportsPromise;
            const reportUsage = reportData.error || !engine.findReportUsage
                ? null
                : { ...engine.findReportUsage({ objectApiName, field, reports: reportData.reports, definitions: reportData.definitions }), truncated: reportData.truncated };
            const verdict = engine.fieldVerdict({
                field, usage, values, flows: this.flows || [], objectLabel: this.objectLabel, dependencies, reports: reportUsage || undefined
            });
            if (field !== this.field) return; // the user picked another field meanwhile
            this.view = this.buildView(field, usage, verdict, deps, reportUsage, reportData.error);
        } catch (e) {
            this.error = errorMessage(e);
        } finally {
            this.scanning = false;
            this.progress = '';
            this.reportProgress = '';
            this.slowTimers.forEach((id) => clearTimeout(id));
            this.slowTimers = [];
            this.slowLevel = 0;
        }
    }

    /** Every unmanaged Apex class and trigger with its body, fetched once per page. */
    async loadApex() {
        if (!inventoryPromise) inventoryPromise = getApexInventory();
        let items;
        try {
            items = await inventoryPromise;
        } catch (e) {
            inventoryPromise = null;
            throw e;
        }
        const missing = items.filter((i) => !bodyCache.has(`${i.kind}:${i.name}`));
        const batches = [];
        for (const kind of ['trigger', 'class']) {
            let current = [];
            let size = 0;
            for (const i of missing.filter((x) => x.kind === kind)) {
                const estimate = (i.length || 0) * 2 + 2000; // comments are not in LengthWithoutComments
                if (current.length && (current.length === BODY_BATCH || size + estimate > BODY_BUDGET)) {
                    batches.push({ kind, names: current });
                    current = [];
                    size = 0;
                }
                current.push(i.name);
                size += estimate;
            }
            if (current.length) batches.push({ kind, names: current });
        }
        let done = items.length - missing.length;
        this.progress = `Reading Apex code: ${done} of ${items.length}`;
        let next = 0;
        const worker = async () => {
            while (next < batches.length) {
                const b = batches[next++];
                const bodies = await getApexBodies({ names: b.names, kind: b.kind });
                b.names.forEach((n) => bodyCache.set(`${b.kind}:${n}`, bodies[n] || ''));
                done += b.names.length;
                this.progress = `Reading Apex code: ${done} of ${items.length}`;
            }
        };
        await Promise.all(Array.from({ length: Math.min(PARALLEL_CALLS, batches.length) }, worker));
        this.progress = `Searching ${items.length} Apex classes and triggers…`;
        return items.map((i) => ({ ...i, body: bodyCache.get(`${i.kind}:${i.name}`) }));
    }

    /** Every report the user can see, with its definition; fetched once per page in batches. */
    async loadReports() {
        if (!reportIndexPromise) reportIndexPromise = getReportIndex();
        let index;
        try {
            index = await reportIndexPromise;
        } catch (e) {
            reportIndexPromise = null;
            throw e;
        }
        const total = index.reports.length;
        const missing = index.reports.map((r) => r.id).filter((id) => !reportDefCache.has(id));
        const batches = [];
        for (let i = 0; i < missing.length; i += REPORT_BATCH) batches.push(missing.slice(i, i + REPORT_BATCH));
        let done = total - missing.length;
        if (batches.length) this.reportProgress = `Reading reports: ${done} of ${total}`;
        let next = 0;
        const worker = async () => {
            while (next < batches.length) {
                const ids = batches[next++];
                const defs = await describeReports({ reportIds: ids });
                defs.forEach((d) => reportDefCache.set(d.id, d));
                done += ids.length;
                this.reportProgress = `Reading reports: ${done} of ${total}`;
            }
        };
        await Promise.all(Array.from({ length: Math.min(PARALLEL_CALLS, batches.length) }, worker));
        this.reportProgress = '';
        const definitions = {};
        index.reports.forEach((r) => { if (reportDefCache.has(r.id)) definitions[r.id] = reportDefCache.get(r.id); });
        return { reports: index.reports, truncated: index.truncated, definitions };
    }

    recheck() {
        if (this.field) this.analyze();
    }

    rescan() {
        inventoryPromise = null;
        bodyCache.clear();
        reportIndexPromise = null;
        reportDefCache.clear();
        if (this.field) this.analyze();
    }

    // ---------- view ----------

    nextKey() {
        this.keySeq += 1;
        return `f${this.keySeq}`;
    }

    buildView(field, usage, verdict, deps = {}, reportUsage = null, reportError = '') {
        const status = deps.status || { state: 'error' };
        const conn = CONNECTION[status.state] || CONNECTION.error;
        const groups = status.connected ? this.engine.groupDependencies(deps.items || []) : [];
        const style = VERDICT_STYLE[verdict.level] || VERDICT_STYLE.caution;
        const rows = (arr) => (arr || []).map((text) => ({ key: this.nextKey(), text }));
        const apex = usage.apex.map((a) => {
            const c = CERTAINTY[a.certainty];
            const does = [];
            if (a.writes.length) does.push(`writes it (line ${a.writes.join(', ')})`);
            if (a.queries.length) does.push(`queries it (line ${a.queries.join(', ')})`);
            return {
                key: this.nextKey(),
                name: a.name,
                kindLabel: a.isTest ? 'Test class' : a.kind === 'trigger' ? 'Trigger' : 'Class',
                kindCls: a.isTest ? 'nr-f-kind is-test' : 'nr-f-kind',
                badge: c.label,
                badgeCls: c.cls,
                badgeTitle: c.title,
                isText: a.certainty === 'string',
                does: a.certainty === 'string'
                    ? "It mentions the name only inside text. Salesforce won't stop the delete because of it, but a query built from that text would fail."
                    : does.length ? `It ${does.join(' and ')}.` : '',
                lines: a.lines.map((l) => ({ key: this.nextKey(), ref: `line ${l.line}`, text: l.text, inString: !!l.inString })),
                more: a.more ? `…and ${a.more} more ${a.more === 1 ? 'line' : 'lines'}` : ''
            };
        });
        const chips = [field.custom ? (field.namespacePrefix ? `Managed (${field.namespacePrefix})` : 'Custom') : 'Standard', field.type.toLowerCase()];
        if (field.calculated) chips.push('formula');
        if (field.required) chips.push('required');
        if (field.unique) chips.push('unique');
        if (field.externalId) chips.push('external ID');
        if (field.referenceTo && field.referenceTo.length) chips.push(`lookup to ${field.referenceTo.join(', ')}`);
        const inCode = apex.filter((a) => !a.isText);
        const textOnly = apex.length - inCode.length;
        const triggers = inCode.filter((a) => a.kindLabel === 'Trigger').length;
        const tests = inCode.filter((a) => a.kindLabel === 'Test class').length;
        const classes = inCode.length - triggers - tests;
        const parts = [];
        if (triggers) parts.push(`${triggers} ${triggers === 1 ? 'trigger' : 'triggers'}`);
        if (classes) parts.push(`${classes} ${classes === 1 ? 'class' : 'classes'}`);
        if (tests) parts.push(`${tests} test ${tests === 1 ? 'class' : 'classes'}`);
        if (usage.formulas.length) parts.push(`${usage.formulas.length} ${usage.formulas.length === 1 ? 'formula' : 'formulas'}`);
        const reports = this.reportView(field, reportUsage, reportError);
        return {
            ...reports,
            label: field.label,
            apiName: field.apiName,
            chips: chips.map((text) => ({ key: this.nextKey(), text })),
            helpText: field.helpText,
            formula: field.formula,
            verdictCls: style.cls,
            verdictIcon: style.icon,
            verdictTitle: style.title,
            headline: verdict.headline,
            reasons: rows(verdict.reasons),
            hasReasons: verdict.reasons.length > 0,
            data: verdict.data,
            advice: verdict.advice,
            unchecked: rows(verdict.unchecked),
            hasUnchecked: verdict.unchecked.length > 0,
            usedSummary: this.usedSummary(parts, textOnly, usage.scanned),
            apex,
            hasApex: apex.length > 0,
            formulas: usage.formulas.map((f) => ({ key: this.nextKey(), label: f.label, apiName: f.apiName })),
            hasFormulas: usage.formulas.length > 0,
            flows: (this.flows || []).map((f) => ({ key: this.nextKey(), label: f.label, status: f.active ? 'Active' : 'Inactive' })),
            hasFlows: (this.flows || []).length > 0,
            connCls: conn.cls,
            connText: conn.text,
            connDetail: this.connectionDetail(status, deps, groups),
            showConnect: status.state === 'not_connected',
            connectUrl: status.connectUrl || '/lightning/settings/personal/ExternalCredentials/home',
            toolingConnected: !!status.connected,
            depGroups: groups.map((g) => ({
                key: this.nextKey(),
                title: `${g.names.length} ${g.words}`,
                names: g.names.join(', '),
                cls: g.blocking ? 'nr-f-dep' : 'nr-f-dep is-info'
            })),
            hasDepGroups: groups.length > 0,
            depsTruncated: !!deps.truncated
        };
    }

    /** The line under the connection banner: always says what the "Where is this used?" check found. */
    connectionDetail(status, deps, groups) {
        if (status.state !== 'connected') return status.message || '';
        if (deps.note) return deps.note; // e.g. standard fields aren't tracked
        if (!groups.length) {
            return 'Nothing in that list points to this field: no flows, validation rules, page layouts, Lightning pages, reports or other metadata use it.';
        }
        const total = groups.reduce((n, g) => n + g.names.length, 0);
        return `It lists ${total} ${total === 1 ? 'item' : 'items'} that use this field, shown at the end of "Where it's used" below.`;
    }

    /** "Used in 2 classes, and mentioned only in text in 1 more." */
    usedSummary(parts, textOnly, scanned) {
        const searched = ` Searched ${scanned} Apex classes and triggers.`;
        const text = textOnly === 1 ? 'Apex class or trigger' : 'Apex classes and triggers';
        if (parts.length && textOnly) return `Used in ${parts.join(', ')}, and mentioned only in text in ${textOnly} more.${searched}`;
        if (parts.length) return `Used in ${parts.join(', ')}.${searched}`;
        if (textOnly) return `Mentioned only in text in ${textOnly} ${text}.${searched}`;
        return `Not found in any of the ${scanned} Apex classes and triggers, or in this object's formulas.`;
    }

    /** "Used in reports": one card per report, with its API name and every place the field appears. */
    reportView(field, reportUsage, reportError) {
        if (reportError) {
            return { reportCards: [], hasReportCards: false, reportsSummary: '', reportsNotes: [{ key: this.nextKey(), text: `Couldn't read the reports: ${reportError}` }], hasReportsNotes: true };
        }
        if (!reportUsage) return { reportCards: [], hasReportCards: false, reportsSummary: '', reportsNotes: [], hasReportsNotes: false };
        const cards = reportUsage.hits.map((h) => {
            const c = REPORT_CERTAINTY[h.certainty] || REPORT_CERTAINTY.maybe;
            return {
                key: this.nextKey(),
                name: h.name,
                developerName: h.developerName,
                url: `/lightning/r/Report/${h.id}/view`,
                meta: [h.folderName, h.format, h.reportType, h.namespacePrefix ? `${h.namespacePrefix} package` : ''].filter(Boolean).join(' · '),
                badge: c.label,
                badgeCls: c.cls,
                badgeTitle: c.title,
                places: h.places.map((p) => ({
                    key: this.nextKey(),
                    text: p.label ? `${p.label}: ${p.text}` : `${p.text.charAt(0).toUpperCase()}${p.text.slice(1)}`,
                    token: p.token
                }))
            };
        });
        const n = cards.length;
        const summary = n
            ? `Used in ${n} of the ${reportUsage.checked} ${reportUsage.checked === 1 ? 'report' : 'reports'} you can open.`
            : `Not used in any of the ${reportUsage.checked} ${reportUsage.checked === 1 ? 'report' : 'reports'} you can open.`;
        const notes = [];
        const u = reportUsage.unreadable.length;
        if (u) notes.push(`${u} ${u === 1 ? "report couldn't" : "reports couldn't"} be read (no access, or a report type Salesforce can't describe): ${reportUsage.unreadable.slice(0, 5).map((r) => r.name).join(', ')}${u > 5 ? ` and ${u - 5} more` : ''}.`);
        if (reportUsage.truncated) notes.push('Only the 2,000 most recently changed reports were checked.');
        if (!field.custom) notes.push('Standard report types give some standard fields their own column names, so a few uses of a standard field may be missed.');
        notes.push('Not checked: bucket fields and custom summary formulas that refer to the field by name, dashboards, and report subscriptions.');
        return {
            reportCards: cards,
            hasReportCards: n > 0,
            reportsSummary: summary,
            reportsNotes: notes.map((text) => ({ key: this.nextKey(), text })),
            hasReportsNotes: notes.length > 0
        };
    }

    get showEmpty() {
        return !this.field && !this.fieldsLoading && !this.fieldsError;
    }
}
