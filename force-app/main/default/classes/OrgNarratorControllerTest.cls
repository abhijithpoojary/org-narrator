@IsTest
private class OrgNarratorControllerTest {

    // Each test creates its own user, so results do not depend on who runs the tests.
    private static final String ADMIN_PROFILE = 'System Administrator';        // has View Setup
    private static final String NO_SETUP_PROFILE = 'Minimum Access - Salesforce'; // no View Setup

    private static User makeUser(String profileName, Boolean withNarratorAccess) {
        Profile p = [SELECT Id FROM Profile WHERE Name = :profileName LIMIT 1];
        String unique = String.valueOf(Crypto.getRandomInteger()).replace('-', '');
        User u = new User(
            ProfileId = p.Id,
            LastName = 'Narrator Test',
            Alias = 'nrtst',
            Email = 'narrator.test@example.com',
            Username = 'narrator.test.' + unique + '@example.com',
            EmailEncodingKey = 'UTF-8',
            LanguageLocaleKey = 'en_US',
            LocaleSidKey = 'en_US',
            TimeZoneSidKey = 'America/Los_Angeles'
        );
        insert u;
        if (withNarratorAccess) {
            PermissionSet ps = [SELECT Id FROM PermissionSet WHERE Name = 'Org_Narrator_User' LIMIT 1];
            insert new PermissionSetAssignment(AssigneeId = u.Id, PermissionSetId = ps.Id);
        }
        return u;
    }

    /**
     * A non-admin: Standard User profile, the Org Narrator permission set, and View Setup from a
     * permission set made here (so the test doesn't depend on what the org's Standard User profile has).
     * Every setup query runs WITH USER_MODE, so this proves the app still works for the users it's for.
     */
    private static User makeNonAdmin() {
        User u = makeUser('Standard User', true);
        System.runAs(new User(Id = UserInfo.getUserId())) {
            PermissionSet viewSetup = new PermissionSet(
                Name = 'Narrator_Test_View_Setup_' + String.valueOf(Crypto.getRandomInteger()).replace('-', ''),
                Label = 'Narrator Test View Setup',
                PermissionsViewSetup = true, PermissionsViewRoles = true
            );
            insert viewSetup;
            insert new PermissionSetAssignment(AssigneeId = u.Id, PermissionSetId = viewSetup.Id);
        }
        return u;
    }

    @IsTest
    static void worksForANonAdminInUserMode() {
        System.runAs(makeNonAdmin()) {
            Test.startTest();
            List<OrgNarratorController.Option> options = OrgNarratorController.getObjectOptions();
            OrgNarratorController.ObjectAutomation automation = OrgNarratorController.getObjectAutomation('Account');
            Map<String, String> bodies = OrgNarratorController.getClassBodies(new List<String>{ 'OrgNarratorController' });
            List<OrgNarratorFieldController.ApexItem> inventory = OrgNarratorFieldController.getApexInventory();
            Map<String, String> fieldBodies = OrgNarratorFieldController.getApexBodies(new List<String>{ 'OrgNarratorController' }, 'class');
            Test.stopTest();
            Assert.isFalse(options.isEmpty(), 'EntityDefinition is readable in user mode with View Setup');
            Assert.isNotNull(automation, 'Triggers and flows load in user mode');
            Assert.isTrue(bodies.containsKey('OrgNarratorController'), 'Apex class bodies are readable in user mode: ' + bodies.keySet());
            Assert.isTrue(bodies.get('OrgNarratorController').contains('checkAccess'));
            Assert.isFalse(inventory.isEmpty(), 'The Apex inventory loads in user mode');
            Assert.isTrue(fieldBodies.containsKey('OrgNarratorController'));
        }
    }

    @IsTest
    static void deniesUsersWithoutThePermissionSet() {
        System.runAs(makeUser(ADMIN_PROFILE, false)) {
            try {
                OrgNarratorController.getObjectOptions();
                Assert.fail('Expected access to be denied');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Org Narrator User'), e.getMessage());
            }
        }
    }

