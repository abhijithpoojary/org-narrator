/**
 * Optional, opt-in: rewrites the facts of a business-guide journey as a short paragraph, with
 * Einstein (Salesforce's own generative AI, via the Models API). It runs inside Salesforce's trust
 * boundary; nothing goes to an Org Narrator server.
 *
 * Only the extracted facts are sent: business sentences the rule-based guide already wrote (labels,
 * values, messages), never code. The page asks the user before calling this (hard rule 4).
 * Every call runs OrgNarratorController.checkAccess() first.
 *
 * The Models API call itself lives in the Einstein add-on (einstein/ folder, class
 * OrgNarratorEinsteinModels), found at runtime with Type.forName. So this package has no
 * compile-time dependency on Einstein and installs in orgs without it; there, isAvailable() is false
 * and the page hides its Einstein buttons.
 */
@NamespaceAccessible
public with sharing class OrgNarratorEinstein {

    @TestVisible private static final Integer MAX_ITEMS = 5;
    @TestVisible private static final Integer MAX_FACTS_LENGTH = 6000;
    @TestVisible private static String addOnClass = 'OrgNarratorEinsteinModels'; // settable in tests

    @TestVisible
    private static final String INSTRUCTIONS =
        'You explain a Salesforce org to its business users. Rewrite the facts below as one short paragraph '
        + '(2 to 4 sentences) in plain, friendly business English, speaking to the user as "you". '
        + 'Use only the facts given: do not add steps, reasons, people or numbers that are not in them. '
        + 'Do not mention Apex, triggers, flows, code, objects, fields or API names; use the business words in the facts. '
        + 'Keep any quoted messages and values exactly as written. Write in a calm, factual tone: no exclamation marks, '
        + 'no marketing words. Reply with the paragraph only.\n\nFacts:\n';

    // Object story (admins): one automation card, and the whole save of an object
    @TestVisible
    private static final String AUTOMATION_INSTRUCTIONS =
        'You explain Salesforce automation to an admin who is new to this org. Rewrite the facts below about one '
        + 'automation as 2 or 3 sentences of plain English: what it is for, when it runs and what it changes. '
        + 'Use only the facts given: do not add steps, reasons or values that are not in them. Use field and object '
        + 'labels as written; do not quote code. Keep quoted messages and values exactly. Calm, factual tone, '
        + 'no exclamation marks. Reply with the sentences only.\n\nFacts:\n';

    @TestVisible
    private static final String OBJECT_INSTRUCTIONS =
        'You explain to an admin who is new to this Salesforce org what happens when one kind of record is saved. '
        + 'Using only the facts below, write one paragraph of 3 to 5 sentences: the main things that happen, in the '
        + 'order they run, and any warning given. Do not add anything that is not in the facts; do not quote code. '
        + 'Calm, factual tone, no exclamation marks. Reply with the paragraph only.\n\nFacts:\n';

    private static final Map<String, String> STYLES = new Map<String, String>{
        'journey' => INSTRUCTIONS, 'automation' => AUTOMATION_INSTRUCTIONS, 'object' => OBJECT_INSTRUCTIONS
    };

    /** The model call: the Einstein add-on implements it; tests use a fake (the Models API can't run in a test). */
    @NamespaceAccessible
    public interface Writer {
        String write(String prompt);
    }

    @TestVisible
    private static Writer writer;
    private static Boolean looked = false;

    /** The add-on's writer, or null when the Einstein add-on isn't installed. */
    private static Writer currentWriter() {
        if (writer == null && !looked) {
            looked = true;
            Type t = Type.forName(addOnClass);
            Object instance = t == null ? null : t.newInstance();
            if (instance instanceof Writer) {
                writer = (Writer) instance;
            }
        }
        return writer;
    }

    /** Whether Einstein can be used here: the add-on is installed. */
    public static Boolean isAvailable() {
        return currentWriter() != null;
    }

    public class Result {
        @AuraEnabled public String text;
        @AuraEnabled public String error;
    }

    /** One paragraph per journey's facts (business guide), at most MAX_ITEMS per call. */
    @AuraEnabled
    public static List<Result> polish(List<String> facts) {
        return polishAs(facts, 'journey');
    }

    /**
     * The same, for a given audience: 'journey' (business users), 'automation' (one Object story
     * card, for admins) or 'object' (the whole save of an object, for admins).
     */
    @AuraEnabled
    public static List<Result> polishAs(List<String> facts, String style) {
        OrgNarratorController.checkAccess();
        String instructions = STYLES.get(style == null ? 'journey' : style);
        if (instructions == null) {
            throw OrgNarratorController.fail('Unknown style: ' + style);
        }
        List<Result> out = new List<Result>();
        if (facts == null) {
            return out;
        }
        if (facts.size() > MAX_ITEMS) {
            throw OrgNarratorController.fail('Ask for at most ' + MAX_ITEMS + ' journeys at a time.');
        }
        Writer w = currentWriter();
        if (w == null) {
            throw OrgNarratorController.fail('The Org Narrator Einstein add-on isn\'t installed in this org.');
        }
        for (String f : facts) {
            Result r = new Result();
            if (String.isBlank(f)) {
                r.error = 'No facts to write from.';
            } else {
                try {
                    String text = w.write(instructions + f.left(MAX_FACTS_LENGTH));
                    if (String.isBlank(text)) {
                        r.error = 'Einstein returned nothing.';
                    } else {
                        r.text = text.trim();
                    }
                } catch (Exception e) {
                    r.error = 'Einstein could not write this: ' + e.getMessage();
                }
            }
            out.add(r);
        }
        return out;
    }

}
