@IsTest
private class OrgNarratorFieldScoreTest {

    private static OrgNarratorFieldScore.Facts facts() {
        OrgNarratorFieldScore.Facts f = new OrgNarratorFieldScore.Facts();
        f.objectLabel = 'Invoice';
        f.fieldLabel = 'Region';
        f.apiName = 'Region__c';
        f.total = 1000;
        f.filled = 400;
        f.filledRecently = 120;
        f.readableBy = 3;
        f.refsChecked = true;
        f.references = 0;
        f.now = Datetime.newInstance(2026, 12, 7);
        return f;
    }

    private static Boolean hasReason(OrgNarratorFieldScore.Result r, String part) {
        for (String reason : r.reasons) {
            if (reason.contains(part)) return true;
        }
        return false;
    }

    @IsTest
    static void emptyHiddenRetiredFieldIsLikelyUnused() {
        OrgNarratorFieldScore.Facts f = facts();
        f.fieldLabel = 'Region (OLD)';
        f.filled = 0;
        f.filledRecently = 0;
        f.readableBy = 0;
        OrgNarratorFieldScore.Result r = OrgNarratorFieldScore.score(f);
        Assert.areEqual(OrgNarratorFieldScore.LIKELY, r.verdict);
        Assert.areEqual(95, r.score, 'hint 20 + no data 40 + no references 20 + nobody can see it 15');
        Assert.areEqual('Its label says "old"', r.nameHint);
        Assert.isTrue(hasReason(r, 'None of the 1,000 Invoice records have a value.'), String.valueOf(r.reasons));
        Assert.isTrue(hasReason(r, 'No profile or permission set lets anyone see it.'));
        Assert.isTrue(hasReason(r, 'Nothing refers to it'));
    }

    @IsTest
    static void wellFilledFieldUsedByAutomationIsInUse() {
        OrgNarratorFieldScore.Facts f = facts();
        f.references = 2;
        f.refSummary = '1 flow, 1 Apex class';
        OrgNarratorFieldScore.Result r = OrgNarratorFieldScore.score(f);
        Assert.areEqual(OrgNarratorFieldScore.IN_USE, r.verdict);
        Assert.areEqual(0, r.score);
        Assert.isTrue(hasReason(r, '400 of 1,000 records (40.0%) have a value, 120 of them changed in the last 12 months.'), String.valueOf(r.reasons));
        Assert.isTrue(hasReason(r, 'It\'s used by 1 flow, 1 Apex class'));
    }

    @IsTest
    static void automationKeepsAFieldOutOfLikelyUnused() {
        OrgNarratorFieldScore.Facts f = facts();
        f.businessStatus = 'DeprecateCandidate';
        f.fieldLabel = 'Legacy Region';
        f.filled = 0;
        f.filledRecently = 0;
        f.readableBy = 0;
        f.references = 1;
        f.refSummary = '1 flow';
        OrgNarratorFieldScore.Result r = OrgNarratorFieldScore.score(f);
        Assert.isTrue(r.score >= 60, 'Scores high: ' + r.score);
        Assert.areEqual(OrgNarratorFieldScore.POSSIBLY, r.verdict, 'but a flow still uses it');
        Assert.isTrue(hasReason(r, 'candidate for deprecation'));
    }

    @IsTest
    static void oldDataAndHistory() {
        OrgNarratorFieldScore.Facts f = facts();
        f.filled = 5;
        f.filledRecently = 0;
        f.lastValue = Datetime.newInstance(2024, 3, 1);
        f.historyTracked = true;
        f.lastHistory = Datetime.newInstance(2024, 2, 1);
        f.fieldModified = Datetime.newInstance(2021, 1, 1);
        OrgNarratorFieldScore.Result r = OrgNarratorFieldScore.score(f);
        Assert.isTrue(hasReason(r, 'Only 5 of 1,000 records (0.5%) have a value.'), String.valueOf(r.reasons));
        Assert.isTrue(hasReason(r, 'last changed on 1 Mar 2024'));
        Assert.isTrue(hasReason(r, 'Field history shows its last change on 1 Feb 2024.'));
        Assert.isFalse(hasReason(r, '2021'), 'An old setup change is not a sign of an unused field');
        Assert.areEqual(25 + 20 + 20 + 10, r.score);
        Assert.areEqual(OrgNarratorFieldScore.LIKELY, r.verdict);

        f.lastHistory = Datetime.newInstance(2026, 11, 1);
        Assert.isTrue(hasReason(OrgNarratorFieldScore.score(f), 'Field history shows a change on 1 Nov 2026.'));
        f.lastHistory = null;
        Assert.isTrue(hasReason(OrgNarratorFieldScore.score(f), 'it has never changed'));
    }

