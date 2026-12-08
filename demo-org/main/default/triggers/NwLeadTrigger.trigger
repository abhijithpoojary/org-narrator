// Northwind demo org. Style: logic inline in the trigger. Deployed as INACTIVE on purpose.
trigger NwLeadTrigger on Lead (before insert) {
    for (Lead l : Trigger.new) {
        if (l.LeadSource == null) {
            l.LeadSource = 'Web';
        }
    }
}
