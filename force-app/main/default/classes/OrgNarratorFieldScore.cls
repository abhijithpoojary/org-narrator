/**
 * Scores how likely a custom field is unused, from facts the unused-field scan collected, and says
 * why in plain English. Pure logic: no queries, so it's easy to test and to read.
 *
 * Score 0-100: 60+ "Likely unused", 35+ "Possibly unused", else "In use". "In use" needs evidence
 * (data in at least 1% of records, recent data, something that refers to it, a recent history change,
 * or a formula on a layout); without any, a low score is still "Possibly unused". A report is not
 * evidence on its own, so a field only reports use is "Possibly unused". A field that automation or a
 * report uses is never "Likely unused".
 */
public with sharing class OrgNarratorFieldScore {

    public static final String LIKELY = 'Likely unused';
    public static final String POSSIBLY = 'Possibly unused';
    public static final String IN_USE = 'In use';

    // Words that people put in labels and descriptions of retired fields (matched as whole words)
    @TestVisible
    private static final List<String> HINT_WORDS = new List<String>{
        'deprecated', 'deprecate', 'obsolete', 'legacy', 'old', 'unused', 'not used', 'no longer used',
        'do not use', 'dont use', 'don\'t use', 'dnu', 'retired', 'archive', 'archived', 'backup', 'bkp',
        'bak', 'temp', 'tmp', 'zz', 'zzz', 'xx', 'to delete', 'to be deleted', 'delete me'
    };

    public class Facts {
        public String objectLabel;
        public String fieldLabel;
        public String apiName;
        public String description;
        public String helpText;
        public Boolean isCheckbox = false;
        public Boolean calculated = false;   // formula or roll-up: its data doesn't show use
        public Boolean alwaysFilled = false; // required or auto-number
        public Long total;                   // records the user can see (null = not counted)
        public Long filled;                  // with a value / ticked (null = type can't be counted)
        public Long filledRecently;          // of those, changed in the last 12 months (null = unknown)
        public Datetime lastValue;           // newest LastModifiedDate of a record with a value
        public Boolean historyTracked = false;
        public Datetime lastHistory;
        public Integer readableBy;           // profiles + permission sets with read (null = unknown)
        public Boolean refsChecked = false;
        public Integer references = 0;       // automation and code (not layouts)
        public Integer layouts = 0;
        public String refSummary;            // "2 flows, 1 Apex class"
        public Boolean reportsChecked = false;
        public Integer reports = 0;          // reports the user can open that use it
        public String reportNames;           // "Nw Contacts by Language, Pipeline"
        public String businessStatus;        // Active, DeprecateCandidate, Hidden
        public Datetime fieldModified;
        public Datetime now = System.now();
    }

    public class Result {
        public Integer score;
        public String verdict;
        public List<String> reasons = new List<String>();
        public String nameHint;
    }

    public static Result score(Facts f) {
        Result r = new Result();
        Integer s = 0;
        Boolean evidenceOfUse = false;
        String obj = String.isBlank(f.objectLabel) ? 'this object' : f.objectLabel;

        // What admins already said about it
        if (f.businessStatus == 'DeprecateCandidate') {
            s += 35;
            r.reasons.add('Its Field Usage setting marks it as a candidate for deprecation.');
        } else if (f.businessStatus == 'Hidden') {
            s += 25;
            r.reasons.add('Its Field Usage setting marks it as hidden.');
        }
        r.nameHint = nameHint(f);
        if (r.nameHint != null) {
            s += 20;
            r.reasons.add(r.nameHint + ', which usually means it was retired.');
        }

        // The data
        if (f.calculated) {
            r.reasons.add('It\'s a formula or roll-up, so its data doesn\'t show whether people use it.');
        } else if (f.alwaysFilled) {
            r.reasons.add('It\'s required or numbered automatically, so every record has a value; the data says nothing about use.');
        } else if (f.total == null || f.filled == null) {
            r.reasons.add('Its data couldn\'t be counted (Salesforce can\'t count this field type in a query).');
        } else if (f.total == 0) {
            s += 25;
            r.reasons.add('There are no ' + obj + ' records you can see: either nothing uses this field yet, or the whole object is unused.');
        } else if (f.filled == 0) {
            s += 40;
            r.reasons.add(f.isCheckbox
                ? 'It isn\'t ticked on any of the ' + num(f.total) + ' ' + obj + ' records.'
                : 'None of the ' + num(f.total) + ' ' + obj + ' records have a value.');
        } else {
            Decimal pct = (Decimal.valueOf(f.filled) * 100 / f.total).setScale(1);
            String share = num(f.filled) + ' of ' + num(f.total) + ' records (' + pct + '%)';
            String what = f.isCheckbox ? 'are ticked' : 'have a value';
            if (pct < 1) {
                s += 25;
                r.reasons.add('Only ' + share + ' ' + what + '.');
            }
            if (pct >= 1 || (f.filledRecently != null && f.filledRecently > 0)) {
                evidenceOfUse = true;
            }
            if (f.filledRecently != null && f.filledRecently == 0) {
                s += 20;
                r.reasons.add('No record changed in the last 12 months ' + (f.isCheckbox ? 'has it ticked' : 'has a value')
                    + (f.lastValue != null ? '; the newest one with a value was last changed on ' + day(f.lastValue) : '') + '.');
            } else if (pct >= 1) {
                s -= 20;
                r.reasons.add(share + ' ' + what
                    + (f.filledRecently != null ? ', ' + num(f.filledRecently) + ' of them changed in the last 12 months' : '') + '.');
            }
        }

        // Field history, when it's tracked
        if (f.historyTracked) {
            if (f.lastHistory == null) {
                s += 10;
                r.reasons.add('History tracking is on, and it has never changed.');
            } else if (f.lastHistory < f.now.addDays(-365)) {
                s += 10;
                r.reasons.add('Field history shows its last change on ' + day(f.lastHistory) + '.');
            } else {
                s -= 15;
                evidenceOfUse = true;
                r.reasons.add('Field history shows a change on ' + day(f.lastHistory) + '.');
            }
        }

        // Code, flows, validation rules, formulas, layouts
        if (f.refsChecked) {
            if (f.references > 0) {
                s -= 30;
                evidenceOfUse = true;
                r.reasons.add('It\'s used by ' + f.refSummary + ' (Salesforce\'s "Where is this used?").');
            } else if (f.layouts > 0) {
                if (f.calculated) {
                    evidenceOfUse = true; // people see a formula on a page; its data can't say more
                }
                s += 10;
                r.reasons.add('Nothing refers to it except ' + f.layouts + ' page layout' + (f.layouts == 1 ? '' : 's') + ': no code, flows, validation rules or formulas.');
            } else {
                s += 20;
                r.reasons.add(f.reportsChecked
                    ? 'Nothing refers to it: no code, flows, validation rules, formulas or page layouts.'
                    : 'Nothing refers to it: no code, flows, validation rules, formulas or page layouts. Reports weren\'t checked; open the Field Story to see them.');
            }
        } else {
            r.reasons.add('Code, flows and layouts weren\'t checked (the Tooling API connection wasn\'t available).');
        }

        // Reports (a delete doesn't stop for them). A report lowers the score, but on its own it isn't
        // evidence of use: reports are often left behind after a field stops being filled in, so a field
        // that only reports use is "Possibly unused", never "In use" (decided 2026-12-08).
        Boolean inReports = f.reportsChecked && f.reports > 0;
        if (f.reportsChecked) {
            if (inReports) {
                s -= 15;
                r.reasons.add('It\'s used in ' + f.reports + ' report' + (f.reports == 1 ? '' : 's')
                    + (String.isBlank(f.reportNames) ? '' : ': ' + f.reportNames)
                    + '. A report alone doesn\'t show the field is still used, so it doesn\'t count as "in use".');
            } else {
                r.reasons.add('No report you can open uses it.');
            }
        }

        // Who can see it
        if (f.readableBy != null && f.readableBy == 0) {
            s += 15;
            r.reasons.add('No profile or permission set lets anyone see it.');
        }

        // Setup age is not a signal: a field that works is often never touched again in Setup
        // (decided 2026-12-07). fieldModified is still saved on the result, for information.

        r.score = Math.max(0, Math.min(100, s));
        r.verdict = r.score >= 60 ? LIKELY : r.score >= 35 ? POSSIBLY : evidenceOfUse ? IN_USE : POSSIBLY;
        if (r.verdict == POSSIBLY && r.score < 35) {
            r.reasons.add(inReports
                ? 'Only reports use it: no data in at least 1% of records, no automation and no recent change show it\'s in use, so check whether those reports are still run.'
                : 'Nothing shows that it\'s in use (no data in at least 1% of records, nothing refers to it, no recent change), so check it.');
        }
        if (r.verdict == LIKELY && ((f.refsChecked && f.references > 0) || inReports)) {
            r.verdict = POSSIBLY; // automation would break, or people read it in a report: never "likely unused"
        }
        return r;
    }

    /** 'Label says "OLD"' or null. Checks label, API name, description and help text. */
    @TestVisible
    private static String nameHint(Facts f) {
        List<List<String>> places = new List<List<String>>{
            new List<String>{ 'label', f.fieldLabel },
            new List<String>{ 'API name', words(f.apiName) },
            new List<String>{ 'description', f.description },
            new List<String>{ 'help text', f.helpText }
        };
        for (List<String> place : places) {
            if (String.isBlank(place[1])) {
                continue;
            }
            String text = ' ' + place[1].toLowerCase().replaceAll('[^a-z0-9\']+', ' ') + ' ';
            for (String w : HINT_WORDS) {
                if (text.contains(' ' + w + ' ')) {
                    return 'Its ' + place[0] + ' says "' + w + '"';
                }
            }
        }
        return null;
    }

    /** "Old_Status_v1__c" -> "Old Status v1", "zzLegacyCode__c" -> "zz Legacy Code" */
    private static String words(String api) {
        if (api == null) {
            return null;
        }
        String s = api.removeEndIgnoreCase('__c').replace('_', ' ');
        return s.replaceAll('([a-z0-9])([A-Z])', '$1 $2');
    }

    private static String num(Long n) {
        return n == null ? '' : n.format();
    }

    private static String day(Datetime d) {
        return d.format('d MMM yyyy');
    }
}
