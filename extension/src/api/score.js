// How likely a custom field is unused, from the facts the scan collected, with reasons in plain English.
// The same rules as OrgNarratorFieldScore.cls (keep the two in step).

export const LIKELY = 'Likely unused';
export const POSSIBLY = 'Possibly unused';
export const IN_USE = 'In use';

const HINT_WORDS = [
    'deprecated', 'deprecate', 'obsolete', 'legacy', 'old', 'unused', 'not used', 'no longer used',
    'do not use', 'dont use', "don't use", 'dnu', 'retired', 'archive', 'archived', 'backup', 'bkp',
    'bak', 'temp', 'tmp', 'zz', 'zzz', 'xx', 'to delete', 'to be deleted', 'delete me'
];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const num = (n) => (n == null ? '' : Number(n).toLocaleString('en-US'));
const day = (d) => {
    const x = new Date(d);
    return `${x.getDate()} ${MONTHS[x.getMonth()]} ${x.getFullYear()}`;
};

function words(api) {
    if (!api) return null;
    return api.replace(/__c$/i, '').replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

export function nameHint(f) {
    const places = [['label', f.fieldLabel], ['API name', words(f.apiName)], ['description', f.description], ['help text', f.helpText]];
    for (const [where, value] of places) {
        if (!value || !String(value).trim()) continue;
        const text = ` ${String(value).toLowerCase().replace(/[^a-z0-9']+/g, ' ')} `;
        for (const w of HINT_WORDS) {
            if (text.includes(` ${w} `)) return `Its ${where} says "${w}"`;
        }
    }
    return null;
}

/** f: the facts (see scan.js). Returns { score, verdict, reasons[], nameHint }. */
export function score(f) {
    const r = { score: 0, verdict: null, reasons: [], nameHint: null };
    let s = 0;
    let evidenceOfUse = false;
    const obj = f.objectLabel || 'this object';
    const now = f.now || Date.now();

    if (f.businessStatus === 'DeprecateCandidate') {
        s += 35;
        r.reasons.push('Its Field Usage setting marks it as a candidate for deprecation.');
    } else if (f.businessStatus === 'Hidden') {
        s += 25;
        r.reasons.push('Its Field Usage setting marks it as hidden.');
    }
    r.nameHint = nameHint(f);
    if (r.nameHint) {
        s += 20;
        r.reasons.push(`${r.nameHint}, which usually means it was retired.`);
    }

    if (f.calculated) {
        r.reasons.push("It's a formula or roll-up, so its data doesn't show whether people use it.");
    } else if (f.alwaysFilled) {
        r.reasons.push("It's required or numbered automatically, so every record has a value; the data says nothing about use.");
    } else if (f.total == null || f.filled == null) {
        r.reasons.push("Its data couldn't be counted (Salesforce can't count this field type in a query).");
    } else if (f.total === 0) {
        s += 25;
        r.reasons.push(`There are no ${obj} records you can see: either nothing uses this field yet, or the whole object is unused.`);
    } else if (f.filled === 0) {
        s += 40;
        r.reasons.push(f.isCheckbox
            ? `It isn't ticked on any of the ${num(f.total)} ${obj} records.`
            : `None of the ${num(f.total)} ${obj} records have a value.`);
    } else {
        const pct = Math.round((f.filled * 1000) / f.total) / 10;
        const share = `${num(f.filled)} of ${num(f.total)} records (${pct.toFixed(1)}%)`;
        const what = f.isCheckbox ? 'are ticked' : 'have a value';
        if (pct < 1) {
            s += 25;
            r.reasons.push(`Only ${share} ${what}.`);
        }
        if (pct >= 1 || (f.filledRecently != null && f.filledRecently > 0)) evidenceOfUse = true;
        if (f.filledRecently != null && f.filledRecently === 0) {
            s += 20;
            r.reasons.push(`No record changed in the last 12 months ${f.isCheckbox ? 'has it ticked' : 'has a value'}` +
                (f.lastValue ? `; the newest one with a value was last changed on ${day(f.lastValue)}` : '') + '.');
        } else if (pct >= 1) {
            s -= 20;
            r.reasons.push(`${share} ${what}` +
                (f.filledRecently != null ? `, ${num(f.filledRecently)} of them changed in the last 12 months` : '') + '.');
        }
    }

    if (f.historyTracked) {
        if (!f.lastHistory) {
            s += 10;
            r.reasons.push('History tracking is on, and it has never changed.');
        } else if (new Date(f.lastHistory).getTime() < now - 365 * 86400000) {
            s += 10;
            r.reasons.push(`Field history shows its last change on ${day(f.lastHistory)}.`);
        } else {
            s -= 15;
            evidenceOfUse = true;
            r.reasons.push(`Field history shows a change on ${day(f.lastHistory)}.`);
        }
    }

    if (f.refsChecked) {
        if (f.references > 0) {
            s -= 30;
            evidenceOfUse = true;
            r.reasons.push(`It's used by ${f.refSummary} (Salesforce's "Where is this used?").`);
        } else if (f.layouts > 0) {
            if (f.calculated) evidenceOfUse = true;
            s += 10;
            r.reasons.push(`Nothing refers to it except ${f.layouts} page layout${f.layouts === 1 ? '' : 's'}: no code, flows, validation rules or formulas.`);
        } else {
            s += 20;
            r.reasons.push(f.reportsChecked
                ? 'Nothing refers to it: no code, flows, validation rules, formulas or page layouts.'
                : "Nothing refers to it: no code, flows, validation rules, formulas or page layouts. Reports weren't checked; open the Field Story to see them.");
        }
    } else {
        r.reasons.push("Code, flows and layouts weren't checked (Salesforce's \"Where is this used?\" data wasn't available).");
    }

    const inReports = f.reportsChecked && f.reports > 0;
    if (f.reportsChecked) {
        if (inReports) {
            s -= 15;
            r.reasons.push(`It's used in ${f.reports} report${f.reports === 1 ? '' : 's'}` +
                (f.reportNames ? `: ${f.reportNames}` : '') +
                '. A report alone doesn\'t show the field is still used, so it doesn\'t count as "in use".');
        } else {
            r.reasons.push('No report you can open uses it.');
        }
    }

    if (f.readableBy != null && f.readableBy === 0) {
        s += 15;
        r.reasons.push('No profile or permission set lets anyone see it.');
    }

    r.score = Math.max(0, Math.min(100, s));
    r.verdict = r.score >= 60 ? LIKELY : r.score >= 35 ? POSSIBLY : evidenceOfUse ? IN_USE : POSSIBLY;
    if (r.verdict === POSSIBLY && r.score < 35) {
        r.reasons.push(inReports
            ? "Only reports use it: no data in at least 1% of records, no automation and no recent change show it's in use, so check whether those reports are still run."
            : "Nothing shows that it's in use (no data in at least 1% of records, nothing refers to it, no recent change), so check it.");
    }
    if (r.verdict === LIKELY && ((f.refsChecked && f.references > 0) || inReports)) r.verdict = POSSIBLY;
    return r;
}
