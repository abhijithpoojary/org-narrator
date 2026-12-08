@IsTest
private class NwCaseServiceTest {

    @IsTest
    static void phoneOutageCasesAreHighPriority() {
        Case outage = new Case(Subject = 'Total OUTAGE in Pune', Origin = 'Phone', Priority = 'Low', Status = 'New');
        Case email = new Case(Subject = 'Outage report', Origin = 'Email', Priority = 'Low', Status = 'New');
        insert new List<Case>{ outage, email };

        Assert.areEqual('High', [SELECT Priority FROM Case WHERE Id = :outage.Id].Priority);
        Assert.areEqual('Low', [SELECT Priority FROM Case WHERE Id = :email.Id].Priority);
    }

    @IsTest
    static void escalatesAllOpenCasesOfABusyAccount() {
        Account busy = new Account(Name = 'Busy Co');
        Account quiet = new Account(Name = 'Quiet Co');
        insert new List<Account>{ busy, quiet };

        List<Case> cases = new List<Case>();
        for (Integer i = 0; i < 3; i++) {
            cases.add(new Case(Subject = 'Issue ' + i, AccountId = busy.Id, Origin = 'Web', Status = 'New'));
        }
        cases.add(new Case(Subject = 'Only issue', AccountId = quiet.Id, Origin = 'Web', Status = 'New'));
        insert cases;

        Assert.areEqual(3, [SELECT COUNT() FROM Case WHERE AccountId = :busy.Id AND IsEscalated = true]);
        Assert.areEqual(0, [SELECT COUNT() FROM Case WHERE AccountId = :quiet.Id AND IsEscalated = true]);
    }
}
