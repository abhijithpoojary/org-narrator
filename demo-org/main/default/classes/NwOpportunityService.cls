/**
 * Northwind demo org: sales rules for Opportunity, called from NwOpportunityTrigger.
 */
public with sharing class NwOpportunityService {

    public static final Decimal LARGE_DEAL = 500000;

    /** Keeps Probability in line with the sales stage. */
    public static void setProbabilityFromStage(List<Opportunity> opps) {
        for (Opportunity opp : opps) {
            if (opp.StageName == 'Prospecting') {
                opp.Probability = 10;
            } else if (opp.StageName == 'Negotiation/Review') {
                opp.Probability = 80;
            } else if (opp.StageName == 'Closed Lost') {
                opp.Probability = 0;
            }
        }
    }

    /** Opens an onboarding case when a deal is won. */
    public static void createOnboardingCases(List<Opportunity> opps, Map<Id, Opportunity> oldMap) {
        List<Case> cases = new List<Case>();
        for (Opportunity opp : opps) {
            Boolean justWon = opp.StageName == 'Closed Won'
                && (oldMap == null || oldMap.get(opp.Id).StageName != 'Closed Won');
            if (justWon) {
                cases.add(new Case(
                    Subject = 'Onboard new customer: ' + opp.Name,
                    AccountId = opp.AccountId,
                    Origin = 'Web',
                    Priority = 'Medium',
                    Status = 'New'
                ));
            }
        }
        if (!cases.isEmpty()) {
            insert cases;
        }
    }

    /** Emails the running user (standing in for the sales director) about large deals that were just won. */
    public static void notifyLargeDeals(List<Opportunity> opps, Map<Id, Opportunity> oldMap) {
        List<Messaging.SingleEmailMessage> emails = new List<Messaging.SingleEmailMessage>();
        for (Opportunity opp : opps) {
            Opportunity old = oldMap.get(opp.Id);
            if (opp.StageName == 'Closed Won' && old.StageName != 'Closed Won'
                    && opp.Amount != null && opp.Amount >= LARGE_DEAL) {
                Messaging.SingleEmailMessage mail = new Messaging.SingleEmailMessage();
                mail.setTargetObjectId(UserInfo.getUserId());
                mail.setSaveAsActivity(false);
                mail.setSubject('Large deal won: ' + opp.Name);
                mail.setPlainTextBody('Amount: ' + opp.Amount);
                emails.add(mail);
            }
        }
        if (!emails.isEmpty()) {
            try {
                Messaging.sendEmail(emails);
            } catch (EmailException e) {
                // Dev orgs often have email deliverability set to "System email only".
                System.debug(LoggingLevel.WARN, 'Large deal email not sent: ' + e.getMessage());
            }
        }
    }
}
