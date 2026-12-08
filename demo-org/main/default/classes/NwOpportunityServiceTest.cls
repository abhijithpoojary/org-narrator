@IsTest
private class NwOpportunityServiceTest {

    private static Opportunity newOpp(Id accountId, String stage, Decimal amount) {
        return new Opportunity(
            Name = 'Deal ' + stage,
            AccountId = accountId,
            StageName = stage,
            Amount = amount,
            CloseDate = Date.today().addDays(30)
        );
    }

    @IsTest
    static void setsProbabilityFromStage() {
        Account acc = new Account(Name = 'Acme');
        insert acc;
        Opportunity prospecting = newOpp(acc.Id, 'Prospecting', 1000);
        Opportunity negotiation = newOpp(acc.Id, 'Negotiation/Review', 1000);
        Opportunity lost = newOpp(acc.Id, 'Closed Lost', 1000);
        insert new List<Opportunity>{ prospecting, negotiation, lost };

        Map<Id, Opportunity> saved = new Map<Id, Opportunity>([
            SELECT Id, Probability FROM Opportunity WHERE AccountId = :acc.Id
        ]);
        Assert.areEqual(10, saved.get(prospecting.Id).Probability);
        Assert.areEqual(80, saved.get(negotiation.Id).Probability);
        Assert.areEqual(0, saved.get(lost.Id).Probability);
    }

    @IsTest
    static void opensOnboardingCaseWhenWonOnInsert() {
        Account acc = new Account(Name = 'Acme');
        insert acc;
        insert newOpp(acc.Id, 'Closed Won', 1000);

        List<Case> cases = [SELECT Subject, Priority FROM Case WHERE AccountId = :acc.Id];
        Assert.areEqual(1, cases.size(), 'One onboarding case');
        Assert.isTrue(cases[0].Subject.startsWith('Onboard new customer'));
    }

    @IsTest
    static void opensCaseAndNotifiesWhenLargeDealWonOnUpdate() {
        Account acc = new Account(Name = 'Acme');
        insert acc;
        Opportunity opp = newOpp(acc.Id, 'Prospecting', 750000);
        insert opp;

        Test.startTest();
        opp.StageName = 'Closed Won';
        update opp;
        Integer emailCalls = Limits.getEmailInvocations();
        Test.stopTest();

        Assert.areEqual(1, [SELECT COUNT() FROM Case WHERE AccountId = :acc.Id]);
        Assert.areEqual(1, emailCalls, 'One sendEmail call for the large deal');

        // Saving again as Closed Won must not open a second case.
        opp.Description = 'Signed';
        update opp;
        Assert.areEqual(1, [SELECT COUNT() FROM Case WHERE AccountId = :acc.Id]);
    }
}
