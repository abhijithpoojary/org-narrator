/**
 * Northwind demo org: data-quality rules for Contact, called from NwContactTrigger.
 */
public with sharing class NwContactService {

    private static final List<String> TEXT_FIELDS = new List<String>{ 'FirstName', 'LastName', 'Title' };

    /** Trims spaces from text fields and lower-cases the email address. */
    public static void normalize(List<Contact> contacts) {
        for (Contact con : contacts) {
            for (String fieldName : TEXT_FIELDS) {
                Object value = con.get(fieldName);
                if (value instanceof String) {
                    con.put(fieldName, ((String) value).trim());
                }
            }
            if (con.Email != null) {
                con.Email = con.Email.toLowerCase();
            }
        }
    }

    /** New contacts without an account are linked to the account whose website matches their email domain. */
    public static void matchAccountByDomain(List<Contact> contacts) {
        Map<String, List<Contact>> byDomain = new Map<String, List<Contact>>();
        for (Contact con : contacts) {
            if (con.AccountId == null && con.Email != null && con.Email.contains('@')) {
                String domain = con.Email.substringAfter('@').toLowerCase();
                if (!byDomain.containsKey(domain)) {
                    byDomain.put(domain, new List<Contact>());
                }
                byDomain.get(domain).add(con);
            }
        }
        if (byDomain.isEmpty()) {
            return;
        }
        Set<String> sites = new Set<String>();
        for (String domain : byDomain.keySet()) {
            sites.add(domain);
            sites.add('www.' + domain);
            sites.add('https://www.' + domain);
        }
        for (Account acc : [SELECT Id, Website FROM Account WHERE Website IN :sites]) {
            String domain = acc.Website.toLowerCase().removeStart('https://').removeStart('www.');
            if (byDomain.containsKey(domain)) {
                for (Contact con : byDomain.get(domain)) {
                    con.AccountId = acc.Id;
                }
            }
        }
    }
}
