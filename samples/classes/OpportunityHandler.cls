public with sharing class OpportunityHandler {
    public static void afterUpdate(List<Opportunity> opps, Map<Id, Opportunity> oldMap) {
        List<Task> tasks = new List<Task>();
        for (Opportunity opp : opps) {
            if (opp.StageName == 'Closed Won' && oldMap.get(opp.Id).StageName != 'Closed Won') {
                tasks.add(new Task(Subject = 'Kickoff call', WhatId = opp.Id, Priority = 'High'));
            }
        }
        if (!tasks.isEmpty()) {
            insert tasks;
        }
    }
}
