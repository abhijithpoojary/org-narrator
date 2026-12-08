@IsTest
private class OrgNarratorToolingTest {

    // Users are made in @TestSetup: a test can't call out after doing DML in the same transaction.
    @TestSetup
    static void makeAdmin() {
        Profile p = [SELECT Id FROM Profile WHERE Name = 'System Administrator' LIMIT 1];
        String unique = String.valueOf(Crypto.getRandomInteger()).replace('-', '');
        User u = new User(
            ProfileId = p.Id, LastName = 'Narrator Tooling Test', Alias = 'nrtool',
            Email = 'narrator.tooling@example.com', Username = 'narrator.tooling.' + unique + '@example.com',
            EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US', LocaleSidKey = 'en_US',
            TimeZoneSidKey = 'America/Los_Angeles'
        );
        insert u;
        PermissionSet ps = [SELECT Id FROM PermissionSet WHERE Name = 'Org_Narrator_User' LIMIT 1];
        insert new PermissionSetAssignment(AssigneeId = u.Id, PermissionSetId = ps.Id);
    }

    private static User admin() {
        return [SELECT Id FROM User WHERE Email = 'narrator.tooling@example.com' LIMIT 1];
    }

    /** Answers Tooling queries by what the SOQL asks for; records every endpoint it saw. */
    private class ToolingMock implements HttpCalloutMock {
        Integer status = 200;
        String errorBody;
        Boolean neverDone = false;
        Boolean throwCallout = false;
        String calloutMessage;
        String failFlowId;
        List<String> endpoints = new List<String>();

        public HttpResponse respond(HttpRequest req) {
            endpoints.add(req.getEndpoint());
            if (throwCallout) {
                throw new CalloutException(calloutMessage);
            }
            HttpResponse res = new HttpResponse();
            String asked = EncodingUtil.urlDecode(req.getEndpoint(), 'UTF-8');
            if (failFlowId != null && asked.contains(failFlowId)) {
                res.setStatusCode(400);
                res.setBody('[{"errorCode":"INVALID_TYPE","message":"Cannot read this flow"}]');
                return res;
            }
            res.setStatusCode(status);
            if (status != 200) {
                res.setBody(errorBody == null ? '' : errorBody);
                return res;
            }
            String q = EncodingUtil.urlDecode(req.getEndpoint(), 'UTF-8');
            List<Object> records = new List<Object>();
            if (q.contains('FROM CustomField')) {
                records.add(new Map<String, Object>{ 'Id' => '00N000000000001AAA' });
            } else if (q.contains('SELECT Metadata FROM Flow')) {
                records.add(new Map<String, Object>{ 'Metadata' => new Map<String, Object>{
                    'start' => new Map<String, Object>{ 'object' => 'Case', 'triggerType' => 'RecordAfterSave' }
                } });
            } else if (q.contains('SELECT Metadata FROM ValidationRule')) {
                records.add(new Map<String, Object>{ 'Metadata' => new Map<String, Object>{
                    'errorConditionFormula' => 'AND(ISPICKVAL(StageName, \'Closed Won\'), ISBLANK(NextStep))',
                    'errorDisplayField' => 'NextStep'
                } });
            } else if (q.contains('FROM ValidationRule')) {
                records.add(new Map<String, Object>{ 'Id' => '03d000000000001AAA', 'ValidationName' => 'Next_Step_When_Won', 'Active' => true,
                    'ErrorMessage' => 'Add a next step.', 'Description' => null, 'NamespacePrefix' => null });
                records.add(new Map<String, Object>{ 'Id' => '03d000000000002AAA', 'ValidationName' => 'Old_Rule', 'Active' => false,
                    'ErrorMessage' => 'Old.', 'Description' => 'Retired', 'NamespacePrefix' => 'acme' });
            } else if (q.contains('FROM MetadataComponentDependency')) {
                records.add(new Map<String, Object>{ 'MetadataComponentId' => '301000000000001AAA', 'MetadataComponentName' => 'Invoice_Defaults', 'MetadataComponentType' => 'Flow' });
                records.add(new Map<String, Object>{ 'MetadataComponentId' => '03d000000000001AAA', 'MetadataComponentName' => 'Status_Required', 'MetadataComponentType' => 'ValidationRule' });
            } else {
                records.add(new Map<String, Object>{ 'Id' => '01p000000000001AAA' });
            }
            Map<String, Object> body = new Map<String, Object>{ 'records' => records, 'done' => !neverDone };
            if (neverDone) {
                body.put('nextRecordsUrl', '/services/data/v62.0/tooling/query/01g000000000001-2000');
            }
            res.setBody(JSON.serialize(body));
            return res;
        }
    }

