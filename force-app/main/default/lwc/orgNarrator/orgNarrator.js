import { LightningElement, api, wire } from 'lwc';
import { CurrentPageReference } from 'lightning/navigation';
import { loadScript } from 'lightning/platformResourceLoader';
import APEX_NARRATOR from '@salesforce/resourceUrl/ApexNarrator';
import getObjectOptions from '@salesforce/apex/OrgNarratorController.getObjectOptions';
import getObjectAutomation from '@salesforce/apex/OrgNarratorController.getObjectAutomation';
import getClassBodies from '@salesforce/apex/OrgNarratorController.getClassBodies';
import getSettingsRecords from '@salesforce/apex/OrgNarratorController.getSettingsRecords';
import getValidationRules from '@salesforce/apex/OrgNarratorTooling.getValidationRules';
import getFieldOptions from '@salesforce/apex/OrgNarratorFieldController.getFieldOptions';
import getFlowMetadata from '@salesforce/apex/OrgNarratorTooling.getFlowMetadata';
import polishAs from '@salesforce/apex/OrgNarratorEinstein.polishAs';
import getSettings from '@salesforce/apex/OrgNarratorSettings.getSettings';
import setEinsteinAuto from '@salesforce/apex/OrgNarratorSettings.setEinsteinAuto';

// How many levels of class calls to follow from a trigger. Enterprise frameworks need 5:
// trigger -> dispatcher -> handleAfterInsert -> onAfterInsert -> helper -> service.
const MAX_CALL_DEPTH = 5;

// getClassBodies accepts at most this many names per call.
const CLASS_BATCH = 50;

// A-Z jump strip in the object dropdown, shown once the list is at least this long.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const ALPHABET_MIN_MATCHES = 20;

// Custom objects by API name: __c (objects), __e (platform events), __b (big objects),
// __x (external objects), __mdt (custom metadata). Managed ones too, e.g. FSL__Thing__c.
const CUSTOM_SUFFIX = /__(c|e|b|x|mdt)$/i;
const isCustomObject = (apiName) => CUSTOM_SUFFIX.test(apiName || '');

// Remembers the "Custom only" choice in this browser.
const CUSTOM_ONLY_KEY = 'orgNarrator.customOnly';

// Shown as one-click chips under the search box (only those that exist in the org).
const QUICK_PICKS = ['Account', 'Contact', 'Lead', 'Opportunity', 'Case'];

const RECORD_TRIGGER_LABELS = {
    Create: 'Runs when a record is created',
    Update: 'Runs when a record is updated',
    CreateAndUpdate: 'Runs when a record is created or updated',
    Delete: 'Runs when a record is deleted'
};

// Save-order stages: colour tone and icon for each.
const STAGES = {
    beforeFlows: { number: 1, title: 'Before-save flows', tone: 'teal', icon: 'utility:flow',
        help: 'Fast field updates on the same record, before triggers run.' },
    beforeTriggers: { number: 2, title: 'Before triggers', tone: 'indigo', icon: 'utility:apex',
        help: 'Apex that runs before the record is saved.' },
    validation: { number: 3, title: 'Validation rules', tone: 'amber', icon: 'utility:rules',
        help: 'Rules that can block the save with an error message.' },
    afterTriggers: { number: 4, title: 'After triggers', tone: 'violet', icon: 'utility:apex',
        help: 'Apex that runs after the record is saved.' },
    afterFlows: { number: 5, title: 'After-save flows', tone: 'sky', icon: 'utility:flow',
        help: 'Flows that update other records, send emails or call actions.' }
};

// Coloured tag shown before each narrated sentence, by engine fact type.
const FLOW_STEP_TYPES = {
    write: 'fieldWrite',
    create: 'dml',
    update: 'dml',
    delete: 'dml',
    read: 'soql',
    email: 'email',
    apex: 'calls',
    subflow: 'calls',
    async: 'async',
    block: 'addError'
};

// Loading card: shown after SHOW_AFTER ms (fast loads never flash it); extra text at SLOW and VERY_SLOW
const PROGRESS_SHOW_AFTER = 300;
const PROGRESS_SLOW = 3000;
const PROGRESS_VERY_SLOW = 7000;
const PROGRESS_ORDER = ['find', 'triggers', 'rules', 'flows'];

const TYPE_TAGS = {
    soql: { label: 'Query', tone: 'sky' },
    dynamicSoql: { label: 'Dyn. query', tone: 'amber' },
    dml: { label: 'Saves', tone: 'rose' },
    fieldWrite: { label: 'Sets field', tone: 'teal' },
    dynamicField: { label: 'Dyn. field', tone: 'amber' },
    email: { label: 'Email', tone: 'violet' },
    callout: { label: 'Callout', tone: 'orange' },
    async: { label: 'Async', tone: 'indigo' },
    calls: { label: 'Calls', tone: 'slate' },
    addError: { label: 'Blocks save', tone: 'rose' },
    dynamicDispatch: { label: 'Dynamic', tone: 'amber' }
};

function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** "Read 2 validation rules", or why nothing could be read (no Tooling connection yet). */
function countText(n, word, verb, state) {
    if (state === 'not_connected') return `${word.charAt(0).toUpperCase()}${word.slice(1)}s: Tooling API not connected`;
    if (state === 'not_set_up') return `${word.charAt(0).toUpperCase()}${word.slice(1)}s: Tooling API not set up`;
    if (state && state !== 'connected') return `${word.charAt(0).toUpperCase()}${word.slice(1)}s: couldn't be read`;
    return `${verb} ${plural(n, word)}`;
}

/**
 * Resolves after the browser has had a chance to paint. In a hidden tab nothing is painted
 * (and animation frames wait until the tab is shown), so it resolves straight away there.
 */
