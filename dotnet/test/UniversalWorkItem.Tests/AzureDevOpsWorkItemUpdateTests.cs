using System;
using System.Collections.Generic;
using System.Data;
using System.Linq;
using System.Net;
using System.Net.Http;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

#nullable disable

namespace Collaboration.WorkTracking.Connectors.AzureDevOps {

  /// <summary>
  /// Offline tests for the NON-DESTRUCTIVE update behavior of the AzureDevOpsWorkItemRepository
  /// (diff-based JSON patches, opt-in clearing, revision checks, relation de-duplication).
  /// </summary>
  [TestClass]
  public class AzureDevOpsWorkItemUpdateTests {

    private const string _Origin = "https://dev.azure.com/org";
    private const int _Id = 5;

    /// <summary>
    /// Builds the server-side state of work item 5 (revision 3).
    /// </summary>
    private static JObject CreateServerState() {

      return new JObject {
        ["id"] = _Id,
        ["rev"] = 3,
        ["fields"] = new JObject {
          ["System.Title"] = "Original title",
          ["System.State"] = "Committed",
          ["System.WorkItemType"] = "Product Backlog Item",
          ["System.TeamProject"] = "Proj",
          ["System.AreaPath"] = "Proj\\Team",
          ["System.Description"] = "<p>Rich <b>HTML</b></p>",
          ["System.Tags"] = "alpha; beta",
          ["System.AssignedTo"] = new JObject {
            ["displayName"] = "Jane Doe",
            ["uniqueName"] = "jane@contoso.com"
          },
          ["System.Rev"] = 3,
          ["System.Reason"] = "Commitment made by the team",
          ["Microsoft.VSTS.Scheduling.RemainingWork"] = 5.5,
          ["Microsoft.VSTS.Common.StackRank"] = 1000.0,
          ["Custom.Customer"] = "Contoso",
          ["Custom.Score"] = 7
        },
        ["relations"] = new JArray(
          new JObject {
            ["rel"] = "System.LinkTypes.Hierarchy-Forward",
            ["url"] = "https://dev.azure.com/org/1a2b3c4d-guid/_apis/wit/workItems/9"
          },
          new JObject {
            ["rel"] = "Hyperlink",
            ["url"] = "https://example.com/spec"
          }
        )
      };
    }

    /// <summary>
    /// Fake Azure DevOps server which answers by url (the work item state is fixed).
    /// </summary>
    private sealed class FakeServer {

      private readonly FakeAzureDevOpsHandler _Handler = new FakeAzureDevOpsHandler();
      private readonly JObject _State;

      public FakeServer(JObject state) {

        _State = state;

        _Handler.Fallback = (request) => this.Route(request);

      }

      public FakeAzureDevOpsHandler Handler {
        get {
          return _Handler;
        }
      }

      /// <summary>
      /// Returns all PATCH requests sent to the server.
      /// </summary>
      public RecordedRequest[] Patches {
        get {
          return _Handler.Requests.Where((r) => r.Method == "PATCH").ToArray();
        }
      }

      /// <summary>
      /// Returns the operations of the single PATCH request.
      /// </summary>
      public JObject[] SinglePatchOperations() {

        Assert.HasCount(1, this.Patches);

        return JArray.Parse(this.Patches[0].Body).OfType<JObject>().ToArray();
      }

