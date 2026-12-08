/**
 * The Unused Fields page: start the background scan, follow its progress, read the results, cancel.
 * Scans are private records (Narrator_Scan__c sharing is Private), so each user sees only their own.
 * Every method runs OrgNarratorController.checkAccess() first.
 */
public with sharing class OrgNarratorFieldScanController {

    @TestVisible private static final Integer MAX_RESULTS = 3000;
    @TestVisible private static List<String> objectsForTest; // tests scan only these (a test may run one batch execute)

    public class ScanStatus {
        @AuraEnabled public Id scanId;
        @AuraEnabled public String name;
        @AuraEnabled public String status;
        @AuraEnabled public String scope;
        @AuraEnabled public Datetime started;
        @AuraEnabled public Datetime finished;
        @AuraEnabled public Integer objectsTotal;
        @AuraEnabled public Integer objectsDone;
        @AuraEnabled public Integer fieldsScanned;
        @AuraEnabled public Integer likelyUnused;
        @AuraEnabled public Integer possiblyUnused;
        @AuraEnabled public String referencesStatus;
        @AuraEnabled public String reportsStatus;
        @AuraEnabled public String notes;
        @AuraEnabled public Boolean running = false;
    }

    public class ScanResults {
        @AuraEnabled public ScanStatus scan;
        @AuraEnabled public List<Narrator_Field_Result__c> results = new List<Narrator_Field_Result__c>();
        @AuraEnabled public Boolean truncated = false;
    }

    /**
     * Starts a scan of every object that can have triggers and custom fields ('all') or only custom
     * objects ('custom'). One scan per user at a time.
     */
    @AuraEnabled
    public static Id startScan(String scope) {
        OrgNarratorController.checkAccess();
        if (latestRunning() != null) {
            throw OrgNarratorController.fail('A scan is already running. Wait for it to finish, or cancel it.');
        }
        Boolean customOnly = scope == 'custom';
        List<String> objects = new List<String>();
        // Into a list first: EntityDefinition doesn't support queryMore(), so no SOQL for-loop
        List<EntityDefinition> entities = [
            SELECT QualifiedApiName FROM EntityDefinition
            WHERE IsApexTriggerable = true AND IsCustomizable = true
            WITH USER_MODE
            ORDER BY QualifiedApiName
            LIMIT 2000
        ];
        for (EntityDefinition e : entities) {
            String name = e.QualifiedApiName;
            if (name.startsWithIgnoreCase('Narrator_')) continue; // our own scan records
            if (customOnly && !name.endsWithIgnoreCase('__c')) continue;
            objects.add(name);
        }
        if (objectsForTest != null) {
            objects = objectsForTest;
        }
        Narrator_Scan__c scan = new Narrator_Scan__c(
            Status__c = 'Queued',
            Started__c = System.now(),
            Objects_Total__c = objects.size(),
            Objects_Done__c = 0,
            Scope__c = customOnly ? 'Custom objects' : 'All objects with custom fields'
        );
        insert as user scan;
        Id jobId = Database.executeBatch(new OrgNarratorFieldScan(scan.Id, objects), 1);
        update as user new Narrator_Scan__c(Id = scan.Id, Job_Id__c = jobId);
        return scan.Id;
    }

    /** The user's most recent scan (running or finished), or null. */
    @AuraEnabled
    public static ScanStatus getLatestScan() {
        OrgNarratorController.checkAccess();
        List<Narrator_Scan__c> rows = [
            SELECT Id, Name, Status__c, Scope__c, Started__c, Finished__c, Objects_Total__c, Objects_Done__c,
                   Fields_Scanned__c, Likely_Unused__c, Possibly_Unused__c, References_Status__c, Reports_Status__c, Notes__c, Job_Id__c
            FROM Narrator_Scan__c
            WHERE CreatedById = :UserInfo.getUserId()
            WITH USER_MODE
            ORDER BY CreatedDate DESC, Id DESC
            LIMIT 1
        ];
        return rows.isEmpty() ? null : toStatus(rows[0]);
    }

    /** Field results of one scan, most likely unused first. */
    @AuraEnabled
    public static ScanResults getScanResults(Id scanId) {
        OrgNarratorController.checkAccess();
        ScanResults out = new ScanResults();
        List<Narrator_Scan__c> scans = [
            SELECT Id, Name, Status__c, Scope__c, Started__c, Finished__c, Objects_Total__c, Objects_Done__c,
                   Fields_Scanned__c, Likely_Unused__c, Possibly_Unused__c, References_Status__c, Reports_Status__c, Notes__c, Job_Id__c
            FROM Narrator_Scan__c WHERE Id = :scanId WITH USER_MODE
        ];
        if (scans.isEmpty()) {
            throw OrgNarratorController.fail('That scan was not found.');
        }
        out.scan = toStatus(scans[0]);
        out.results = [
            SELECT Id, Object_Api_Name__c, Object_Label__c, Field_Api_Name__c, Field_Label__c, Field_Type__c,
                   Field_Description__c, Records_Total__c, Records_Filled__c, Filled_Recently__c, Last_Value_Date__c,
                   History_Tracked__c, Last_History_Change__c, Readable_By__c, References_Checked__c, References__c,
                   Reference_Summary__c, Reports__c, Report_Names__c, Business_Status__c, Name_Hint__c, Field_Modified__c, Data_Note__c,
                   Score__c, Verdict__c, Reasons__c
            FROM Narrator_Field_Result__c
            WHERE Scan__c = :scanId
            WITH USER_MODE
            ORDER BY Score__c DESC, Object_Label__c, Field_Label__c
            LIMIT :(MAX_RESULTS + 1)
        ];
        if (out.results.size() > MAX_RESULTS) {
            out.results.remove(MAX_RESULTS);
            out.truncated = true;
        }
        return out;
    }

    /** Stops a running scan; what was scanned so far is kept. */
    @AuraEnabled
    public static ScanStatus cancelScan(Id scanId) {
        OrgNarratorController.checkAccess();
        Narrator_Scan__c scan = [SELECT Id, Job_Id__c, Status__c FROM Narrator_Scan__c WHERE Id = :scanId WITH USER_MODE];
        if (scan.Status__c == 'Queued' || scan.Status__c == 'Running') {
            if (scan.Job_Id__c != null) {
                try {
                    System.abortJob(scan.Job_Id__c);
                } catch (Exception e) {
                    // The job already finished, so there is nothing to stop; the scan is still marked Cancelled below
                    System.debug(LoggingLevel.FINE, 'Org Narrator: scan job already finished: ' + e.getMessage());
                }
            }
            update as user new Narrator_Scan__c(Id = scan.Id, Status__c = 'Cancelled', Finished__c = System.now());
        }
        return getLatestScan();
    }

    private static Narrator_Scan__c latestRunning() {
        List<Narrator_Scan__c> rows = [
            SELECT Id, Job_Id__c FROM Narrator_Scan__c
            WHERE CreatedById = :UserInfo.getUserId() AND Status__c IN ('Queued', 'Running')
            WITH USER_MODE
            ORDER BY CreatedDate DESC, Id DESC LIMIT 1
        ];
        if (rows.isEmpty()) {
            return null;
        }
        // A job that died without finish() leaves the record "Running": trust the job's own state
        if (rows[0].Job_Id__c != null) {
            List<AsyncApexJob> jobs = [SELECT Status FROM AsyncApexJob WHERE Id = :rows[0].Job_Id__c WITH USER_MODE];
            if (!jobs.isEmpty() && new Set<String>{ 'Aborted', 'Completed', 'Failed' }.contains(jobs[0].Status)) {
                return null;
            }
        }
        return rows[0];
    }

    private static ScanStatus toStatus(Narrator_Scan__c s) {
        ScanStatus st = new ScanStatus();
        st.scanId = s.Id;
        st.name = s.Name;
        st.status = s.Status__c;
        st.scope = s.Scope__c;
        st.started = s.Started__c;
        st.finished = s.Finished__c;
        st.objectsTotal = toInt(s.Objects_Total__c);
        st.objectsDone = toInt(s.Objects_Done__c);
        st.fieldsScanned = toInt(s.Fields_Scanned__c);
        st.likelyUnused = toInt(s.Likely_Unused__c);
        st.possiblyUnused = toInt(s.Possibly_Unused__c);
        st.referencesStatus = s.References_Status__c;
        st.reportsStatus = s.Reports_Status__c;
        st.notes = s.Notes__c;
        st.running = s.Status__c == 'Queued' || s.Status__c == 'Running';
        if (st.running && s.Job_Id__c != null) {
            List<AsyncApexJob> jobs = [SELECT Status, ExtendedStatus FROM AsyncApexJob WHERE Id = :s.Job_Id__c WITH USER_MODE];
            if (!jobs.isEmpty() && (jobs[0].Status == 'Failed' || jobs[0].Status == 'Aborted')) {
                st.running = false;
                st.status = jobs[0].Status == 'Failed' ? 'Failed' : 'Cancelled';
                st.notes = String.isBlank(jobs[0].ExtendedStatus) ? st.notes : jobs[0].ExtendedStatus;
            }
        }
        return st;
    }

    private static Integer toInt(Decimal d) {
        return d == null ? 0 : d.intValue();
    }
}
