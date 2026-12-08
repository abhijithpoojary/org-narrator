/**
 * Reports for the Field Story: which reports show, filter, group or summarise a field.
 *
 * The browser first asks for the list of reports the user can see (getReportIndex), then for their
 * definitions in small batches (describeReports). Matching the field is done by the engine in the
 * browser (engine/reports.mjs), so it stays rule-based and testable.
 *
 * Reports.ReportManager.describeReport runs as the user: a report they can't open comes back as an
 * error for that report, never its contents. Every public method runs
 * OrgNarratorController.checkAccess() first.
 */
public with sharing class OrgNarratorReports {

    @TestVisible private static final Integer MAX_REPORTS = 2000;
    @TestVisible private static final Integer MAX_BATCH = 20;

    public class ReportRef {
        @AuraEnabled public String id;
        @AuraEnabled public String name;
        @AuraEnabled public String developerName;
        @AuraEnabled public String folderName;
        @AuraEnabled public String format;
        @AuraEnabled public String namespacePrefix;
        @AuraEnabled public Datetime lastRunDate;
    }

    public class ReportIndex {
        @AuraEnabled public List<ReportRef> reports = new List<ReportRef>();
        @AuraEnabled public Boolean truncated = false;
    }

    /** One place in a report definition that names a column (token = report column API name). */
    public class Place {
        @AuraEnabled public String kind;   // column | grouping | filter | crossFilter | summary | bucket
        @AuraEnabled public String token;  // e.g. Contact.Languages__c, AMOUNT, s!AMOUNT
        @AuraEnabled public String label;  // column label where Salesforce gives one
        @AuraEnabled public String detail; // e.g. filter operator and value
    }

    public class ReportDefinition {
        @AuraEnabled public String id;
        @AuraEnabled public String reportType;      // e.g. Opportunity, ContactList, FSL__X__c
        @AuraEnabled public String reportTypeLabel;
        @AuraEnabled public List<Place> places = new List<Place>();
        @AuraEnabled public String error;           // set when this report couldn't be read
    }

    /** Reports the running user can see, most recently changed first. */
    @AuraEnabled
    public static ReportIndex getReportIndex() {
        OrgNarratorController.checkAccess();
        ReportIndex result = new ReportIndex();
        List<Report> rows = [
            SELECT Id, Name, DeveloperName, FolderName, Format, NamespacePrefix, LastRunDate
            FROM Report
            WITH USER_MODE
            ORDER BY LastModifiedDate DESC
            LIMIT :(MAX_REPORTS + 1)
        ];
        for (Report r : rows) {
            if (result.reports.size() == MAX_REPORTS) {
                result.truncated = true;
                break;
            }
            ReportRef ref = new ReportRef();
            ref.id = r.Id;
            ref.name = r.Name;
            ref.developerName = r.DeveloperName;
            ref.folderName = r.FolderName;
            ref.format = r.Format;
            ref.namespacePrefix = r.NamespacePrefix;
            ref.lastRunDate = r.LastRunDate;
            result.reports.add(ref);
        }
        return result;
    }

    /** The definitions of up to MAX_BATCH reports: every column, grouping, filter and summary they use. */
    @AuraEnabled
    public static List<ReportDefinition> describeReports(List<String> reportIds) {
        OrgNarratorController.checkAccess();
        List<ReportDefinition> result = new List<ReportDefinition>();
        if (reportIds == null) {
            return result;
        }
        if (reportIds.size() > MAX_BATCH) {
            throw OrgNarratorController.fail('Ask for at most ' + MAX_BATCH + ' reports at a time.');
        }
        for (String reportId : reportIds) {
            result.add(describeOne(reportId));
        }
        return result;
    }

    /**
     * One report's definition, as the running user. No access check here: callers check first
     * (describeReports above, and the unused-field scan, whose controller checks before it starts).
     */
    public static ReportDefinition describeOne(String reportId) {
        ReportDefinition def = new ReportDefinition();
        def.id = reportId;
        try {
            Id rid = (Id) reportId;
            if (rid.getSobjectType() != Report.SObjectType) {
                def.error = 'Not a report id.';
            } else {
                readDefinition(Reports.ReportManager.describeReport(rid), def);
            }
        } catch (Exception e) {
            // e.g. "You don't have sufficient privileges", or a report type that can't be described
            def.error = e.getMessage();
            def.places.clear();
        }
        return def;
    }

    @TestVisible
    private static void readDefinition(Reports.ReportDescribeResult described, ReportDefinition def) {
        Reports.ReportMetadata m = described.getReportMetadata();
        Reports.ReportExtendedMetadata x = described.getReportExtendedMetadata();
        Map<String, Reports.DetailColumn> columnInfo = x.getDetailColumnInfo();
        Map<String, Reports.GroupingColumn> groupInfo = x.getGroupingColumnInfo();
        def.reportType = m.getReportType().getType();
        def.reportTypeLabel = m.getReportType().getLabel();

        for (String col : m.getDetailColumns()) {
            Reports.DetailColumn info = columnInfo.get(col);
            def.places.add(place('column', col, info == null ? null : info.getLabel(), null));
        }
        List<Reports.GroupingInfo> groupings = new List<Reports.GroupingInfo>();
        groupings.addAll(m.getGroupingsDown());
        groupings.addAll(m.getGroupingsAcross());
        for (Reports.GroupingInfo g : groupings) {
            Reports.GroupingColumn info = groupInfo.get(g.getName());
            def.places.add(place('grouping', g.getName(), info == null ? null : info.getLabel(), null));
        }
        for (Reports.ReportFilter f : m.getReportFilters()) {
            def.places.add(place('filter', f.getColumn(), null, f.getOperator() + ' ' + f.getValue()));
        }
        for (Reports.CrossFilter cf : m.getCrossFilters()) {
            String related = (cf.getIncludesObject() ? 'with ' : 'without ') + cf.getRelatedEntity();
            for (Reports.ReportFilter f : cf.getCriteria()) {
                def.places.add(place('crossFilter', f.getColumn(), null, related + ': ' + f.getOperator() + ' ' + f.getValue()));
            }
        }
        for (String agg : m.getAggregates()) {
            if (agg != 'RowCount') {
                def.places.add(place('summary', agg, null, null));
            }
        }
        for (Reports.BucketField b : m.getBuckets()) {
            def.places.add(place('bucket', b.getSourceColumnName(), b.getLabel(), null));
        }
    }

    private static Place place(String kind, String token, String label, String detail) {
        Place p = new Place();
        p.kind = kind;
        p.token = token;
        p.label = label;
        p.detail = detail;
        return p;
    }
}