      private HttpResponseMessage Route(HttpRequestMessage request) {

        string url = request.RequestUri.ToString();

        if (request.Method == HttpMethod.Get && url.Contains("/_apis/wit/fields")) {

          JObject definitions = new JObject {
            ["value"] = new JArray(
              new JObject { ["referenceName"] = "System.Rev", ["type"] = "integer", ["readOnly"] = true },
              new JObject { ["referenceName"] = "System.Reason", ["type"] = "string", ["readOnly"] = false },
              new JObject { ["referenceName"] = "Custom.Customer", ["type"] = "string", ["readOnly"] = false },
              new JObject { ["referenceName"] = "Custom.Score", ["type"] = "integer", ["readOnly"] = false },
              new JObject { ["referenceName"] = "Custom.Locked", ["type"] = "string", ["readOnly"] = true }
            )
          };

          return FakeAzureDevOpsHandler.CreateResponse(HttpStatusCode.OK, definitions.ToString());
        }

        if (request.Method == HttpMethod.Get && url.Contains("/_apis/wit/workitems/" + _Id.ToString())) {

          if (_State == null) {
            return FakeAzureDevOpsHandler.CreateResponse(HttpStatusCode.NotFound, "{}");
          }

          return FakeAzureDevOpsHandler.CreateResponse(HttpStatusCode.OK, _State.ToString());
        }

        if (request.Method == HttpMethod.Get && url.Contains("/_apis/wit/workitems/")) {
          return FakeAzureDevOpsHandler.CreateResponse(HttpStatusCode.NotFound, "{}");
        }

        if (request.Method == HttpMethod.Post && url.Contains("/_apis/wit/workitemsbatch")) {

          JArray value = new JArray();

          if (_State != null) {
            value.Add(_State.DeepClone());
          }

          return FakeAzureDevOpsHandler.CreateResponse(HttpStatusCode.OK, new JObject { ["value"] = value }.ToString());
        }

        if (request.Method == HttpMethod.Patch) {
          return FakeAzureDevOpsHandler.CreateResponse(HttpStatusCode.OK, new JObject { ["id"] = _Id }.ToString());
        }

        throw new InvalidOperationException("Unexpected request " + request.Method + " " + url);
      }

    }

    private static AzureDevOpsWorkItemRepository CreateRepository(FakeServer server) {
      return new AzureDevOpsWorkItemRepository(_Origin, "pat", "/Proj/", "Task", server.Handler);
    }

    /// <summary>
    /// Creates a work item which only addresses item 5 and contains 'empty' values for all optional fields.
    /// </summary>
    private static WorkItem CreateEmptyUpdate() {

      WorkItem entity = new WorkItem();
      entity.Origin = _Origin;
      entity.OriginRelatedId = _Id.ToString();
      entity.Title = "Original title";
      entity.BodyContent = "";
      entity.Tags = new string[0];
      entity.AssignedTo = "";
      entity.ProgressState = "";
      entity.ConcernArea = "/";
      entity.EstimatedEffort = 0;
      entity.ProgressEffort = 0;
      entity.ManualReorderedPriority = 0;
      entity.LinkedItems = new LinkedItem[0];

      return entity;
    }

    private static JObject FindOperation(JObject[] operations, string path) {
      return operations.SingleOrDefault((op) => (string)op["path"] == path && (string)op["op"] != "test");
    }

    [TestMethod]
    public void TryUpdateEntity_EmptyValues_DoNotClearAnythingAndSendNoPatch() {

      FakeServer server = new FakeServer(CreateServerState());
      WorkItem result;

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        result = repository.TryUpdateEntity(CreateEmptyUpdate());
      }

      Assert.IsNotNull(result);
      Assert.HasCount(0, server.Patches);

    }

    [TestMethod]
    public void TryUpdateEntity_ReloadedEntity_RoundTripsWithoutChanges() {

      FakeServer server = new FakeServer(CreateServerState());

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {

        WorkItem loaded = repository.GetEntitiesByKey(new WorkItemIdentity[] { new WorkItemIdentity(_Origin, "5") }).Single();

        repository.TryUpdateEntity(loaded);

      }

      Assert.HasCount(0, server.Patches);

    }

