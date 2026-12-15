// Every "@salesforce/apex/Class.method" import of the Org Narrator screens lands here (see the build
// script), so the same LWC code runs in Salesforce (Apex) and in the extension (REST, as the user).
import * as automation from './automation.js';
import * as guide from './guide.js';
import * as scan from './scan.js';
import { SfError } from '../sf.js';

const noEinstein = () => Promise.reject(new SfError("Einstein isn't available in the browser extension."));

const METHODS = {
    'OrgNarratorController.getObjectOptions': automation.getObjectOptions,
    'OrgNarratorController.getObjectAutomation': automation.getObjectAutomation,
    'OrgNarratorController.getClassBodies': automation.getClassBodies,
    'OrgNarratorController.getSettingsRecords': automation.getSettingsRecords,
    'OrgNarratorFieldController.getFieldOptions': automation.getFieldOptions,
    'OrgNarratorFieldController.getApexInventory': automation.getApexInventory,
    'OrgNarratorFieldController.getApexBodies': automation.getApexBodies,
    'OrgNarratorFieldController.countRecordsWithValue': automation.countRecordsWithValue,
    'OrgNarratorTooling.getFieldDependencies': automation.getFieldDependencies,
    'OrgNarratorTooling.getValidationRules': automation.getValidationRules,
    'OrgNarratorTooling.getFlowMetadata': automation.getFlowMetadata,
    'OrgNarratorReports.getReportIndex': automation.getReportIndex,
    'OrgNarratorReports.describeReports': automation.describeReports,
    'OrgNarratorGuide.getInventory': guide.getInventory,
    'OrgNarratorGuide.getToolingMetadata': guide.getToolingMetadata,
    'OrgNarratorGuide.getAreaMap': guide.getAreaMap,
    'OrgNarratorGuide.saveAreaMap': guide.saveAreaMap,
    'OrgNarratorFieldScanController.startScan': scan.startScan,
    'OrgNarratorFieldScanController.getLatestScan': scan.getLatestScan,
    'OrgNarratorFieldScanController.getScanResults': scan.getScanResults,
    'OrgNarratorFieldScanController.cancelScan': scan.cancelScan,
    // Einstein needs Apex inside the org, so the extension never offers it
    'OrgNarratorSettings.getSettings': () => Promise.resolve({ einsteinAvailable: false, einsteinAuto: false, canEdit: false }),
    'OrgNarratorSettings.setEinsteinAuto': noEinstein,
    'OrgNarratorEinstein.polish': noEinstein,
    'OrgNarratorEinstein.polishAs': noEinstein
};

export function apexMethod(name) {
    const fn = METHODS[name];
    if (!fn) throw new Error(`The extension has no stand-in for ${name}.`);
    return (params) => {
        try {
            return Promise.resolve(fn(params || {}));
        } catch (e) {
            return Promise.reject(e);
        }
    };
}
