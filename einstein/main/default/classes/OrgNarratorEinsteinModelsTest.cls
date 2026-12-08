@IsTest
private class OrgNarratorEinsteinModelsTest {

    @IsTest
    static void buildsTheRequestForTheDefaultModel() {
        aiplatform.ModelsAPI.createGenerations_Request request = OrgNarratorEinsteinModels.buildRequest('Facts: a Case is created.');
        Assert.areEqual(OrgNarratorEinsteinModels.MODEL, request.modelName);
        Assert.areEqual('Facts: a Case is created.', request.body.prompt);
    }

    @IsTest
    static void readsTheGeneratedText() {
        aiplatform.ModelsAPI.createGenerations_Response response = (aiplatform.ModelsAPI.createGenerations_Response) JSON.deserialize(
            '{"Code200":{"generation":{"generatedText":"When you create a Case, a task is added."}}}',
            aiplatform.ModelsAPI.createGenerations_Response.class
        );
        Assert.areEqual('When you create a Case, a task is added.', OrgNarratorEinsteinModels.readResponse(response));
    }

    @IsTest
    static void anEmptyAnswerGivesNull() {
        Assert.isNull(OrgNarratorEinsteinModels.readResponse(null));
        Assert.isNull(OrgNarratorEinsteinModels.readResponse(new aiplatform.ModelsAPI.createGenerations_Response()));
    }

    @IsTest
    static void isFoundByTheMainPackage() {
        Assert.isTrue(OrgNarratorEinstein.isAvailable(), 'OrgNarratorEinstein finds this add-on with Type.forName');
    }
}
