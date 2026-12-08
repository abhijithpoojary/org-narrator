// Northwind demo org. Style: Trigger.isBefore / isAfter branches calling a service class.
trigger NwAccountTrigger on Account (before insert, before update, after update) {
    if (Trigger.isBefore) {
        NwAccountService.applyDefaults(Trigger.new);
        NwAccountService.scoreRating(Trigger.new);
    } else if (Trigger.isAfter) {
        NwAccountService.syncContactCountry(Trigger.new, Trigger.oldMap);
        NwAccountService.requestCreditCheck(Trigger.new);
    }
}
