// Test fixture (our own code): domain-layer style trigger, one line with a class literal.
trigger ShopAccountsTrigger on Account (before insert, before update, after insert, after update) {
    shop_Domain.triggerHandler(ShopAccounts.class);
}
