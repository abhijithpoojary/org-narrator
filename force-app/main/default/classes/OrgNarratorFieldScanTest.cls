/**
 * The scan runs over Narrator_Scan__c itself: it ships with this project, so its custom fields and
 * records are the same in every org. Tooling is mocked (the batch makes one callout per object).
 */
@IsTest
private class OrgNarratorFieldScanTest {

    @TestSetup
    static void makeUsers() {
        Profile p = [SELECT Id FROM Profile WHERE Name = 'System Administrator' LIMIT 1];
        List<User> users = new List<User>();
        for (String who : new List<String>{ 'with', 'without' }) {
            String unique = String.valueOf(Crypto.getRandomInteger()).replace('-', '');
            users.add(new User(
                ProfileId = p.Id, LastName = 'Narrator Scan ' + who, Alias = 'nrscn',
                Email = 'narrator.scan.' + who + '@example.com', Username = 'narrator.scan.' + who + '.' + unique + '@example.com',
                EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US', LocaleSidKey = 'en_US',
                TimeZoneSidKey = 'America/Los_Angeles'
            ));
        }
        insert users;
        PermissionSet ps = [SELECT Id FROM PermissionSet WHERE Name = 'Org_Narrator_User' LIMIT 1];
        insert new PermissionSetAssignment(AssigneeId = users[0].Id, PermissionSetId = ps.Id);
    }

    private static User user(String who) {
        return [SELECT Id FROM User WHERE Email = :('narrator.scan.' + who + '@example.com') LIMIT 1];
    }

    /** Tooling: one "flow" uses the first field asked about; or a 401 when disconnected. */
    private class DependencyMock implements HttpCalloutMock {
        Integer status = 200;
        public HttpResponse respond(HttpRequest req) {
            HttpResponse res = new HttpResponse();
            res.setStatusCode(status);
            if (status != 200) {
                res.setBody('[{"errorCode":"INVALID_SESSION_ID","message":"Session expired"}]');
                return res;
            }
            String q = EncodingUtil.urlDecode(req.getEndpoint(), 'UTF-8');
            String firstId = q.substringAfter('IN (\'').substringBefore('\'');
            List<Object> records = new List<Object>{
                new Map<String, Object>{
                    'MetadataComponentId' => '301000000000001AAA', 'MetadataComponentName' => 'Scan_Flow',
                    'MetadataComponentType' => 'Flow', 'RefMetadataComponentId' => firstId + 'AAA'
                },
                new Map<String, Object>{
                    'MetadataComponentId' => '00h000000000001AAA', 'MetadataComponentName' => 'Scan Layout',
                    'MetadataComponentType' => 'Layout', 'RefMetadataComponentId' => firstId + 'AAA'
                }
            };
            res.setBody(JSON.serialize(new Map<String, Object>{ 'records' => records, 'done' => true }));
            return res;
        }
    }

    /** Custom fields the scan should report for Narrator_Scan__c (unmanaged, ending in __c). */
    private static Set<String> expectedFields() {
        Set<String> names = new Set<String>();
        for (Schema.SObjectField sf : Narrator_Scan__c.SObjectType.getDescribe().fields.getMap().values()) {
            Schema.DescribeFieldResult d = sf.getDescribe();
            if (d.isCustom() && d.getName().endsWith('__c') && d.getName().countMatches('__') == 1) {
                names.add(d.getName());
            }
        }
        return names;
    }

