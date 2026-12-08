/**
 * Org-wide Org Narrator choices, stored in the hierarchy custom setting Org_Narrator_Settings__c
 * (org default). Today: automatic Einstein explanations, off by default (hard rule 4: AI is
 * opt-in; an admin opts in once for the org).
 *
 * Anyone with Org Narrator access can read the settings; only users with Customize Application
 * (from their profile or a permission set) can change them. Every method runs
 * OrgNarratorController.checkAccess() first.
 */
public with sharing class OrgNarratorSettings {

    public class Settings {
        @AuraEnabled public Boolean einsteinAuto = false;
        @AuraEnabled public Boolean canEdit = false;
        /** The Einstein add-on is installed (einstein/ folder); without it the page hides Einstein. */
        @AuraEnabled public Boolean einsteinAvailable = false;
    }

    @AuraEnabled
    public static Settings getSettings() {
        OrgNarratorController.checkAccess();
        Settings s = new Settings();
        Org_Narrator_Settings__c row = Org_Narrator_Settings__c.getOrgDefaults();
        s.einsteinAuto = row != null && row.Einstein_Auto__c == true;
        s.canEdit = canEdit();
        s.einsteinAvailable = OrgNarratorEinstein.isAvailable();
        // Automatic Einstein only counts when Einstein can actually run here
        s.einsteinAuto = s.einsteinAuto && s.einsteinAvailable;
        return s;
    }

    /** Turns automatic Einstein explanations on or off for the whole org (admins only). */
    @AuraEnabled
    public static Settings setEinsteinAuto(Boolean enabled) {
        OrgNarratorController.checkAccess();
        if (!canEdit()) {
            throw OrgNarratorController.fail('Only admins with Customize Application can change Org Narrator settings.');
        }
        Org_Narrator_Settings__c row = Org_Narrator_Settings__c.getOrgDefaults();
        if (row == null || row.Id == null) {
            row = new Org_Narrator_Settings__c(SetupOwnerId = UserInfo.getOrganizationId());
        }
        row.Einstein_Auto__c = enabled == true;
        // User mode: Customize Application (checked above) is also what Salesforce needs to edit a custom setting
        Database.upsert(row, AccessLevel.USER_MODE);
        return getSettings();
    }

    @TestVisible
    private static Boolean canEdit() {
        return [
            SELECT COUNT() FROM PermissionSetAssignment
            WHERE AssigneeId = :UserInfo.getUserId() AND PermissionSet.PermissionsCustomizeApplication = true
            WITH USER_MODE
        ] > 0;
    }
}
