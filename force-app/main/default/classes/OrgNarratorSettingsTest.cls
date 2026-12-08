@IsTest
private class OrgNarratorSettingsTest {

    @TestSetup
    static void makeUsers() {
        // An admin (Customize Application from the profile) and a reader whose permission set
        // gives Org Narrator access but no Customize Application
        Profile admin = [SELECT Id FROM Profile WHERE Name = 'System Administrator' LIMIT 1];
        List<User> users = new List<User>();
        for (String who : new List<String>{ 'admin', 'reader', 'none' }) {
            String unique = String.valueOf(Crypto.getRandomInteger()).replace('-', '');
            users.add(new User(
                ProfileId = admin.Id, LastName = 'Narrator Settings ' + who, Alias = 'nrset',
                Email = 'narrator.settings.' + who + '@example.com', Username = 'narrator.settings.' + who + '.' + unique + '@example.com',
                EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US', LocaleSidKey = 'en_US',
                TimeZoneSidKey = 'America/Los_Angeles'
            ));
        }
        insert users;
        PermissionSet ps = [SELECT Id FROM PermissionSet WHERE Name = 'Org_Narrator_User' LIMIT 1];
        insert new List<PermissionSetAssignment>{
            new PermissionSetAssignment(AssigneeId = users[0].Id, PermissionSetId = ps.Id),
            new PermissionSetAssignment(AssigneeId = users[1].Id, PermissionSetId = ps.Id)
        };
    }

    private class FakeWriter implements OrgNarratorEinstein.Writer {
        public String write(String prompt) {
            return 'ok';
        }
    }

    private static User user(String who) {
        return [SELECT Id FROM User WHERE Email = :('narrator.settings.' + who + '@example.com') LIMIT 1];
    }

    @IsTest
    static void offByDefaultAndAdminsTurnItOnForTheOrg() {
        // Einstein counts as installed, whether or not the einstein/ add-on is in this org
        OrgNarratorEinstein.writer = new FakeWriter();
        System.runAs(user('admin')) {
            OrgNarratorSettings.Settings s = OrgNarratorSettings.getSettings();
            Assert.isFalse(s.einsteinAuto, 'Einstein is off until an admin turns it on (hard rule 4)');
            Assert.isTrue(s.canEdit);
            s = OrgNarratorSettings.setEinsteinAuto(true);
            Assert.isTrue(s.einsteinAuto);
            Assert.isTrue(Org_Narrator_Settings__c.getOrgDefaults().Einstein_Auto__c);
            s = OrgNarratorSettings.setEinsteinAuto(false);
            Assert.isFalse(s.einsteinAuto);
            Assert.areEqual(1, [SELECT COUNT() FROM Org_Narrator_Settings__c], 'One org default row, updated in place');
            Assert.isFalse(OrgNarratorSettings.setEinsteinAuto(null).einsteinAuto, 'null means off');
        }
    }

    @IsTest
    static void onlyAdminsCanChangeIt() {
        // The test can't remove Customize Application from the profile, so it checks the rule itself:
        // a user's edit right comes only from PermissionSet.PermissionsCustomizeApplication
        System.runAs(user('reader')) {
            Boolean expected = [
                SELECT COUNT() FROM PermissionSetAssignment
                WHERE AssigneeId = :UserInfo.getUserId() AND PermissionSet.PermissionsCustomizeApplication = true
            ] > 0;
            Assert.areEqual(expected, OrgNarratorSettings.canEdit());
        }
    }

    @IsTest
    static void nonAdminsCanReadButNotChangeIt() {
        // Standard User: no Customize Application. View Setup comes from a permission set made here.
        Profile standard = [SELECT Id FROM Profile WHERE Name = 'Standard User' LIMIT 1];
        String unique = String.valueOf(Crypto.getRandomInteger()).replace('-', '');
        User u = new User(
            ProfileId = standard.Id, LastName = 'Narrator Settings plain', Alias = 'nrset',
            Email = 'narrator.settings.plain@example.com', Username = 'narrator.settings.plain.' + unique + '@example.com',
            EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US', LocaleSidKey = 'en_US',
            TimeZoneSidKey = 'America/Los_Angeles'
        );
        insert u;
        PermissionSet viewSetup = new PermissionSet(Name = 'Narrator_Settings_View_Setup_' + unique, Label = 'Narrator Settings View Setup', PermissionsViewSetup = true, PermissionsViewRoles = true);
        insert viewSetup;
        PermissionSet narrator = [SELECT Id FROM PermissionSet WHERE Name = 'Org_Narrator_User' LIMIT 1];
        insert new List<PermissionSetAssignment>{
            new PermissionSetAssignment(AssigneeId = u.Id, PermissionSetId = narrator.Id),
            new PermissionSetAssignment(AssigneeId = u.Id, PermissionSetId = viewSetup.Id)
        };
        System.runAs(u) {
            OrgNarratorSettings.Settings s = OrgNarratorSettings.getSettings();
            Assert.isFalse(s.canEdit, 'Standard User has no Customize Application');
            Assert.isFalse(s.einsteinAuto);
            try {
                OrgNarratorSettings.setEinsteinAuto(true);
                Assert.fail('Expected a refusal');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Customize Application'), e.getMessage());
            }
        }
        Assert.isNull(Org_Narrator_Settings__c.getOrgDefaults().Id, 'Nothing was saved');
    }

    @IsTest
    static void usersWithoutOrgNarratorAccessAreRefused() {
        System.runAs(user('none')) {
            try {
                OrgNarratorSettings.getSettings();
                Assert.fail('Expected an access error');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Org Narrator User'), e.getMessage());
            }
            try {
                OrgNarratorSettings.setEinsteinAuto(true);
                Assert.fail('Expected an access error');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Org Narrator User'), e.getMessage());
            }
        }
    }
}