    [TestMethod]
    public void TryUpdateEntity_ChangedTitle_PatchesOnlyTitleWithRevisionTest() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.Title = "New title";

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.HasCount(2, operations);
      Assert.AreEqual("test", (string)operations[0]["op"]);
      Assert.AreEqual("/rev", (string)operations[0]["path"]);
      Assert.AreEqual(3, (int)operations[0]["value"]);
      Assert.AreEqual("add", (string)operations[1]["op"]);
      Assert.AreEqual("/fields/System.Title", (string)operations[1]["path"]);
      Assert.AreEqual("New title", (string)operations[1]["value"]);
      Assert.EndsWith("/_apis/wit/workitems/5?api-version=7.1-preview.3", server.Patches[0].Url);

    }

    [TestMethod]
    public void TryUpdateEntity_EmptyTitle_IsNeverPatched() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.Title = " ";

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.ClearableFieldNames = new string[] { "Title" };
        repository.TryUpdateEntity(entity);
      }

      Assert.HasCount(0, server.Patches);

    }

    [TestMethod]
    public void TryUpdateEntity_ClearableFieldNames_AllowExplicitClearing() {

      FakeServer server = new FakeServer(CreateServerState());

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.ClearableFieldNames = new string[] { "Tags", "System.AssignedTo", "BodyContent", "EstimatedEffort", "Custom.Customer" };
        repository.TryUpdateEntity(CreateEmptyUpdate());
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.AreEqual("remove", (string)FindOperation(operations, "/fields/System.Tags")["op"]);
      Assert.AreEqual("remove", (string)FindOperation(operations, "/fields/System.AssignedTo")["op"]);
      Assert.AreEqual("remove", (string)FindOperation(operations, "/fields/System.Description")["op"]);
      Assert.AreEqual(0, (int)FindOperation(operations, "/fields/Microsoft.VSTS.Scheduling.RemainingWork")["value"]);

      // not listed -> kept
      Assert.IsNull(FindOperation(operations, "/fields/Microsoft.VSTS.Common.StackRank"));

      // 'Custom.Customer' is clearable, but not contained in the (empty) additional fields -> kept
      Assert.IsNull(FindOperation(operations, "/fields/Custom.Customer"));

    }

    [TestMethod]
    public void TryUpdateEntity_ClearableConcernArea_ResetsToProjectRoot() {

      FakeServer server = new FakeServer(CreateServerState());

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.ClearableFieldNames = new string[] { "ConcernArea" };
        repository.TryUpdateEntity(CreateEmptyUpdate());
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.AreEqual("Proj", (string)FindOperation(operations, "/fields/System.AreaPath")["value"]);

    }

    [TestMethod]
    public void TryUpdateEntity_ChangedConcernArea_IsPatchedAsAdoPath() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.ConcernArea = "/Team/Sub/";

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.AreEqual("Proj\\Team\\Sub", (string)FindOperation(operations, "/fields/System.AreaPath")["value"]);

    }

    [TestMethod]
    public void TryUpdateEntity_SameConcernArea_IsNotPatched() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.ConcernArea = "/team/";

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      Assert.HasCount(0, server.Patches);

    }

    [TestMethod]
    public void TryUpdateEntity_SameTagsInOtherOrderAndCasing_AreNotPatched() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.Tags = new string[] { " BETA", "alpha", "beta" };

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      Assert.HasCount(0, server.Patches);

    }

    [TestMethod]
    public void TryUpdateEntity_ChangedTags_AreNormalizedAndPatched() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.Tags = new string[] { "alpha", " gamma ", "", "GAMMA" };

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.AreEqual("alpha; gamma", (string)FindOperation(operations, "/fields/System.Tags")["value"]);

    }

    [TestMethod]
    public void TryUpdateEntity_SameAssigneeByDisplayOrUniqueName_IsNotPatched() {

      string[] identities = new string[] { "Jane Doe", "jane@contoso.com", "Jane Doe <jane@contoso.com>" };

      foreach (string identity in identities) {

        FakeServer server = new FakeServer(CreateServerState());

        WorkItem entity = CreateEmptyUpdate();
        entity.AssignedTo = identity;

        using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
          repository.TryUpdateEntity(entity);
        }

        Assert.HasCount(0, server.Patches, identity);

      }

    }

    [TestMethod]
    public void TryUpdateEntity_OtherAssignee_IsPatched() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.AssignedTo = "john@contoso.com";

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.AreEqual("john@contoso.com", (string)FindOperation(operations, "/fields/System.AssignedTo")["value"]);

    }

    [TestMethod]
    public void TryUpdateEntity_RootStateOfCurrentState_KeepsConcreteState() {

      string[] equivalentStates = new string[] { "Working", "working", "Working.Committed", "Committed" };

      foreach (string state in equivalentStates) {

        FakeServer server = new FakeServer(CreateServerState());

        WorkItem entity = CreateEmptyUpdate();
        entity.ProgressState = state;

        using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
          repository.TryUpdateEntity(entity);
        }

        Assert.HasCount(0, server.Patches, state);

      }

    }

    [TestMethod]
    public void TryUpdateEntity_OtherState_IsPatched() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.ProgressState = "Done";

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.AreEqual("Closed", (string)FindOperation(operations, "/fields/System.State")["value"]);

    }

    [TestMethod]
    public void TryUpdateEntity_PlainTextBody_IsHtmlEncoded() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.BodyContent = "a < b\nline 2";
      entity.BodyContentMimetype = "text/plain";

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.AreEqual("a &lt; b<br/>line 2", (string)FindOperation(operations, "/fields/System.Description")["value"]);

    }

    [TestMethod]
    public void TryUpdateEntity_SameHtmlBody_IsNotPatched() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.BodyContent = "<p>Rich <b>HTML</b></p>";
      entity.BodyContentMimetype = "text/html";

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      Assert.HasCount(0, server.Patches);

    }

    [TestMethod]
    public void TryUpdateEntity_Numbers_AreComparedAfterRounding() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();

      // server value 5.5 is read as 6 -> writing 6 back must not destroy the fraction
      entity.EstimatedEffort = 6;
      entity.ManualReorderedPriority = 1000;
      entity.ProgressEffort = 2;

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.IsNull(FindOperation(operations, "/fields/Microsoft.VSTS.Scheduling.RemainingWork"));
      Assert.IsNull(FindOperation(operations, "/fields/Microsoft.VSTS.Common.StackRank"));
      Assert.AreEqual(2, (int)FindOperation(operations, "/fields/Microsoft.VSTS.Scheduling.CompletedWork")["value"]);

    }

    [TestMethod]
    public void TryUpdateEntity_AdditionalFields_OnlyChangedWritableValuesArePatched() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.SetField("Custom.Customer", "Contoso");
      entity.SetField("Custom.Score", 8);
      entity.SetField("Custom.Locked", "x");
      entity.SetField("System.Reason", "Commitment made by the team");
      entity.SetField("Custom.New", "fresh");
      entity.SetField("not a reference name", "ignored");

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.IsNull(FindOperation(operations, "/fields/Custom.Customer"));
      Assert.IsNull(FindOperation(operations, "/fields/Custom.Locked"));
      Assert.IsNull(FindOperation(operations, "/fields/System.Reason"));
      Assert.AreEqual(8, (int)FindOperation(operations, "/fields/Custom.Score")["value"]);
      Assert.AreEqual("fresh", (string)FindOperation(operations, "/fields/Custom.New")["value"]);
      Assert.HasCount(3, operations);

    }

    [TestMethod]
    public void TryUpdateEntity_EmptyAdditionalField_ClearsOnlyIfClearable() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.SetField("Custom.Customer", "");

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      Assert.HasCount(0, server.Patches);

      FakeServer clearingServer = new FakeServer(CreateServerState());

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(clearingServer)) {
        repository.ClearableFieldNames = new string[] { "custom.customer" };
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = clearingServer.SinglePatchOperations();

      Assert.AreEqual("remove", (string)FindOperation(operations, "/fields/Custom.Customer")["op"]);

    }

    [TestMethod]
    public void TryUpdateEntity_ExistingRelations_AreNotDuplicated() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.LinkedItems = new LinkedItem[] {
        new LinkedItem { LinkType = "Child", Origin = _Origin, Target = "9" },
        new LinkedItem { LinkType = "Hyperlink", Origin = "Hyperlink", Target = "https://example.com/spec" },
        new LinkedItem { LinkType = "Related", Origin = _Origin, Target = "10" },
        new LinkedItem { LinkType = "Related", Origin = _Origin, Target = "10" }
      };

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = server.SinglePatchOperations();
      JObject[] relationOperations = operations.Where((op) => (string)op["path"] == "/relations/-").ToArray();

      Assert.HasCount(1, relationOperations);
      Assert.AreEqual("System.LinkTypes.Related", (string)relationOperations[0]["value"]["rel"]);
      Assert.EndsWith("/_apis/wit/workItems/10", (string)relationOperations[0]["value"]["url"]);

    }

    [TestMethod]
    public void TryUpdateEntity_MatchingExpectedRevision_IsUsedForTest() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.Title = "Changed";
      entity.SetField("System.Rev", 3);

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryUpdateEntity(entity);
      }

      JObject[] operations = server.SinglePatchOperations();

      Assert.AreEqual(3, (int)operations.Single((op) => (string)op["op"] == "test")["value"]);
      Assert.IsNull(FindOperation(operations, "/fields/System.Rev"));

    }

    [TestMethod]
    public void TryUpdateEntity_OutdatedRevision_ThrowsConcurrencyExceptionWithoutPatch() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.Title = "Changed";
      entity.SetField("System.Rev", 2);

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {

        DBConcurrencyException ex = Assert.ThrowsExactly<DBConcurrencyException>(() => repository.TryUpdateEntity(entity));

        Assert.Contains("revision 2", ex.Message);

      }

      Assert.HasCount(0, server.Patches);

    }

    [TestMethod]
    public void TryUpdateEntity_NotExisting_ReturnsNullWithoutPatch() {

      FakeServer server = new FakeServer(null);

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        Assert.IsNull(repository.TryUpdateEntity(CreateEmptyUpdate()));
      }

      Assert.HasCount(0, server.Patches);

    }

    [TestMethod]
    public void TryUpdateEntity_MissingId_Throws() {

      FakeServer server = new FakeServer(CreateServerState());

      WorkItem entity = CreateEmptyUpdate();
      entity.OriginRelatedId = "";

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        Assert.ThrowsExactly<ArgumentException>(() => repository.TryUpdateEntity(entity));
      }

    }

    [TestMethod]
    public void AddOrUpdateEntity_NotExistingId_ThrowsWithoutCreating() {

      FakeServer server = new FakeServer(null);

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        Assert.ThrowsExactly<NotSupportedException>(() => repository.AddOrUpdateEntity(CreateEmptyUpdate()));
      }

      Assert.HasCount(0, server.Patches);

    }

    [TestMethod]
    public void TryUpdateEntityFields_GivenEmptyField_IsCleared_OthersAreKept() {

      FakeServer server = new FakeServer(CreateServerState());
      Dictionary<string, object> result;

      Dictionary<string, object> fields = new Dictionary<string, object> {
        ["OriginRelatedId"] = "5",
        ["Tags"] = new string[0],
        ["Title"] = "Renamed"
      };

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        result = repository.TryUpdateEntityFields(fields);
      }

      Assert.IsNotNull(result);

      JObject[] operations = server.SinglePatchOperations();

      Assert.AreEqual("remove", (string)FindOperation(operations, "/fields/System.Tags")["op"]);
      Assert.AreEqual("Renamed", (string)FindOperation(operations, "/fields/System.Title")["value"]);
      Assert.HasCount(3, operations);

    }

    [TestMethod]
    public void TryUpdateEntityFields_NotExisting_ReturnsNull() {

      FakeServer server = new FakeServer(null);

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {

        Dictionary<string, object> result = repository.TryUpdateEntityFields(new Dictionary<string, object> { ["OriginRelatedId"] = "5", ["Title"] = "x" });

        Assert.IsNull(result);

      }

      Assert.HasCount(0, server.Patches);

    }

    [TestMethod]
    public void AddOrUpdateEntityFields_NotExistingId_CreatesNewItem() {

      FakeServer server = new FakeServer(null);

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.AddOrUpdateEntityFields(new Dictionary<string, object> { ["OriginRelatedId"] = "77", ["Title"] = "Created" });
      }

      Assert.HasCount(1, server.Patches);
      Assert.Contains("/Proj/_apis/wit/workitems/$Task", server.Patches[0].Url);

      JArray patch = JArray.Parse(server.Patches[0].Body);

      Assert.IsFalse(patch.Any((op) => (string)op["op"] == "test"));
      Assert.AreEqual("Created", (string)patch.Single((op) => (string)op["path"] == "/fields/System.Title")["value"]);

    }

    [TestMethod]
    public void Create_OmitsEmptyValues() {

      FakeServer server = new FakeServer(null);

      WorkItem entity = CreateEmptyUpdate();
      entity.OriginRelatedId = "";
      entity.Title = "Only title";

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(server)) {
        repository.TryAddEntity(entity);
      }

      JArray patch = JArray.Parse(server.Patches[0].Body);

      Assert.HasCount(1, patch);
      Assert.AreEqual("/fields/System.Title", (string)patch[0]["path"]);

    }

    [TestMethod]
    public void ClearableFieldNames_NullIsTreatedAsEmpty() {

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(new FakeServer(null))) {

        repository.ClearableFieldNames = null;

        Assert.IsNotNull(repository.ClearableFieldNames);
        Assert.HasCount(0, repository.ClearableFieldNames);

      }

    }

    [TestMethod]
    public void BuildRelationKey_ComparesWorkItemLinksByTargetId() {

      string a = AzureDevOpsWorkItemRepository.BuildRelationKey("System.LinkTypes.Related", "https://dev.azure.com/org/_apis/wit/workItems/10");
      string b = AzureDevOpsWorkItemRepository.BuildRelationKey("system.linktypes.related", "https://dev.azure.com/org/guid/_apis/wit/workitems/10/");
      string c = AzureDevOpsWorkItemRepository.BuildRelationKey("Hyperlink", "https://example.com/10");

      Assert.AreEqual(a, b);
      Assert.AreNotEqual(a, c);

    }

    [TestMethod]
    public void ConvertBodyContentToAdoHtml_HandlesMimetypes() {

      Assert.AreEqual("<b>x</b>", AzureDevOpsWorkItemRepository.ConvertBodyContentToAdoHtml("<b>x</b>", "text/html"));
      Assert.AreEqual("&lt;b&gt;x&lt;/b&gt;", AzureDevOpsWorkItemRepository.ConvertBodyContentToAdoHtml("<b>x</b>", "text/plain"));
      Assert.AreEqual("a<br/>b<br/>c", AzureDevOpsWorkItemRepository.ConvertBodyContentToAdoHtml("a\r\nb\nc", null));
      Assert.AreEqual("", AzureDevOpsWorkItemRepository.ConvertBodyContentToAdoHtml(null, "text/html"));

    }

    [TestMethod]
    public void IsEquivalentState_RespectsRootAndConcreteStates() {

      Assert.IsTrue(AzureDevOpsWorkItemRepository.IsEquivalentState("Working", "Committed"));
      Assert.IsTrue(AzureDevOpsWorkItemRepository.IsEquivalentState("Working.Committed", "committed"));
      Assert.IsTrue(AzureDevOpsWorkItemRepository.IsEquivalentState("Done", "Closed"));
      Assert.IsTrue(AzureDevOpsWorkItemRepository.IsEquivalentState("Done", "Done"));
      Assert.IsFalse(AzureDevOpsWorkItemRepository.IsEquivalentState("Working.Active", "Committed"));
      Assert.IsFalse(AzureDevOpsWorkItemRepository.IsEquivalentState("Done", "Active"));
      Assert.IsFalse(AzureDevOpsWorkItemRepository.IsEquivalentState("New", ""));

    }

  }

}
