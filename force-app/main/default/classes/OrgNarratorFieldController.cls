/**
 * Org Narrator: server side for the Field Story view (orgNarratorField LWC).
 * Lists an object's fields, lists the org's Apex so the browser can search it for a field,
 * and counts how many records hold a value. The search itself runs in the browser
 * (ApexNarrator static resource), so code never leaves Salesforce.
 *
 * Same access rule as OrgNarratorController: the Org_Narrator_Access custom permission and
 * View Setup and Configuration, checked on every call.
 */
public with sharing class OrgNarratorFieldController {

    private static final Integer MAX_BODIES_PER_CALL = 50;
    private static final Integer MAX_COUNTED = 50000;

    public class FieldInfo {
        @AuraEnabled public String apiName;
        @AuraEnabled public String label;
        @AuraEnabled public String type;
        @AuraEnabled public Boolean custom;
        @AuraEnabled public String namespacePrefix;
        @AuraEnabled public Boolean calculated;
        @AuraEnabled public String formula;
        @AuraEnabled public Integer length;
        @AuraEnabled public Boolean required;
        @AuraEnabled public Boolean unique;
        @AuraEnabled public Boolean externalId;
        @AuraEnabled public List<String> referenceTo;
        @AuraEnabled public String relationshipName;
        @AuraEnabled public String helpText;
    }

    public class ApexItem {
        @AuraEnabled public String name;
        @AuraEnabled public String kind;          // 'class' or 'trigger'
        @AuraEnabled public Integer length;       // LengthWithoutComments, to size the body requests
        @AuraEnabled public String triggerObject; // triggers only: TableEnumOrId
    }

    public class ValueCount {
        @AuraEnabled public Integer count;
        @AuraEnabled public Boolean capped = false;   // true: at least MAX_COUNTED records
        @AuraEnabled public String note;              // why there is no count, when there isn't one
    }

    /** Every field of the object, with the facts that matter before changing or deleting it. */
    @AuraEnabled(cacheable=true)
    public static List<FieldInfo> getFieldOptions(String objectApiName) {
        OrgNarratorController.checkAccess();
        Schema.DescribeSObjectResult d = describeObject(objectApiName);
        List<FieldInfo> fields = new List<FieldInfo>();
        for (Schema.SObjectField f : d.fields.getMap().values()) {
            fields.add(toFieldInfo(f.getDescribe()));
        }
        fields.sort(new ByLabel());
        return fields;
    }

    /** Names and sizes of the org's own (unmanaged) Apex classes and triggers. */
    @AuraEnabled
    public static List<ApexItem> getApexInventory() {
        OrgNarratorController.checkAccess();
        List<ApexItem> items = new List<ApexItem>();
        // Managed code is hidden, and it can't refer to this org's own fields anyway.
        for (ApexTrigger t : [
            SELECT Name, LengthWithoutComments, TableEnumOrId
            FROM ApexTrigger
            WHERE NamespacePrefix = null
            WITH USER_MODE
            ORDER BY Name
            LIMIT 5000
        ]) {
            ApexItem i = new ApexItem();
            i.name = t.Name;
            i.kind = 'trigger';
            i.length = t.LengthWithoutComments;
            i.triggerObject = t.TableEnumOrId;
            items.add(i);
        }
        for (ApexClass c : [
            SELECT Name, LengthWithoutComments
            FROM ApexClass
            WHERE NamespacePrefix = null
            WITH USER_MODE
            ORDER BY Name
            LIMIT 10000
        ]) {
            ApexItem i = new ApexItem();
            i.name = c.Name;
            i.kind = 'class';
            i.length = c.LengthWithoutComments;
            items.add(i);
        }
        return items;
    }

    /** Bodies of unmanaged Apex classes or triggers by name (kind: 'class' or 'trigger'). */
    @AuraEnabled
    public static Map<String, String> getApexBodies(List<String> names, String kind) {
        OrgNarratorController.checkAccess();
        Map<String, String> bodies = new Map<String, String>();
        if (names == null || names.isEmpty()) {
            return bodies;
        }
        if (names.size() > MAX_BODIES_PER_CALL) {
            throw OrgNarratorController.fail('Too many names requested at once (max ' + MAX_BODIES_PER_CALL + ').');
        }
        if (kind == 'trigger') {
            for (ApexTrigger t : [SELECT Name, Body FROM ApexTrigger WHERE Name IN :names AND NamespacePrefix = null WITH USER_MODE]) {
                bodies.put(t.Name, t.Body);
            }
        } else if (kind == 'class') {
            for (ApexClass c : [SELECT Name, Body FROM ApexClass WHERE Name IN :names AND NamespacePrefix = null WITH USER_MODE]) {
                bodies.put(c.Name, c.Body);
            }
        } else {
            throw OrgNarratorController.fail('Unknown kind: ' + kind);
        }
        return bodies;
    }

    /**
     * How many records hold a value in the field (checkboxes: how many are ticked).
     * Runs in user mode, so it only counts records the user can see.
     */
    @AuraEnabled
    public static ValueCount countRecordsWithValue(String objectApiName, String fieldApiName) {
        OrgNarratorController.checkAccess();
        Schema.DescribeSObjectResult d = describeObject(objectApiName);
        Schema.SObjectField f = d.fields.getMap().get(String.isBlank(fieldApiName) ? '' : fieldApiName.toLowerCase());
        if (f == null) {
            throw OrgNarratorController.fail('Field not found: ' + fieldApiName);
        }
        Schema.DescribeFieldResult fd = f.getDescribe();
        ValueCount result = new ValueCount();
        if (!fd.isAccessible()) {
            // Field-level security hides it from this user (user mode would report "No such column")
            result.note = 'Your field-level security doesn\'t let you read this field, so its values weren\'t counted.';
            return result;
        }
        if (!fd.isFilterable()) {
            result.note = 'This kind of field can\'t be filtered in a query, so its values can\'t be counted.';
            return result;
        }
        // Names come from describe (the object and field were looked up in Schema above), never from the caller's text,
        // and the query runs WITH USER_MODE. Escaping keeps it safe even if that ever changed.
        String condition = fd.getType() == Schema.DisplayType.BOOLEAN
            ? fd.getName() + ' = true'
            : fd.getName() + ' != null';
        try {
            Integer n = Database.countQuery(
                'SELECT COUNT() FROM ' + String.escapeSingleQuotes(d.getName()) + ' WHERE ' + String.escapeSingleQuotes(condition)
                + ' WITH USER_MODE LIMIT ' + MAX_COUNTED
            );
            result.count = n;
            result.capped = n >= MAX_COUNTED;
        } catch (Exception e) {
            result.note = 'Couldn\'t count the records: ' + e.getMessage();
        }
        return result;
    }

    // ---------- Helpers ----------

    private static Schema.DescribeSObjectResult describeObject(String objectApiName) {
        if (String.isBlank(objectApiName)) {
            throw OrgNarratorController.fail('Choose an object first.');
        }
        Schema.SObjectType t = Schema.getGlobalDescribe().get(objectApiName.toLowerCase());
        if (t == null) {
            throw OrgNarratorController.fail('Object not found: ' + objectApiName);
        }
        return t.getDescribe();
    }

    @TestVisible
    private static FieldInfo toFieldInfo(Schema.DescribeFieldResult fd) {
        FieldInfo i = new FieldInfo();
        i.apiName = fd.getName();
        i.label = fd.getLabel();
        i.type = String.valueOf(fd.getType());
        i.custom = fd.isCustom();
        // "acme__Score__c" -> "acme" (a field from a managed package)
        String withoutSuffix = fd.getName().removeEndIgnoreCase('__c');
        i.namespacePrefix = fd.isCustom() && withoutSuffix.contains('__') ? withoutSuffix.substringBefore('__') : null;
        i.calculated = fd.isCalculated();
        i.formula = fd.getCalculatedFormula();
        i.length = fd.getLength();
        i.required = !fd.isNillable() && fd.isCreateable() && !fd.isDefaultedOnCreate();
        i.unique = fd.isUnique();
        i.externalId = fd.isExternalId();
        i.referenceTo = new List<String>();
        for (Schema.SObjectType r : fd.getReferenceTo()) {
            i.referenceTo.add(String.valueOf(r));
        }
        i.relationshipName = fd.getRelationshipName();
        i.helpText = fd.getInlineHelpText();
        return i;
    }

    private class ByLabel implements Comparator<FieldInfo> {
        public Integer compare(FieldInfo a, FieldInfo b) {
            return a.label.toLowerCase().compareTo(b.label.toLowerCase());
        }
    }
}
