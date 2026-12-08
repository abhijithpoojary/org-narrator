@IsTest
private class NwAccountServiceTest {

    private class CreditBureauMock implements HttpCalloutMock {
        public HttpResponse respond(HttpRequest req) {
            HttpResponse res = new HttpResponse();
            res.setStatusCode(200);
            res.setBody('{"score": 750}');
            return res;
        }
    }

    @IsTest
    static void appliesDefaultsAndRatingOnInsert() {
        Account hot = new Account(Name = 'Big Co', AnnualRevenue = 20000000);
        Account cold = new Account(Name = 'Small Co', AnnualRevenue = 50000, Type = 'Customer - Direct');
        Account unrated = new Account(Name = 'Unknown Co');
        insert new List<Account>{ hot, cold, unrated };

        Map<Id, Account> saved = new Map<Id, Account>([
            SELECT Id, Type, Rating, Description FROM Account WHERE Id IN :new List<Id>{ hot.Id, cold.Id, unrated.Id }
        ]);
        Assert.areEqual('Prospect', saved.get(hot.Id).Type, 'Blank Type defaults to Prospect');
        Assert.areEqual('Customer - Direct', saved.get(cold.Id).Type, 'Existing Type is kept');
        Assert.areEqual('Hot', saved.get(hot.Id).Rating);
        Assert.areEqual('Cold', saved.get(cold.Id).Rating);
        Assert.isNull(saved.get(unrated.Id).Rating, 'No revenue means no rating');
        Assert.isTrue(saved.get(hot.Id).Description.contains('Northwind'));
    }

    @IsTest
    static void ratesWarmAccounts() {
        Account warm = new Account(Name = 'Mid Co', AnnualRevenue = 2000000);
        insert warm;
        Assert.areEqual('Warm', [SELECT Rating FROM Account WHERE Id = :warm.Id].Rating);
    }

    @IsTest
    static void copiesBillingCountryToContactsAndRunsCreditCheck() {
        Account acc = new Account(Name = 'Globex', AnnualRevenue = 2000000, BillingCountry = 'India');
        insert acc;
        Contact con = new Contact(LastName = 'Rao', AccountId = acc.Id);
        insert con;

        Test.setMock(HttpCalloutMock.class, new CreditBureauMock());
        Test.startTest();
        acc.BillingCountry = 'Germany';
        update acc;
        Test.stopTest(); // runs the queued credit check

        Assert.areEqual('Germany', [SELECT MailingCountry FROM Contact WHERE Id = :con.Id].MailingCountry);
        // The credit check sets Hot, but the before-update revenue rule sets it back to Warm.
        // This overwrite is the deliberate clash Org Narrator should surface.
        Assert.areEqual('Warm', [SELECT Rating FROM Account WHERE Id = :acc.Id].Rating);
    }

    @IsTest
    static void skipsContactSyncWhenCountryUnchanged() {
        Account acc = new Account(Name = 'Initech', BillingCountry = 'India');
        insert acc;
        // Country names must be valid picklist values: this org has State and Country picklists on.
        Contact con = new Contact(LastName = 'Lumbergh', AccountId = acc.Id, MailingCountry = 'United States');
        insert con;

        acc.Name = 'Initech Ltd';
        update acc;

        Assert.areEqual('United States', [SELECT MailingCountry FROM Contact WHERE Id = :con.Id].MailingCountry);
    }
}
