@IsTest
private class OrgNarratorGuideTest {

    @TestSetup
    static void makeUsers() {
        Profile p = [SELECT Id FROM Profile WHERE Name = 'System Administrator' LIMIT 1];
        List<User> users = new List<User>();
        for (String who : new List<String>{ 'with', 'without' }) {
            String unique = String.valueOf(Crypto.getRandomInteger()).replace('-', '');
            users.add(new User(
                ProfileId = p.Id, LastName = 'Narrator Guide ' + who, Alias = 'nrgde',
                Email = 'narrator.guide.' + who + '@example.com', Username = 'narrator.guide.' + who + '.' + unique + '@example.com',
                EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US', LocaleSidKey = 'en_US',
                TimeZoneSidKey = 'America/Los_Angeles'
            ));
        }
        insert users;
        PermissionSet ps = [SELECT Id FROM PermissionSet WHERE Name = 'Org_Narrator_User' LIMIT 1];
        insert new PermissionSetAssignment(AssigneeId = users[0].Id, PermissionSetId = ps.Id);
    }

    private static User user(String who) {
        return [SELECT Id FROM User WHERE Email = :('narrator.guide.' + who + '@example.com') LIMIT 1];
    }

    /** Tooling answers by the entity in the query; status 401 when "disconnected". */
    private class ToolingMock implements HttpCalloutMock {
        Integer status = 200;
        public HttpResponse respond(HttpRequest req) {
            HttpResponse res = new HttpResponse();
            res.setStatusCode(status);
            if (status != 200) {
                res.setBody('[{"errorCode":"INVALID_SESSION_ID","message":"Session expired"}]');
                return res;
            }
            String q = EncodingUtil.urlDecode(req.getEndpoint(), 'UTF-8');
            List<Object> records = new List<Object>();
            if (q.contains('FROM ValidationRule')) {
                records.add(new Map<String, Object>{ 'EntityDefinitionId' => 'Account' });
            } else if (q.contains('FROM WorkflowRule WHERE Id')) {
                records.add(new Map<String, Object>{
                    'FullName' => 'Case.Escalation',
                    'Metadata' => new Map<String, Object>{ 'triggerType' => 'onCreateOnly', 'active' => true }
                });
            } else if (q.contains('FROM WorkflowRule')) {
                records.add(new Map<String, Object>{ 'Id' => '01Q000000000001AAA', 'Name' => 'Escalation', 'TableEnumOrId' => 'Case' });
            } else if (q.contains('FROM WorkflowFieldUpdate')) {
                records.add(new Map<String, Object>{ 'Id' => '04Y000000000001AAA', 'Name' => 'Priority High', 'SourceTableEnumOrId' => 'Case' });
            } else if (q.contains('FROM WorkflowTask')) {
                records.add(new Map<String, Object>{ 'Id' => '01V000000000001AAA', 'Subject' => 'Call the customer', 'EntityDefinitionId' => 'Case' });
            } else if (q.contains('FROM WorkflowAlert')) {
                records.add(new Map<String, Object>{ 'Id' => '01W000000000001AAA', 'DeveloperName' => 'Tell_Manager', 'Description' => 'Tell the manager', 'EntityDefinitionId' => 'Case' });
            }
            res.setBody(JSON.serialize(new Map<String, Object>{ 'records' => records, 'done' => true }));
            return res;
        }
    }

    @IsTest
    static void inventoryListsEveryKindOfAutomation() {
        Test.setMock(HttpCalloutMock.class, new ToolingMock());
        System.runAs(user('with')) {
            Test.startTest();
            OrgNarratorGuide.Inventory inv = OrgNarratorGuide.getInventory();
            Test.stopTest();
            Assert.areEqual('connected', inv.toolingState, 'Tooling: ' + inv.toolingMessage);
            Assert.areEqual(1, inv.workflowRules.size());
            Assert.areEqual('Case', inv.workflowRules[0].objectApiName);
            Assert.areEqual('Priority High', inv.fieldUpdates[0].name);
            Assert.areEqual('Call the customer', inv.tasks[0].name);
            Assert.areEqual('Tell_Manager', inv.alerts[0].name);
            Assert.areEqual('Tell the manager', inv.alerts[0].description);

            Map<String, OrgNarratorGuide.ObjectRef> byName = new Map<String, OrgNarratorGuide.ObjectRef>();
            for (OrgNarratorGuide.ObjectRef o : inv.objects) {
                byName.put(o.apiName, o);
            }
            Assert.isTrue(byName.get('Case').sources.contains('workflow'), String.valueOf(byName.get('Case')));
            Assert.isTrue(byName.get('Account').sources.contains('validation'));
            Assert.areEqual('Account', byName.get('Account').label);
            Assert.areEqual('Accounts', byName.get('Account').pluralLabel);
            for (Integer i = 1; i < inv.objects.size(); i++) {
                Assert.isTrue(inv.objects[i - 1].label.toLowerCase() <= inv.objects[i].label.toLowerCase(), 'Sorted by label');
            }
            for (OrgNarratorGuide.FlowRef f : inv.flows) {
                Assert.isFalse(f.triggerType == 'RecordAfterSave' || f.triggerType == 'RecordBeforeSave', 'Record flows belong to their object');
            }
            Assert.isTrue(inv.packagedFlows >= 0 && inv.packagedTriggers >= 0);
        }
    }

