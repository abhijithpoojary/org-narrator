// Northwind demo org. Style: separate if blocks; registers after update but only uses after insert.
trigger NwCaseTrigger on Case (before insert, before update, after insert, after update) {
    if (Trigger.isBefore) {
        NwCaseService.setPriority(Trigger.new);
    }
    if (Trigger.isAfter && Trigger.isInsert) {
        NwCaseService.escalateBusyAccounts(Trigger.new);
    }
}