    @IsTest
    static void dataThatSaysNothing() {
        OrgNarratorFieldScore.Facts f = facts();
        f.calculated = true;
        Assert.isTrue(hasReason(OrgNarratorFieldScore.score(f), 'formula or roll-up'));
        f.calculated = false;
        f.alwaysFilled = true;
        Assert.isTrue(hasReason(OrgNarratorFieldScore.score(f), 'required or numbered automatically'));
        f.alwaysFilled = false;
        f.filled = null;
        Assert.isTrue(hasReason(OrgNarratorFieldScore.score(f), 'couldn\'t be counted'));
        f.filled = 0;
        f.total = 0;
        OrgNarratorFieldScore.Result empty = OrgNarratorFieldScore.score(f);
        Assert.isTrue(hasReason(empty, 'no Invoice records you can see'));
        Assert.areEqual(OrgNarratorFieldScore.POSSIBLY, empty.verdict, 'An empty object is no evidence of use: ' + empty.score);
        f.total = 50;
        f.isCheckbox = true;
        Assert.isTrue(hasReason(OrgNarratorFieldScore.score(f), 'It isn\'t ticked on any of the 50 Invoice records.'));
    }

    @IsTest
    static void referencesNotCheckedOrOnlyLayouts() {
        OrgNarratorFieldScore.Facts f = facts();
        f.refsChecked = false;
        Assert.isTrue(hasReason(OrgNarratorFieldScore.score(f), 'weren\'t checked'));
        f.refsChecked = true;
        f.layouts = 2;
        Assert.isTrue(hasReason(OrgNarratorFieldScore.score(f), 'except 2 page layouts'));
        f.businessStatus = 'Hidden';
        Assert.isTrue(hasReason(OrgNarratorFieldScore.score(f), 'marks it as hidden'));
    }

    @IsTest
    static void inUseNeedsEvidence() {
        OrgNarratorFieldScore.Facts f = facts();
        f.filled = null; // couldn't be counted (e.g. the user can't read the field)
        f.filledRecently = null;
        f.refsChecked = false;
        OrgNarratorFieldScore.Result r = OrgNarratorFieldScore.score(f);
        Assert.isTrue(r.score < 35, String.valueOf(r.score));
        Assert.areEqual(OrgNarratorFieldScore.POSSIBLY, r.verdict, 'No sign of use, so not "In use"');
        Assert.isTrue(hasReason(r, 'Nothing shows that it\'s in use'));

        f.calculated = true;
        f.refsChecked = true;
        f.layouts = 1;
        Assert.areEqual(OrgNarratorFieldScore.IN_USE, OrgNarratorFieldScore.score(f).verdict, 'A formula people see on a page counts as in use');
    }

    @IsTest
    static void reportsCountAsUse() {
        OrgNarratorFieldScore.Facts f = facts();
        f.fieldLabel = 'Region (OLD)';
        f.filled = 0;
        f.filledRecently = 0;
        f.readableBy = 0;
        Assert.isTrue(hasReason(OrgNarratorFieldScore.score(f), 'Reports weren\'t checked'));

        f.reportsChecked = true;
        OrgNarratorFieldScore.Result none = OrgNarratorFieldScore.score(f);
        Assert.areEqual(95, none.score, 'No report: same score as before');
        Assert.isTrue(hasReason(none, 'No report you can open uses it.'));
        Assert.isFalse(hasReason(none, 'Reports weren\'t checked'));

        f.reports = 1;
        f.reportNames = 'Regions by Quarter';
        OrgNarratorFieldScore.Result used = OrgNarratorFieldScore.score(f);
        Assert.areEqual(80, used.score);
        Assert.areEqual(OrgNarratorFieldScore.POSSIBLY, used.verdict, 'A field in a report is never "likely unused"');
        Assert.isTrue(hasReason(used, 'It\'s used in 1 report: Regions by Quarter.'), String.valueOf(used.reasons));

        // Only reports use it: a low score, but still "Possibly unused", not "In use"
        OrgNarratorFieldScore.Facts quiet = facts();
        quiet.filled = null;
        quiet.filledRecently = null;
        quiet.refsChecked = false;
        quiet.reportsChecked = true;
        quiet.reports = 2;
        OrgNarratorFieldScore.Result onlyReports = OrgNarratorFieldScore.score(quiet);
        Assert.areEqual(OrgNarratorFieldScore.POSSIBLY, onlyReports.verdict, 'A report alone is not evidence of use');
        Assert.isTrue(hasReason(onlyReports, 'Only reports use it'), String.valueOf(onlyReports.reasons));

        // A report plus real evidence (data in most records) stays "In use"
        OrgNarratorFieldScore.Facts busy = facts();
        busy.reportsChecked = true;
        busy.reports = 1;
        Assert.areEqual(OrgNarratorFieldScore.IN_USE, OrgNarratorFieldScore.score(busy).verdict, 'Data still counts as evidence');
    }

    @IsTest
    static void nameHintsAreWholeWords() {
        OrgNarratorFieldScore.Facts f = facts();
        f.fieldLabel = 'Threshold';
        f.apiName = 'Gold_Level__c';
        Assert.isNull(OrgNarratorFieldScore.nameHint(f), '"old" inside a word is not a hint');
        f.apiName = 'zzLegacyCode__c';
        Assert.areEqual('Its API name says "legacy"', OrgNarratorFieldScore.nameHint(f));
        f.apiName = 'Code__c';
        f.description = 'Do not use. Replaced by Region Code.';
        Assert.areEqual('Its description says "do not use"', OrgNarratorFieldScore.nameHint(f));
        f.description = null;
        f.helpText = 'DNU';
        Assert.areEqual('Its help text says "dnu"', OrgNarratorFieldScore.nameHint(f));
    }
}
