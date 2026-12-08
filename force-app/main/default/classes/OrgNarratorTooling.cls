/**
 * Org Narrator: Tooling API access, as the signed-in user.
 *
 * Calls this org's own Tooling API through the Org_Narrator_Tooling Named Credential, whose
 * External Credential uses a PER-USER principal: every call runs with the user's own token and
 * access, so nobody sees more than Setup already shows them. Setup: docs/setup-tooling-connection.md.
 *
 * Every public method runs OrgNarratorController.checkAccess() first.
 */
public with sharing class OrgNarratorTooling {

    public static final String NAMED_CREDENTIAL = 'Org_Narrator_Tooling';
    // Personal settings page where a user authorizes a per-user External Credential
    public static final String CONNECT_URL = '/lightning/settings/personal/ExternalCredentials/home';
    private static final String QUERY_PATH = '/services/data/v62.0/tooling/query/?q=';
    private static final Integer MAX_PAGES = 5; // 2,000 rows a page

    /** Is the Tooling connection set up and authorized for this user? */
    public class Status {
        @AuraEnabled public Boolean connected = false;
        @AuraEnabled public String state;      // connected | not_connected | not_set_up | error
        @AuraEnabled public String message;
        @AuraEnabled public String connectUrl = CONNECT_URL;
    }

    public class Dependency {
        @AuraEnabled public String id;
        @AuraEnabled public String name;
        @AuraEnabled public String type;       // ApexClass, Flow, ValidationRule, Layout, CustomField, ...
    }

    public class FieldDependencies {
        @AuraEnabled public Status status;
        @AuraEnabled public String fieldId;
        @AuraEnabled public List<Dependency> items = new List<Dependency>();
        @AuraEnabled public Boolean truncated = false;
        @AuraEnabled public String note;
    }

    public class ValidationRuleInfo {
        @AuraEnabled public String id;
        @AuraEnabled public String name;
        @AuraEnabled public Boolean active;
        @AuraEnabled public String errorMessage;
        @AuraEnabled public String errorDisplayField; // API name, or null for "top of page"
        @AuraEnabled public String description;
        @AuraEnabled public String namespacePrefix;
        @AuraEnabled public String formula;           // errorConditionFormula
    }

    public class ValidationRules {
        @AuraEnabled public Status status;
        @AuraEnabled public List<ValidationRuleInfo> rules = new List<ValidationRuleInfo>();
        @AuraEnabled public Integer total = 0;        // rules on the object; formulas are read for the first MAX_FORMULAS
    }

    // Each formula needs its own query (Tooling returns Metadata one record at a time); 100 callouts per transaction
    private static final Integer MAX_FORMULAS = 40;

    public class FlowMetadata {
        @AuraEnabled public Status status;
        @AuraEnabled public Map<String, String> metadata = new Map<String, String>(); // version id -> Flow.Metadata as JSON
        @AuraEnabled public Map<String, String> errors = new Map<String, String>();   // version id -> why it was not read
        @AuraEnabled public Boolean truncated = false;
    }

    // One query per flow version (Metadata comes one record at a time); stay well under 100 callouts
    private static final Integer MAX_FLOWS = 30;
    private static final Pattern FLOW_VERSION_ID = Pattern.compile('^301[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$');

    public class ToolingException extends Exception {
        public String state;
    }

    // ---------- Public API ----------

    @AuraEnabled
    public static Status getStatus() {
        OrgNarratorController.checkAccess();
        Status s = new Status();
        try {
            query('SELECT Id FROM ApexClass LIMIT 1');
            s.connected = true;
            s.state = 'connected';
        } catch (ToolingException e) {
            s.state = e.state;
            s.message = e.getMessage();
        }
        return s;
    }

    /**
     * Salesforce's own "where is this used?" list for a custom field (MetadataComponentDependency):
     * Apex, flows, validation rules, layouts, formulas and more. Standard fields have no
     * CustomField record, so they get a note instead.
     */
    @AuraEnabled
    public static FieldDependencies getFieldDependencies(String objectApiName, String fieldApiName) {
        OrgNarratorController.checkAccess();
        FieldDependencies result = new FieldDependencies();
        result.status = new Status();

        Schema.DescribeFieldResult field = describeField(objectApiName, fieldApiName);
        if (!field.isCustom()) {
            result.status.connected = true;
            result.status.state = 'connected';
            result.note = 'Salesforce only tracks "where is this used?" for custom fields.';
            return result;
        }
        // CustomField.DeveloperName has no namespace and no __c; TableEnumOrId is the API name
        // for standard objects and the 01I... id (EntityDefinition.DurableId) for custom ones.
        String apiName = field.getName();
        String withoutSuffix = apiName.removeEndIgnoreCase('__c');
        String devName = withoutSuffix.contains('__') ? withoutSuffix.substringAfter('__') : withoutSuffix;
        loadDependencies(tableKeyOf(objectApiName), devName, apiName, result);
        return result;
    }

    /**
     * The object's validation rules with their formulas (Tooling ValidationRule), active ones first.
     * The formula comes from the Metadata field, which Tooling only returns one record per query.
     */
    @AuraEnabled
    public static ValidationRules getValidationRules(String objectApiName) {
        OrgNarratorController.checkAccess();
        if (String.isBlank(objectApiName)) {
            throw OrgNarratorController.fail('Choose an object first.');
        }
        ValidationRules result = new ValidationRules();
        result.status = new Status();
        String key = tableKeyOf(objectApiName);
        try {
            List<Map<String, Object>> rows = query(
                'SELECT Id, ValidationName, Active, ErrorMessage, Description, NamespacePrefix '
                + 'FROM ValidationRule WHERE EntityDefinitionId = \'' + String.escapeSingleQuotes(key) + '\' '
                + 'ORDER BY Active DESC, ValidationName'
            );
            result.total = rows.size();
            for (Map<String, Object> r : rows) {
                ValidationRuleInfo v = new ValidationRuleInfo();
                v.id = (String) r.get('Id');
                v.name = (String) r.get('ValidationName');
                v.active = r.get('Active') == true;
                v.errorMessage = (String) r.get('ErrorMessage');
                v.description = (String) r.get('Description');
                v.namespacePrefix = (String) r.get('NamespacePrefix');
                if (result.rules.size() < MAX_FORMULAS) {
                    List<Map<String, Object>> meta = query(
                        'SELECT Metadata FROM ValidationRule WHERE Id = \'' + String.escapeSingleQuotes(v.id) + '\''
                    );
                    if (!meta.isEmpty() && meta[0].get('Metadata') instanceof Map<String, Object>) {
                        Map<String, Object> m = (Map<String, Object>) meta[0].get('Metadata');
                        v.formula = (String) m.get('errorConditionFormula');
                        v.errorDisplayField = (String) m.get('errorDisplayField');
                    }
                }
                result.rules.add(v);
            }
            result.status.connected = true;
            result.status.state = 'connected';
        } catch (ToolingException e) {
            result.status.state = e.state;
            result.status.message = e.getMessage();
        }
        return result;
    }

    /**
     * The definitions of flow versions (Tooling Flow.Metadata, the flow's XML as JSON), so the browser
     * can explain each flow's steps. Ids must be flow version ids (301...); at most MAX_FLOWS are read.
     */
    @AuraEnabled
    public static FlowMetadata getFlowMetadata(List<String> versionIds) {
        OrgNarratorController.checkAccess();
        FlowMetadata result = new FlowMetadata();
        result.status = new Status();
        List<String> ids = new List<String>();
        for (String id : versionIds == null ? new List<String>() : versionIds) {
            if (id != null && FLOW_VERSION_ID.matcher(id).matches() && !ids.contains(id)) {
                ids.add(id);
            }
        }
        try {
            for (String id : ids) {
                if (result.metadata.size() + result.errors.size() >= MAX_FLOWS) {
                    result.truncated = true;
                    break;
                }
                try {
                    List<Map<String, Object>> rows = query('SELECT Metadata FROM Flow WHERE Id = \'' + id + '\'');
                    if (rows.isEmpty() || rows[0].get('Metadata') == null) {
                        result.errors.put(id, 'This flow version could not be read.');
                    } else {
                        result.metadata.put(id, JSON.serialize(rows[0].get('Metadata')));
                    }
                } catch (ToolingException e) {
                    if (e.state != 'error') {
                        throw e; // not connected or not set up: no point trying the others
                    }
                    result.errors.put(id, e.getMessage());
                }
            }
            result.status.connected = true;
            result.status.state = 'connected';
        } catch (ToolingException e) {
            result.status.state = e.state;
            result.status.message = e.getMessage();
        }
        return result;
    }

    /**
     * For the unused-field scan (batch, as the user who started it): Salesforce's "Where is this used?"
     * rows for many custom fields at once. Takes 15-character CustomField ids (FieldDefinition.DurableId
     * after the dot) and returns 15-character id -> dependencies. Throws ToolingException when the
     * connection isn't there. Callers check access first; this isn't @AuraEnabled.
     */
    public static Map<String, List<Dependency>> dependenciesByField(List<String> fieldIds) {
        Map<String, List<Dependency>> result = new Map<String, List<Dependency>>();
        List<String> quoted = new List<String>();
        for (String id : fieldIds == null ? new List<String>() : fieldIds) {
            if (id != null && Pattern.matches('[a-zA-Z0-9]{15}', id) && !result.containsKey(id)) {
                result.put(id, new List<Dependency>());
                quoted.add('\'' + id + '\'');
            }
        }
        // ~200 ids keep the GET URL well under its length limit
        for (Integer i = 0; i < quoted.size(); i += 200) {
            List<String> chunk = new List<String>();
            for (Integer j = i; j < Math.min(i + 200, quoted.size()); j++) {
                chunk.add(quoted[j]);
            }
            for (Map<String, Object> r : query(
                'SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType, RefMetadataComponentId '
                + 'FROM MetadataComponentDependency WHERE RefMetadataComponentId IN (' + String.join(chunk, ',') + ')'
            )) {
                String ref = String.valueOf(r.get('RefMetadataComponentId')).left(15);
                if (!result.containsKey(ref)) {
                    continue;
                }
                Dependency d = new Dependency();
                d.id = (String) r.get('MetadataComponentId');
                d.name = (String) r.get('MetadataComponentName');
                d.type = (String) r.get('MetadataComponentType');
                result.get(ref).add(d);
            }
        }
        return result;
    }

    /** CustomField id, then its MetadataComponentDependency rows, into `result`. */
    @TestVisible
    private static void loadDependencies(String tableKey, String devName, String apiName, FieldDependencies result) {
        try {
            List<Map<String, Object>> fields = query(
                'SELECT Id FROM CustomField WHERE TableEnumOrId = \'' + String.escapeSingleQuotes(tableKey)
                + '\' AND DeveloperName = \'' + String.escapeSingleQuotes(devName) + '\''
            );
            result.status.connected = true;
            result.status.state = 'connected';
            if (fields.isEmpty()) {
                result.note = 'Salesforce has no CustomField record for ' + apiName + '.';
                return;
            }
            result.fieldId = (String) fields[0].get('Id');
            List<Map<String, Object>> rows = query(
                'SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType '
                + 'FROM MetadataComponentDependency WHERE RefMetadataComponentId = \''
                + String.escapeSingleQuotes(result.fieldId) + '\''
            );
            for (Map<String, Object> r : rows) {
                Dependency d = new Dependency();
                d.id = (String) r.get('MetadataComponentId');
                d.name = (String) r.get('MetadataComponentName');
                d.type = (String) r.get('MetadataComponentType');
                result.items.add(d);
            }
            result.truncated = lastQueryTruncated;
        } catch (ToolingException e) {
            result.status.connected = false;
            result.status.state = e.state;
            result.status.message = e.getMessage();
        }
    }

    /** A Tooling SOQL query for other Org Narrator classes (they check access first). Throws ToolingException. */
    public static List<Map<String, Object>> queryRows(String soql) {
        return query(soql);
    }

    // ---------- Tooling query ----------

    @TestVisible
    private static Boolean lastQueryTruncated = false;

    /** Runs a Tooling SOQL query and follows nextRecordsUrl for up to MAX_PAGES pages. */
    @TestVisible
    private static List<Map<String, Object>> query(String soql) {
        List<Map<String, Object>> rows = new List<Map<String, Object>>();
        String path = QUERY_PATH + EncodingUtil.urlEncode(soql, 'UTF-8');
        lastQueryTruncated = false;
        for (Integer page = 0; path != null; page++) {
            if (page == MAX_PAGES) {
                lastQueryTruncated = true;
                break;
            }
            Map<String, Object> body = get(path);
            for (Object r : (List<Object>) body.get('records')) {
                rows.add((Map<String, Object>) r);
            }
            path = body.get('done') == true ? null : (String) body.get('nextRecordsUrl');
        }
        return rows;
    }

    private static Map<String, Object> get(String path) {
        HttpRequest req = new HttpRequest();
        req.setEndpoint('callout:' + NAMED_CREDENTIAL + path);
        req.setMethod('GET');
        req.setHeader('Accept', 'application/json');
        req.setTimeout(60000);
        HttpResponse res;
        try {
            res = new Http().send(req);
        } catch (CalloutException e) {
            throw failure(classify(e.getMessage()), e.getMessage());
        }
        Integer code = res.getStatusCode();
        if (code == 401) {
            throw failure('not_connected', 'Your Tooling API connection has expired or was revoked. Connect again.');
        }
        if (code != 200) {
            throw failure('error', 'Tooling API error ' + code + ': ' + errorText(res.getBody()));
        }
        return (Map<String, Object>) JSON.deserializeUntyped(res.getBody());
    }

    /** Missing setup vs. a user who hasn't authorized yet, from the platform's callout error. */
    @TestVisible
    private static String classify(String message) {
        String m = message == null ? '' : message.toLowerCase();
        if (m.contains('authenticat') || m.contains('authoriz') || m.contains('principal') || m.contains('access the credential')) {
            return 'not_connected';
        }
        return 'not_set_up';
    }

    private static String errorText(String body) {
        try {
            List<Object> errors = (List<Object>) JSON.deserializeUntyped(body);
            Map<String, Object> first = (Map<String, Object>) errors[0];
            return first.get('errorCode') + ' ' + first.get('message');
        } catch (Exception e) {
            return body == null ? '' : body.left(300);
        }
    }

    private static ToolingException failure(String state, String message) {
        ToolingException e = new ToolingException(message);
        e.state = state;
        return e;
    }

    // ---------- Helpers ----------

    private static Schema.DescribeFieldResult describeField(String objectApiName, String fieldApiName) {
        if (String.isBlank(objectApiName) || String.isBlank(fieldApiName)) {
            throw OrgNarratorController.fail('Choose an object and a field first.');
        }
        Schema.SObjectType t = Schema.getGlobalDescribe().get(objectApiName.toLowerCase());
        if (t == null) {
            throw OrgNarratorController.fail('Object not found: ' + objectApiName);
        }
        Schema.SObjectField f = t.getDescribe().fields.getMap().get(fieldApiName.toLowerCase());
        if (f == null) {
            throw OrgNarratorController.fail('Field not found: ' + fieldApiName);
        }
        return f.getDescribe();
    }

    private static String tableKeyOf(String objectApiName) {
        List<EntityDefinition> e = [
            SELECT DurableId, QualifiedApiName
            FROM EntityDefinition
            WHERE QualifiedApiName = :objectApiName
            WITH USER_MODE
            LIMIT 1
        ];
        if (e.isEmpty()) {
            throw OrgNarratorController.fail('Object not found: ' + objectApiName);
        }
        // Custom objects: the 01I id; standard objects: the API name
        return e[0].DurableId.startsWith('01I') ? e[0].DurableId : e[0].QualifiedApiName;
    }
}
