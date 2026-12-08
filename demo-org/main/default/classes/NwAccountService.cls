/**
 * Northwind demo org: business rules for Account, called from NwAccountTrigger.
 * Written as test data for Org Narrator. Not part of the Org Narrator app.
 */
public with sharing class NwAccountService {

    public static final Decimal HOT_REVENUE = 10000000;
    public static final Decimal WARM_REVENUE = 1000000;

    /** Fills in Type and Description on new or edited accounts. */
    public static void applyDefaults(List<Account> accounts) {
        for (Account acc : accounts) {
            if (acc.Type == null) {
                acc.Type = 'Prospect';
            }
            if (String.isBlank(acc.Description)) {
                acc.Description = 'Account managed by the Northwind sales team.';
            }
        }
    }

    /** Rates accounts by annual revenue. */
    public static void scoreRating(List<Account> accounts) {
        for (Account acc : accounts) {
            if (acc.AnnualRevenue == null) {
                continue;
            }
            if (acc.AnnualRevenue >= HOT_REVENUE) {
                acc.Rating = 'Hot';
            } else if (acc.AnnualRevenue >= WARM_REVENUE) {
                acc.Rating = 'Warm';
            } else {
                acc.Rating = 'Cold';
            }
        }
    }

    /** When the billing country changes, copy it to the account's contacts. */
    public static void syncContactCountry(List<Account> accounts, Map<Id, Account> oldMap) {
        Map<Id, Account> changed = new Map<Id, Account>();
        for (Account acc : accounts) {
            Account old = oldMap.get(acc.Id);
            if (acc.BillingCountry != old.BillingCountry) {
                changed.put(acc.Id, acc);
            }
        }
        if (changed.isEmpty()) {
            return;
        }
        List<Contact> contacts = [
            SELECT Id, AccountId, MailingCountry
            FROM Contact
            WHERE AccountId IN :changed.keySet()
        ];
        for (Contact con : contacts) {
            con.MailingCountry = changed.get(con.AccountId).BillingCountry;
        }
        update contacts;
    }

    /** Queues an external credit check for accounts with large revenue. */
    public static void requestCreditCheck(List<Account> accounts) {
        Set<Id> large = new Set<Id>();
        for (Account acc : accounts) {
            if (acc.AnnualRevenue != null && acc.AnnualRevenue >= WARM_REVENUE) {
                large.add(acc.Id);
            }
        }
        if (!large.isEmpty() && !System.isQueueable() && Limits.getQueueableJobs() < Limits.getLimitQueueableJobs()) {
            System.enqueueJob(new NwCreditCheckJob(large));
        }
    }
}
