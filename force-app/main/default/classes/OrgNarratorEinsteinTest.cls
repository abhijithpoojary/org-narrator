@IsTest
private class OrgNarratorEinsteinTest {

    @TestSetup
    static void makeUsers() {
        Profile p = [SELECT Id FROM Profile WHERE Name = 'System Administrator' LIMIT 1];
        List<User> users = new List<User>();
        for (String who : new List<String>{ 'with', 'without' }) {
            String unique = String.valueOf(Crypto.getRandomInteger()).replace('-', '');
            users.add(new User(
                ProfileId = p.Id, LastName = 'Narrator Einstein ' + who, Alias = 'nrein',
                Email = 'narrator.einstein.' + who + '@example.com', Username = 'narrator.einstein.' + who + '.' + unique + '@example.com',
                EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US', LocaleSidKey = 'en_US',
                TimeZoneSidKey = 'America/Los_Angeles'
            ));
        }
        insert users;
        PermissionSet ps = [SELECT Id FROM PermissionSet WHERE Name = 'Org_Narrator_User' LIMIT 1];
        insert new PermissionSetAssignment(AssigneeId = users[0].Id, PermissionSetId = ps.Id);
    }

    private static User user(String who) {
        return [SELECT Id FROM User WHERE Email = :('narrator.einstein.' + who + '@example.com') LIMIT 1];
    }

    /** Echoes the facts back, or fails, or answers blank. */
    private class FakeWriter implements OrgNarratorEinstein.Writer {
        public List<String> prompts = new List<String>();
        public String write(String prompt) {
            prompts.add(prompt);
            if (prompt.contains('FAIL')) {
                throw new CalloutException('model unavailable');
            }
            if (prompt.contains('BLANK')) {
                return '  ';
            }
            return '  When a case comes in, its priority is set for you.  ';
        }
    }

    @IsTest
    static void polishesEachJourneyFromItsFactsOnly() {
        FakeWriter fake = new FakeWriter();
        OrgNarratorEinstein.writer = fake;
        System.runAs(user('with')) {
            List<OrgNarratorEinstein.Result> out = OrgNarratorEinstein.polish(new List<String>{
                'Journey: Creating a Case\nAutomatic: Salesforce sets Priority.', 'FAIL', 'BLANK', ''
            });
            Assert.areEqual(4, out.size());
            Assert.areEqual('When a case comes in, its priority is set for you.', out[0].text);
            Assert.isTrue(out[1].error.contains('model unavailable'), out[1].error);
            Assert.areEqual('Einstein returned nothing.', out[2].error);
            Assert.areEqual('No facts to write from.', out[3].error);
            Assert.areEqual(3, fake.prompts.size(), 'Blank facts are never sent');
            Assert.isTrue(fake.prompts[0].startsWith(OrgNarratorEinstein.INSTRUCTIONS), 'The instructions come first');
            Assert.isTrue(fake.prompts[0].endsWith('Automatic: Salesforce sets Priority.'));
            Assert.isTrue(OrgNarratorEinstein.INSTRUCTIONS.contains('Use only the facts given'));
            Assert.isTrue(OrgNarratorEinstein.polish(null).isEmpty());
        }
    }

    @IsTest
    static void longFactsAreCutAndBatchesAreLimited() {
        FakeWriter fake = new FakeWriter();
        OrgNarratorEinstein.writer = fake;
        System.runAs(user('with')) {
            OrgNarratorEinstein.polish(new List<String>{ 'x'.repeat(OrgNarratorEinstein.MAX_FACTS_LENGTH + 500) });
            Assert.areEqual(OrgNarratorEinstein.INSTRUCTIONS.length() + OrgNarratorEinstein.MAX_FACTS_LENGTH, fake.prompts[0].length());
            List<String> tooMany = new List<String>();
            for (Integer i = 0; i <= OrgNarratorEinstein.MAX_ITEMS; i++) {
                tooMany.add('Journey ' + i);
            }
            try {
                OrgNarratorEinstein.polish(tooMany);
                Assert.fail('Expected "at most"');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('at most'), e.getMessage());
            }
        }
    }

    @IsTest
    static void objectStoryStylesUseTheirOwnInstructions() {
        FakeWriter fake = new FakeWriter();
        OrgNarratorEinstein.writer = fake;
        System.runAs(user('with')) {
            OrgNarratorEinstein.polishAs(new List<String>{ 'Automation: trigger' }, 'automation');
            OrgNarratorEinstein.polishAs(new List<String>{ 'Object: Case' }, 'object');
            OrgNarratorEinstein.polishAs(new List<String>{ 'Journey: Creating a Case' }, null);
            Assert.isTrue(fake.prompts[0].startsWith(OrgNarratorEinstein.AUTOMATION_INSTRUCTIONS));
            Assert.isTrue(fake.prompts[1].startsWith(OrgNarratorEinstein.OBJECT_INSTRUCTIONS));
            Assert.isTrue(fake.prompts[2].startsWith(OrgNarratorEinstein.INSTRUCTIONS), 'No style: the business guide wording');
            try {
                OrgNarratorEinstein.polishAs(new List<String>{ 'x' }, 'poem');
                Assert.fail('Expected "Unknown style"');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Unknown style'), e.getMessage());
            }
        }
    }

    @IsTest
    static void theRealModelCallNeverBreaksThePage() {
        System.runAs(user('with')) {
            if (!OrgNarratorEinstein.isAvailable()) {
                // Main package alone (e.g. building a package version): no add-on, so a clear error instead
                try {
                    OrgNarratorEinstein.polish(new List<String>{ 'Journey: Creating a Case' });
                    Assert.fail('Expected the add-on error');
                } catch (AuraHandledException e) {
                    Assert.isTrue(e.getMessage().contains('add-on'), e.getMessage());
                }
                return;
            }
            // In a test the Models API answers with an error (or a canned reply): either way one result comes back
            List<OrgNarratorEinstein.Result> out = OrgNarratorEinstein.polish(new List<String>{ 'Journey: Creating a Case' });
            Assert.areEqual(1, out.size());
            Assert.isTrue(out[0].text != null || out[0].error.startsWith('Einstein could not write this'), String.valueOf(out[0]));
        }
    }

    @IsTest
    static void withoutTheAddOnEinsteinIsUnavailable() {
        // Behaves as in an org where only the main package is installed
        OrgNarratorEinstein.addOnClass = 'OrgNarratorNoSuchAddOn';
        System.runAs(user('with')) {
            Assert.isFalse(OrgNarratorEinstein.isAvailable());
            Assert.isFalse(OrgNarratorSettings.getSettings().einsteinAvailable, 'The page is told to hide Einstein');
            try {
                OrgNarratorEinstein.polishAs(new List<String>{ 'facts' }, 'object');
                Assert.fail('Expected a clear error');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('add-on'), e.getMessage());
            }
        }
    }

    @IsTest
    static void usersWithoutOrgNarratorAccessAreRefused() {
        System.runAs(user('without')) {
            try {
                OrgNarratorEinstein.polish(new List<String>{ 'facts' });
                Assert.fail('Expected an access error');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Org Narrator User'), e.getMessage());
            }
        }
    }
}