    @IsTest
    static void statusIsConnectedWhenTheCallWorks() {
        ToolingMock mock = new ToolingMock();
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(admin()) {
            Test.startTest();
            OrgNarratorTooling.Status s = OrgNarratorTooling.getStatus();
            Test.stopTest();
            Assert.isTrue(s.connected);
            Assert.areEqual('connected', s.state);
            Assert.isTrue(mock.endpoints[0].startsWith('callout:Org_Narrator_Tooling/services/data/v62.0/tooling/query/?q='),
                'Calls go through the per-user Named Credential');
        }
    }

    @IsTest
    static void expiredTokenAsksToConnectAgain() {
        ToolingMock mock = new ToolingMock();
        mock.status = 401;
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(admin()) {
            Test.startTest();
            OrgNarratorTooling.Status s = OrgNarratorTooling.getStatus();
            Assert.isFalse(s.connected);
            Assert.areEqual('not_connected', s.state);
            Assert.isTrue(s.connectUrl.contains('ExternalCredentials'));
        }
    }

    @IsTest
    static void platformErrorsAreReportedWithTheirCode() {
        ToolingMock mock = new ToolingMock();
        mock.status = 400;
        mock.errorBody = '[{"message":"bad query","errorCode":"MALFORMED_QUERY"}]';
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(admin()) {
            Test.startTest();
            OrgNarratorTooling.Status s = OrgNarratorTooling.getStatus();
            Assert.areEqual('error', s.state);
            Assert.isTrue(s.message.contains('MALFORMED_QUERY bad query'), s.message);

            mock.errorBody = 'not json';
            Assert.isTrue(OrgNarratorTooling.getStatus().message.contains('not json'));
        }
    }

    @IsTest
    static void missingSetupOrAuthorizationIsClassified() {
        ToolingMock mock = new ToolingMock();
        mock.throwCallout = true;
        mock.calloutMessage = 'We couldn\'t access the credential(s). You might not have the required permissions.';
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(admin()) {
            Test.startTest();
            Assert.areEqual('not_connected', OrgNarratorTooling.getStatus().state);
            mock.calloutMessage = 'Unable to find the Named Credential Org_Narrator_Tooling.';
            Assert.areEqual('not_set_up', OrgNarratorTooling.getStatus().state);
        }
        Assert.areEqual('not_connected', OrgNarratorTooling.classify('User is not authenticated'));
        Assert.areEqual('not_set_up', OrgNarratorTooling.classify(null));
    }

    @IsTest
    static void pagesAreFollowedAndCapped() {
        ToolingMock mock = new ToolingMock();
        mock.neverDone = true;
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(admin()) {
            Test.startTest();
            List<Map<String, Object>> rows = OrgNarratorTooling.query('SELECT Id FROM ApexClass');
            Assert.areEqual(5, rows.size(), 'Five pages, one row each');
            Assert.isTrue(OrgNarratorTooling.lastQueryTruncated);
            Assert.isTrue(mock.endpoints[1].endsWith('/tooling/query/01g000000000001-2000'), 'Follows nextRecordsUrl');
        }
    }

    @IsTest
    static void customFieldDependenciesComeFromTheToolingApi() {
        ToolingMock mock = new ToolingMock();
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(admin()) {
            Test.startTest();
            OrgNarratorTooling.FieldDependencies result = new OrgNarratorTooling.FieldDependencies();
            result.status = new OrgNarratorTooling.Status();
            OrgNarratorTooling.loadDependencies('01I000000000001', 'Status', 'Status__c', result);
            Assert.isTrue(result.status.connected);
            Assert.areEqual('00N000000000001AAA', result.fieldId);
            Assert.areEqual(2, result.items.size());
            Assert.areEqual('Flow', result.items[0].type);
            Assert.areEqual('Status_Required', result.items[1].name);
            Assert.isFalse(result.truncated);
            String fieldQuery = EncodingUtil.urlDecode(mock.endpoints[0], 'UTF-8');
            Assert.isTrue(fieldQuery.contains('TableEnumOrId = \'01I000000000001\' AND DeveloperName = \'Status\''), fieldQuery);
        }
    }

