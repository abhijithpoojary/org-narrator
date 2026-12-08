/**
 * Northwind demo org: service rules for Case, called from NwCaseTrigger.
 */
public with sharing class NwCaseService {

    public static final Integer BUSY_ACCOUNT_OPEN_CASES = 3;

    /** Phone cases about an outage are high priority. */
    public static void setPriority(List<Case> cases) {
        for (Case c : cases) {
            if (c.Origin == 'Phone' && c.Subject != null && c.Subject.containsIgnoreCase('outage')) {
                c.Priority = 'High';
            }
        }
    }

    /** Escalates every open case of an account that has too many open cases. */
    public static void escalateBusyAccounts(List<Case> cases) {
        Set<Id> accountIds = new Set<Id>();
        for (Case c : cases) {
            if (c.AccountId != null) {
                accountIds.add(c.AccountId);
            }
        }
        if (accountIds.isEmpty()) {
            return;
        }
        String soql = 'SELECT Id, AccountId, IsEscalated FROM Case WHERE IsClosed = false AND AccountId IN :accountIds';
        List<Case> openCases = Database.query(soql);

        Map<Id, List<Case>> byAccount = new Map<Id, List<Case>>();
        for (Case c : openCases) {
            if (!byAccount.containsKey(c.AccountId)) {
                byAccount.put(c.AccountId, new List<Case>());
            }
            byAccount.get(c.AccountId).add(c);
        }

        List<Case> toEscalate = new List<Case>();
        for (Id accountId : byAccount.keySet()) {
            List<Case> accountCases = byAccount.get(accountId);
            if (accountCases.size() >= BUSY_ACCOUNT_OPEN_CASES) {
                for (Case c : accountCases) {
                    if (!c.IsEscalated) {
                        c.IsEscalated = true;
                        toEscalate.add(c);
                    }
                }
            }
        }
        if (!toEscalate.isEmpty()) {
            update toEscalate;
        }
    }
}
