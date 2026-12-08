// Test fixture (our own code): a concrete handler that overrides some phase methods.
public with sharing class ShopOrderHandler extends ShopBaseHandler {

    protected override void beforeInsert() {
        for (Order o : (List<Order>) Trigger.new) {
            o.Status = 'Draft';
        }
    }

    protected override void afterUpdate() {
        List<Order> activated = new List<Order>();
        for (Order o : (List<Order>) Trigger.new) {
            if (o.Status == 'Activated') {
                activated.add(o);
            }
        }
        notifyWarehouse(activated);
    }

    private void notifyWarehouse(List<Order> orders) {
        if (!orders.isEmpty()) {
            Messaging.sendEmail(new List<Messaging.SingleEmailMessage>());
        }
    }
}
