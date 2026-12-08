// Test fixture (our own code): a one-line trigger that hands off to an instance handler.
trigger ShopOrderTrigger on Order (before insert, after update) {
    new ShopOrderHandler().run();
    LegacyOrderSync.push(Trigger.new);
}
