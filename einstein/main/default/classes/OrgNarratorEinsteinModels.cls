/**
 * Org Narrator's Einstein add-on: the only class that uses the Einstein Models API (aiplatform).
 *
 * It lives in its own package directory (einstein/), so the main package has no compile-time
 * dependency on Einstein generative AI and installs in any org. OrgNarratorEinstein finds this class
 * at runtime with Type.forName; when it isn't installed, the Einstein buttons are hidden.
 *
 * Access checks and the opt-in happen in OrgNarratorEinstein before write() is called.
 */
@NamespaceAccessible
public with sharing class OrgNarratorEinsteinModels implements OrgNarratorEinstein.Writer {

    @TestVisible private static final String MODEL = 'sfdc_ai__DefaultGPT4Omni';

    @NamespaceAccessible
    public String write(String prompt) {
        // The one line Apex tests can't run: the Models API refuses calls inside a test
        return readResponse(new aiplatform.ModelsAPI().createGenerations(buildRequest(prompt)));
    }

    @TestVisible
    private static aiplatform.ModelsAPI.createGenerations_Request buildRequest(String prompt) {
        aiplatform.ModelsAPI.createGenerations_Request request = new aiplatform.ModelsAPI.createGenerations_Request();
        request.modelName = MODEL;
        aiplatform.ModelsAPI_GenerationRequest body = new aiplatform.ModelsAPI_GenerationRequest();
        body.prompt = prompt;
        request.body = body;
        return request;
    }

    @TestVisible
    private static String readResponse(aiplatform.ModelsAPI.createGenerations_Response response) {
        if (response == null || response.Code200 == null || response.Code200.generation == null) {
            return null;
        }
        return response.Code200.generation.generatedText;
    }
}
