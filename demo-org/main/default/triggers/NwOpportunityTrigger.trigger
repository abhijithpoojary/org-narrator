// Northwind demo org. Style: switch on Trigger.operationType.
// This is a second trigger on Opportunity (samples/OpportunityTrigger is the first),
// and both set Probability, so Org Narrator should warn about it.
trigger NwOpportunityTrigger on Opportunity (before insert, before update, after insert, after update) {
    switch on Trigger.operationType {
        when BEFORE_INSERT, BEFORE_UPDATE {
            NwOpportunityService.setProbabilityFromStage(Trigger.new);
        }
        when AFTER_INSERT {
            NwOpportunityService.createOnboardingCases(Trigger.new, null);
        }
        when AFTER_UPDATE {
            NwOpportunityService.createOnboardingCases(Trigger.new, Trigger.oldMap);
            NwOpportunityService.notifyLargeDeals(Trigger.new, Trigger.oldMap);
        }
    }
}
