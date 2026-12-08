import { LightningElement, api } from 'lwc';
import startScan from '@salesforce/apex/OrgNarratorFieldScanController.startScan';
import getLatestScan from '@salesforce/apex/OrgNarratorFieldScanController.getLatestScan';
import getScanResults from '@salesforce/apex/OrgNarratorFieldScanController.getScanResults';
import cancelScan from '@salesforce/apex/OrgNarratorFieldScanController.cancelScan';

// While a scan runs in the background, ask for its progress this often
const POLL_MS = 4000;
const PAGE_SIZE = 50;

const VERDICTS = [
    { value: 'Likely unused', label: 'Likely unused', cls: 'is-likely' },
    { value: 'Possibly unused', label: 'Possibly unused', cls: 'is-possibly' },
    { value: 'In use', label: 'In use', cls: 'is-inuse' }
];
const VERDICT_CLASS = Object.fromEntries(VERDICTS.map((v) => [v.value, v.cls]));

function errorMessage(e) {
    if (!e) return 'Unknown error';
    if (e.body && e.body.message) return e.body.message;
    return e.message || String(e);
}

function num(n) {
    return Number(n || 0).toLocaleString('en-US');
}

function day(value) {
    if (!value) return '';
    return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function dayTime(value) {
    if (!value) return '';
    return new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function csvCell(value) {
    const s = value === null || value === undefined ? '' : String(value);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Unused Fields: starts the background scan (Batch Apex), follows its progress, and lists every
 * custom field with a verdict, a score and the reasons, most likely unused first.
 */
export default class OrgNarratorUnusedFields extends LightningElement {
    scan;
    results = [];
    truncated = false;
    loading = true;
    starting = false;
    error;
    scope = 'all';
    verdictFilter = 'Likely unused';
    objectFilter = '';
    search = '';
    shown = PAGE_SIZE;
    open = new Set();
    pollTimer = null;

    connectedCallback() {
        this.refresh();
    }

    disconnectedCallback() {
        this.stopPolling();
    }

    // ---------- loading and polling ----------

    async refresh() {
        this.error = undefined;
        try {
            const s = await getLatestScan();
            this.scan = s;
            if (s && s.running) this.startPolling();
            else if (s) await this.loadResults(s.scanId);
        } catch (e) {
            this.error = errorMessage(e);
        } finally {
            this.loading = false;
        }
    }

    async loadResults(scanId) {
        const r = await getScanResults({ scanId });
        this.scan = r.scan;
        this.results = r.results || [];
        this.truncated = r.truncated;
        this.shown = PAGE_SIZE;
        this.open = new Set();
        // Start on the most useful list that has something in it
        if (!this.results.some((x) => x.Verdict__c === this.verdictFilter)) {
            const first = VERDICTS.find((v) => this.results.some((x) => x.Verdict__c === v.value));
            this.verdictFilter = first ? first.value : 'all';
        }
    }

    startPolling() {
        if (this.pollTimer) return;
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this.pollTimer = setInterval(() => this.poll(), POLL_MS);
    }

    stopPolling() {
        if (this.pollTimer) clearInterval(this.pollTimer);
        this.pollTimer = null;
    }

    async poll() {
        try {
            const s = await getLatestScan();
            this.scan = s;
            if (!s || !s.running) {
                this.stopPolling();
                if (s) await this.loadResults(s.scanId);
            }
        } catch (e) {
            this.error = errorMessage(e);
            this.stopPolling();
        }
    }

    // ---------- actions ----------

    handleScope(event) {
        this.scope = event.target.value;
    }

    async handleStart() {
        this.starting = true;
        this.error = undefined;
        try {
            await startScan({ scope: this.scope });
            this.results = [];
            await this.refresh();
        } catch (e) {
            this.error = errorMessage(e);
        } finally {
            this.starting = false;
        }
    }

    async handleCancel() {
        try {
            this.scan = await cancelScan({ scanId: this.scan.scanId });
            this.stopPolling();
            if (this.scan) await this.loadResults(this.scan.scanId);
        } catch (e) {
            this.error = errorMessage(e);
        }
    }

    handleVerdict(event) {
        this.verdictFilter = event.currentTarget.dataset.value;
        this.shown = PAGE_SIZE;
    }

    handleObject(event) {
        this.objectFilter = event.target.value;
        this.shown = PAGE_SIZE;
    }

    handleSearch(event) {
        this.search = event.target.value;
        this.shown = PAGE_SIZE;
    }

    showMore() {
        this.shown += PAGE_SIZE;
    }

    toggleRow(event) {
        const id = event.currentTarget.dataset.id;
        const next = new Set(this.open);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        this.open = next;
    }

    /** Downloads the filtered list as CSV, built in the browser; nothing is sent anywhere. */
    exportCsv() {
        const header = ['Object', 'Object API name', 'Field', 'Field API name', 'Type', 'Verdict', 'Score',
            'Records', 'With a value', 'With a value (last 12 months)', 'Newest record with a value',
            'Last history change', 'Used by', 'Reports', 'Readable by (profiles + permission sets)', 'Field Usage', 'Name hint', 'Reasons'];
        const lines = [header.map(csvCell).join(',')];
        for (const r of this.filtered) {
            lines.push([
                r.Object_Label__c, r.Object_Api_Name__c, r.Field_Label__c, r.Field_Api_Name__c, r.Field_Type__c,
                r.Verdict__c, r.Score__c, r.Records_Total__c, r.Records_Filled__c, r.Filled_Recently__c,
                day(r.Last_Value_Date__c), day(r.Last_History_Change__c),
                r.References_Checked__c ? (r.Reference_Summary__c || 'nothing') : 'not checked',
                r.Reports__c === null || r.Reports__c === undefined ? 'not checked' : (r.Report_Names__c || 'none'),
                r.Readable_By__c, r.Business_Status__c, r.Name_Hint__c, (r.Reasons__c || '').replace(/\n/g, ' | ')
            ].map(csvCell).join(','));
        }
        const link = document.createElement('a');
        link.href = `data:text/csv;charset=utf-8,${encodeURIComponent(lines.join('\n'))}`;
        link.download = `Org-Narrator-Unused-Fields-${new Date().toISOString().slice(0, 10)}.csv`;
        link.style.display = 'none';
        this.template.querySelector('.nr').appendChild(link);
        link.click();
        link.remove();
    }

    // ---------- scan card ----------

    get hasScan() {
        return !!this.scan;
    }

    get isRunning() {
        return !!(this.scan && this.scan.running);
    }

    get showStart() {
        return !this.loading && !this.isRunning;
    }

    get startLabel() {
        if (this.starting) return 'Starting…';
        return this.hasScan ? 'Scan again' : 'Start scan';
    }

    get scopeAllSelected() {
        return this.scope === 'all';
    }

    get scopeCustomSelected() {
        return this.scope === 'custom';
    }

    get progressPct() {
        const s = this.scan;
        if (!s || !s.objectsTotal) return 0;
        return Math.min(100, Math.round((s.objectsDone / s.objectsTotal) * 100));
    }

    get progressStyle() {
        return `width: ${this.progressPct}%`;
    }

    get progressText() {
        const s = this.scan;
        if (!s) return '';
        if (s.status === 'Queued') return 'Waiting for Salesforce to start the job…';
        return `${num(s.objectsDone)} of ${num(s.objectsTotal)} objects · ${num(s.fieldsScanned)} fields so far`;
    }

    get scanSummary() {
        const s = this.scan;
        if (!s) return '';
        const when = s.finished ? `finished ${dayTime(s.finished)}` : `started ${dayTime(s.started)}`;
        const status = s.status === 'Completed' ? '' : ` · ${s.status}`;
        return `${s.name} · ${s.scope || ''} · ${when}${status}`;
    }

    get scanNotes() {
        return this.scan && this.scan.notes ? this.scan.notes.split('\n').map((text, i) => ({ key: `n${i}`, text })) : [];
    }

    get hasScanNotes() {
        return this.scanNotes.length > 0;
    }

    get referencesStatus() {
        return this.scan ? this.scan.referencesStatus : '';
    }

    get referencesCls() {
        return this.referencesStatus && this.referencesStatus.startsWith('Checked') ? 'nr-u-refs is-ok' : 'nr-u-refs is-warn';
    }

    get reportsStatus() {
        return this.scan ? this.scan.reportsStatus : '';
    }

    get reportsCls() {
        return this.reportsStatus && this.reportsStatus.startsWith('Checked') ? 'nr-u-refs is-ok' : 'nr-u-refs is-warn';
    }

    // ---------- results ----------

    get hasResults() {
        return !this.isRunning && this.results.length > 0;
    }

    get noResults() {
        return !this.loading && !this.isRunning && this.hasScan && this.results.length === 0;
    }

    get tiles() {
        const count = (v) => this.results.filter((r) => r.Verdict__c === v).length;
        const all = [{ value: 'all', label: 'Fields scanned', n: this.results.length, cls: 'is-all' }]
            .concat(VERDICTS.map((v) => ({ value: v.value, label: v.label, n: count(v.value), cls: v.cls })));
        return all.map((t) => ({
            key: t.value,
            value: t.value,
            label: t.label,
            n: num(t.n),
            cssClass: `nr-u-tile ${t.cls}${this.verdictFilter === t.value ? ' is-active' : ''}`,
            pressed: this.verdictFilter === t.value ? 'true' : 'false'
        }));
    }

    get objectOptions() {
        const byObject = new Map();
        for (const r of this.results) {
            if (this.verdictFilter !== 'all' && r.Verdict__c !== this.verdictFilter) continue;
            const key = r.Object_Api_Name__c;
            if (!byObject.has(key)) byObject.set(key, { label: r.Object_Label__c, n: 0 });
            byObject.get(key).n += 1;
        }
        const opts = [...byObject.entries()]
            .sort((a, b) => a[1].label.localeCompare(b[1].label))
            .map(([value, o]) => ({ key: value, value, label: `${o.label} (${o.n})`, selected: value === this.objectFilter }));
        return [{ key: '_all', value: '', label: 'All objects', selected: !this.objectFilter }, ...opts];
    }

    get filtered() {
        const words = (this.search || '').toLowerCase().split(/\s+/).filter(Boolean);
        return this.results.filter((r) => {
            if (this.verdictFilter !== 'all' && r.Verdict__c !== this.verdictFilter) return false;
            if (this.objectFilter && r.Object_Api_Name__c !== this.objectFilter) return false;
            if (!words.length) return true;
            const text = `${r.Field_Label__c} ${r.Field_Api_Name__c} ${r.Object_Label__c} ${r.Object_Api_Name__c}`.toLowerCase();
            return words.every((w) => text.includes(w));
        });
    }

    /** Inside Org Narrator: no frame or title of its own, and Open Field Story stays on the page. */
    @api embedded = false;

    get rootClass() {
        return this.embedded ? 'nr is-embedded' : 'nr';
    }

    /** Embedded: ask Org Narrator to show the field's story (event "openfield"). */
    openField(event) {
        const r = this.results.find((x) => x.Id === event.currentTarget.dataset.id);
        if (!r) return;
        this.dispatchEvent(new CustomEvent('openfield', {
            detail: { objectApiName: r.Object_Api_Name__c, fieldApiName: r.Field_Api_Name__c }
        }));
    }

    get rows() {
        return this.filtered.slice(0, this.shown).map((r) => {
            const isOpen = this.open.has(r.Id);
            return {
                key: r.Id,
                id: r.Id,
                label: r.Field_Label__c,
                api: r.Field_Api_Name__c,
                objectLabel: r.Object_Label__c,
                objectApi: r.Object_Api_Name__c,
                verdict: r.Verdict__c,
                verdictCls: `nr-u-verdict ${VERDICT_CLASS[r.Verdict__c] || ''}`,
                score: r.Score__c,
                scoreTitle: `Score ${r.Score__c} of 100: how likely it is unused`,
                type: (r.Field_Type__c || '').toLowerCase(),
                facts: this.factsOf(r),
                reasons: (r.Reasons__c || '').split('\n').filter(Boolean).map((text, i) => ({ key: `${r.Id}-${i}`, text })),
                description: r.Field_Description__c,
                dataNote: r.Data_Note__c,
                url: `/lightning/n/Org_Narrator?c__object=${encodeURIComponent(r.Object_Api_Name__c)}&c__field=${encodeURIComponent(r.Field_Api_Name__c)}`,
                isOpen,
                toggleLabel: isOpen ? 'Hide reasons' : 'Show reasons',
                cardCls: `nr-u-card${isOpen ? ' is-open' : ''}`
            };
        });
    }

    /** The few facts that decide the verdict, as short coloured chips. */
    factsOf(r) {
        const facts = [];
        const add = (text, tone) => facts.push({ key: `${r.Id}-f${facts.length}`, text, cssClass: `nr-u-fact is-${tone}` });
        const checkbox = r.Field_Type__c === 'BOOLEAN';
        if (r.Records_Filled__c === null || r.Records_Filled__c === undefined) {
            add('data not counted', 'neutral');
        } else if (!r.Records_Total__c) {
            add('no records', 'neutral');
        } else {
            const pct = (r.Records_Filled__c * 100) / r.Records_Total__c;
            const pctText = pct > 0 && pct < 1 ? '<1' : Math.round(pct);
            add(`${num(r.Records_Filled__c)} of ${num(r.Records_Total__c)} ${checkbox ? 'ticked' : 'filled'} (${pctText}%)`, r.Records_Filled__c === 0 || pct < 1 ? 'bad' : 'good');
            if (r.Records_Filled__c > 0 && r.Filled_Recently__c === 0) {
                add(r.Last_Value_Date__c ? `newest value ${day(r.Last_Value_Date__c)}` : 'nothing new in 12 months', 'bad');
            }
        }
        if (r.References_Checked__c) {
            if (r.References__c > 0) add(`used by ${r.Reference_Summary__c}`, 'good');
            else add('nothing refers to it', 'bad');
        } else {
            add('references not checked', 'neutral');
        }
        if (r.Reports__c > 0) add(r.Reports__c === 1 ? `in report ${r.Report_Names__c}` : `in ${r.Reports__c} reports`, 'neutral'); // a report alone isn't evidence of use
        if (r.Readable_By__c === 0) add('nobody can see it', 'bad');
        if (r.Name_Hint__c) add(r.Name_Hint__c.replace(/^Its /, ''), 'bad');
        if (r.Business_Status__c && r.Business_Status__c !== 'Active') add(`Field Usage: ${r.Business_Status__c}`, 'bad');
        if (r.History_Tracked__c && r.Last_History_Change__c) add(`last change ${day(r.Last_History_Change__c)}`, 'neutral');
        return facts;
    }

    get hasMore() {
        return this.filtered.length > this.shown;
    }

    get moreLabel() {
        return `Show more (${num(this.filtered.length - this.shown)} left)`;
    }

    get listSummary() {
        const n = this.filtered.length;
        const label = this.verdictFilter === 'all' ? 'fields' : `${this.verdictFilter.toLowerCase()} ${n === 1 ? 'field' : 'fields'}`;
        return `${num(n)} ${label}${this.truncated ? ' (only the 3,000 most likely unused were loaded)' : ''}`;
    }

    get hasFiltered() {
        return this.filtered.length > 0;
    }
}