    @IsTest
    static void deniesUsersWithoutViewSetup() {
        System.runAs(makeUser(NO_SETUP_PROFILE, true)) {
            try {
                OrgNarratorController.getObjectAutomation('Account');
                Assert.fail('Expected access to be denied without View Setup');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('View Setup'), e.getMessage());
            }
        }
    }

    @IsTest
    static void returnsObjectsAndAutomation() {
        System.runAs(makeUser(ADMIN_PROFILE, true)) {
            Test.startTest();
            List<OrgNarratorController.Option> options = OrgNarratorController.getObjectOptions();
            OrgNarratorController.ObjectAutomation automation = OrgNarratorController.getObjectAutomation('Account');
            Test.stopTest();

            Set<String> values = new Set<String>();
            for (OrgNarratorController.Option o : options) {
                values.add(o.value);
            }
            Assert.isTrue(values.contains('Account'), 'Account should be in the object picker');
            Assert.areEqual('Account', automation.objectApiName);
            Assert.isNotNull(automation.objectLabel);
            Assert.isNotNull(automation.triggers);
            Assert.isNotNull(automation.flows);
        }
    }

    @IsTest
    static void returnsClassBodies() {
        System.runAs(makeUser(ADMIN_PROFILE, true)) {
            Map<String, String> bodies = OrgNarratorController.getClassBodies(
                new List<String>{ 'OrgNarratorController' }
            );
            Assert.isTrue(bodies.get('OrgNarratorController').contains('class OrgNarratorController'));
            Assert.isTrue(OrgNarratorController.getClassBodies(new List<String>()).isEmpty());
            Assert.isTrue(OrgNarratorController.getClassBodies(null).isEmpty());
        }
    }

    @IsTest
    static void rejectsBadInput() {
        System.runAs(makeUser(ADMIN_PROFILE, true)) {
            try {
                OrgNarratorController.getObjectAutomation('Not_A_Real_Object__c');
                Assert.fail('Expected an error for an unknown object');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('not found'), e.getMessage());
            }
            try {
                OrgNarratorController.getObjectAutomation('  ');
                Assert.fail('Expected an error for a blank object');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Choose an object'), e.getMessage());
            }
            List<String> tooMany = new List<String>();
            for (Integer i = 0; i < 51; i++) {
                tooMany.add('Class' + i);
            }
            try {
                OrgNarratorController.getClassBodies(tooMany);
                Assert.fail('Expected an error for too many classes');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Too many'), e.getMessage());
            }
        }
    }

    @IsTest
    static void settingsRecordsOnlyReadCustomMetadataTypes() {
        System.runAs(makeUser(ADMIN_PROFILE, true)) {
            OrgNarratorController.SettingsResult none = OrgNarratorController.getSettingsRecords(null, 'Account');
            Assert.isTrue(none.objectKeys.contains('Account'), 'API name is one of the object keys');
            Assert.areEqual(2, none.objectKeys.size(), 'API name and DurableId');
            Assert.isTrue(none.types.isEmpty());

            // Not custom metadata, or not in the schema: skipped, never queried
            OrgNarratorController.SettingsResult skipped = OrgNarratorController.getSettingsRecords(
                new List<String>{ 'Account', 'User', 'Not_A_Real_Type__mdt', '' }, 'Account'
            );
            Assert.isTrue(skipped.types.isEmpty(), 'Only existing __mdt types are read');

            List<String> tooMany = new List<String>();
            for (Integer i = 0; i < 11; i++) {
                tooMany.add('Type' + i + '__mdt');
            }
            try {
                OrgNarratorController.getSettingsRecords(tooMany, 'Account');
                Assert.fail('Expected an error for too many types');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Too many settings types'), e.getMessage());
            }
        }
    }

    // readRecords works for any type; custom metadata records can't be inserted in a test, so use Product2
    // (no triggers in the dev org's sample packs).
    @IsTest
    static void readsRecordsWithLabelsAndLimit() {
        System.runAs(makeUser(ADMIN_PROFILE, true)) {
            insert new List<Product2>{ new Product2(Name = 'Rule A'), new Product2(Name = 'Rule B'), new Product2(Name = 'Rule C') };
            OrgNarratorController.SettingsType info = OrgNarratorController.readRecords(Product2.SObjectType, 2);
            Assert.areEqual('Product2', info.typeName);
            Assert.isNull(info.error, 'Query should succeed: ' + info.error);
            Assert.areEqual(2, info.records.size(), 'Stops at the limit');
            Assert.isTrue(info.truncated, 'Says when there were more records');
            Assert.isTrue(info.fieldLabels.containsKey('Name'));
            Assert.isFalse(info.fieldLabels.containsKey('Id'), 'Bookkeeping fields are left out');
            Assert.isFalse(info.fieldLabels.containsKey('SystemModstamp'), 'Bookkeeping fields are left out');
            Assert.isTrue(String.valueOf(info.records[0].get('Name')).startsWith('Rule '));
        }
    }

    @IsTest
    static void unreadableTypeGivesAnErrorNotAFailure() {
        System.runAs(makeUser(NO_SETUP_PROFILE, false)) {
            // Minimum Access can't read Contacts: user mode refuses, and the error is reported per type
            OrgNarratorController.SettingsType info = OrgNarratorController.readRecords(Contact.SObjectType, 5);
            Assert.isNotNull(info.error, 'User mode should refuse an object the user cannot read');
            Assert.isTrue(info.records.isEmpty());
        }
    }

    // Trigger and flow metadata can't be inserted in a test, so build in-memory records with JSON.

    @IsTest
    static void mapsTriggerEventsAndPhases() {
        ApexTrigger t = (ApexTrigger) JSON.deserialize(
            '{"attributes":{"type":"ApexTrigger"},"Name":"OppTrigger","NamespacePrefix":"acme",' +
            '"Status":"Active","Body":"(hidden)",' +
            '"UsageBeforeInsert":false,"UsageBeforeUpdate":true,"UsageBeforeDelete":false,' +
            '"UsageAfterInsert":false,"UsageAfterUpdate":true,"UsageAfterDelete":false,"UsageAfterUndelete":false}',
            ApexTrigger.class
        );
        OrgNarratorController.TriggerInfo info = OrgNarratorController.toTriggerInfo(t);
        Assert.areEqual('acme__OppTrigger', info.name);
        Assert.isTrue(info.hidden, 'Managed (hidden) body should be flagged');
        Assert.isTrue(info.runsBefore);
        Assert.isTrue(info.runsAfter);
        Assert.areEqual(new List<String>{ 'before update', 'after update' }, info.events);

        ApexTrigger afterOnly = (ApexTrigger) JSON.deserialize(
            '{"attributes":{"type":"ApexTrigger"},"Name":"T2","Body":"trigger T2 on Account (after insert) {}",' +
            '"UsageBeforeInsert":false,"UsageBeforeUpdate":false,"UsageBeforeDelete":false,' +
            '"UsageAfterInsert":true,"UsageAfterUpdate":false,"UsageAfterDelete":false,"UsageAfterUndelete":false}',
            ApexTrigger.class
        );
        OrgNarratorController.TriggerInfo info2 = OrgNarratorController.toTriggerInfo(afterOnly);
        Assert.areEqual('T2', info2.name);
        Assert.isFalse(info2.hidden);
        Assert.isFalse(info2.runsBefore);
        Assert.isTrue(info2.runsAfter);
    }

    @IsTest
    static void mapsAndMatchesFlows() {
        FlowDefinitionView f = (FlowDefinitionView) JSON.deserialize(
            '{"attributes":{"type":"FlowDefinitionView"},"ApiName":"Opp_Before","Label":"Opp Before",' +
            '"TriggerType":"RecordBeforeSave","RecordTriggerType":"Update","TriggerOrder":10,"IsActive":true,' +
            '"TriggerObjectOrEventId":"Opportunity","TriggerObjectOrEventLabel":"Opportunity"}',
            FlowDefinitionView.class
        );
        OrgNarratorController.FlowInfo info = OrgNarratorController.toFlowInfo(f);
        Assert.areEqual('Opp_Before', info.apiName);
        Assert.areEqual('RecordBeforeSave', info.triggerType);
        Assert.areEqual(10, info.triggerOrder);
        Assert.isTrue(info.isActive);

        Set<String> oppKeys = new Set<String>{ 'Opportunity' };
        Assert.isTrue(OrgNarratorController.flowMatchesEntity(f, oppKeys, 'Opportunity'));
        Assert.isFalse(OrgNarratorController.flowMatchesEntity(f, new Set<String>{ 'Account' }, 'Account'));

        FlowDefinitionView byLabel = (FlowDefinitionView) JSON.deserialize(
            '{"attributes":{"type":"FlowDefinitionView"},"TriggerObjectOrEventLabel":"Opportunity"}',
            FlowDefinitionView.class
        );
        Assert.isTrue(OrgNarratorController.flowMatchesEntity(byLabel, new Set<String>(), 'Opportunity'),
            'Falls back to the label when there is no object id');
    }
}