    @IsTest
    static void scanFindsEmptyFieldsAndExplainsThem() {
        Test.setMock(HttpCalloutMock.class, new DependencyMock());
        System.runAs(user('with')) {
            // Data to count: Finished__c is never filled while the scan runs, Status__c always is
            insert new List<Narrator_Scan__c>{
                new Narrator_Scan__c(Status__c = 'Completed', Scope__c = 'Earlier scan'),
                new Narrator_Scan__c(Status__c = 'Completed', Scope__c = 'Earlier scan')
            };
            OrgNarratorFieldScanController.objectsForTest = new List<String>{ 'Narrator_Scan__c' };
            Test.startTest();
            Id scanId = OrgNarratorFieldScanController.startScan('all');
            Test.stopTest();

            OrgNarratorFieldScanController.ScanStatus st = OrgNarratorFieldScanController.getLatestScan();
            Assert.areEqual(scanId, st.scanId);
            Assert.areEqual('Completed', st.status);
            Assert.isFalse(st.running);
            Assert.areEqual(1, st.objectsDone);
            Assert.areEqual(expectedFields().size(), st.fieldsScanned, 'One result per unmanaged custom field');
            Assert.isTrue(st.referencesStatus.startsWith('Checked'), st.referencesStatus);

            OrgNarratorFieldScanController.ScanResults res = OrgNarratorFieldScanController.getScanResults(scanId);
            Map<String, Narrator_Field_Result__c> byField = new Map<String, Narrator_Field_Result__c>();
            for (Narrator_Field_Result__c r : res.results) {
                byField.put(r.Field_Api_Name__c, r);
            }
            Assert.areEqual(expectedFields(), byField.keySet());
            for (Integer i = 1; i < res.results.size(); i++) {
                Assert.isTrue(res.results[i - 1].Score__c >= res.results[i].Score__c, 'Most likely unused first');
            }

            Narrator_Field_Result__c finished = byField.get('Finished__c');
            Assert.areEqual(0, finished.Records_Filled__c, 'No scan had finished when it was counted');
            Assert.isTrue(finished.Records_Total__c >= 2);
            Assert.isTrue(finished.Reasons__c.contains('have a value'), finished.Reasons__c);
            Assert.isTrue(finished.Readable_By__c > 0, 'The Org Narrator User permission set can read it');

            Narrator_Field_Result__c status = byField.get('Status__c');
            Assert.areEqual(status.Records_Total__c, status.Records_Filled__c, 'Every scan has a status');

            Narrator_Field_Result__c notes = byField.get('Notes__c');
            Assert.isNull(notes.Records_Filled__c, 'Long text can\'t be counted');
            Assert.isTrue(notes.Data_Note__c.contains('can\'t count'), notes.Data_Note__c);

            Integer withFlow = 0;
            Assert.areEqual('There are no reports you can open.', st.reportsStatus, 'Tests see no reports');
            for (Narrator_Field_Result__c r : res.results) {
                Assert.isTrue(r.References_Checked__c);
                Assert.areEqual(0, r.Reports__c, 'Reports were checked: none use it');
                Assert.isTrue(r.Reasons__c.contains('No report you can open uses it.'), r.Reasons__c);
                Assert.isTrue(r.Verdict__c != null && r.Score__c != null && String.isNotBlank(r.Reasons__c));
                if (r.References__c == 1) {
                    withFlow++;
                    Assert.areEqual('1 flow', r.Reference_Summary__c, 'Layouts are not counted as references');
                    Assert.areNotEqual(OrgNarratorFieldScore.LIKELY, r.Verdict__c, 'A field a flow uses is never "likely unused"');
                }
            }
            Assert.areEqual(1, withFlow, 'The mock reports one flow for one field');
        }
    }

    @IsTest
    static void withoutToolingTheScanStillRunsAndSaysSo() {
        DependencyMock mock = new DependencyMock();
        mock.status = 401;
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(user('with')) {
            OrgNarratorFieldScanController.objectsForTest = new List<String>{ 'Narrator_Scan__c' };
            Test.startTest();
            Id scanId = OrgNarratorFieldScanController.startScan('custom');
            Test.stopTest();
            OrgNarratorFieldScanController.ScanStatus st = OrgNarratorFieldScanController.getLatestScan();
            Assert.isTrue(st.referencesStatus.contains('weren\'t checked'), st.referencesStatus);
            for (Narrator_Field_Result__c r : OrgNarratorFieldScanController.getScanResults(scanId).results) {
                Assert.isFalse(r.References_Checked__c);
                Assert.isTrue(r.Reasons__c.contains('weren\'t checked'));
            }
        }
    }

