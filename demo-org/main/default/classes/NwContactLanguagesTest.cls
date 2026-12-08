@IsTest
private class NwContactLanguagesTest {
    @IsTest
    static void findsContactsBySpokenLanguage() {
        // The field is set by name (text), so this test, like the class, only mentions it in text
        Contact speaker = new Contact(LastName = 'Speaker');
        speaker.put('Languages__c', 'German; English');
        Contact other = new Contact(LastName = 'Other');
        other.put('Languages__c', 'French');
        insert new List<Contact>{ speaker, other };

        Test.startTest();
        List<Contact> found = NwContactLanguages.speakers('German');
        Test.stopTest();

        Assert.areEqual(1, found.size());
        Assert.areEqual(speaker.Id, found[0].Id);
    }
}
