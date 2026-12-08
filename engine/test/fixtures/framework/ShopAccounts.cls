// Test fixture (our own code): a domain class that overrides some of shop_Domain's on* methods.
public with sharing class ShopAccounts extends shop_Domain {

    public override void onApplyDefaults() {
        for (Account acc : (List<Account>) Trigger.new) {
            acc.Rating = 'Cold';
        }
    }

    public override void onAfterInsert() {
        insert new Task(Subject = 'Welcome call');
    }
}
