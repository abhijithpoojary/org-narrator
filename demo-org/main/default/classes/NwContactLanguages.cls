/**
 * Northwind demo: finds contacts who speak a language. The field is named only inside the query
 * text (dynamic SOQL), which is the case Org Narrator's Field Story marks as "Only in text":
 * Salesforce would let the field be deleted, and this query would then fail when it runs.
 */
public with sharing class NwContactLanguages {
    public static List<Contact> speakers(String language) {
        String pattern = '%' + language + '%';
        return Database.query('SELECT Id, LastName FROM Contact WHERE Languages__c LIKE :pattern WITH USER_MODE');
    }
}