    @IsTest
    static void withoutToolingTheInventoryStillComesBack() {
        ToolingMock mock = new ToolingMock();
        mock.status = 401;
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(user('with')) {
            Test.startTest();
            OrgNarratorGuide.Inventory inv = OrgNarratorGuide.getInventory();
            Test.stopTest();
            Assert.areEqual('not_connected', inv.toolingState);
            Assert.isTrue(inv.workflowRules.isEmpty());
            Assert.isNotNull(inv.objects);
        }
    }

    @IsTest
    static void metadataIsReadOneItemAtATime() {
        Test.setMock(HttpCalloutMock.class, new ToolingMock());
        System.runAs(user('with')) {
            Test.startTest();
            List<OrgNarratorGuide.MetadataItem> items = OrgNarratorGuide.getToolingMetadata(
                'WorkflowRule', new List<String>{ '01Q000000000001AAA', 'not an id' }
            );
            Test.stopTest();
            Assert.areEqual(2, items.size());
            Assert.areEqual('Case.Escalation', items[0].fullName);
            Assert.isTrue(items[0].metadata.contains('onCreateOnly'), items[0].metadata);
            Assert.areEqual('Not an id.', items[1].error);
            try {
                OrgNarratorGuide.getToolingMetadata('ApexClass', new List<String>{ '01p000000000001AAA' });
                Assert.fail('Only workflow types');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Not a type'), e.getMessage());
            }
            List<String> tooMany = new List<String>();
            for (Integer i = 0; i <= OrgNarratorGuide.MAX_METADATA; i++) {
                tooMany.add('01Q000000000001AAA');
            }
            try {
                OrgNarratorGuide.getToolingMetadata('WorkflowRule', tooMany);
                Assert.fail('Too many');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('at most'), e.getMessage());
            }
            Assert.isTrue(OrgNarratorGuide.getToolingMetadata('WorkflowTask', null).isEmpty());
        }
    }

    @IsTest
    static void disconnectedMetadataSaysSo() {
        ToolingMock mock = new ToolingMock();
        mock.status = 401;
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(user('with')) {
            Test.startTest();
            try {
                OrgNarratorGuide.getToolingMetadata('WorkflowFieldUpdate', new List<String>{ '04Y000000000001AAA' });
                Assert.fail('Expected a connection error');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Connect'), e.getMessage());
            }
            Test.stopTest();
        }
    }

    @IsTest
    static void customObjectIdsBecomeApiNames() {
        OrgNarratorGuide.Resolver r = new OrgNarratorGuide.Resolver();
        Assert.areEqual('Account', r.apiName('Account'));
        Assert.isNull(r.apiName(null));
        Assert.areEqual('01I000000000000', r.apiName('01I000000000000'), 'Unknown ids come back as they are');
        EntityDefinition scan = [SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = 'Narrator_Scan__c' LIMIT 1];
        Assert.areEqual('Narrator_Scan__c', r.apiName(scan.DurableId));
        Assert.areEqual('Account', r.labels(new Set<String>{ 'account' }).get('account'));
    }

    @IsTest
    static void adminsSaveAndChangeBusinessAreas() {
        System.runAs(user('with')) {
            Assert.isTrue(OrgNarratorGuide.getAreaMap().isEmpty());
            Map<String, String> saved = OrgNarratorGuide.saveAreaMap(new Map<String, String>{
                'Job_Posting__c' => ' Recruiting ', 'Case' => 'Customer care', 'Lead' => ''
            });
            Assert.areEqual(new Map<String, String>{ 'Job_Posting__c' => 'Recruiting', 'Case' => 'Customer care' }, saved);
            saved = OrgNarratorGuide.saveAreaMap(new Map<String, String>{ 'Case' => '', 'Job_Posting__c' => 'Hiring' });
            Assert.areEqual(new Map<String, String>{ 'Job_Posting__c' => 'Hiring' }, saved, 'Blank goes back to automatic');
            Assert.areEqual(1, [SELECT COUNT() FROM Narrator_Area__c]);
            Assert.areEqual(saved, OrgNarratorGuide.saveAreaMap(null));
            Map<String, String> tooMany = new Map<String, String>();
            for (Integer i = 0; i <= 500; i++) {
                tooMany.put('Object' + i + '__c', 'Area');
            }
            try {
                OrgNarratorGuide.saveAreaMap(tooMany);
                Assert.fail('Expected "at most"');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('at most'), e.getMessage());
            }
        }
    }

    @IsTest
    static void usersWithoutOrgNarratorAccessAreRefused() {
        System.runAs(user('without')) {
            Test.startTest();
            try {
                OrgNarratorGuide.getInventory();
                Assert.fail('Expected an access error');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Org Narrator User'), e.getMessage());
            }
            Test.stopTest();
        }
    }
}
