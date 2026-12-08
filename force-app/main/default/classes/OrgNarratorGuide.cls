/**
 * The org guide: an inventory of every automation in the org, so the browser can explain each one
 * and connect them into business processes (engine/orgGuide.mjs).
 *
 * getInventory() lists, as the running user:
 *   - objects whose saves run automation (triggers, record-triggered flows, validation rules,
 *     workflow rules, approval processes)
 *   - flows that don't run on a record save (scheduled, platform event, screen, autolaunched,
 *     Process Builder), unmanaged only; flows and triggers from packages are counted
 *   - approval processes (ProcessDefinition: name, object, description; their steps aren't readable)
 *   - scheduled Apex (class names from AsyncApexJob)
 *   - workflow rules and their actions (Tooling API, per-user Named Credential)
 * getToolingMetadata(type, ids) reads FullName + Metadata of workflow items one record at a time
 * (Tooling only returns Metadata for single-record queries; FullName can't be filtered).
 *
 * Every public method runs OrgNarratorController.checkAccess() first.
 */
public with sharing class OrgNarratorGuide {

    @TestVisible private static final Integer MAX_METADATA = 40;
    private static final Set<String> RECORD_TRIGGER_TYPES = new Set<String>{ 'RecordBeforeSave', 'RecordAfterSave', 'RecordBeforeDelete' };
    private static final Set<String> METADATA_TYPES = new Set<String>{ 'WorkflowRule', 'WorkflowFieldUpdate', 'WorkflowTask', 'WorkflowOutboundMessage' };
    private static final Pattern TOOLING_ID = Pattern.compile('[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?');

    public class ObjectRef {
        @AuraEnabled public String apiName;
        @AuraEnabled public String label;
        @AuraEnabled public String pluralLabel;
        @AuraEnabled public List<String> sources = new List<String>(); // trigger, flow, validation, workflow, approval
    }

    public class FlowRef {
        @AuraEnabled public String apiName;
        @AuraEnabled public String label;
        @AuraEnabled public String description;
        @AuraEnabled public String processType;
        @AuraEnabled public String triggerType;
        @AuraEnabled public String objectApiName; // scheduled flows on an object, event flows' event
        @AuraEnabled public String versionId;      // active version (301...)
    }

    public class ApprovalRef {
        @AuraEnabled public String name;
        @AuraEnabled public String developerName;
        @AuraEnabled public String objectApiName;
        @AuraEnabled public String description;
        @AuraEnabled public Boolean active;
    }

    public class ToolingItem {
        @AuraEnabled public String id;
        @AuraEnabled public String name;          // rule name, field update label, task subject, alert developer name
        @AuraEnabled public String objectApiName;
        @AuraEnabled public String description;
    }

    public class Inventory {
        @AuraEnabled public List<ObjectRef> objects = new List<ObjectRef>();
        @AuraEnabled public List<FlowRef> flows = new List<FlowRef>();
        @AuraEnabled public List<ApprovalRef> approvals = new List<ApprovalRef>();
        @AuraEnabled public List<String> scheduledClasses = new List<String>();
        @AuraEnabled public List<ToolingItem> workflowRules = new List<ToolingItem>();
        @AuraEnabled public List<ToolingItem> fieldUpdates = new List<ToolingItem>();
        @AuraEnabled public List<ToolingItem> tasks = new List<ToolingItem>();
        @AuraEnabled public List<ToolingItem> alerts = new List<ToolingItem>();
        @AuraEnabled public List<ToolingItem> outboundMessages = new List<ToolingItem>();
        @AuraEnabled public Integer packagedFlows = 0;
        @AuraEnabled public Integer packagedTriggers = 0;
        @AuraEnabled public String toolingState;   // connected | not_connected | not_set_up | error
        @AuraEnabled public String toolingMessage;
    }

    public class MetadataItem {
        @AuraEnabled public String id;
        @AuraEnabled public String fullName;
        @AuraEnabled public String metadata; // JSON
        @AuraEnabled public String error;
    }

    @AuraEnabled
    public static Inventory getInventory() {
        OrgNarratorController.checkAccess();
        Inventory inv = new Inventory();
        Map<String, ObjectRef> objects = new Map<String, ObjectRef>();
        Resolver names = new Resolver();

        // Apex triggers (unmanaged; packaged ones are counted)
        for (ApexTrigger t : [SELECT Name, TableEnumOrId, NamespacePrefix, Status FROM ApexTrigger WITH USER_MODE]) {
            if (t.NamespacePrefix != null) {
                inv.packagedTriggers++;
            } else {
                addObject(objects, names.apiName(t.TableEnumOrId), 'trigger');
            }
        }

        // Flows: record-triggered ones belong to an object; the rest are listed
        for (FlowDefinitionView f : [
            SELECT ApiName, Label, Description, ProcessType, TriggerType, TriggerObjectOrEventId, NamespacePrefix, ActiveVersionId
            FROM FlowDefinitionView
            WHERE IsActive = true
            WITH USER_MODE
            ORDER BY Label
            LIMIT 2000
        ]) {
            if (f.NamespacePrefix != null) {
                inv.packagedFlows++;
                continue;
            }
            if (RECORD_TRIGGER_TYPES.contains(f.TriggerType)) {
                addObject(objects, names.apiName(f.TriggerObjectOrEventId), 'flow');
                continue;
            }
            FlowRef r = new FlowRef();
            r.apiName = f.ApiName;
            r.label = f.Label;
            r.description = f.Description;
            r.processType = f.ProcessType;
            r.triggerType = f.TriggerType;
            r.objectApiName = names.apiName(f.TriggerObjectOrEventId);
            r.versionId = f.ActiveVersionId;
            inv.flows.add(r);
        }

        // Approval processes
        for (ProcessDefinition p : [
            SELECT Name, DeveloperName, TableEnumOrId, Description, State
            FROM ProcessDefinition WHERE Type = 'Approval' WITH USER_MODE ORDER BY Name LIMIT 500
        ]) {
            ApprovalRef a = new ApprovalRef();
            a.name = p.Name;
            a.developerName = p.DeveloperName;
            a.objectApiName = names.apiName(p.TableEnumOrId);
            a.description = p.Description;
            a.active = p.State == 'Active';
            inv.approvals.add(a);
            addObject(objects, a.objectApiName, 'approval');
        }

        // Scheduled Apex: the classes behind scheduled jobs
        Set<String> scheduled = new Set<String>();
        for (AsyncApexJob j : [
            SELECT ApexClass.Name, ApexClass.NamespacePrefix FROM AsyncApexJob
            WHERE JobType = 'ScheduledApex' AND Status IN ('Queued', 'Holding', 'Preparing', 'Processing')
            WITH USER_MODE
            LIMIT 500
        ]) {
            if (j.ApexClass != null && j.ApexClass.NamespacePrefix == null) {
                scheduled.add(j.ApexClass.Name);
            }
        }
        inv.scheduledClasses.addAll(scheduled);
        inv.scheduledClasses.sort();

        // Tooling: validation rules (to find their objects) and workflow
        try {
            for (Map<String, Object> r : OrgNarratorTooling.queryRows('SELECT EntityDefinitionId FROM ValidationRule WHERE Active = true AND NamespacePrefix = null')) {
                addObject(objects, names.apiName((String) r.get('EntityDefinitionId')), 'validation');
            }
            for (Map<String, Object> r : OrgNarratorTooling.queryRows('SELECT Id, Name, TableEnumOrId FROM WorkflowRule WHERE NamespacePrefix = null')) {
                ToolingItem i = item(r, 'Name', names.apiName((String) r.get('TableEnumOrId')), null);
                inv.workflowRules.add(i);
                addObject(objects, i.objectApiName, 'workflow');
            }
            if (!inv.workflowRules.isEmpty()) {
                for (Map<String, Object> r : OrgNarratorTooling.queryRows('SELECT Id, Name, SourceTableEnumOrId FROM WorkflowFieldUpdate WHERE NamespacePrefix = null')) {
                    inv.fieldUpdates.add(item(r, 'Name', names.apiName((String) r.get('SourceTableEnumOrId')), null));
                }
                for (Map<String, Object> r : OrgNarratorTooling.queryRows('SELECT Id, Subject, EntityDefinitionId FROM WorkflowTask WHERE NamespacePrefix = null')) {
                    inv.tasks.add(item(r, 'Subject', names.apiName((String) r.get('EntityDefinitionId')), null));
                }
                for (Map<String, Object> r : OrgNarratorTooling.queryRows('SELECT Id, DeveloperName, Description, EntityDefinitionId FROM WorkflowAlert WHERE NamespacePrefix = null')) {
                    inv.alerts.add(item(r, 'DeveloperName', names.apiName((String) r.get('EntityDefinitionId')), (String) r.get('Description')));
                }
                for (Map<String, Object> r : OrgNarratorTooling.queryRows('SELECT Id, Name, EntityDefinitionId FROM WorkflowOutboundMessage WHERE NamespacePrefix = null')) {
                    inv.outboundMessages.add(item(r, 'Name', names.apiName((String) r.get('EntityDefinitionId')), null));
                }
            }
            inv.toolingState = 'connected';
        } catch (OrgNarratorTooling.ToolingException e) {
            inv.toolingState = e.state;
            inv.toolingMessage = e.getMessage();
        }

        // Labels, sorted by label
        Map<String, String> labels = names.labels(objects.keySet());
        List<String> keys = new List<String>(objects.keySet());
        for (String k : keys) {
            objects.get(k).label = labels.containsKey(k) ? labels.get(k) : objects.get(k).apiName;
            objects.get(k).pluralLabel = labels.containsKey(k + '|plural') ? labels.get(k + '|plural') : objects.get(k).label;
        }
        List<ObjectRef> sorted = objects.values();
        List<String> order = new List<String>();
        Map<String, ObjectRef> byOrder = new Map<String, ObjectRef>();
        for (ObjectRef o : sorted) {
            String k = o.label.toLowerCase() + '\t' + o.apiName.toLowerCase(); // a tab sorts before any letter or space
            order.add(k);
            byOrder.put(k, o);
        }
        order.sort();
        for (String k : order) {
            inv.objects.add(byOrder.get(k));
        }
        return inv;
    }

    /** FullName and Metadata (JSON) of up to MAX_METADATA workflow items of one type, one query each. */
    @AuraEnabled
    public static List<MetadataItem> getToolingMetadata(String toolingType, List<String> ids) {
        OrgNarratorController.checkAccess();
        if (!METADATA_TYPES.contains(toolingType)) {
            throw OrgNarratorController.fail('Not a type the guide reads: ' + toolingType);
        }
        List<MetadataItem> out = new List<MetadataItem>();
        if (ids == null) {
            return out;
        }
        if (ids.size() > MAX_METADATA) {
            throw OrgNarratorController.fail('Ask for at most ' + MAX_METADATA + ' items at a time.');
        }
        for (String id : ids) {
            MetadataItem m = new MetadataItem();
            m.id = id;
            if (id == null || !TOOLING_ID.matcher(id).matches()) {
                m.error = 'Not an id.';
                out.add(m);
                continue;
            }
            try {
                List<Map<String, Object>> rows = OrgNarratorTooling.queryRows(
                    'SELECT FullName, Metadata FROM ' + toolingType + ' WHERE Id = \'' + id + '\''
                );
                if (rows.isEmpty()) {
                    m.error = 'Not found.';
                } else {
                    m.fullName = (String) rows[0].get('FullName');
                    m.metadata = JSON.serialize(rows[0].get('Metadata'));
                }
            } catch (OrgNarratorTooling.ToolingException e) {
                if (e.state != 'error') {
                    throw OrgNarratorController.fail(e.getMessage()); // not connected: the rest would fail too
                }
                m.error = e.getMessage();
            }
            out.add(m);
        }
        return out;
    }

    // ---------- business areas (admin choices, shared by every admin) ----------

    /** Object API name -> business area name, as admins set them for the business guide. */
    @AuraEnabled
    public static Map<String, String> getAreaMap() {
        OrgNarratorController.checkAccess();
        Map<String, String> out = new Map<String, String>();
        for (Narrator_Area__c a : [SELECT Name, Area__c FROM Narrator_Area__c WITH USER_MODE ORDER BY Name LIMIT 2000]) {
            if (String.isNotBlank(a.Area__c)) {
                out.put(a.Name, a.Area__c);
            }
        }
        return out;
    }

    /**
     * Saves area choices: object API name -> area name. A blank area removes the choice, so the
     * object goes back to its automatic area. Runs as the user (they need the permission set).
     */
    @AuraEnabled
    public static Map<String, String> saveAreaMap(Map<String, String> areas) {
        OrgNarratorController.checkAccess();
        if (areas == null || areas.isEmpty()) {
            return getAreaMap();
        }
        if (areas.size() > 500) {
            throw OrgNarratorController.fail('Save at most 500 objects at a time.');
        }
        Map<String, Narrator_Area__c> existing = new Map<String, Narrator_Area__c>();
        for (Narrator_Area__c a : [SELECT Id, Name, Area__c FROM Narrator_Area__c WHERE Name IN :areas.keySet() WITH USER_MODE]) {
            existing.put(a.Name.toLowerCase(), a);
        }
        List<Narrator_Area__c> upserts = new List<Narrator_Area__c>();
        List<Narrator_Area__c> deletes = new List<Narrator_Area__c>();
        for (String objectName : areas.keySet()) {
            if (String.isBlank(objectName) || objectName.length() > 80) {
                continue;
            }
            String area = areas.get(objectName) == null ? '' : areas.get(objectName).trim();
            Narrator_Area__c row = existing.get(objectName.toLowerCase());
            if (String.isBlank(area)) {
                if (row != null) {
                    deletes.add(row);
                }
            } else if (row == null) {
                upserts.add(new Narrator_Area__c(Name = objectName, Area__c = area.left(80)));
            } else if (row.Area__c != area.left(80)) {
                row.Area__c = area.left(80);
                upserts.add(row);
            }
        }
        upsert as user upserts;
        delete as user deletes;
        return getAreaMap();
    }

    // ---------- helpers ----------

    private static void addObject(Map<String, ObjectRef> objects, String apiName, String source) {
        if (String.isBlank(apiName)) {
            return;
        }
        String k = apiName.toLowerCase();
        if (!objects.containsKey(k)) {
            ObjectRef o = new ObjectRef();
            o.apiName = apiName;
            objects.put(k, o);
        }
        if (!objects.get(k).sources.contains(source)) {
            objects.get(k).sources.add(source);
        }
    }

    private static ToolingItem item(Map<String, Object> r, String nameField, String objectApiName, String description) {
        ToolingItem i = new ToolingItem();
        i.id = (String) r.get('Id');
        i.name = (String) r.get(nameField);
        i.objectApiName = objectApiName;
        i.description = description;
        return i;
    }

    /**
     * TableEnumOrId / TriggerObjectOrEventId hold the API name for standard objects and the
     * CustomObject id (01I..., = EntityDefinition.DurableId) for custom ones.
     */
    @TestVisible
    private inherited sharing class Resolver {
        private Map<String, String> byDurableId;

        public String apiName(String key) {
            if (String.isBlank(key)) {
                return null;
            }
            if (!key.startsWith('01I')) {
                return key;
            }
            if (byDurableId == null) {
                byDurableId = new Map<String, String>();
                List<EntityDefinition> customs = [
                    SELECT DurableId, QualifiedApiName FROM EntityDefinition
                    WHERE IsCustomizable = true
                    WITH USER_MODE
                    LIMIT 2000
                ];
                for (EntityDefinition e : customs) {
                    if (e.DurableId != null && e.DurableId.startsWith('01I')) {
                        byDurableId.put(e.DurableId.left(15), e.QualifiedApiName);
                    }
                }
            }
            String found = byDurableId.get(key.left(15));
            return found == null ? key : found;
        }

        public Map<String, String> labels(Set<String> lowerApiNames) {
            Map<String, String> out = new Map<String, String>();
            Map<String, Schema.SObjectType> gd = Schema.getGlobalDescribe();
            for (String k : lowerApiNames) {
                Schema.SObjectType t = gd.get(k);
                if (t != null) {
                    Schema.DescribeSObjectResult d = t.getDescribe();
                    out.put(k, d.getLabel());
                    out.put(k + '|plural', d.getLabelPlural());
                }
            }
            return out;
        }
    }
}
