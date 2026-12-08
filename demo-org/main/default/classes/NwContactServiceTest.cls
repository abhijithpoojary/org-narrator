@IsTest
private class NwContactServiceTest {

    @IsTest
    static void normalizesNamesAndEmail() {
        Contact con = new Contact(FirstName = '  Jane ', LastName = '  Doe  ', Title = ' CFO', Email = 'Jane.Doe@Example.COM');
        insert con;

        Contact saved = [SELECT FirstName, LastName, Title, Email FROM Contact WHERE Id = :con.Id];
        Assert.areEqual('Jane', saved.FirstName);
        Assert.areEqual('Doe', saved.LastName);
        Assert.areEqual('CFO', saved.Title);
        Assert.areEqual('jane.doe@example.com', saved.Email);
    }

    @IsTest
    static void linksNewContactToAccountByEmailDomain() {
        Account acc = new Account(Name = 'Northwind', Website = 'www.northwind-demo.com');
        insert acc;

        Contact matched = new Contact(LastName = 'Fuller', Email = 'andrew@northwind-demo.com');
        Contact unmatched = new Contact(LastName = 'Smith', Email = 'sam@nowhere-demo.com');
        insert new List<Contact>{ matched, unmatched };

        Assert.areEqual(acc.Id, [SELECT AccountId FROM Contact WHERE Id = :matched.Id].AccountId);
        Assert.isNull([SELECT AccountId FROM Contact WHERE Id = :unmatched.Id].AccountId);
    }
}
