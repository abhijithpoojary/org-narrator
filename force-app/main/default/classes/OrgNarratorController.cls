/**
 * Org Narrator: server side for the orgNarrator LWC.
 * Reads automation metadata for one object (triggers, record-triggered flows) and Apex class bodies.
 * The plain-English explanation happens in the browser (ApexNarrator static resource), so this class
 * only fetches metadata and never sends code anywhere.
 *
 * Access rule (checked on every call):
 *   1. the Org_Narrator_Access custom permission (granted by the Org Narrator User permission set), and
 *   2. View Setup and Configuration from the user's own profile or permission sets.
 * So users only see code and setup they could already see in Setup.
 */
public with sharing class OrgNarratorController {

    private static final Integer MAX_CLASSES_PER_CALL = 50;
    private static final Integer MAX_SETTINGS_TYPES = 10;
    private static final Integer MAX_SETTINGS_RECORDS = 200;
    // Bookkeeping fields of custom metadata that say nothing about the rule itself
    private static final Set<String> SKIPPED_SETTINGS_FIELDS = new Set<String>{
        'id', 'language', 'namespaceprefix', 'label', 'qualifiedapiname', 'systemmodstamp',
        'createddate', 'createdbyid', 'lastmodifieddate', 'lastmodifiedbyid', 'isdeleted'
    };
    private static final Set<String> RECORD_TRIGGER_TYPES = new Set<String>{
        'RecordBeforeSave', 'RecordAfterSave', 'RecordBeforeDelete'
    };

    // ---------- DTOs returned to the LWC ----------

    public class Option {
        @AuraEnabled public String label;
        @AuraEnabled public String value;
        public Option(String label, String value) {
            this.label = label;
            this.value = value;
        }
    }

    public class TriggerInfo {
        @AuraEnabled public String id;
        @AuraEnabled public String name;
        @AuraEnabled public String status;
        @AuraEnabled public String body;
        @AuraEnabled public Boolean hidden;
        @AuraEnabled public Boolean runsBefore;
        @AuraEnabled public Boolean runsAfter;
        @AuraEnabled public List<String> events;
    }

    public class FlowInfo {
        @AuraEnabled public String apiName;
        @AuraEnabled public String label;
        @AuraEnabled public String triggerType;
        @AuraEnabled public String recordTriggerType;
        @AuraEnabled public Integer triggerOrder;
        @AuraEnabled public Boolean isActive;
        @AuraEnabled public String description;
        @AuraEnabled public String namespacePrefix;
        @AuraEnabled public String activeVersionId;
        @AuraEnabled public String latestVersionId;
    }

    /** Records of one custom metadata type that automation follows (e.g. apex-rollup's Rollup__mdt). */
    public class SettingsType {
        @AuraEnabled public String typeName;
        @AuraEnabled public String typeLabel;
        @AuraEnabled public Map<String, String> fieldLabels = new Map<String, String>();
        @AuraEnabled public List<Map<String, Object>> records = new List<Map<String, Object>>();
        @AuraEnabled public Boolean truncated = false;
        @AuraEnabled public String error;
    }

    public class SettingsResult {
        /** Ways the object can be named in a settings record: API name and EntityDefinition.DurableId. */
        @AuraEnabled public List<String> objectKeys = new List<String>();
        @AuraEnabled public List<SettingsType> types = new List<SettingsType>();
    }

    public class ObjectAutomation {
        @AuraEnabled public String objectApiName;
        @AuraEnabled public String objectLabel;
        @AuraEnabled public List<TriggerInfo> triggers = new List<TriggerInfo>();
        @AuraEnabled public List<FlowInfo> flows = new List<FlowInfo>();
    }

    // ---------- Public API ----------

    /** Objects that can have triggers or record-triggered flows, for the picker. */
    @AuraEnabled(cacheable=true)
    public static List<Option> getObjectOptions() {
        checkAccess();
        List<Option> options = new List<Option>();
        // Read into a list first: EntityDefinition does not support queryMore(),
        // which a SOQL for-loop uses to fetch rows in chunks of 200.
        List<EntityDefinition> entities = [
            SELECT QualifiedApiName, Label
            FROM EntityDefinition
            WHERE IsApexTriggerable = true AND IsCustomizable = true
            WITH USER_MODE
            ORDER BY Label
            LIMIT 2000
        ];
        for (EntityDefinition e : entities) {
            options.add(new Option(e.Label + ' (' + e.QualifiedApiName + ')', e.QualifiedApiName));
        }
        return options;
    }

    /** Triggers and record-triggered flows on one object. */
    @AuraEnabled
    public static ObjectAutomation getObjectAutomation(String objectApiName) {
        checkAccess();
        EntityDefinition entity = findEntity(objectApiName);

        ObjectAutomation result = new ObjectAutomation();
        result.objectApiName = entity.QualifiedApiName;
        result.objectLabel = entity.Label;

        // Standard objects store the API name in TableEnumOrId; custom objects store an ID.
        // EntityDefinition.DurableId matches both cases.
        Set<String> keys = new Set<String>{ entity.DurableId, entity.QualifiedApiName };

        for (ApexTrigger t : [
            SELECT Id, Name, Status, Body, NamespacePrefix, TableEnumOrId,
                   UsageBeforeInsert, UsageAfterInsert, UsageBeforeUpdate, UsageAfterUpdate,
                   UsageBeforeDelete, UsageAfterDelete, UsageAfterUndelete
            FROM ApexTrigger
            WHERE TableEnumOrId IN :keys
            WITH USER_MODE
            ORDER BY Name
        ]) {
            result.triggers.add(toTriggerInfo(t));
        }

        // Match flows in Apex rather than in the WHERE clause, so both ID and label forms work.
        // Read into a list first (setup views may not support queryMore()).
        List<FlowDefinitionView> flows = [
            SELECT ApiName, Label, TriggerType, RecordTriggerType, TriggerOrder, IsActive,
                   Description, NamespacePrefix, TriggerObjectOrEventId, TriggerObjectOrEventLabel,
                   ActiveVersionId, LatestVersionId
            FROM FlowDefinitionView
            WHERE TriggerType IN :RECORD_TRIGGER_TYPES
            WITH USER_MODE
            ORDER BY Label
            LIMIT 2000
        ];
        for (FlowDefinitionView f : flows) {
            if (flowMatchesEntity(f, keys, entity.Label)) {
                result.flows.add(toFlowInfo(f));
            }
        }
        return result;
    }

    @TestVisible
    private static Boolean flowMatchesEntity(FlowDefinitionView f, Set<String> keys, String entityLabel) {
        return keys.contains(f.TriggerObjectOrEventId)
            || (f.TriggerObjectOrEventId == null && f.TriggerObjectOrEventLabel == entityLabel);
    }

    /** Bodies of Apex classes by name (used to follow calls from triggers into handler classes). */
    @AuraEnabled
    public static Map<String, String> getClassBodies(List<String> classNames) {
        checkAccess();
        Map<String, String> bodies = new Map<String, String>();
        if (classNames == null || classNames.isEmpty()) {
            return bodies;
        }
        if (classNames.size() > MAX_CLASSES_PER_CALL) {
            throw fail('Too many classes requested at once (max ' + MAX_CLASSES_PER_CALL + ').');
        }
        for (ApexClass c : [
            SELECT Name, Body, NamespacePrefix
            FROM ApexClass
            WHERE Name IN :classNames
            WITH USER_MODE
        ]) {
            bodies.put(c.Name, c.Body);
        }
        return bodies;
    }

    /**
     * Records of the custom metadata types that the object's automation reads, so the browser can say
     * which rules admins have set up (e.g. "adds up Amount on Opportunity into Account.AnnualRevenue").
     * Runs WITH USER_MODE: a user who can't read a type in Setup doesn't get its records here either.
     * Type names are checked against the schema (must exist and end in __mdt); field names come from
     * describe, so nothing typed by the caller is put into the query text.
     */
    @AuraEnabled
    public static SettingsResult getSettingsRecords(List<String> typeNames, String objectApiName) {
        checkAccess();
        SettingsResult result = new SettingsResult();
        EntityDefinition entity = findEntity(objectApiName);
        result.objectKeys.add(entity.QualifiedApiName);
        result.objectKeys.add(entity.DurableId);
        if (typeNames == null || typeNames.isEmpty()) {
            return result;
        }
        if (typeNames.size() > MAX_SETTINGS_TYPES) {
            throw fail('Too many settings types requested at once (max ' + MAX_SETTINGS_TYPES + ').');
        }
        Map<String, Schema.SObjectType> schemaMap = Schema.getGlobalDescribe();
        for (String name : typeNames) {
            if (String.isBlank(name) || !name.toLowerCase().endsWith('__mdt')) {
                continue;
            }
            Schema.SObjectType t = schemaMap.get(name.toLowerCase());
            if (t != null) {
                result.types.add(readRecords(t, MAX_SETTINGS_RECORDS));
            }
        }
        return result;
    }

    /** All readable fields of up to `maxRows` records of one type, in user mode. */
    @TestVisible
    private static SettingsType readRecords(Schema.SObjectType t, Integer maxRows) {
        Schema.DescribeSObjectResult d = t.getDescribe();
        SettingsType info = new SettingsType();
        info.typeName = d.getName();
        info.typeLabel = d.getLabel();
        List<String> fields = new List<String>();
        for (Schema.SObjectField f : d.fields.getMap().values()) {
            Schema.DescribeFieldResult fd = f.getDescribe();
            Boolean compound = fd.getType() == Schema.DisplayType.ADDRESS || fd.getType() == Schema.DisplayType.LOCATION;
            if (SKIPPED_SETTINGS_FIELDS.contains(fd.getName().toLowerCase()) || !fd.isAccessible() || compound) {
                continue;
            }
            fields.add(fd.getName());
            info.fieldLabels.put(fd.getName(), fd.getLabel());
        }
        try {
            List<SObject> rows = Database.query(
                'SELECT ' + String.join(fields, ', ') + ' FROM ' + d.getName()
                + ' WITH USER_MODE LIMIT ' + (maxRows + 1)
            );
            for (SObject row : rows) {
                if (info.records.size() == maxRows) {
                    info.truncated = true;
                    break;
                }
                info.records.add(row.getPopulatedFieldsAsMap());
            }
        } catch (Exception e) {
            // e.g. the user's profile can't read this type: say so instead of failing the whole page
            info.error = e.getMessage();
        }
        return info;
    }

    // ---------- Helpers ----------

    private static EntityDefinition findEntity(String objectApiName) {
        if (String.isBlank(objectApiName)) {
            throw fail('Choose an object first.');
        }
        List<EntityDefinition> found = [
            SELECT DurableId, QualifiedApiName, Label
            FROM EntityDefinition
            WHERE QualifiedApiName = :objectApiName
            WITH USER_MODE
            LIMIT 1
        ];
        if (found.isEmpty()) {
            throw fail('Object not found: ' + objectApiName);
        }
        return found[0];
    }

    @TestVisible
    private static TriggerInfo toTriggerInfo(ApexTrigger t) {
        TriggerInfo info = new TriggerInfo();
        info.id = t.Id;
        info.name = (String.isBlank(t.NamespacePrefix) ? '' : t.NamespacePrefix + '__') + t.Name;
        info.status = t.Status;
        info.body = t.Body;
        info.hidden = t.Body == null || t.Body == '(hidden)';
        info.events = new List<String>();
        if (t.UsageBeforeInsert) { info.events.add('before insert'); }
        if (t.UsageBeforeUpdate) { info.events.add('before update'); }
        if (t.UsageBeforeDelete) { info.events.add('before delete'); }
        if (t.UsageAfterInsert) { info.events.add('after insert'); }
        if (t.UsageAfterUpdate) { info.events.add('after update'); }
        if (t.UsageAfterDelete) { info.events.add('after delete'); }
        if (t.UsageAfterUndelete) { info.events.add('after undelete'); }
        info.runsBefore = t.UsageBeforeInsert || t.UsageBeforeUpdate || t.UsageBeforeDelete;
        info.runsAfter = t.UsageAfterInsert || t.UsageAfterUpdate || t.UsageAfterDelete || t.UsageAfterUndelete;
        return info;
    }

    @TestVisible
    private static FlowInfo toFlowInfo(FlowDefinitionView f) {
        FlowInfo info = new FlowInfo();
        info.apiName = f.ApiName;
        info.label = f.Label;
        info.triggerType = f.TriggerType;
        info.recordTriggerType = f.RecordTriggerType;
        info.triggerOrder = f.TriggerOrder;
        info.isActive = f.IsActive;
        info.description = f.Description;
        info.namespacePrefix = f.NamespacePrefix;
        info.activeVersionId = f.ActiveVersionId;
        info.latestVersionId = f.LatestVersionId;
        return info;
    }

    /** Shared with OrgNarratorFieldController: every server call starts here. */
    public static void checkAccess() {
        if (!FeatureManagement.checkPermission('Org_Narrator_Access')) {
            throw fail('You need the Org Narrator User permission set to use Org Narrator.');
        }
        // System mode on purpose: this reads only the running user's own assignments, to decide whether they
        // have View Setup. A user without View Setup can't query PermissionSetAssignment in user mode at all
        // (verified 2026-12-08: "sObject type 'PermissionSetAssignment' is not supported"), so user mode would
        // turn the "you need View Setup" message into a crash.
        List<PermissionSetAssignment> viewSetup = [
            SELECT Id
            FROM PermissionSetAssignment
            WHERE AssigneeId = :UserInfo.getUserId()
              AND PermissionSet.PermissionsViewSetup = true
            WITH SYSTEM_MODE
            LIMIT 1
        ];
        if (viewSetup.isEmpty()) {
            throw fail('You need the View Setup and Configuration permission to read org automation.');
        }
    }

    public static AuraHandledException fail(String message) {
        AuraHandledException e = new AuraHandledException(message);
        e.setMessage(message);
        return e;
    }
}