    @IsTest
    static void oneScanAtATimeAndCancel() {
        System.runAs(user('with')) {
            Narrator_Scan__c running = new Narrator_Scan__c(Status__c = 'Running', Started__c = System.now());
            insert running;
            Test.startTest();
            try {
                OrgNarratorFieldScanController.startScan('all');
                Assert.fail('Expected "already running"');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('already running'), e.getMessage());
            }
            OrgNarratorFieldScanController.ScanStatus st = OrgNarratorFieldScanController.cancelScan(running.Id);
            Test.stopTest();
            Assert.areEqual('Cancelled', st.status);
            Assert.isFalse(st.running);
            try {
                OrgNarratorFieldScanController.getScanResults(UserInfo.getUserId());
                Assert.fail('Expected "not found"');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('not found'), e.getMessage());
            }
        }
    }

    @IsTest
    static void helpers() {
        Assert.areEqual('Account' + 'History', OrgNarratorFieldScan.historyObjectOf('Account'));
        Assert.areEqual('OpportunityFieldHistory', OrgNarratorFieldScan.historyObjectOf('Opportunity'));
        Assert.isNull(OrgNarratorFieldScan.historyObjectOf('No_Such_Object__c'));
        OrgNarratorFieldScore.Facts f = new OrgNarratorFieldScore.Facts();
        OrgNarratorTooling.Dependency a = new OrgNarratorTooling.Dependency();
        a.type = 'ApexClass';
        OrgNarratorTooling.Dependency b = new OrgNarratorTooling.Dependency();
        b.type = 'ApexClass';
        OrgNarratorTooling.Dependency c = new OrgNarratorTooling.Dependency();
        c.type = 'ValidationRule';
        OrgNarratorFieldScan.describeReferences(f, new List<OrgNarratorTooling.Dependency>{ a, b, c });
        Assert.areEqual(3, f.references);
        Assert.areEqual('1 validation rule, 2 Apex classes', f.refSummary);
    }

    @IsTest
    static void reportColumnsAreMatchedToFields() {
        Assert.areEqual('contact.languages__c', OrgNarratorFieldScan.columnKey('Contact.Languages__c'));
        Assert.areEqual('application__c.match_score__c', OrgNarratorFieldScan.columnKey('s!Application__c.Match_Score__c'));
        Assert.areEqual('primary__r.languages__c', OrgNarratorFieldScan.columnKey('Opportunity.Primary__r.Languages__c'));
        Assert.isNull(OrgNarratorFieldScan.columnKey('AMOUNT'), 'Legacy names are standard fields');
        Assert.isNull(OrgNarratorFieldScan.columnKey('ACCOUNT.NAME'));
        Assert.isNull(OrgNarratorFieldScan.columnKey(null));

        OrgNarratorFieldScan scan = new OrgNarratorFieldScan(null, new List<String>());
        scan.reportsChecked = true;
        Id reportA = '00O000000000001AAA';
        Id reportB = '00O000000000002AAA';
        scan.reportsByColumn.put('narrator_scan__c.notes__c', new Set<Id>{ reportA, reportB });

        OrgNarratorFieldScore.Facts used = new OrgNarratorFieldScore.Facts();
        used.apiName = 'Notes__c';
        scan.addReports(used, 'Narrator_Scan__c');
        Assert.isTrue(used.reportsChecked);
        Assert.areEqual(2, used.reports);
        Assert.areEqual(String.valueOf(reportA) + ', ' + String.valueOf(reportB), used.reportNames, 'Ids when the name is unknown, sorted');

        OrgNarratorFieldScore.Facts unused = new OrgNarratorFieldScore.Facts();
        unused.apiName = 'Scope__c';
        scan.addReports(unused, 'Narrator_Scan__c');
        Assert.isTrue(unused.reportsChecked);
        Assert.areEqual(0, unused.reports);

        // Reports become batch items of REPORTS_PER_ITEM, before the objects
        List<Report> rows = new List<Report>();
        for (Integer i = 0; i < OrgNarratorFieldScan.REPORTS_PER_ITEM + 1; i++) {
            rows.add((Report) JSON.deserialize('{"Id":"00O0000000000' + String.valueOf(10 + i) + 'AAA","Name":"Report ' + i + '"}', Report.class));
        }
        OrgNarratorFieldScan listing = new OrgNarratorFieldScan(null, new List<String>());
        Assert.areEqual(new List<String>{ '#reports:0', '#reports:' + OrgNarratorFieldScan.REPORTS_PER_ITEM }, listing.listReports(rows));
        Assert.isTrue(listing.reportsChecked);
        Assert.isTrue(listing.reportsStatus.startsWith('Reading 21 reports'), listing.reportsStatus);
        OrgNarratorFieldScan none = new OrgNarratorFieldScan(null, new List<String>());
        Assert.isTrue(none.listReports(new List<Report>()).isEmpty());
        Assert.areEqual('There are no reports you can open.', none.reportsStatus);

        // A report that can't be described is counted, never read
        scan.reportIds = new List<Id>{ reportA };
        Test.startTest();
        scan.readReports(0);
        Test.stopTest();
        Assert.isTrue(scan.reportsStatus.contains('Checked 0 reports you can open (1 couldn\'t be read)'), scan.reportsStatus);
    }

    @IsTest
    static void usersWithoutOrgNarratorAccessAreRefused() {
        System.runAs(user('without')) {
            Test.startTest();
            try {
                OrgNarratorFieldScanController.getLatestScan();
                Assert.fail('Expected an access error');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Org Narrator User'), e.getMessage());
            }
            Test.stopTest();
        }
    }
}
