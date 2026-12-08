@IsTest
private class OrgNarratorFieldControllerTest {

    private static User makeUser(String profileName, Boolean withNarratorAccess) {
        Profile p = [SELECT Id FROM Profile WHERE Name = :profileName LIMIT 1];
        String unique = String.valueOf(Crypto.getRandomInteger()).replace('-', '');
        User u = new User(
            ProfileId = p.Id,
            LastName = 'Narrator Field Test',
            Alias = 'nrfld',
            Email = 'narrator.field@example.com',
            Username = 'narrator.field.' + unique + '@example.com',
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

    private static User admin() {
        return makeUser('System Administrator', true);
    }

    @IsTest
    static void deniesUsersWithoutThePermissionSet() {
        System.runAs(makeUser('System Administrator', false)) {
            try {
                OrgNarratorFieldController.getApexInventory();
                Assert.fail('Expected access to be denied');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Org Narrator User'), e.getMessage());
            }
        }
    }

    @IsTest
    static void listsFieldsSortedWithTheirFacts() {
        System.runAs(admin()) {
            List<OrgNarratorFieldController.FieldInfo> fields = OrgNarratorFieldController.getFieldOptions('Account');
            Map<String, OrgNarratorFieldController.FieldInfo> byName = new Map<String, OrgNarratorFieldController.FieldInfo>();
            for (OrgNarratorFieldController.FieldInfo f : fields) {
                byName.put(f.apiName, f);
            }
            OrgNarratorFieldController.FieldInfo name = byName.get('Name');
            Assert.isNotNull(name, 'Account.Name is listed');
            Assert.isFalse(name.custom);
            Assert.isNull(name.namespacePrefix);
            Assert.isTrue(name.required, 'Account Name is required');
            Assert.areEqual('STRING', name.type);

            OrgNarratorFieldController.FieldInfo parent = byName.get('ParentId');
            Assert.isTrue(parent.referenceTo.contains('Account'), 'Lookup targets are listed');
            Assert.areEqual('Parent', parent.relationshipName);

            for (Integer i = 1; i < fields.size(); i++) {
                Assert.isTrue(fields[i - 1].label.toLowerCase().compareTo(fields[i].label.toLowerCase()) <= 0, 'Sorted by label');
            }
        }
    }

    @IsTest
    static void listsApexAndReturnsBodies() {
        System.runAs(admin()) {
            List<OrgNarratorFieldController.ApexItem> items = OrgNarratorFieldController.getApexInventory();
            Boolean found = false;
            for (OrgNarratorFieldController.ApexItem i : items) {
                if (i.name == 'OrgNarratorFieldController') {
                    found = true;
                    Assert.areEqual('class', i.kind);
                    Assert.isTrue(i.length > 0);
                }
            }
            Assert.isTrue(found, 'Our own class is in the inventory');

            Map<String, String> bodies = OrgNarratorFieldController.getApexBodies(
                new List<String>{ 'OrgNarratorFieldController' }, 'class'
            );
            Assert.isTrue(bodies.get('OrgNarratorFieldController').contains('class OrgNarratorFieldController'));
            Assert.isTrue(OrgNarratorFieldController.getApexBodies(new List<String>{ 'No_Such_Trigger_X' }, 'trigger').isEmpty());
            Assert.isTrue(OrgNarratorFieldController.getApexBodies(null, 'class').isEmpty());
        }
    }

    @IsTest
    static void rejectsBadInput() {
        System.runAs(admin()) {
            List<String> tooMany = new List<String>();
            for (Integer i = 0; i < 51; i++) {
                tooMany.add('C' + i);
            }
            assertFails(new BodiesCall(tooMany, 'class'), 'Too many');
            assertFails(new BodiesCall(new List<String>{ 'X' }, 'page'), 'Unknown kind');
            assertFails(new CountCall('Account', 'No_Such_Field__c'), 'Field not found');
            assertFails(new CountCall('No_Such_Object__c', 'Name'), 'Object not found');
            assertFails(new CountCall(' ', 'Name'), 'Choose an object');
        }
    }

    @IsTest
    static void countsRecordsWithAValue() {
        System.runAs(admin()) {
            // Product2: no triggers in the dev org's sample packs
            insert new List<Product2>{
                new Product2(Name = 'P1', ProductCode = 'A1', IsActive = true),
                new Product2(Name = 'P2', ProductCode = 'A2'),
                new Product2(Name = 'P3')
            };
            OrgNarratorFieldController.ValueCount codes = OrgNarratorFieldController.countRecordsWithValue('Product2', 'ProductCode');
            Assert.areEqual(2, codes.count, 'Two products have a code');
            Assert.isFalse(codes.capped);
            Assert.isNull(codes.note);

            OrgNarratorFieldController.ValueCount active = OrgNarratorFieldController.countRecordsWithValue('Product2', 'isactive');
            Assert.areEqual(1, active.count, 'Checkboxes count the ticked ones');

            // Long text can't be filtered: explained instead of counted
            OrgNarratorFieldController.ValueCount longText = OrgNarratorFieldController.countRecordsWithValue('Account', 'Description');
            Assert.isNull(longText.count);
            Assert.isTrue(longText.note.contains('can\'t be filtered'), longText.note);
        }
    }

    @IsTest
    static void unreadableFieldsAreExplainedNotCounted() {
        // Minimum Access has no read access to Contact fields; describe says so before any query runs
        System.runAs(makeUser('Minimum Access - Salesforce', false)) {
            Schema.DescribeFieldResult email = Contact.Email.getDescribe();
            Assert.isFalse(email.isAccessible(), 'Precondition: field hidden from this user');
        }
        User reader = makeUser('Minimum Access - Salesforce', true);
        // Give View Setup so checkAccess passes, but no Contact field access
        PermissionSet setup = new PermissionSet(Name = 'Narrator_Test_View_Setup', Label = 'Narrator Test View Setup', PermissionsViewSetup = true, PermissionsViewRoles = true);
        insert setup;
        insert new PermissionSetAssignment(AssigneeId = reader.Id, PermissionSetId = setup.Id);
        System.runAs(reader) {
            OrgNarratorFieldController.ValueCount c = OrgNarratorFieldController.countRecordsWithValue('Contact', 'Email');
            Assert.isNull(c.count);
            Assert.isTrue(c.note.contains('field-level security'), c.note);
        }
    }

    // ---------- helpers: run a call and check it fails with a message ----------

    private interface Call {
        void run();
    }

    private class BodiesCall implements Call {
        List<String> names;
        String kind;
        BodiesCall(List<String> names, String kind) {
            this.names = names;
            this.kind = kind;
        }
        public void run() {
            OrgNarratorFieldController.getApexBodies(names, kind);
        }
    }

    private class CountCall implements Call {
        String obj;
        String field;
        CountCall(String obj, String field) {
            this.obj = obj;
            this.field = field;
        }
        public void run() {
            OrgNarratorFieldController.countRecordsWithValue(obj, field);
        }
    }

    private static void assertFails(Call c, String expected) {
        try {
            c.run();
            Assert.fail('Expected an error containing: ' + expected);
        } catch (AuraHandledException e) {
            Assert.isTrue(e.getMessage().contains(expected), e.getMessage());
        }
    }
}