function nextFrame() {
    if (document.hidden) return Promise.resolve();
    // eslint-disable-next-line @lwc/lwc/no-async-operation
    return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

// Pause for a repaint at most this often while classes are parsed (pausing has its own small cost)
const YIELD_EVERY_MS = 50;

/**
 * Filters picker options by a search term. Every word must appear in the label or API name
 * (case-insensitive). Ranking: label starts with the first word, then API name starts with it,
 * then a word in the label starts with it, then anything else. Ties keep alphabetical order.
 */
function filterOptions(options, term) {
    const words = (term || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return options;
    const first = words[0];
    const ranked = [];
    options.forEach((o, index) => {
        const label = (o.label || '').toLowerCase();
        const api = (o.value || '').toLowerCase();
        const haystack = `${label} ${api}`;
        if (!words.every((w) => haystack.includes(w))) return;
        let rank = 3;
        if (label.startsWith(first)) rank = 0;
        else if (api.startsWith(first)) rank = 1;
        else if (label.includes(` ${first}`)) rank = 2;
        ranked.push({ o, rank, index });
    });
    ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
    return ranked.map((r) => r.o);
}

/** The server sends labels as "Label (ApiName)"; this returns just "Label". */
function displayName(option) {
    const suffix = ` (${option.value})`;
    return option.label && option.label.endsWith(suffix) ? option.label.slice(0, -suffix.length) : option.label;
}

/** What the search box shows once an object is chosen: "Label (ApiName)". */
function chosenText(option) {
    return `${displayName(option)} (${option.value})`;
}

function article(word) {
    return /^[aeiou]/i.test(word || '') ? 'an' : 'a';
}

function errorMessage(e) {
    if (!e) return 'Unknown error';
    if (e.body && e.body.message) return e.body.message;
    return e.message || String(e);
}

export default class OrgNarrator extends LightningElement {
    /** Set automatically when the component sits on a record page. */
    @api objectApiName;
    // Deep links: /lightning/n/Org_Narrator?c__object=X&c__field=Y opens a field's story,
    // ?c__view=unused opens the Unused fields view, ?c__view=guide the Org guide.
    unusedOpened = false; // the Unused fields view was shown once: keep it mounted
    view = 'story'; // 'story' (one object's automation + Field Story) | 'unused' (unused-field scan) | 'guide' (org guide)
    guideOpened = false; // the Org guide view was shown once: keep it mounted
    linkObject;
    linkField;
    initialField; // passed to the Field Story, which picks it once the fields are loaded

    @wire(CurrentPageReference)
    setPageReference(ref) {
        const state = (ref && ref.state) || {};
        this.linkObject = state.c__object;
        this.linkField = state.c__field;
        if ((state.c__view === 'unused' || state.c__view === 'guide') && !this.objectApiName) this.view = state.c__view;
        else if (state.c__object) this.view = 'story';
        this.applyLink();
    }

    options = [];
    selected;
    // Object search: searchTerm is what the box shows; filterTerm is what we filter by
    // (empty right after focus, so the full list shows even when a choice is displayed).
    searchTerm = '';
    filterTerm = '';
    dropdownOpen = false;
    activeIndex = 0;
    scrollActiveIntoView = false;
    scrollToValue = null; // after an A-Z jump: put this option at the top of the list
    customOnly = false; // "Custom only" toggle: hide standard objects in the picker

    objectLabel;
    stages = [];
    warnings = [];
    counts = { triggers: 0, flows: 0, actions: 0 };
    objectFlows = []; // record-triggered flows on the object, passed to the Field Story
    totalCount = 0;
    collapsed = new Set(); // keys of automation cards the user has collapsed
    detailsOpen = new Set(); // keys of trigger cards showing their step-by-step code details
    isFullscreen = false; // component covers the whole window (above the Salesforce header)
    browserFullscreen = false; // the browser's own full screen (hides tabs and address bar) is on
    loading = false;
    error;
    // Loading card (live checklist + timed messages)
    progress = {}; // step id -> { state: 'pending' | 'active' | 'done', text }
    progressLevel = 0; // 0 hidden, 1 shown, 2 slow (3 s), 3 very slow (7 s)
    progressTimers = [];
    loadToken = 0; // bumped by every load and by Cancel; a load whose token is stale stops quietly
    shownObject; // the object whose story is on screen (Cancel goes back to it)

    engine;
    classCache = new Map(); // engine's parsed-class cache (lower-case class name -> parsed class or null)
    // Einstein (opt-in): paragraphs written from the rule-based text on screen, never from code
    aiText = {};       // card key -> paragraph
    aiSummary = '';    // the whole object
    aiBusy = false;
    aiConfirm = false;
    aiNote = '';
    // Org setting (admins): Einstein explains every object automatically. Off by default.
    einsteinAuto = false;
    einsteinAvailable = false; // the Einstein add-on is installed (else every Einstein button is hidden)
    canEditSettings = false;
    savingAuto = false;
    settingsReady = Promise.resolve();
    settingsCache = new Map(); // "Object|Type1,Type2" -> promise of getSettingsRecords result
    keySeq = 0;

    // ---------- lifecycle ----------

    async connectedCallback() {
        this.settingsReady = getSettings()
            .then((s) => this.applySettings(s))
            .catch(() => {}); // no settings: Einstein stays manual
        try {
            this.customOnly = window.localStorage.getItem(CUSTOM_ONLY_KEY) === 'true';
        } catch {
            this.customOnly = false; // storage blocked: just start with everything shown
        }
        this.loading = true;
        try {
            await loadScript(this, APEX_NARRATOR);
            this.engine = window.ApexNarrator;
            this.options = await getObjectOptions();
            if (this.objectApiName) {
                this.selected = this.objectApiName;
                await this.load();
            } else if (this.linkObject) {
                await this.applyLink();
            }
        } catch (e) {
            this.error = errorMessage(e);
        } finally {
            this.loading = false;
        }
    }

    disconnectedCallback() {
        this.exitFullscreen();
    }

    renderedCallback() {
        if (this.scrollToValue) {
            const value = this.scrollToValue;
            this.scrollToValue = null;
            const list = this.template.querySelector('.nr-list');
            const option = this.template.querySelector(`.nr-option[data-value="${value}"]`);
            if (list && option) list.scrollTop = option.offsetTop;
            return;
        }
        if (this.scrollActiveIntoView) {
            this.scrollActiveIntoView = false;
            const active = this.template.querySelector('.nr-option.is-active');
            if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
        }
    }

    // ---------- getters: result ----------

    get hasResult() {
        return !this.loading && !this.error && this.stages.length > 0;
    }

    get showProgress() {
        return this.loading && this.progressLevel > 0 && Object.keys(this.progress).length > 0;
    }

    get progressTitle() {
        return `Reading ${this.loadingLabel} automation…`;
    }

    get loadingLabel() {
        const chosen = this.chosenOption;
        return chosen ? displayName(chosen) : this.selected || 'the';
    }

    get progressSteps() {
        return PROGRESS_ORDER.filter((id) => this.progress[id]).map((id) => {
            const s = this.progress[id];
            return { key: id, text: s.text, cssClass: `nr-prog__step is-${s.state}`, state: s.state };
        });
    }

    get progressSlow() {
        return this.progressLevel === 2;
    }

    get progressVerySlow() {
        return this.progressLevel >= 3;
    }

    get progressSlowText() {
        return `Still working. Org Narrator reads every trigger, class and flow on ${this.loadingLabel} and explains them, which takes a few seconds on orgs with lots of code.`;
    }

    get progressVerySlowText() {
        return `${this.loadingLabel} has a lot of automation, so this is taking longer than usual. Nothing leaves your org: everything is read and explained here in your browser.`;
    }

    get canCancelLoad() {
        return this.progressVerySlow;
    }

    get hasWarnings() {
        return this.warnings.length > 0;
    }

    get showEmptyState() {
        return !this.loading && !this.error && !this.selected;
    }

    get summary() {
        if (this.totalCount === 0) {
            return `No active triggers or record-triggered flows run when ${article(this.objectLabel)} ${this.objectLabel} record is saved.`;
        }
        const noun = this.totalCount === 1 ? 'active automation runs' : 'active automations run';
        return `When ${article(this.objectLabel)} ${this.objectLabel} record is saved, ${this.totalCount} ${noun} in this order.`;
    }

    get stats() {
        const warningCount = this.warnings.length;
        return [
            { key: 'triggers', label: 'Triggers', value: this.counts.triggers, tone: 'indigo' },
            { key: 'flows', label: 'Flows', value: this.counts.flows, tone: 'teal' },
            { key: 'actions', label: 'Actions found', value: this.counts.actions, tone: 'sky' },
            { key: 'warnings', label: 'Warnings', value: warningCount, tone: warningCount ? 'amber' : 'green' }
        ].map((s) => ({ ...s, cssClass: `nr-stat nr-tone-${s.tone}` }));
    }

    /** Stages decorated for the template: tone classes, entrance delay, open/closed cards. */
    // ---------- Einstein (opt-in) ----------

    askEinstein() {
        this.aiConfirm = true;
    }

    cancelEinstein() {
        this.aiConfirm = false;
    }

    clearEinstein() {
        this.aiText = {};
        this.aiSummary = '';
        this.aiNote = '';
    }

    resetEinstein() {
        this.clearEinstein();
        this.aiConfirm = false;
    }

    /** One card as text: the same sentences the card shows, without the code details or developer comments. */
    cardFacts(stage, item) {
        const lines = [`Object: ${this.objectLabel}`, `Automation: ${item.kind} “${item.name}” (${item.statusLabel || 'Active'})`, `Runs in: ${stage.title}`];
        if (item.headline) lines.push(`In short: ${item.headline}`);
        (item.points || []).forEach((p) => lines.push(`Point: ${p.text}`));
        (item.examples || []).forEach((ex) => {
            lines.push(`Example: ${ex.title ? ex.title + ': ' : ''}${ex.scenario || ''}`);
            (ex.steps || []).forEach((s) => lines.push(`Example step: ${s.text}`));
            (ex.otherCases || []).forEach((s) => lines.push(`Otherwise: ${s.text}`));
        });
        (item.blocks || []).forEach((b) => lines.push(`Can stop the save: ${b.text}`));
        (item.settings || []).forEach((t) => (t.rules || []).forEach((r) => lines.push(`Rule admins set up: ${r.title ? r.title + ': ' : ''}${r.text || ''}`)));
        return lines.join('\n');
    }

    objectFacts() {
        const lines = [`Object: ${this.objectLabel}`, `Summary: ${this.summary}`];
        this.stages.forEach((stage) => {
            const active = stage.items.filter((i) => i.active !== false && i.hasSummary);
            if (active.length) lines.push(`${stage.title}: ${active.map((i) => `${i.name}: ${i.headline}`).join(' | ')}`);
        });
        (this.warnings || []).forEach((w) => lines.push(`Warning: ${w.text}`));
        return lines.join('\n');
    }

    async runEinstein() {
        this.aiConfirm = false;
        this.aiBusy = true;
        this.aiNote = '';
        const token = this.loadToken;
        const cards = this.stages.flatMap((stage) => stage.items.filter((i) => i.hasSummary && i.active !== false).map((i) => ({ key: i.key, facts: this.cardFacts(stage, i) })));
        let failed = 0;
        try {
            const [whole] = await polishAs({ facts: [this.objectFacts()], style: 'object' });
            if (token !== this.loadToken) return;
            if (whole.text) this.aiSummary = whole.text;
            else failed += 1;
            for (let i = 0; i < cards.length; i += 5) {
                const batch = cards.slice(i, i + 5);
                // eslint-disable-next-line no-await-in-loop
                const out = await polishAs({ facts: batch.map((c) => c.facts), style: 'automation' });
                if (token !== this.loadToken) return; // another object was opened meanwhile
                const next = { ...this.aiText };
                out.forEach((r, k) => {
                    if (r.text) next[batch[k].key] = r.text;
                    else failed += 1;
                });
                this.aiText = next;
            }
            if (failed) this.aiNote = `Einstein couldn't write ${plural(failed, 'part')}; the rule-based text is still there.`;
        } catch (e) {
            if (token === this.loadToken) this.aiNote = `Einstein couldn't explain this object: ${errorMessage(e)}`;
        } finally {
            if (token === this.loadToken) this.aiBusy = false;
        }
    }

    applySettings(s) {
        this.einsteinAuto = !!(s && s.einsteinAuto);
        this.einsteinAvailable = !!(s && s.einsteinAvailable);
        this.canEditSettings = !!(s && s.canEdit);
    }

    /** After an object loads: explain it with Einstein when the org setting is on. */
    autoEinstein(token) {
        this.settingsReady.then(() => {
            if (token === this.loadToken && this.einsteinAuto && !this.error && this.stages.length && !this.aiBusy) {
                this.runEinstein();
            }
        });
    }

    turnOnAuto() {
        this.aiConfirm = false;
        this.saveAuto(true);
    }

    turnOffAuto() {
        this.saveAuto(false);
    }

    async saveAuto(enabled) {
        this.savingAuto = true;
        try {
            this.applySettings(await setEinsteinAuto({ enabled }));
            if (this.einsteinAuto && this.hasResult && !this.hasEinstein && !this.aiBusy) this.runEinstein();
        } catch (e) {
            this.aiNote = `The Einstein setting couldn't be saved: ${errorMessage(e)}`;
        } finally {
            this.savingAuto = false;
        }
    }

    get showAutoOff() {
        return this.einsteinAuto && this.canEditSettings;
    }

    get showEinsteinButton() {
        return this.showStoryActions && this.einsteinAvailable && !this.einsteinAuto;
    }

    get showEinstein() {
        return this.showStoryActions;
    }

    get hasEinstein() {
        return !!this.aiSummary || Object.keys(this.aiText).length > 0;
    }

    get einsteinDisabled() {
        return this.aiBusy || this.loading;
    }

    get viewStages() {
        return this.stages.map((stage, index) => ({
            ...stage,
            cssClass: `nr-stage nr-tone-${stage.tone}`,
            style: `--nr-delay: ${index * 70}ms`,
            countLabel: stage.comingSoon ? 'soon' : String(stage.items.length),
            items: stage.items.map((item) => {
                const expanded = !this.collapsed.has(item.key);
                const details = this.detailsOpen.has(item.key);
                return {
                    ...item,
                    aiText: this.aiText[item.key] || '',
                    expanded,
                    // cards without a summary (flows, managed code) just show their lines
                    showLines: !item.hasSummary || details,
                    detailsLabel: `${details ? 'Hide' : 'Show'} ${item.detailsNoun || 'code details'}`,
                    detailsIcon: details ? 'utility:chevronup' : 'utility:chevrondown',
                    detailsExpanded: details ? 'true' : 'false',
                    ariaExpanded: expanded ? 'true' : 'false',
                    cssClass: expanded ? 'nr-item is-open' : 'nr-item'
                };
            })
        }));
    }

    get allItemKeys() {
        return this.stages.flatMap((s) => s.items.map((i) => i.key));
    }

    get toggleAllLabel() {
        const keys = this.allItemKeys;
        return keys.length && keys.every((k) => this.collapsed.has(k)) ? 'Expand all' : 'Collapse all';
    }

    get refreshDisabled() {
        return !this.selected || this.loading || !this.isStoryView;
    }

    // ---------- getters: views ----------

    get unusedMounted() {
        return this.unusedOpened || this.isUnusedView;
    }

    get unusedContentClass() {
        return this.isUnusedView ? 'nr-content' : 'nr-content nr-hidden';
    }

    get storyContentClass() {
        return this.isStoryView ? 'nr-content' : 'nr-content nr-hidden';
    }

    get isStoryView() {
        return this.view === 'story';
    }

    get isGuideView() {
        return this.view === 'guide';
    }

    get guideMounted() {
        return this.guideOpened || this.isGuideView;
    }

    get guideContentClass() {
        return this.isGuideView ? 'nr-content' : 'nr-content nr-hidden';
    }

    get guideTabClass() {
        return this.isGuideView ? 'nr-view is-active' : 'nr-view';
    }

    get guideTabSelected() {
        return this.isGuideView ? 'true' : 'false';
    }

    get isUnusedView() {
        return this.view === 'unused';
    }

    get subtitle() {
        if (this.isUnusedView) return 'Custom fields across the org that look unused, and why.';
        if (this.isGuideView) return 'How this org works: its automation as business processes, for admins who are new to it.';
        return 'Everything that happens when a record is saved, in plain English.';
    }

    get showViewTabs() {
        // On a record page the component tells one object's story: no org-wide views there.
        return !this.objectApiName;
    }

    get storyTabClass() {
        return this.isStoryView ? 'nr-view is-active' : 'nr-view';
    }

    get unusedTabClass() {
        return this.isUnusedView ? 'nr-view is-active' : 'nr-view';
    }

    get storyTabSelected() {
        return this.isStoryView ? 'true' : 'false';
    }

    get unusedTabSelected() {
        return this.isUnusedView ? 'true' : 'false';
    }

    get showStoryActions() {
        return this.isStoryView && this.hasResult;
    }

    get showObjectPicker() {
        return this.showPicker && this.isStoryView;
    }

    // ---------- getters: full screen ----------

    get rootClass() {
        return this.isFullscreen ? 'nr is-fullscreen' : 'nr';
    }

    get fullscreenLabel() {
        return this.isFullscreen ? 'Exit full screen' : 'Full screen';
    }

    get fullscreenTitle() {
        return this.isFullscreen ? 'Exit full screen (Esc)' : 'Full screen: hide the Salesforce header';
    }

    get fullscreenIcon() {
        return this.isFullscreen ? 'utility:contract' : 'utility:expand';
    }

    get fullscreenPressed() {
        return this.isFullscreen ? 'true' : 'false';
    }

    // ---------- getters: picker ----------

    get showPicker() {
        return !this.objectApiName;
    }

    get showQuickPicks() {
        // The popular picks are all standard objects, so they hide with "Custom only".
        return !this.selected && !this.customOnly && this.quickPicks.length > 0;
    }

    get quickPicks() {
        const byValue = new Map(this.options.map((o) => [o.value, o]));
        return QUICK_PICKS.filter((v) => byValue.has(v)).map((v) => ({ value: v, label: displayName(byValue.get(v)) }));
    }

    get optionCountLabel() {
        const n = this.baseOptions.length;
        return this.customOnly ? `${n} custom` : `${n} objects`;
    }

    /** Objects the picker offers before any search text: all, or only custom ones. */
    get baseOptions() {
        return this.customOnly ? this.options.filter((o) => isCustomObject(o.value)) : this.options;
    }

    get customToggleClass() {
        return this.customOnly ? 'nr-toggle is-on' : 'nr-toggle';
    }

    get customToggleTitle() {
        const standard = this.options.length - this.options.filter((o) => isCustomObject(o.value)).length;
        return this.customOnly
            ? 'Showing custom objects only. Click to show standard objects too.'
            : `Hide the ${standard} standard objects (API names without __c, __e, __b, __x or __mdt)`;
    }

    get customOnlyPressed() {
        return this.customOnly ? 'true' : 'false';
    }

    get searchBoxClass() {
        return this.dropdownOpen ? 'nr-search__box is-focused' : 'nr-search__box';
    }

    get dropdownOpenText() {
        return this.dropdownOpen ? 'true' : 'false';
    }

    get filteredOptions() {
        return filterOptions(this.baseOptions, this.filterTerm);
    }

    /** Every matching object (no cap: a few hundred rows render instantly and the dropdown scrolls). */
    get matches() {
        return this.filteredOptions.map((o, i) => ({
            name: displayName(o),
            value: o.value,
            isActive: i === this.activeIndex ? 'true' : 'false',
            cssClass: i === this.activeIndex ? 'nr-option is-active' : 'nr-option'
        }));
    }

    get showAlphabet() {
        return this.filteredOptions.length >= ALPHABET_MIN_MATCHES;
    }

    /** A-Z letters: dimmed when no listed object starts with it, highlighted for the current option. */
    get alphabet() {
        const options = this.filteredOptions;
        const firsts = new Set(options.map((o) => (displayName(o) || '').charAt(0).toUpperCase()));
        const active = options[this.activeIndex];
        const current = active ? (displayName(active) || '').charAt(0).toUpperCase() : '';
        return ALPHABET.map((letter) => {
            const empty = !firsts.has(letter);
            let cssClass = 'nr-az__letter';
            if (empty) cssClass += ' is-empty';
            else if (letter === current) cssClass += ' is-current';
            return {
                letter,
                cssClass,
                ariaDisabled: empty ? 'true' : 'false',
                title: empty ? `No objects start with ${letter}` : `Jump to objects starting with ${letter}`
            };
        });
    }

    get pickerNote() {
        const total = this.filteredOptions.length;
        if (total === 0) return `No objects match "${this.filterTerm}".`;
        return '';
    }

    // ---------- handlers: search ----------

    handleSearchFocus() {
        this.searchTerm = '';
        this.filterTerm = '';
        this.activeIndex = 0;
        this.dropdownOpen = true;
    }

    /** A click on the box after a choice (box still focused, list closed) starts a fresh search. */
    handleSearchClick() {
        if (!this.dropdownOpen) this.handleSearchFocus();
    }

    handleSearchBlur() {
        this.closeSearch();
    }

    handleSearchInput(event) {
        let value = event.target.value || '';
        // Typing into a box that still shows the chosen object (list closed, box still focused):
        // drop the old name and keep only what was just typed.
        const chosen = this.chosenOption;
        if (!this.dropdownOpen && chosen) {
            const shown = chosenText(chosen);
            if (value.startsWith(shown)) value = value.slice(shown.length);
        }
        this.searchTerm = value;
        this.filterTerm = value;
        this.activeIndex = 0;
        this.dropdownOpen = true;
    }

    handleSearchKeydown(event) {
        const count = this.filteredOptions.length;
        switch (event.key) {
            case 'ArrowDown':
                event.preventDefault();
                if (!this.dropdownOpen) {
                    this.handleSearchFocus();
                } else if (count) {
                    this.activeIndex = (this.activeIndex + 1) % count;
                }
                this.scrollActiveIntoView = true;
                break;
            case 'ArrowUp':
                event.preventDefault();
                if (count) this.activeIndex = (this.activeIndex - 1 + count) % count;
                this.scrollActiveIntoView = true;
                break;
            case 'Enter': {
                event.preventDefault();
                const pick = this.matches[this.activeIndex];
                if (this.dropdownOpen && pick) this.selectObject(pick.value);
                break;
            }
            case 'Escape':
                if (this.dropdownOpen) {
                    event.preventDefault();
                    this.closeSearch();
                }
                break;
            default:
        }
    }

    /** Stops a click on the dropdown (including its scrollbar) from blurring the search box. */
    keepFocus(event) {
        event.preventDefault();
    }

    clearSearch() {
        this.handleSearchFocus();
        const input = this.template.querySelector('.nr-search__input');
        if (input) input.focus();
    }

    /** "Custom only" toggle: hides standard objects in the picker; remembered in this browser. */
    toggleCustomOnly() {
        this.customOnly = !this.customOnly;
        this.activeIndex = 0;
        try {
            window.localStorage.setItem(CUSTOM_ONLY_KEY, String(this.customOnly));
        } catch {
            // storage blocked: the toggle still works for this visit
        }
    }

    /** A-Z strip: highlight the first object starting with the letter and scroll it to the top. */
    handleLetterPick(event) {
        event.preventDefault(); // keep focus in the search box so the dropdown stays open
        const letter = event.currentTarget.dataset.letter;
        const options = this.filteredOptions;
        const index = options.findIndex((o) => (displayName(o) || '').toUpperCase().startsWith(letter));
        if (index < 0) return;
        this.activeIndex = index;
        this.scrollToValue = options[index].value;
    }

    handleOptionPick(event) {
        event.preventDefault();
        this.selectObject(event.currentTarget.dataset.value);
    }

    handleQuickPick(event) {
        this.selectObject(event.currentTarget.dataset.value);
    }

    handleViewClick(event) {
        const view = event.currentTarget.dataset.view;
        if (view === this.view) return;
        this.view = view;
        if (view === 'unused') this.unusedOpened = true;
        if (view === 'guide') this.guideOpened = true;
        this.closeSearch();
    }

    /** "Open Field Story" on an Unused fields card: show that field's story in this same page. */
    handleOpenField(event) {
        const { objectApiName, fieldApiName } = event.detail || {};
        if (!objectApiName) return;
        this.view = 'story';
        this.linkObject = objectApiName;
        this.linkField = fieldApiName;
        if (objectApiName === this.selected) {
            // Same object: no reload, just hand the field to the Field Story (it re-renders with it)
            this.initialField = undefined;
            // eslint-disable-next-line @lwc/lwc/no-async-operation
            Promise.resolve().then(() => {
                this.initialField = fieldApiName;
            });
            return;
        }
        this.applyLink();
    }

    /** Opens the object (and field) named in the page URL, once the object list is loaded. */
    applyLink() {
        if (!this.linkObject || this.objectApiName || !this.options.length) return undefined;
        if (this.linkObject === this.selected && this.linkField === this.initialField) return undefined;
        if (!this.options.some((o) => o.value === this.linkObject)) return undefined;
        this.initialField = this.linkField;
        this.selected = this.linkObject;
        this.closeSearch();
        return this.load();
    }

    selectObject(value) {
        this.initialField = undefined;
        this.selected = value;
        this.closeSearch();
        // Leave the box so the next click or Tab-in fires focus and starts a fresh search.
        const input = this.template.querySelector('.nr-search__input');
        if (input) input.blur();
        this.load();
    }

    /** Closes the dropdown and shows the chosen object as "Label (ApiName)" (or nothing) in the box. */
    closeSearch() {
        this.dropdownOpen = false;
        this.filterTerm = '';
        const chosen = this.chosenOption;
        this.searchTerm = chosen ? chosenText(chosen) : '';
    }

    get chosenOption() {
        return this.options.find((o) => o.value === this.selected);
    }

    // ---------- handlers: full screen ----------

    toggleFullscreen() {
        if (this.isFullscreen) this.exitFullscreen();
        else this.enterFullscreen();
    }

    /**
     * Two layers: the component always covers the window (CSS position: fixed, above the Salesforce
     * header), and we also ask the browser for real full screen. If the browser refuses (or Lightning
     * security blocks it), the window-filling layer still works.
     */
    enterFullscreen() {
        this.isFullscreen = true;
        document.addEventListener('fullscreenchange', this.onFullscreenChange);
        const root = this.template.querySelector('.nr');
        // Keep keyboard focus inside the component so Esc reaches handleRootKeydown.
        const active = this.template.activeElement;
        if (root && !active) root.focus({ preventScroll: true });
        try {
            if (root && root.requestFullscreen) {
                root.requestFullscreen()
                    .then(() => {
                        this.browserFullscreen = true;
                    })
                    .catch(() => {
                        this.browserFullscreen = false;
                    });
            }
        } catch {
            this.browserFullscreen = false;
        }
    }

    exitFullscreen() {
        this.isFullscreen = false;
        document.removeEventListener('fullscreenchange', this.onFullscreenChange);
        if (this.browserFullscreen) {
            this.browserFullscreen = false;
            try {
                // Rely on our own flag, not document.fullscreenElement (see handleRootKeydown).
                if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
            } catch {
                // already out of full screen
            }
        }
    }

    // The browser handles Esc itself in real full screen and fires fullscreenchange; leave our layer too.
    onFullscreenChange = () => {
        if (this.browserFullscreen && !document.fullscreenElement) {
            this.browserFullscreen = false;
            this.exitFullscreen();
        }
    };

    // Esc when only our window-filling layer is on (focus is inside the component).
    // Skipped if Esc already closed the search dropdown.
    handleRootKeydown(event) {
        // Don't read document.fullscreenElement here: Lightning's security sandbox can report it
        // differently. In real browser full screen the browser eats Esc itself, so it never gets here.
        if (this.isFullscreen && event.key === 'Escape' && !event.defaultPrevented) {
            event.preventDefault();
            this.exitFullscreen();
        }
    }

    // ---------- handlers: result ----------

    handleRefresh() {
        this.classCache = new Map();
        this.settingsCache = new Map();
        this.load();
    }

    toggleItem(event) {
        const key = event.currentTarget.dataset.key;
        const next = new Set(this.collapsed);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        this.collapsed = next;
    }

    /**
     * Downloads the current object's story as Markdown: summary per automation, then the
     * step-by-step code details, then the Watch out list. Built in the browser; nothing is sent anywhere.
     */
    exportStory() {
        const md = this.buildMarkdown();
        const fileName = `Org-Narrator-${this.selected || 'object'}-${new Date().toISOString().slice(0, 10)}.md`;
        const link = document.createElement('a');
        link.href = `data:text/markdown;charset=utf-8,${encodeURIComponent(md)}`;
        link.download = fileName;
        link.style.display = 'none';
        this.template.querySelector('.nr').appendChild(link);
        link.click();
        link.remove();
    }

    buildMarkdown() {
        const out = [];
        out.push(`# ${this.objectLabel} (${this.selected}): what happens when a record is saved`);
        out.push('');
        out.push(`_Generated by Org Narrator on ${new Date().toLocaleString()}._`);
        out.push('');
        out.push(this.summary);
        for (const stage of this.stages) {
            out.push('');
            out.push(`## ${stage.number}. ${stage.title}`);
            out.push('');
            out.push(`_${stage.help}_`);
            if (stage.comingSoon) {
                out.push('');
                out.push('Coming soon: needs the Tooling API.');
                continue;
            }
            if (stage.notice) {
                out.push('');
                out.push(`_${stage.notice}_`);
            }
            if (!stage.items.length && !stage.notice) {
                out.push('');
                out.push('Nothing runs here.');
                continue;
            }
            for (const item of stage.items) {
                const badges = (item.badges || []).map((b) => b.label).join(', ');
                out.push('');
                out.push(`### ${item.kind}: ${item.name}`);
                out.push('');
                out.push(`${item.statusLabel}${badges ? ` · ${badges}` : ''}${item.locked ? ' · Managed code' : ''}`);
                if (item.hasSummary) {
                    out.push('');
                    out.push(`**In short:** ${item.headline}`);
                    if (item.hasExample) {
                        for (const ex of item.examples) {
                            out.push('');
                            out.push(`**${ex.title || 'Example'}:** ${ex.scenario} ${ex.lead}`);
                            out.push('');
                            ex.steps.forEach((s, i) => out.push(`${i + 1}. ${s.text}`));
                            ex.otherCases.forEach((s) => out.push(`- ${s.text}`));
                            if (ex.alsoRunsOn) out.push('', `_${ex.alsoRunsOn}_`);
                        }
                        if (item.exampleCaveat) out.push('', `_${item.exampleCaveat}_`);
                    }
                    if (item.hasSettings) {
                        out.push('', '**Rules admins set up:**');
                        for (const st of item.settings) {
                            out.push('', `_${st.heading}_`, '');
                            st.rules.forEach((r) => {
                                out.push(`- **${r.title}**${r.disabled ? ' (turned off)' : ''}: ${r.text}`);
                                if (r.example) out.push(`  ${r.example}`);
                            });
                            if (st.note) out.push(`- _${st.note}_`);
                        }
                    }
                    if (item.blocks.length) {
                        out.push('');
                        item.blocks.forEach((b) => out.push(`- **Blocks save:** ${b.text}`));
                    }
                    if (item.notes.length) {
                        out.push('', "**Developer's notes:**", '');
                        item.notes.forEach((n) => out.push(`> ${n.text}`));
                    }
                    if (item.points.length) {
                        out.push('');
                        out.push('**At a glance:**');
                        out.push('');
                        item.points.forEach((p) => out.push(`- ${p.text}`));
                    }
                    out.push('');
                    const noun = item.detailsNoun || 'code details';
                    out.push(`<details><summary>${noun.charAt(0).toUpperCase()}${noun.slice(1)}${item.detailsMeta ? ` (${item.detailsMeta})` : ''}</summary>`);
                    out.push('');
                }
                for (const ln of item.lines) {
                    const indent = '  '.repeat(ln.depth || 0);
                    const tag = ln.tag ? `**[${ln.tag}]** ` : '';
                    const ref = ln.lineRef ? ` _(${ln.lineRef})_` : '';
                    out.push(`${indent}- ${tag}${ln.text}${ref}`);
                }
                if (item.hasSummary) {
                    out.push('');
                    out.push('</details>');
                }
            }
        }
        if (this.warnings.length) {
            out.push('');
            out.push('## Watch out');
            out.push('');
            this.warnings.forEach((w) => out.push(`- ${w.text}`));
        }
        out.push('');
        return out.join('\n');
    }

    toggleDetails(event) {
        const key = event.currentTarget.dataset.key;
        const next = new Set(this.detailsOpen);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        this.detailsOpen = next;
    }

    toggleAll() {
        const keys = this.allItemKeys;
        const allCollapsed = keys.length && keys.every((k) => this.collapsed.has(k));
        this.collapsed = allCollapsed ? new Set() : new Set(keys);
    }

    // ---------- main load ----------

    async load() {
        if (!this.selected) return;
        const token = ++this.loadToken;
        const stale = () => token !== this.loadToken;
        this.resetEinstein();
        const previous = { objectLabel: this.objectLabel, objectFlows: this.objectFlows };
        this.restoreOnCancel = previous;
        this.loading = true;
        this.error = undefined;
        this.startProgress();
        try {
            const forObject = this.selected;
            this.setStep('find', 'active', `Finding the automation on ${this.loadingLabel}`);
            // Validation rules come from the Tooling API (as the user); field labels make their formulas readable
            this.setStep('rules', 'active', 'Reading validation rules');
            const rulesPromise = getValidationRules({ objectApiName: forObject })
                .catch((e) => ({ status: { connected: false, state: 'error', message: errorMessage(e) }, rules: [], total: 0 }))
                .then((r) => {
                    if (!stale()) this.setStep('rules', 'done', countText(r.rules ? r.rules.length : 0, 'validation rule', 'Read', r.status && r.status.state));
                    return r;
                });
            const fieldsPromise = getFieldOptions({ objectApiName: forObject }).catch(() => []);
            const data = await getObjectAutomation({ objectApiName: forObject });
            if (stale()) return;
            this.objectLabel = data.objectLabel;
            // For the Field Story's "not checked yet" list
            this.objectFlows = data.flows.map((f) => ({ label: f.label, active: f.isActive }));
            this.setStep('find', 'done', `Found ${plural(data.triggers.length, 'trigger')} and ${plural(data.flows.length, 'flow')}`);

            // Flow definitions come from the Tooling API too (one query per flow version, as the user): start now
            const sortedFlows = data.flows
                .slice()
                .sort((a, b) => (a.triggerOrder ?? 9999) - (b.triggerOrder ?? 9999) || a.label.localeCompare(b.label));
            const versionIds = sortedFlows.map((f) => f.activeVersionId || f.latestVersionId).filter(Boolean);
            this.setStep('flows', versionIds.length ? 'active' : 'done', versionIds.length ? `Reading ${plural(versionIds.length, 'flow')}` : 'No flows to read');
            const flowPromise = (versionIds.length
                ? getFlowMetadata({ versionIds })
                    .catch((e) => ({ status: { connected: false, state: 'error', message: errorMessage(e) }, metadata: {}, errors: {} }))
                : Promise.resolve({ status: { connected: true, state: 'connected' }, metadata: {}, errors: {} }))
                .then((d) => {
                    if (!stale() && versionIds.length) this.setStep('flows', 'done', countText(Object.keys(d.metadata || {}).length, 'flow', 'Read', d.status && d.status.state));
                    return d;
                });

            const writers = new Map(); // "Obj.Field" -> Set of automation names
            const beforeTriggers = [];
            const afterTriggers = [];
            const phases = data.triggers.reduce((n, tr) => n + (tr.runsBefore ? 1 : 0) + (tr.runsAfter ? 1 : 0), 0);
            let explained = 0;
            const triggerStep = (className) => this.setStep('triggers', 'active',
                `Explaining triggers (${Math.min(explained + 1, phases)} of ${phases})${className ? `: reading ${className}` : ''}`);
            // The engine calls this before parsing each class: show the name and let the pop-up repaint
            this.onClassParse = async (className) => {
                if (stale()) return;
                triggerStep(className);
                if (performance.now() - this.lastYield > YIELD_EVERY_MS) {
                    await nextFrame();
                    this.lastYield = performance.now();
                }
            };
            this.lastYield = performance.now();
            if (phases) triggerStep();
            else this.setStep('triggers', 'done', 'No triggers to explain');
            for (const tr of data.triggers) {
                for (const phase of ['before', 'after']) {
                    if (!(phase === 'before' ? tr.runsBefore : tr.runsAfter)) continue;
                    // Let the checklist repaint before the engine parses (it runs on the main thread)
                    await nextFrame();
                    if (stale()) return;
                    const item = await this.describeTrigger(tr, writers, phase);
                    if (stale()) return;
                    (phase === 'before' ? beforeTriggers : afterTriggers).push(item);
                    explained += 1;
                    if (explained < phases) triggerStep();
                }
            }
            if (phases) this.setStep('triggers', 'done', `Explained ${plural(phases, 'trigger phase')}`);
            const triggers = [...beforeTriggers, ...afterTriggers];

            const flowData = await flowPromise;
            if (stale()) return;
            const fieldLabels = {};
            (await fieldsPromise).forEach((fld) => { fieldLabels[fld.apiName] = fld.label; });
            const flows = sortedFlows.map((fl) => this.describeFlow(fl, flowData, fieldLabels, writers));

            const beforeFlows = flows.filter((fl) => fl.triggerType !== 'RecordAfterSave');
            const afterFlows = flows.filter((fl) => fl.triggerType === 'RecordAfterSave');

            const ruleData = await rulesPromise;
            if (stale()) return;
            const rules = (ruleData.rules || []).map((r) => this.describeValidationRule(r, fieldLabels));
            const validationNotice = this.validationNotice(ruleData);

            this.stages = [
                this.stage(STAGES.beforeFlows, beforeFlows),
                this.stage(STAGES.beforeTriggers, beforeTriggers),
                this.stage(STAGES.validation, rules, false, validationNotice),
                this.stage(STAGES.afterTriggers, afterTriggers),
                this.stage(STAGES.afterFlows, afterFlows)
            ];
            this.totalCount = data.triggers.filter((tr) => tr.status === 'Active').length + flows.filter((fl) => fl.active).length
                + rules.filter((r) => r.active).length;
            this.counts = {
                triggers: data.triggers.length,
                flows: flows.length,
                actions: [...triggers, ...flows].reduce((n, i) => n + i.lines.filter((l) => l.tag).length, 0)
            };
            this.collapsed = new Set();
            // A flow's steps are its explanation, so they start open
            this.detailsOpen = new Set(flows.filter((fl) => fl.hasSummary).map((fl) => fl.key));

            const warnings = [];
            for (const [field, sources] of writers) {
                if (sources.size > 1) {
                    warnings.push({ key: this.nextKey(), text: `${field} is written by ${[...sources].join(' and ')}. The last one to run wins.` });
                }
            }
            const seenWarnings = new Set();
            for (const tr of triggers) {
                tr.warnings.forEach((w) => {
                    const text = `${tr.name}: ${w}`;
                    if (!seenWarnings.has(text)) {
                        seenWarnings.add(text);
                        warnings.push({ key: this.nextKey(), text });
                    }
                });
            }
            this.warnings = warnings;
            this.shownObject = forObject;
            this.autoEinstein(token);
        } catch (e) {
            if (stale()) return;
            this.error = errorMessage(e);
            this.stages = [];
            this.shownObject = undefined;
        } finally {
            if (!stale()) {
                this.loading = false;
                this.stopProgress();
            }
        }
    }

    // ---------- loading card ----------

    startProgress() {
        this.stopProgress();
        this.progress = {};
        this.progressLevel = 0;
        // Timed messages: a fast load never shows the card; slower ones explain why, then offer Cancel
        /* eslint-disable @lwc/lwc/no-async-operation */
        this.progressTimers = [
            setTimeout(() => { this.progressLevel = Math.max(this.progressLevel, 1); }, PROGRESS_SHOW_AFTER),
            setTimeout(() => { this.progressLevel = 2; }, PROGRESS_SLOW),
            setTimeout(() => { this.progressLevel = 3; }, PROGRESS_VERY_SLOW)
        ];
        /* eslint-enable @lwc/lwc/no-async-operation */
    }

    stopProgress() {
        this.progressTimers.forEach((id) => clearTimeout(id));
        this.progressTimers = [];
        this.progressLevel = 0;
        this.progress = {};
    }

    setStep(id, state, text) {
        this.progress = { ...this.progress, [id]: { state, text } };
    }

    /** Cancel: stop waiting and go back to the object that was on screen before. */
    cancelLoad() {
        this.loadToken += 1; // the running load sees a stale token and stops quietly
        const previous = this.restoreOnCancel || {};
        this.objectLabel = previous.objectLabel;
        this.objectFlows = previous.objectFlows || [];
        this.selected = this.shownObject;
        if (!this.shownObject) this.stages = [];
        this.loading = false;
        this.stopProgress();
        this.closeSearch();
    }

    // ---------- triggers ----------

    async describeTrigger(t, writers, phase) {
        const item = {
            key: `${t.id}-${phase}`,
            name: t.name,
            kind: 'Trigger',
            badges: t.events.filter((e) => e.startsWith(phase)).map((e) => ({ key: this.nextKey(), label: e })),
            active: t.status === 'Active',
            statusLabel: t.status === 'Active' ? 'Active' : 'Inactive',
            statusClass: t.status === 'Active' ? 'nr-status is-active' : 'nr-status',
            runsBefore: t.runsBefore,
            runsAfter: t.runsAfter,
            lines: [],
            warnings: []
        };
        if (t.hidden) {
            // Apex names can't contain "__", so "FSL__TR013_..." means namespace FSL.
            const namespace = t.name.includes('__') ? t.name.split('__')[0] : '';
            const pkg = namespace ? `the ${namespace} managed package` : 'a managed package';
            item.locked = true;
            item.managedTitle = `Part of ${pkg}. Salesforce hides managed-package code, so it can't be read.`;
            item.lines.push(this.line(0,
                `Managed code from ${pkg}: you don't have access to read this code, so its logic can't be explained.`,
                'is-locked'));
            return item;
        }
        // The engine does the phase filtering and follows calls: static, instance (new X().run()),
        // this.x() and inherited methods/overrides. It asks us for class bodies when it needs them.
        const progressHook = this.onClassParse;
        const story = await this.engine.traceTrigger({ name: t.name, body: t.body, events: t.events }, phase, {
            fetchBodies: (names) => this.fetchClassBodies(names),
            cache: this.classCache,
            maxDepth: MAX_CALL_DEPTH,
            onClass: progressHook, // this load's own hook, so a cancelled load never writes into a newer one
        });
        story.lines.forEach((l) => item.lines.push(this.line(l.depth, l.text, l.style, l.line, l.type)));
        story.writes.forEach((w) => this.addWriter(writers, w.field, w.source));
        story.warnings.forEach((w) => item.warnings.push(w));

        // Plain-English layer on top: a headline and a few points; the step-by-step lines sit behind a button.
        const summary = this.engine.summarizeTrace(story, { phase, objectLabel: this.objectLabel });
        item.hasSummary = true;
        item.headline = summary.headline;
        // Functional story: what it is for, then one realistic example save and what happens to it.
        const st = this.engine.buildStory ? this.engine.buildStory(story, { phase, objectLabel: this.objectLabel }) : null;
        const toRows = (arr) => (arr || []).map((text) => ({ key: this.nextKey(), text }));
        if (st && st.purpose) item.headline = st.purpose;
        // One example per event that runs different code (created / edited / deleted / restored)
        item.examples = (st && st.examples ? st.examples : []).map((ex) => ({
            key: this.nextKey(),
            title: ex.title,
            scenario: ex.scenario,
            lead: `${st.lead}:`,
            steps: toRows(ex.steps),
            otherCases: toRows(ex.otherCases),
            hasOtherCases: ex.otherCases.length > 0,
            alsoRunsOn: ex.alsoRunsOn
        }));
        item.hasExample = item.examples.length > 0;
        item.exampleLabel = item.examples.length > 1 ? 'Examples' : 'Example';
        item.exampleCaveat = st ? st.caveat : '';
        // Rules admins set up in custom metadata that this code follows (e.g. apex-rollup's Rollup__mdt)
        const settings = await this.describeSettings(story);
        item.settings = settings.view;
        item.hasSettings = item.settings.length > 0;
        if (!(st && st.purpose)) {
            const purpose = this.engine.settingsPurpose(settings.explained, { phase, objectLabel: this.objectLabel });
            if (purpose) item.headline = purpose;
        }
        item.blocks = toRows(st ? st.blocks : []);
        item.notes = toRows(st ? st.notes : []);
        item.points = summary.points.map((p) => ({ key: this.nextKey(), text: p.text, cssClass: `nr-point nr-point_${p.kind}` }));
        const { methods, classes } = summary.stats;
        item.detailsMeta = item.lines.length
            ? `${item.lines.length} steps` + (methods ? ` · ${methods} methods in ${classes} ${classes === 1 ? 'class' : 'classes'}` : '')
            : '';
        if (item.lines.length === 0) {
            item.lines.push(this.line(0, 'No queries, record changes or calls found.', 'is-muted'));
        }
        return item;
    }

    /** Custom metadata records the traced code follows, explained for this object (cached per object). */
    async describeSettings(trace) {
        const none = { view: [], explained: [] };
        if (!this.engine.settingsTypesOf) return none;
        const types = this.engine.settingsTypesOf(trace).slice(0, 10);
        if (!types.length) return none;
        const cacheKey = `${this.selected}|${types.join(',').toLowerCase()}`;
        if (!this.settingsCache.has(cacheKey)) {
            this.settingsCache.set(cacheKey, getSettingsRecords({ typeNames: types, objectApiName: this.selected }));
        }
        let result;
        try {
            result = await this.settingsCache.get(cacheKey);
        } catch (e) {
            return { explained: [], view: [{ key: this.nextKey(), heading: 'Rules admins set up', note: `Couldn't read the settings: ${errorMessage(e)}`, rules: [], hasRules: false }] };
        }
        const explained = this.engine.explainSettings(result, { objectLabel: this.objectLabel });
        const view = explained.map((t) => {
            const rules = t.rules.map((r) => ({
                key: this.nextKey(),
                title: r.title,
                text: r.text,
                example: r.example,
                disabled: r.disabled,
                cssClass: r.disabled ? 'nr-rule is-off' : 'nr-rule'
            }));
            let note = '';
            if (t.error) note = `Couldn't read ${t.typeLabel} records: ${t.error}`;
            else if (!rules.length) note = `None of the ${t.total} ${t.typeLabel} records mention ${this.objectLabel}, so nothing extra runs for it.`;
            else if (t.truncated) note = `Only the first ${t.total} ${t.typeLabel} records were read.`;
            return {
                key: this.nextKey(),
                heading: `${t.typeLabel} (custom metadata): ${rules.length} of ${t.total} ${t.total === 1 ? 'record mentions' : 'records mention'} ${this.objectLabel}`,
                note,
                rules,
                hasRules: rules.length > 0
            };
        });
        return { view, explained };
    }

    /** Class bodies by name, fetched in batches the Apex controller accepts. */
    async fetchClassBodies(names) {
        const bodies = {};
        for (let i = 0; i < names.length; i += CLASS_BATCH) {
            Object.assign(bodies, await getClassBodies({ classNames: names.slice(i, i + CLASS_BATCH) }));
        }
        return bodies;
    }

    addWriter(writers, field, source) {
        if (!writers.has(field)) writers.set(field, new Set());
        writers.get(field).add(source);
    }

    // ---------- flows ----------

    /**
     * One card per flow. With the Tooling connection, the flow's definition is read and explained:
     * what it is for, when it runs, and its steps (decisions as branches). Field writes go into the
     * Watch out writers map, like trigger writes.
     */
    describeFlow(f, flowData, fieldLabels, writers) {
        const versionId = f.activeVersionId || f.latestVersionId;
        const item = {
            key: f.apiName,
            name: f.label,
            kind: 'Flow',
            triggerType: f.triggerType,
            badges: f.triggerOrder != null ? [{ key: this.nextKey(), label: `order ${f.triggerOrder}` }] : [],
            active: f.isActive,
            statusLabel: f.isActive ? 'Active' : 'Inactive',
            statusClass: f.isActive ? 'nr-status is-active' : 'nr-status',
            lines: [],
            warnings: []
        };
        if (!f.isActive && f.latestVersionId) item.badges.push({ key: this.nextKey(), label: 'latest version' });
        const json = versionId && flowData.metadata ? flowData.metadata[versionId] : null;
        let explained = null;
        if (json && this.engine.explainFlow) {
            try {
                explained = this.engine.explainFlow(JSON.parse(json), { objectLabel: this.objectLabel, fieldLabels });
            } catch (e) {
                item.lines.push(this.line(0, `This flow couldn't be explained: ${e.message}`, 'is-muted'));
            }
        }
        if (!explained) {
            item.lines.unshift(this.line(0, RECORD_TRIGGER_LABELS[f.recordTriggerType] || 'Record-triggered flow', ''));
            if (f.description) item.lines.push(this.line(0, f.description, 'is-muted'));
            item.lines.push(this.line(0, this.flowNotice(flowData, versionId), 'is-muted'));
            return item;
        }
        explained.steps.forEach((s) => item.lines.push(this.line(s.depth, s.text, s.kind === 'none' ? 'is-muted' : '', null, FLOW_STEP_TYPES[s.kind])));
        if (f.isActive) {
            explained.writes.forEach((w) => this.addWriter(writers, `${w.object}.${w.field}`, `flow ${f.label}`));
        }
        const points = [{ key: this.nextKey(), text: explained.when, cssClass: 'nr-point nr-point_read' }];
        if (explained.entry) points.push({ key: this.nextKey(), text: explained.entry, cssClass: 'nr-point nr-point_read' });
        if (f.description) points.push({ key: this.nextKey(), text: `Description: ${f.description}`, cssClass: 'nr-point nr-point_settings' });
        return Object.assign(item, {
            hasSummary: true,
            headline: explained.purpose,
            points,
            hasExample: false,
            examples: [],
            blocks: [],
            notes: [],
            settings: [],
            hasSettings: false,
            detailsNoun: 'steps',
            detailsMeta: `${explained.steps.length} ${explained.steps.length === 1 ? 'step' : 'steps'}`
        });
    }

    /** Why a flow's steps can't be shown (no Tooling connection, or that version couldn't be read). */
    flowNotice(flowData, versionId) {
        const state = flowData.status && flowData.status.state;
        if (state === 'not_connected') return 'Connect to the Tooling API (personal settings → External Credentials) to see what this flow does, step by step.';
        if (state === 'not_set_up') return "Explaining flows needs the Tooling API connection, which isn't set up in this org yet.";
        if (state && state !== 'connected') return `Couldn't read this flow: ${(flowData.status && flowData.status.message) || 'unknown error'}`;
        if (versionId && flowData.errors && flowData.errors[versionId]) return `Couldn't read this flow: ${flowData.errors[versionId]}`;
        return 'This flow version could not be read.';
    }

    // ---------- validation rules ----------

    /** One card per rule: the formula in words, the error message, and the formula itself behind the details button. */
    describeValidationRule(r, fieldLabels) {
        const v = this.engine.explainValidationRule(r, { fieldLabels, objectLabel: this.objectLabel });
        const lines = [];
        if (r.formula) lines.push(this.line(0, r.formula, 'is-formula'));
        else lines.push(this.line(0, 'The formula was not read (only the first 40 rules are read in one go).', 'is-muted'));
        if (r.description) lines.push(this.line(0, r.description, 'is-muted'));
        const points = [];
        if (v.message) points.push({ key: this.nextKey(), text: `Shows “${v.message}” at ${v.shownAt}.`, cssClass: 'nr-point nr-point_block' });
        if (!v.readable && r.formula) points.push({ key: this.nextKey(), text: "Part of this formula couldn't be put into words; open the formula below.", cssClass: 'nr-point nr-point_dynamic' });
        const badges = r.namespacePrefix ? [{ key: this.nextKey(), label: `${r.namespacePrefix} package` }] : [];
        return {
            key: `vr-${r.id}`,
            name: r.name,
            kind: 'Validation rule',
            badges,
            active: r.active,
            statusLabel: r.active ? 'Active' : 'Inactive',
            statusClass: r.active ? 'nr-status is-active' : 'nr-status',
            hasSummary: true,
            headline: v.sentence,
            points,
            hasExample: false,
            examples: [],
            blocks: [],
            notes: [],
            settings: [],
            hasSettings: false,
            detailsNoun: 'formula',
            detailsMeta: '',
            lines,
            warnings: []
        };
    }

    /** What stage 3 says when the rules couldn't be read (no Tooling connection yet). */
    validationNotice(ruleData) {
        const state = ruleData.status && ruleData.status.state;
        if (state === 'connected') {
            return ruleData.total > (ruleData.rules || []).length ? { text: `Showing ${ruleData.rules.length} of ${ruleData.total} rules.` } : null;
        }
        if (state === 'not_connected') {
            return { text: 'Connect to the Tooling API to read validation rules. You only do this once.', url: '/lightning/settings/personal/ExternalCredentials/home', linkLabel: 'Connect' };
        }
        if (state === 'not_set_up') {
            return { text: "Reading validation rules needs the Tooling API connection, which isn't set up in this org yet (see docs/setup-tooling-connection.md)." };
        }
        return { text: `Couldn't read validation rules: ${(ruleData.status && ruleData.status.message) || 'unknown error'}` };
    }

    // ---------- small builders ----------

    stage(meta, items, comingSoon = false, notice = null) {
        return {
            notice: notice ? notice.text : '',
            noticeUrl: notice ? notice.url || '' : '',
            noticeLink: notice ? notice.linkLabel || '' : '',
            key: `stage-${meta.number}`,
            number: meta.number,
            title: meta.title,
            help: meta.help,
            tone: meta.tone,
            icon: meta.icon,
            items,
            isEmpty: items.length === 0 && !comingSoon && !notice,
            comingSoon
        };
    }

    line(depth, text, style, sourceLine, type) {
        const tag = TYPE_TAGS[type];
        const classes = ['nr-line', `depth-${Math.min(depth, 3)}`];
        if (style) classes.push(style);
        return {
            key: this.nextKey(),
            text,
            depth,
            cssClass: classes.join(' '),
            lineRef: sourceLine ? `L${sourceLine}` : '',
            tag: tag ? tag.label : '',
            tagClass: tag ? `nr-tag nr-tag_${tag.tone}` : ''
        };
    }

    nextKey() {
        this.keySeq += 1;
        return `k${this.keySeq}`;
    }
}