    @IsTest
    static void validationRulesComeWithTheirFormulas() {
        ToolingMock mock = new ToolingMock();
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(admin()) {
            Test.startTest();
            OrgNarratorTooling.ValidationRules result = OrgNarratorTooling.getValidationRules('Opportunity');
            Test.stopTest();
            Assert.isTrue(result.status.connected);
            Assert.areEqual(2, result.total);
            OrgNarratorTooling.ValidationRuleInfo first = result.rules[0];
            Assert.areEqual('Next_Step_When_Won', first.name);
            Assert.isTrue(first.active);
            Assert.areEqual('Add a next step.', first.errorMessage);
            Assert.isTrue(first.formula.startsWith('AND(ISPICKVAL(StageName'), first.formula);
            Assert.areEqual('NextStep', first.errorDisplayField);
            Assert.areEqual('acme', result.rules[1].namespacePrefix);
            String listQuery = EncodingUtil.urlDecode(mock.endpoints[0], 'UTF-8');
            Assert.isTrue(listQuery.contains('EntityDefinitionId = \'Opportunity\''), listQuery);
            Assert.areEqual(3, mock.endpoints.size(), 'One list query, then one Metadata query per rule');
        }
    }

    @IsTest
    static void validationRulesReportAMissingConnection() {
        ToolingMock mock = new ToolingMock();
        mock.status = 401;
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(admin()) {
            Test.startTest();
            OrgNarratorTooling.ValidationRules result = OrgNarratorTooling.getValidationRules('Opportunity');
            Test.stopTest();
            Assert.areEqual('not_connected', result.status.state);
            Assert.isTrue(result.rules.isEmpty());
            try {
                OrgNarratorTooling.getValidationRules(' ');
                Assert.fail('Expected an error for a blank object');
            } catch (AuraHandledException e) {
                Assert.isTrue(e.getMessage().contains('Choose an object'));
            }
        }
    }

    @IsTest
    static void standardFieldsAndBadInput() {
        System.runAs(admin()) {
            Test.startTest();
            OrgNarratorTooling.FieldDependencies std = OrgNarratorTooling.getFieldDependencies('Account', 'Name');
            Assert.isTrue(std.note.contains('only tracks'), std.note);
            Assert.isTrue(std.items.isEmpty());
            for (List<String> bad : new List<List<String>>{
                new List<String>{ 'Account', 'No_Such_Field__c' },
                new List<String>{ 'No_Such_Object__c', 'Name' },
                new List<String>{ '', 'Name' }
            }) {
                try {
                    OrgNarratorTooling.getFieldDependencies(bad[0], bad[1]);
                    Assert.fail('Expected an error for ' + bad);
                } catch (AuraHandledException e) {
                    Assert.isTrue(e.getMessage().contains('not found') || e.getMessage().contains('Choose'), e.getMessage());
                }
            }
        }
    }

    @IsTest
    static void flowMetadataIsReadPerVersion() {
        ToolingMock mock = new ToolingMock();
        mock.failFlowId = '301000000000002AAA';
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(admin()) {
            Test.startTest();
            OrgNarratorTooling.FlowMetadata result = OrgNarratorTooling.getFlowMetadata(new List<String>{
                '301000000000001AAA', '301000000000001AAA', '301000000000002AAA', 'not-an-id', null, '001000000000001AAA'
            });
            Test.stopTest();
            Assert.isTrue(result.status.connected);
            Assert.areEqual(2, mock.endpoints.size(), 'Duplicates and non-flow ids are never queried');
            Map<String, Object> meta = (Map<String, Object>) JSON.deserializeUntyped(result.metadata.get('301000000000001AAA'));
            Assert.areEqual('Case', ((Map<String, Object>) meta.get('start')).get('object'));
            Assert.isTrue(result.errors.get('301000000000002AAA').contains('Cannot read this flow'), String.valueOf(result.errors));
            Assert.isFalse(result.truncated);
        }
    }

    @IsTest
    static void flowMetadataStopsWhenNotConnectedAndIsCapped() {
        ToolingMock mock = new ToolingMock();
        mock.status = 401;
        Test.setMock(HttpCalloutMock.class, mock);
        System.runAs(admin()) {
            Test.startTest();
            OrgNarratorTooling.FlowMetadata none = OrgNarratorTooling.getFlowMetadata(new List<String>{ '301000000000001AAA', '301000000000003AAA' });
            Assert.areEqual('not_connected', none.status.state);
            Assert.areEqual(1, mock.endpoints.size(), 'Stops after the first 401');
            mock.status = 200;
            List<String> many = new List<String>();
            for (Integer i = 10; i < 45; i++) {
                many.add('3010000000000' + i + 'AAA');
            }
            OrgNarratorTooling.FlowMetadata capped = OrgNarratorTooling.getFlowMetadata(many);
            Test.stopTest();
            Assert.areEqual(30, capped.metadata.size());
            Assert.isTrue(capped.truncated);
            Assert.isTrue(OrgNarratorTooling.getFlowMetadata(null).metadata.isEmpty());
        }
    }
}
