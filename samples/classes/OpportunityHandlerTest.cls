@IsTest
private class OpportunityHandlerTest {
    @IsTest
    static void createsKickoffTaskOnClosedWon() {
        Opportunity opp = new Opportunity(Name = 'Test', StageName = 'Prospecting', CloseDate = Date.today());
        insert opp;
        opp.StageName = 'Closed Won';
        update opp;
        Assert.areEqual(1, [SELECT COUNT() FROM Task WHERE WhatId = :opp.Id]);
    }
}
