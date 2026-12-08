trigger OpportunityTrigger on Opportunity (before update, after update) {
    if (Trigger.isBefore) {
        for (Opportunity o : Trigger.new) {
            if (o.StageName == 'Closed Won') {
                o.Probability = 100;
            }
        }
    }
    if (Trigger.isAfter) {
        OpportunityHandler.afterUpdate(Trigger.new, Trigger.oldMap);
    }
}
