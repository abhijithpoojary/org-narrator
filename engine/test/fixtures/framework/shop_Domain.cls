// Test fixture (our own code): a "domain layer" dispatcher in the style of enterprise-pattern
// frameworks: the trigger passes a class literal, the class is built at runtime with Type.forName,
// the trigger context arrives as plain Boolean parameters, and subclasses override on* methods.
public virtual class shop_Domain {

    public static void triggerHandler(Type domainClass) {
        triggerHandler(domainClass, Trigger.isBefore, Trigger.isAfter, Trigger.isInsert, Trigger.isUpdate);
    }

    private static void triggerHandler(Type domainClass, Boolean isBefore, Boolean isAfter, Boolean isInsert, Boolean isUpdate) {
        shop_Domain domainObject = (shop_Domain) Type.forName(domainClass.getName()).newInstance();
        if (isBefore) {
            if (isInsert) domainObject.handleBeforeInsert();
            else if (isUpdate) domainObject.handleBeforeUpdate();
        } else if (isAfter) {
            if (isInsert) domainObject.handleAfterInsert();
            else if (isUpdate) domainObject.handleAfterUpdate();
        }
    }

    public virtual void handleBeforeInsert() {
        onApplyDefaults();
        onBeforeInsert();
    }
    public virtual void handleBeforeUpdate() {
        onBeforeUpdate();
    }
    public virtual void handleAfterInsert() {
        onValidate();
        onAfterInsert();
    }
    public virtual void handleAfterUpdate() {
        onValidate();
        onAfterUpdate();
    }

    public virtual void onApplyDefaults() {}
    public virtual void onValidate() {}
    public virtual void onBeforeInsert() {}
    public virtual void onBeforeUpdate() {}
    public virtual void onAfterInsert() {}
    public virtual void onAfterUpdate() {}
}
