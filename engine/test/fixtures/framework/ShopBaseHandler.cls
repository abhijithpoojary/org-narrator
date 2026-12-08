// Test fixture (our own code): a minimal trigger-handler base class in the common
// "virtual run() + switch on the operation + overridable phase methods" style.
public virtual class ShopBaseHandler {

    private static Integer loopCount = 0;

    public void run() {
        if (!canRun()) {
            return;
        }
        loopCount++;
        switch on Trigger.operationType {
            when BEFORE_INSERT {
                this.beforeInsert();
            }
            when BEFORE_UPDATE {
                this.beforeUpdate();
            }
            when AFTER_INSERT {
                this.afterInsert();
            }
            when AFTER_UPDATE {
                this.afterUpdate();
            }
        }
    }

    private Boolean canRun() {
        return Trigger.isExecuting && loopCount < 5;
    }

    protected virtual void beforeInsert() {}
    protected virtual void beforeUpdate() {}
    protected virtual void afterInsert() {}
    protected virtual void afterUpdate() {}
}
