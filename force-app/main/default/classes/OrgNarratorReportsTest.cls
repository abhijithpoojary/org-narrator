/**
 * Report records are metadata and can't be inserted in a test, so these tests read the org's own
 * reports (SeeAllData=true). In narrator-dev that includes the demo pack's Nw_* reports; in an org
 * without reports the definition asserts are skipped and the input checks still run.
 */
@IsTest(SeeAllData=true)
private class OrgNarratorReportsTest {

    private static User makeUser(String profileName, Boolean withNarratorAccess) {
        Profile p = [SELECT Id FROM Profile WHERE Name = :profileName LIMIT 1];
        String unique = String.valueOf(Crypto.getRandomInteger()).replace('-', '');
        User u = new User(
            ProfileId = p.Id, LastName = 'Narrator Reports Test', Alias = 'nrrpt',
            Email = 'narrator.reports@example.com', Username = 'narrator.reports.' + unique + '@example.com',
            EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US', LocaleSidKey = 'en_US',
            TimeZoneSidKey = 'America/Los_Angeles'
        );
        insert u;
        if (withNarratorAccess) {
            PermissionSet ps = [SELECT Id FROM PermissionSet WHERE Name = 'Org_Narrator_User' LIMIT 1];
            insert new PermissionSetAssignment(AssigneeId = u.Id, PermissionSetId = ps.Id);
        }
        return u;
    }

    private static OrgNarratorReports.Place findPlace(OrgNarratorReports.ReportDefinition def, String kind, String token) {
        for (OrgNarratorReports.Place p : def.places) {
            if (p.kind == kind && p.token == token) {
                return p;
            }
        }
        return null;
    }

    private static OrgNarratorReports.Place findByLabel(OrgNarratorReports.ReportDefinition def, String kind, String label) {
        for (OrgNarratorReports.Place p : def.places) {
            if (p.kind == kind && p.label == label) {
                return p;
            }
        }
        return null;
    }

    @IsTest
    static void indexAndDefinitionsComeFromTheOrgsReports() {
        System.runAs(makeUser('System Administrator', true)) {
            Test.startTest();
            OrgNarratorReports.ReportIndex index = OrgNarratorReports.getReportIndex();
            Assert.areEqual([SELECT COUNT() FROM Report WITH USER_MODE LIMIT 2001] > OrgNarratorReports.MAX_REPORTS, index.truncated);
            List<String> ids = new List<String>();
            Map<String, String> devNameById = new Map<String, String>();
            for (OrgNarratorReports.ReportRef r : index.reports) {
                Assert.isNotNull(r.developerName, 'Every report has an API name');
                devNameById.put(r.id, r.developerName);
                if (r.developerName.startsWith('Nw_') || ids.size() < 5) {
                    if (ids.size() < OrgNarratorReports.MAX_BATCH) ids.add(r.id);
                }
            }
            List<OrgNarratorReports.ReportDefinition> defs = OrgNarratorReports.describeReports(ids);
            Test.stopTest();

            Assert.areEqual(ids.size(), defs.size(), 'One definition per id, in order');
            for (OrgNarratorReports.ReportDefinition def : defs) {
                Assert.isTrue(def.error != null || def.reportType != null, 'Either read or explained: ' + def.id);
                String devName = devNameById.get(def.id);
                if (devName == 'Nw_Contacts_by_Language') {
                    Assert.areEqual('ContactList', def.reportType);
                    // Found by its label, so this test never names the demo field (the Field Story would count it as a use)
                    OrgNarratorReports.Place col = findByLabel(def, 'column', 'Languages');
                    Assert.isNotNull(col, 'The custom field is a column');
                    Assert.isTrue(col.token.startsWith('Contact.') && col.token.endsWith('__c'), 'Custom fields use Object.Field: ' + col.token);
                    Assert.isNotNull(findPlace(def, 'filter', col.token), 'and a filter on the same column');
                }
                if (devName == 'Nw_Open_Pipeline_by_Stage') {
                    Assert.isNotNull(findPlace(def, 'column', 'AMOUNT'), 'Standard report types use legacy names');
                    Assert.isNotNull(findPlace(def, 'grouping', 'STAGE_NAME'));
                    Assert.isNotNull(findPlace(def, 'summary', 's!AMOUNT'));
                    Assert.isNotNull(findPlace(def, 'filter', 'CLOSED'));
                }
            }
        }
    }

    @IsTest
    static void badInputIsExplainedPerReport() {
        System.runAs(makeUser('System Administrator', true)) {
            Test.startTest();
            Assert.isTrue(OrgNarratorReports.describeReports(null).isEmpty());
            List<OrgNarratorReports.ReportDefinition> defs = OrgNarratorReports.describeReports(
                new List<String>{ UserInfo.getUserId(), 'not-an-id' }
            );
            Assert.areEqual('Not a report id.', defs[0].error);
            Assert.isNotNull(defs[1].error, 'A malformed id is reported, not thrown');
            List<String> tooMany = new List<String>();
            for (Integer i = 0; i <= OrgNarratorReports.MAX_BATCH; i++) {
                tooMany.add(UserInfo.getUserId());
            }
            try {
                OrgNarratorReports.describeReports(tooMany);
                Assert.fail('Expected an error for too many ids');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('at most'), e.getMessage());
            }
            Test.stopTest();
        }
    }

    @IsTest
    static void usersWithoutOrgNarratorAccessAreRefused() {
        System.runAs(makeUser('System Administrator', false)) {
            Test.startTest();
            try {
                OrgNarratorReports.getReportIndex();
                Assert.fail('Expected an access error');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Org Narrator User'), e.getMessage());
            }
            Test.stopTest();
        }
    }
}
