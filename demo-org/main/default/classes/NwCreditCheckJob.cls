/**
 * Northwind demo org: calls an external credit bureau and updates Account.Rating.
 * Note: NwAccountTrigger's before-update rule also sets Rating from revenue, so this
 * job's value can be overwritten. That clash is deliberate test data for Org Narrator.
 */
public with sharing class NwCreditCheckJob implements Queueable, Database.AllowsCallouts {

    private final Set<Id> accountIds;

    public NwCreditCheckJob(Set<Id> accountIds) {
        this.accountIds = accountIds;
    }

    public void execute(QueueableContext context) {
        List<Account> accounts = [SELECT Id, Name, Rating FROM Account WHERE Id IN :accountIds];
        Http http = new Http();
        for (Account acc : accounts) {
            HttpRequest req = new HttpRequest();
            req.setEndpoint('https://credit.example.com/v1/score?name=' + EncodingUtil.urlEncode(acc.Name, 'UTF-8'));
            req.setMethod('GET');
            req.setTimeout(10000);
            try {
                HttpResponse res = http.send(req);
                if (res.getStatusCode() == 200) {
                    Map<String, Object> body = (Map<String, Object>) JSON.deserializeUntyped(res.getBody());
                    Integer score = Integer.valueOf(body.get('score'));
                    acc.Rating = score >= 700 ? 'Hot' : 'Warm';
                }
            } catch (CalloutException e) {
                System.debug(LoggingLevel.WARN, 'Credit check failed for ' + acc.Id + ': ' + e.getMessage());
            }
        }
        update accounts;
    }
}
