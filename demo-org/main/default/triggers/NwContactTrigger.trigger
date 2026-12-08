// Northwind demo org. Style: before-only trigger, with an isInsert check.
trigger NwContactTrigger on Contact (before insert, before update) {
    NwContactService.normalize(Trigger.new);
    if (Trigger.isInsert) {
        NwContactService.matchAccountByDomain(Trigger.new);
    }
}
