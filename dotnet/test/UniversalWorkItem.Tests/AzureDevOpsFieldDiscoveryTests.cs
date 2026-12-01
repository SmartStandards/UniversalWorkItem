using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using Microsoft.VisualStudio.TestTools.UnitTesting;

#nullable disable

namespace Collaboration.WorkTracking.Connectors.AzureDevOps {

  [TestClass]
  public class AzureDevOpsFieldDiscoveryTests {

    private const string _OrganizationFieldsJson = @"{
      ""value"": [
        { ""referenceName"": ""Custom.Severity"", ""type"": ""string"", ""readOnly"": false },
        { ""referenceName"": ""Custom.Points"", ""type"": ""integer"", ""readOnly"": false },
        { ""referenceName"": ""System.Reason"", ""type"": ""string"", ""readOnly"": false },
        { ""referenceName"": ""System.BoardColumn"", ""type"": ""string"", ""readOnly"": true },
        { ""referenceName"": ""System.Title"", ""type"": ""string"", ""readOnly"": false }
      ]
    }";

    private const string _TypeFieldsJson = @"{
      ""value"": [
        { ""referenceName"": ""System.Title"", ""name"": ""Title"", ""allowedValues"": [] },
        { ""referenceName"": ""Custom.Severity"", ""name"": ""Severity"", ""allowedValues"": [ ""1 - Critical"", ""2 - High"", ""3 - Medium"" ] },
        { ""referenceName"": ""Custom.Points"", ""name"": """", ""allowedValues"": [ 1, 2, 3, 5, 8 ] },
        { ""referenceName"": ""System.Reason"", ""name"": ""Reason"" },
        { ""referenceName"": ""System.BoardColumn"", ""name"": ""Board Column"" }
      ]
    }";

    /// <summary>
    /// Creates a repository whose fake handler answers the two metadata endpoints by url.
    /// </summary>
    private static AzureDevOpsWorkItemRepository CreateRepository(FakeAzureDevOpsHandler handler) {

      handler.Fallback = (request) => {

        string url = request.RequestUri.ToString();

        if (url.Contains("/_apis/wit/workitemtypes/")) {
          return FakeAzureDevOpsHandler.CreateResponse(HttpStatusCode.OK, _TypeFieldsJson);
        }

        if (url.Contains("/_apis/wit/fields")) {
          return FakeAzureDevOpsHandler.CreateResponse(HttpStatusCode.OK, _OrganizationFieldsJson);
        }

        return FakeAzureDevOpsHandler.CreateResponse(HttpStatusCode.NotFound, "{ \"message\": \"unexpected\" }");
      };

      return new AzureDevOpsWorkItemRepository("https://dev.azure.com/MyOrg", "pat", "MyProject", "Bug", handler);
    }

    [TestMethod]
    public void GetFieldDefinitions_QueriesTheFieldsOfTheDefaultWorkItemTypeWithAllowedValues() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {
        repository.GetFieldDefinitions();
      }

      Assert.IsTrue(
        handler.Requests.Any((request) =>
          request.Url.Contains("/MyProject/_apis/wit/workitemtypes/Bug/fields") && request.Url.Contains("$expand=allowedValues")
        ),
        "The work item type fields must be requested: " + string.Join(" | ", handler.Requests.Select((request) => request.Url))
      );
    }

    [TestMethod]
    public void GetFieldDefinitions_ExcludesFieldsMappedToUniversalProperties() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      AzureDevOpsFieldInfo[] fields;

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {
        fields = repository.GetFieldDefinitions();
      }

      Assert.IsFalse(fields.Any((field) => field.ReferenceName == "System.Title"));
      Assert.AreEqual(4, fields.Length);
    }

    [TestMethod]
    public void GetFieldDefinitions_ReturnsLabelsTypesAndAllowedValues() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      AzureDevOpsFieldInfo[] fields;

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {
        fields = repository.GetFieldDefinitions();
      }

      AzureDevOpsFieldInfo severity = fields.Single((field) => field.ReferenceName == "Custom.Severity");
      Assert.AreEqual("Severity", severity.DisplayName);
      Assert.AreEqual("string", severity.AdoType);
      CollectionAssert.AreEqual(new string[] { "1 - Critical", "2 - High", "3 - Medium" }, severity.AllowedValues);

      AzureDevOpsFieldInfo points = fields.Single((field) => field.ReferenceName == "Custom.Points");
      Assert.AreEqual("Custom.Points", points.DisplayName, "An empty display name falls back to the reference name.");
      Assert.AreEqual("integer", points.AdoType);
      CollectionAssert.AreEqual(new string[] { "1", "2", "3", "5", "8" }, points.AllowedValues);

      AzureDevOpsFieldInfo reason = fields.Single((field) => field.ReferenceName == "System.Reason");
      Assert.AreEqual(0, reason.AllowedValues.Length);
    }

    [TestMethod]
    public void GetFieldDefinitions_ReportsWriteability() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      AzureDevOpsFieldInfo[] fields;

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {
        fields = repository.GetFieldDefinitions();
      }

      Assert.IsTrue(fields.Single((field) => field.ReferenceName == "Custom.Severity").IsWritable);
      Assert.IsFalse(fields.Single((field) => field.ReferenceName == "System.BoardColumn").IsWritable, "read-only in ADO");
    }

    [TestMethod]
    public void GetFieldDefinitions_ThrowsIfAzureDevOpsRejectsTheRequest() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Fallback = (request) => FakeAzureDevOpsHandler.CreateResponse(HttpStatusCode.Unauthorized, "{ \"message\": \"denied\" }");

      using (AzureDevOpsWorkItemRepository repository = new AzureDevOpsWorkItemRepository(
        "https://dev.azure.com/MyOrg", "pat", "MyProject", "Bug", handler
      )) {

        bool thrown = false;

        try {
          repository.GetFieldDefinitions();
        }
        catch (InvalidOperationException) {
          thrown = true;
        }
        catch (HttpRequestException) {
          thrown = true;
        }

        Assert.IsTrue(thrown);
      }

    }

  }

}
