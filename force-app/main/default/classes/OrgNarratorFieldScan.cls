/**
 * The unused-field scan: Batch Apex, one object per execute(), run as the user who started it.
 *
 * For every unmanaged custom field of the object it collects:
 *   - how many records have a value, overall and among records changed in the last 12 months
 *     (COUNT(field) aggregates: 1 query row per count, whatever the table size; verified 2026-12-07)
 *   - the newest record with a value, when nothing recent has one
 *   - field history (last change), when the field is tracked
 *   - how many profiles and permission sets can read it (FieldPermissions)
 *   - Salesforce's "Where is this used?" list (Tooling API, one callout per object)
 *   - the reports the user can open that use it (definitions read first, REPORTS_PER_ITEM per execute)
 *   - the Field Usage setting, description, help text and last setup change (FieldDefinition)
 * then OrgNarratorFieldScore turns the facts into a score, a verdict and reasons.
 *
 * Every data query runs WITH USER_MODE, so counts cover the records this user can see, and fields
 * the user can't read are listed without data. Callouts happen before any DML in a transaction.
 */
public with sharing class OrgNarratorFieldScan implements Database.Batchable<String>, Database.Stateful, Database.AllowsCallouts {

    private static final Integer COUNTS_PER_QUERY = 40;
    private static final Integer MAX_CHECKBOX_QUERIES = 25;
    private static final Integer MAX_OTHER_COUNT_QUERIES = 10;
    private static final Integer MAX_LAST_VALUE_QUERIES = 15;

    private final Id scanId;
    private final List<String> objectNames;
    private Integer done = 0;
    private Integer fieldsScanned = 0;
    private Integer likely = 0;
    private Integer possibly = 0;
    private List<String> notes = new List<String>();
    private Boolean referencesAvailable = true;
    private String referencesStatus = 'Checked against Salesforce\'s "Where is this used?" data.';

    // Reports: read first (items "#reports:<offset>"), then matched per field while objects are scanned.
    // "Where is this used?" doesn't list reports (seen 2026-12-07), so the scan reads their definitions.
    @TestVisible private static final String REPORT_ITEM = '#reports:';
    @TestVisible private static final Integer REPORTS_PER_ITEM = 20;
    @TestVisible private static final Integer MAX_REPORTS = 2000;
    @TestVisible private Boolean reportsChecked = false;
    @TestVisible private List<Id> reportIds = new List<Id>();
    private Map<Id, String> reportNames = new Map<Id, String>();
    @TestVisible private Map<String, Set<Id>> reportsByColumn = new Map<String, Set<Id>>(); // "object.field__c"
    private Integer reportsRead = 0;
    private Integer reportsUnreadable = 0;
    private Boolean reportsTruncated = false;
    @TestVisible private String reportsStatus;

    public OrgNarratorFieldScan(Id scanId, List<String> objectNames) {
        this.scanId = scanId;
        this.objectNames = objectNames;
    }

    public Iterable<String> start(Database.BatchableContext ctx) {
        List<String> items = new List<String>();
        try {
            // A test batch runs one execute: it must be the object, not reports (listReports has its own test)
            items.addAll(listReports(Test.isRunningTest() ? new List<Report>() : [
                SELECT Id, Name FROM Report WITH USER_MODE ORDER BY LastModifiedDate DESC LIMIT :(MAX_REPORTS + 1)
            ]));
        } catch (Exception e) {
            reportsStatus = 'Reports weren\'t checked: ' + e.getMessage();
        }
        items.addAll(objectNames);
        update new Narrator_Scan__c(Id = scanId, Status__c = 'Running', Objects_Total__c = objectNames.size(),
            Reports_Status__c = reportsStatus == null ? null : reportsStatus.left(255));
        return items;
    }

    public void execute(Database.BatchableContext ctx, List<String> scope) {
        // All queries and callouts first; DML only at the end (a callout can't follow DML)
        List<Narrator_Field_Result__c> results = new List<Narrator_Field_Result__c>();
        for (String objectName : scope) {
            if (objectName.startsWith(REPORT_ITEM)) {
                readReports(Integer.valueOf(objectName.removeStart(REPORT_ITEM)));
                continue;
            }
            try {
                results.addAll(scanObject(objectName));
            } catch (Exception e) {
                notes.add(objectName + ': ' + e.getMessage());
            }
            done += 1;
        }
        for (Narrator_Field_Result__c r : results) {
            fieldsScanned += 1;
            if (r.Verdict__c == OrgNarratorFieldScore.LIKELY) likely += 1;
            if (r.Verdict__c == OrgNarratorFieldScore.POSSIBLY) possibly += 1;
        }
        insert results;
        update progress('Running');
    }

    public void finish(Database.BatchableContext ctx) {
        Narrator_Scan__c current = [SELECT Status__c FROM Narrator_Scan__c WHERE Id = :scanId];
        Narrator_Scan__c s = progress(current.Status__c == 'Cancelled' ? 'Cancelled' : 'Completed');
        s.Finished__c = System.now();
        update s;
    }

    private Narrator_Scan__c progress(String status) {
        return new Narrator_Scan__c(
            Id = scanId,
            Status__c = status,
            Objects_Done__c = done,
            Fields_Scanned__c = fieldsScanned,
            Likely_Unused__c = likely,
            Possibly_Unused__c = possibly,
            References_Status__c = referencesStatus.left(255),
            Reports_Status__c = reportsStatus == null ? null : reportsStatus.left(255),
            Notes__c = notes.isEmpty() ? null : String.join(notes, '\n').left(32000)
        );
    }

    // ---------- reports ----------

    /** Remembers the reports to read and returns their batch items ("#reports:0", "#reports:20", …). */
    @TestVisible
    private List<String> listReports(List<Report> rows) {
        for (Report r : rows) {
            if (reportIds.size() == MAX_REPORTS) {
                reportsTruncated = true;
                break;
            }
            reportIds.add(r.Id);
            reportNames.put(r.Id, r.Name);
        }
        reportsChecked = true;
        List<String> items = new List<String>();
        for (Integer i = 0; i < reportIds.size(); i += REPORTS_PER_ITEM) {
            items.add(REPORT_ITEM + i);
        }
        reportsStatus = reportIds.isEmpty() ? 'There are no reports you can open.' : 'Reading ' + reportIds.size() + ' reports…';
        return items;
    }

    /** Reads up to REPORTS_PER_ITEM report definitions (as the user) and indexes their columns. */
    @TestVisible
    private void readReports(Integer offset) {
        for (Integer i = offset; i < Math.min(offset + REPORTS_PER_ITEM, reportIds.size()); i++) {
            OrgNarratorReports.ReportDefinition def = OrgNarratorReports.describeOne(reportIds[i]);
            if (def.error != null) {
                reportsUnreadable += 1;
                continue;
            }
            reportsRead += 1;
            for (OrgNarratorReports.Place p : def.places) {
                String key = columnKey(p.token);
                if (key == null) {
                    continue;
                }
                if (!reportsByColumn.containsKey(key)) {
                    reportsByColumn.put(key, new Set<Id>());
                }
                reportsByColumn.get(key).add(reportIds[i]);
            }
        }
        reportsStatus = 'Checked ' + reportsRead + ' report' + (reportsRead == 1 ? '' : 's') + ' you can open'
            + (reportsUnreadable > 0 ? ' (' + reportsUnreadable + ' couldn\'t be read)' : '')
            + (reportsTruncated ? '; only the ' + MAX_REPORTS + ' most recently changed' : '') + '.';
    }

    /**
     * "Contact.Languages__c", "s!Application__c.Match_Score__c" -> "contact.languages__c".
     * Only Object.CustomField tokens: the scan looks at unmanaged custom fields, and custom fields keep
     * their API name in every report type (legacy names like AMOUNT are for standard fields).
     */
    @TestVisible
    private static String columnKey(String token) {
        if (String.isBlank(token)) {
            return null;
        }
        List<String> parts = token.replaceFirst('^[a-z]+!', '').split('\\.');
        if (parts.size() < 2 || !parts[parts.size() - 1].endsWithIgnoreCase('__c')) {
            return null;
        }
        return (parts[parts.size() - 2] + '.' + parts[parts.size() - 1]).toLowerCase();
    }

    /** Sets the report facts for one field. */
    @TestVisible
    private void addReports(OrgNarratorFieldScore.Facts f, String objectName) {
        if (!reportsChecked) {
            return;
        }
        f.reportsChecked = true;
        Set<Id> ids = reportsByColumn.get((objectName + '.' + f.apiName).toLowerCase());
        if (ids == null || ids.isEmpty()) {
            return;
        }
        f.reports = ids.size();
        List<String> names = new List<String>();
        for (Id rid : ids) {
            names.add(reportNames.containsKey(rid) ? reportNames.get(rid) : String.valueOf(rid));
        }
        names.sort();
        f.reportNames = String.join(names, ', ');
    }

    // ---------- one object ----------

    @TestVisible
    private List<Narrator_Field_Result__c> scanObject(String objectName) {
        List<Narrator_Field_Result__c> out = new List<Narrator_Field_Result__c>();
        Schema.SObjectType t = Schema.getGlobalDescribe().get(objectName);
        if (t == null) {
            notes.add(objectName + ': not found.');
            return out;
        }
        Schema.DescribeSObjectResult od = t.getDescribe();
        if (!od.isQueryable()) {
            return out;
        }
        Map<String, Schema.SObjectField> fieldMap = od.fields.getMap();
        List<Schema.DescribeFieldResult> fields = new List<Schema.DescribeFieldResult>();
        for (Schema.SObjectField sf : fieldMap.values()) {
            Schema.DescribeFieldResult d = sf.getDescribe();
            // Unmanaged custom fields only: standard and managed ones can't be deleted here
            if (d.isCustom() && d.getName().endsWithIgnoreCase('__c') && d.getName().countMatches('__') == 1) {
                fields.add(d);
            }
        }
        if (fields.isEmpty()) {
            return out;
        }
        List<String> names = new List<String>();
        for (Schema.DescribeFieldResult d : fields) {
            names.add(d.getName());
        }

        Map<String, FieldDefinition> defs = new Map<String, FieldDefinition>();
        for (FieldDefinition fd : [
            SELECT QualifiedApiName, DurableId, Description, IsFieldHistoryTracked, LastModifiedDate, BusinessStatus
            FROM FieldDefinition
            WHERE EntityDefinition.QualifiedApiName = :objectName AND QualifiedApiName IN :names
        ]) {
            defs.put(fd.QualifiedApiName.toLowerCase(), fd);
        }

        Boolean hasModified = fieldMap.containsKey('lastmodifieddate');
        Long total = Database.countQuery('SELECT COUNT() FROM ' + objectName, AccessLevel.USER_MODE);
        Map<String, Long> filled = new Map<String, Long>();
        Map<String, Long> recent = new Map<String, Long>();
        Map<String, String> dataNotes = new Map<String, String>();
        countValues(objectName, fields, hasModified, filled, recent, dataNotes);

        Map<String, Datetime> lastValue = lastValueDates(objectName, fields, filled, recent, hasModified);
        Map<String, Datetime> lastHistory = historyDates(objectName, fields, defs);
        Map<String, Integer> readable = readableBy(objectName);
        Map<String, List<OrgNarratorTooling.Dependency>> deps = dependencies(defs.values());

        for (Schema.DescribeFieldResult d : fields) {
            String key = d.getName().toLowerCase();
            FieldDefinition fd = defs.get(key);
            OrgNarratorFieldScore.Facts f = new OrgNarratorFieldScore.Facts();
            f.objectLabel = od.getLabel();
            f.fieldLabel = d.getLabel();
            f.apiName = d.getName();
            f.description = fd == null ? null : fd.Description;
            f.helpText = d.getInlineHelpText();
            f.isCheckbox = d.getType() == Schema.DisplayType.BOOLEAN;
            f.calculated = d.isCalculated();
            f.alwaysFilled = d.isAutoNumber() || (!d.isNillable() && !f.isCheckbox);
            f.total = total;
            f.filled = filled.get(key);
            f.filledRecently = recent.get(key);
            f.lastValue = lastValue.get(key);
            f.historyTracked = fd != null && fd.IsFieldHistoryTracked;
            f.lastHistory = lastHistory.get(key);
            f.readableBy = readable == null ? null : (readable.containsKey(key) ? readable.get(key) : 0);
            f.businessStatus = fd == null ? null : fd.BusinessStatus;
            f.fieldModified = fd == null ? null : fd.LastModifiedDate;
            String fieldId = fd == null ? null : fd.DurableId.substringAfter('.');
            if (deps != null && fieldId != null && deps.containsKey(fieldId)) {
                describeReferences(f, deps.get(fieldId));
            }
            addReports(f, objectName);
            OrgNarratorFieldScore.Result r = OrgNarratorFieldScore.score(f);

            out.add(new Narrator_Field_Result__c(
                Scan__c = scanId,
                Object_Api_Name__c = od.getName(),
                Object_Label__c = od.getLabel().left(80),
                Field_Api_Name__c = d.getName(),
                Field_Label__c = d.getLabel().left(80),
                Field_Type__c = String.valueOf(d.getType()).left(40),
                Field_Description__c = f.description == null ? null : f.description.left(255),
                Records_Total__c = total,
                Records_Filled__c = f.filled,
                Filled_Recently__c = f.filledRecently,
                Last_Value_Date__c = f.lastValue,
                History_Tracked__c = f.historyTracked,
                Last_History_Change__c = f.lastHistory,
                Readable_By__c = f.readableBy,
                References_Checked__c = f.refsChecked,
                References__c = f.refsChecked ? f.references : null,
                Reference_Summary__c = f.refSummary == null ? null : f.refSummary.left(255),
                Reports__c = f.reportsChecked ? f.reports : null,
                Report_Names__c = f.reportNames == null ? null : f.reportNames.abbreviate(255),
                Business_Status__c = f.businessStatus,
                Name_Hint__c = r.nameHint == null ? null : r.nameHint.left(255),
                Field_Modified__c = f.fieldModified,
                Data_Note__c = dataNotes.get(key),
                Score__c = r.score,
                Verdict__c = r.verdict,
                Reasons__c = String.join(r.reasons, '\n').left(32000)
            ));
        }
        return out;
    }

    /** COUNT(field) for countable fields (overall and last 12 months); checkboxes count ticked records. */
    private void countValues(String objectName, List<Schema.DescribeFieldResult> fields, Boolean hasModified,
                             Map<String, Long> filled, Map<String, Long> recent, Map<String, String> dataNotes) {
        List<Schema.DescribeFieldResult> aggregatable = new List<Schema.DescribeFieldResult>();
        Integer checkboxQueries = 0;
        Integer otherQueries = 0;
        for (Schema.DescribeFieldResult d : fields) {
            String key = d.getName().toLowerCase();
            if (!d.isAccessible()) {
                dataNotes.put(key, 'You can\'t read this field, so its data wasn\'t counted.');
            } else if (d.isAggregatable()) {
                aggregatable.add(d);
            } else if (d.getType() == Schema.DisplayType.BOOLEAN && d.isFilterable()) {
                if (checkboxQueries++ < MAX_CHECKBOX_QUERIES) {
                    filled.put(key, Database.countQuery('SELECT COUNT() FROM ' + objectName + ' WHERE ' + d.getName() + ' = true', AccessLevel.USER_MODE));
                } else {
                    dataNotes.put(key, 'Not counted: too many checkboxes on this object for one pass.');
                }
            } else if (d.isFilterable()) {
                if (otherQueries++ < MAX_OTHER_COUNT_QUERIES) {
                    filled.put(key, Database.countQuery('SELECT COUNT() FROM ' + objectName + ' WHERE ' + d.getName() + ' != null', AccessLevel.USER_MODE));
                } else {
                    dataNotes.put(key, 'Not counted: too many fields of this kind on this object for one pass.');
                }
            } else {
                dataNotes.put(key, 'Salesforce can\'t count this field type (long text, rich text, location) in a query.');
            }
        }
        for (Integer i = 0; i < aggregatable.size(); i += COUNTS_PER_QUERY) {
            List<String> parts = new List<String>();
            List<String> keys = new List<String>();
            for (Integer j = i; j < Math.min(i + COUNTS_PER_QUERY, aggregatable.size()); j++) {
                parts.add('COUNT(' + aggregatable[j].getName() + ') c' + (j - i));
                keys.add(aggregatable[j].getName().toLowerCase());
            }
            String countSoql = 'SELECT ' + String.join(parts, ', ') + ' FROM ' + objectName;
            AggregateResult all = (AggregateResult) Database.query(countSoql, AccessLevel.USER_MODE)[0];
            AggregateResult last = hasModified
                ? (AggregateResult) Database.query(countSoql + ' WHERE LastModifiedDate = LAST_N_DAYS:365', AccessLevel.USER_MODE)[0]
                : null;
            for (Integer k = 0; k < keys.size(); k++) {
                filled.put(keys[k], (Long) toLong(all.get('c' + k)));
                if (last != null) {
                    recent.put(keys[k], (Long) toLong(last.get('c' + k)));
                }
            }
        }
    }

    /** When a field has data but nothing recent, when was the newest record with a value changed? */
    private Map<String, Datetime> lastValueDates(String objectName, List<Schema.DescribeFieldResult> fields,
                                                 Map<String, Long> filled, Map<String, Long> recent, Boolean hasModified) {
        Map<String, Datetime> out = new Map<String, Datetime>();
        if (!hasModified) {
            return out;
        }
        Integer queries = 0;
        for (Schema.DescribeFieldResult d : fields) {
            String key = d.getName().toLowerCase();
            if (filled.get(key) == null || filled.get(key) == 0 || recent.get(key) != 0 || !d.isFilterable()) {
                continue;
            }
            if (queries++ >= MAX_LAST_VALUE_QUERIES) {
                break;
            }
            List<SObject> rows = Database.query(
                'SELECT LastModifiedDate FROM ' + objectName + ' WHERE ' + d.getName() + ' != null ORDER BY LastModifiedDate DESC LIMIT 1',
                AccessLevel.USER_MODE
            );
            if (!rows.isEmpty()) {
                out.put(key, (Datetime) rows[0].get('LastModifiedDate'));
            }
        }
        return out;
    }

    /** Last change per tracked field, from the object's history table. */
    private Map<String, Datetime> historyDates(String objectName, List<Schema.DescribeFieldResult> fields, Map<String, FieldDefinition> defs) {
        Map<String, Datetime> out = new Map<String, Datetime>();
        List<String> tracked = new List<String>();
        for (Schema.DescribeFieldResult d : fields) {
            FieldDefinition fd = defs.get(d.getName().toLowerCase());
            if (fd != null && fd.IsFieldHistoryTracked) {
                tracked.add(d.getName());
            }
        }
        String historyObject = historyObjectOf(objectName);
        if (tracked.isEmpty() || historyObject == null) {
            return out;
        }
        try {
            for (AggregateResult ar : (List<AggregateResult>) Database.query(
                'SELECT Field, MAX(CreatedDate) d FROM ' + historyObject + ' WHERE Field IN :tracked GROUP BY Field',
                AccessLevel.USER_MODE
            )) {
                out.put(String.valueOf(ar.get('Field')).toLowerCase(), (Datetime) ar.get('d'));
            }
        } catch (Exception e) {
            notes.add(objectName + ': field history couldn\'t be read (' + e.getMessage() + ').');
        }
        return out;
    }

    @TestVisible
    private static String historyObjectOf(String objectName) {
        Map<String, Schema.SObjectType> gd = Schema.getGlobalDescribe();
        List<String> candidates = objectName.endsWithIgnoreCase('__c')
            ? new List<String>{ objectName.removeEndIgnoreCase('__c') + '__History' }
            : new List<String>{ objectName + 'FieldHistory', objectName + 'History' }; // OpportunityHistory is stage history
        for (String c : candidates) {
            if (gd.containsKey(c.toLowerCase())) {
                return c;
            }
        }
        return null;
    }

    /** "Object.Field" -> how many profiles and permission sets give read access; null when unreadable. */
    private Map<String, Integer> readableBy(String objectName) {
        try {
            Map<String, Integer> out = new Map<String, Integer>();
            for (AggregateResult ar : [
                SELECT Field, COUNT(Id) n FROM FieldPermissions
                WHERE SobjectType = :objectName AND PermissionsRead = true
                GROUP BY Field
            ]) {
                out.put(String.valueOf(ar.get('Field')).substringAfter('.').toLowerCase(), (Integer) ar.get('n'));
            }
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    /** One Tooling callout per object; after the first failure the rest of the scan skips it. */
    private Map<String, List<OrgNarratorTooling.Dependency>> dependencies(List<FieldDefinition> defs) {
        if (!referencesAvailable) {
            return null;
        }
        List<String> ids = new List<String>();
        for (FieldDefinition fd : defs) {
            ids.add(fd.DurableId.substringAfter('.'));
        }
        try {
            return OrgNarratorTooling.dependenciesByField(ids);
        } catch (OrgNarratorTooling.ToolingException e) {
            referencesAvailable = false;
            referencesStatus = 'Code, flows and layouts weren\'t checked: ' + e.getMessage();
            return null;
        }
    }

    /** Counts references by type: layouts apart (they don't make a field "used"). */
    @TestVisible
    private static void describeReferences(OrgNarratorFieldScore.Facts f, List<OrgNarratorTooling.Dependency> deps) {
        f.refsChecked = true;
        Map<String, Integer> byType = new Map<String, Integer>();
        for (OrgNarratorTooling.Dependency d : deps) {
            if (d.type == 'Layout') {
                f.layouts += 1;
                continue;
            }
            f.references += 1;
            byType.put(d.type, (byType.containsKey(d.type) ? byType.get(d.type) : 0) + 1);
        }
        List<String> parts = new List<String>();
        for (String type : byType.keySet()) {
            Integer n = byType.get(type);
            parts.add(n + ' ' + typeWords(type, n));
        }
        parts.sort();
        f.refSummary = String.join(parts, ', ');
    }

    private static String typeWords(String type, Integer n) {
        Map<String, List<String>> words = new Map<String, List<String>>{
            'ApexClass' => new List<String>{ 'Apex class', 'Apex classes' },
            'ApexTrigger' => new List<String>{ 'Apex trigger', 'Apex triggers' },
            'Flow' => new List<String>{ 'flow', 'flows' },
            'ValidationRule' => new List<String>{ 'validation rule', 'validation rules' },
            'CustomField' => new List<String>{ 'formula or field', 'formulas or fields' },
            'Report' => new List<String>{ 'report', 'reports' },
            'FlexiPage' => new List<String>{ 'Lightning page', 'Lightning pages' },
            'WorkflowRule' => new List<String>{ 'workflow rule', 'workflow rules' },
            'ApexPage' => new List<String>{ 'Visualforce page', 'Visualforce pages' },
            'LightningComponentBundle' => new List<String>{ 'Lightning web component', 'Lightning web components' }
        };
        List<String> w = words.containsKey(type) ? words.get(type) : new List<String>{ type, type };
        return n == 1 ? w[0] : w[1];
    }

    private static Long toLong(Object o) {
        return o == null ? 0 : Long.valueOf(String.valueOf(o));
    }
}
