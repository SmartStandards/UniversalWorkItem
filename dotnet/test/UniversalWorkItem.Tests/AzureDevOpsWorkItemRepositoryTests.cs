using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Linq;
using System.Net;
using System.Net.Http;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

#nullable disable

namespace Collaboration.WorkTracking.Connectors.AzureDevOps {

  /// <summary>
  /// Offline tests for the AzureDevOpsWorkItemRepository (HTTP traffic is simulated by the FakeAzureDevOpsHandler).
  /// </summary>
  [TestClass]
  public class AzureDevOpsWorkItemRepositoryTests {

    private const string _Origin = "https://dev.azure.com/org";

    /// <summary>
    /// Creates a repository for the project 'Proj' which uses the given fake handler.
    /// </summary>
    private static AzureDevOpsWorkItemRepository CreateRepository(FakeAzureDevOpsHandler handler) {
      return new AzureDevOpsWorkItemRepository(_Origin, "pat", "/Proj/", "Task", handler);
    }

    /// <summary>
    /// Builds a minimal Azure DevOps work item JSON document.
    /// </summary>
    private static JObject CreateAdoWorkItem(int id, string title, string state) {
      return new JObject {
        ["id"] = id,
        ["fields"] = new JObject {
          ["System.Title"] = title,
          ["System.State"] = state,
          ["System.WorkItemType"] = "Bug",
          ["System.TeamProject"] = "Proj",
          ["System.AreaPath"] = "Proj\\Team"
        }
      };
    }

    private static string Json(JToken token) {
      return token.ToString(Newtonsoft.Json.Formatting.None);
    }

    [TestMethod]
    public void ContainsKey_ExistingItem_ReturnsTrue() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.OK, "{\"id\":42}");

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        Assert.IsTrue(repository.ContainsKey(new WorkItemIdentity(_Origin, "42")));

      }

      Assert.StartsWith("https://dev.azure.com/org/_apis/wit/workitems/42?", handler.Requests[0].Url);

    }

    [TestMethod]
    public void ContainsKey_NotFound_ReturnsFalse() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.NotFound, "{}");

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        Assert.IsFalse(repository.ContainsKey(new WorkItemIdentity(_Origin, "42")));

      }

    }

    [TestMethod]
    public void ContainsKey_InvalidKeys_ReturnFalseWithoutRequest() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        Assert.IsFalse(repository.ContainsKey(null));
        Assert.IsFalse(repository.ContainsKey(new WorkItemIdentity(_Origin, "")));
        Assert.IsFalse(repository.ContainsKey(new WorkItemIdentity(_Origin, "abc")));
        Assert.IsFalse(repository.ContainsKey(new WorkItemIdentity(_Origin, "-5")));
        Assert.IsFalse(repository.ContainsKey(new WorkItemIdentity(_Origin, "1/../2")));

      }

      Assert.AreEqual(0, handler.Requests.Count);

    }

    [TestMethod]
    public void ContainsKey_AuthenticationFailure_IsThrownInsteadOfNotFound() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.Unauthorized, "{\"message\":\"bad pat\"}");

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        AzureDevOpsApiException ex = Assert.ThrowsExactly<AzureDevOpsApiException>(
          () => repository.ContainsKey(new WorkItemIdentity(_Origin, "42"))
        );

        Assert.AreEqual(HttpStatusCode.Unauthorized, ex.StatusCode);

      }

    }

    [TestMethod]
    public void TryAddEntity_ExistingId_ReturnsNull() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.OK, "{\"id\":7}");

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        WorkItem entity = new WorkItem();
        entity.OriginRelatedId = "7";
        entity.Title = "duplicate";

        Assert.IsNull(repository.TryAddEntity(entity));

      }

      Assert.AreEqual(1, handler.Requests.Count);
      Assert.AreEqual("GET", handler.Requests[0].Method);

    }

    [TestMethod]
    public void TryAddEntity_NotExistingGivenId_Throws() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.NotFound, "{}");

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        WorkItem entity = new WorkItem();
        entity.OriginRelatedId = "999";
        entity.Title = "x";

        Assert.ThrowsExactly<NotSupportedException>(() => repository.TryAddEntity(entity));

      }

    }

    [TestMethod]
    public void TryAddEntity_NewItem_CreatesWorkItemOfClassType() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.OK, "{\"id\":123}");

      WorkItemIdentity key;

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        WorkItem entity = new WorkItem();
        entity.Class = "AzureDevOps.Bug";
        entity.Title = "New bug";

        key = repository.TryAddEntity(entity);

      }

      Assert.IsNotNull(key);
      Assert.AreEqual("123", key.OriginRelatedId);
      Assert.AreEqual(_Origin, key.Origin);

      RecordedRequest request = handler.Requests[0];

      Assert.AreEqual("PATCH", request.Method);
      Assert.StartsWith("https://dev.azure.com/org/Proj/_apis/wit/workitems/$Bug?", request.Url);

      JArray patch = JArray.Parse(request.Body);
      JObject titleOperation = patch.OfType<JObject>().Single((op) => (string)op["path"] == "/fields/System.Title");

      Assert.AreEqual("New bug", (string)titleOperation["value"]);

    }

    [TestMethod]
    public void TryAddEntity_ServerFailure_IsThrownInsteadOfReportedAsDuplicate() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.BadRequest, "{\"message\":\"TF401320: Rule Error\"}");

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        WorkItem entity = new WorkItem();
        entity.Title = "x";

        AzureDevOpsApiException ex = Assert.ThrowsExactly<AzureDevOpsApiException>(() => repository.TryAddEntity(entity));

        Assert.Contains("TF401320", ex.Message);

      }

    }

    [TestMethod]
    public void TryAddEntity_Null_Throws() {

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(new FakeAzureDevOpsHandler())) {

        Assert.ThrowsExactly<ArgumentNullException>(() => repository.TryAddEntity(null));

      }

    }

    [TestMethod]
    public void GetEntitiesByKey_SkipsInvalidAndDuplicateKeysAndOmitsMissingItems() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      JObject batchResult = new JObject {
        ["value"] = new JArray(CreateAdoWorkItem(1, "One", "Active"), JValue.CreateNull())
      };

      handler.Enqueue(HttpStatusCode.OK, Json(batchResult));

      WorkItem[] items;

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        items = repository.GetEntitiesByKey(new WorkItemIdentity[] {
          new WorkItemIdentity(_Origin, "1"),
          new WorkItemIdentity(_Origin, "1"),
          new WorkItemIdentity(_Origin, "2"),
          new WorkItemIdentity(_Origin, "not-a-number"),
          null
        });

      }

      Assert.AreEqual(1, items.Length);
      Assert.AreEqual("One", items[0].Title);
      Assert.AreEqual("Working.Active", items[0].ProgressState);
      Assert.AreEqual("AzureDevOps.Bug", items[0].Class);
      Assert.AreEqual("/Team/", items[0].ConcernArea);

      JObject body = JObject.Parse(handler.Requests[0].Body);

      CollectionAssert.AreEqual(new int[] { 1, 2 }, body["ids"].Select((t) => (int)t).ToArray());
      Assert.AreEqual("Omit", (string)body["errorPolicy"]);

    }

    [TestMethod]
    public void GetEntitiesByKey_OnlyInvalidKeys_SendsNoRequest() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        WorkItem[] items = repository.GetEntitiesByKey(new WorkItemIdentity[] { new WorkItemIdentity(_Origin, "x") });

        Assert.AreEqual(0, items.Length);

      }

      Assert.AreEqual(0, handler.Requests.Count);

    }

    [TestMethod]
    public void GetEntities_SendsStrictWiqlAndAppliesSkip() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      JObject wiqlResult = new JObject {
        ["workItems"] = new JArray(new JObject { ["id"] = 10 }, new JObject { ["id"] = 11 }, new JObject { ["id"] = 12 })
      };

      JObject batchResult = new JObject {
        ["value"] = new JArray(CreateAdoWorkItem(11, "Eleven", "New"), CreateAdoWorkItem(12, "Twelve", "Closed"))
      };

      handler.Enqueue(HttpStatusCode.OK, Json(wiqlResult));
      handler.Enqueue(HttpStatusCode.OK, Json(batchResult));

      ExpressionTree filter = ExpressionTree.Or(FieldPredicate.Equal("Title", "A"), FieldPredicate.Equal("Title", "B"));

      WorkItem[] items;

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        items = repository.GetEntities(filter, new string[] { "^Title" }, 2, 1);

      }

      Assert.AreEqual(2, items.Length);
      Assert.AreEqual("Eleven", items[0].Title);
      Assert.AreEqual("Done.Closed", items[1].ProgressState);

      RecordedRequest wiqlRequest = handler.Requests[0];

      Assert.Contains("wit/wiql?$top=3&timePrecision=true", wiqlRequest.Url);

      string query = (string)JObject.Parse(wiqlRequest.Body)["query"];

      Assert.AreEqual(
        "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = 'Proj' AND ([System.Title] = 'A' OR [System.Title] = 'B')" +
        " ORDER BY [System.Title] DESC, [System.Id] ASC",
        query
      );

      CollectionAssert.AreEqual(new int[] { 11, 12 }, JObject.Parse(handler.Requests[1].Body)["ids"].Select((t) => (int)t).ToArray());

    }

    [TestMethod]
    public void GetEntities_UnsupportedFilter_ThrowsWithoutRequest() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      FieldPredicate predicate = new FieldPredicate();
      predicate.FieldName = "Title";
      predicate.Operator = FieldOperators.StartsWith;
      predicate.ValueSerialized = "\"A\"";

      ExpressionTree filter = ExpressionTree.And(predicate);

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        Assert.ThrowsExactly<NotSupportedException>(() => repository.GetEntities(filter, new string[0], 10, 0));

      }

      Assert.AreEqual(0, handler.Requests.Count);

    }

    [TestMethod]
    public void GetEntities_AlwaysFalseFilter_SendsNoRequest() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      ExpressionTree filter = ExpressionTree.And(FieldPredicate.Equal("Origin", "https://other"));

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        Assert.AreEqual(0, repository.GetEntities(filter, new string[0], 10, 0).Length);
        Assert.AreEqual(0, repository.Count(filter));

      }

      Assert.AreEqual(0, handler.Requests.Count);

    }

    [TestMethod]
    public void GetEntities_LimitPlusSkipAboveHardLimit_IsTruncatedWithoutException() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      JObject wiqlResult = new JObject {
        ["workItems"] = new JArray(new JObject { ["id"] = 10 }, new JObject { ["id"] = 11 }, new JObject { ["id"] = 12 })
      };

      JObject batchResult = new JObject {
        ["value"] = new JArray(CreateAdoWorkItem(11, "Eleven", "New"), CreateAdoWorkItem(12, "Twelve", "New"))
      };

      handler.Enqueue(HttpStatusCode.OK, Json(wiqlResult));
      handler.Enqueue(HttpStatusCode.OK, Json(batchResult));

      WorkItem[] items;

      using (AzureDevOpsWorkItemRepository repository = new AzureDevOpsWorkItemRepository(_Origin, "pat", "/Proj/", "Task", handler, 3)) {

        items = repository.GetEntities(ExpressionTree.Empty(), new string[0], 20000, 1);

      }

      Assert.AreEqual(2, items.Length);
      Assert.Contains("wit/wiql?$top=3&timePrecision=true", handler.Requests[0].Url);
      CollectionAssert.AreEqual(new int[] { 11, 12 }, JObject.Parse(handler.Requests[1].Body)["ids"].Select((t) => (int)t).ToArray());

    }

    [TestMethod]
    public void GetEntities_SkipAboveHardLimit_ReturnsEmptyWithoutRequest() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      using (AzureDevOpsWorkItemRepository repository = new AzureDevOpsWorkItemRepository(_Origin, "pat", "/Proj/", "Task", handler, 3)) {

        Assert.AreEqual(0, repository.GetEntities(ExpressionTree.Empty(), new string[0], 10, 3).Length);

      }

      Assert.AreEqual(0, handler.Requests.Count);

    }

    [TestMethod]
    public void Count_ResultReachesHardLimit_IsCappedWithoutException() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      JObject wiqlResult = new JObject {
        ["workItems"] = new JArray(new JObject { ["id"] = 10 }, new JObject { ["id"] = 11 }, new JObject { ["id"] = 12 })
      };

      handler.Enqueue(HttpStatusCode.OK, Json(wiqlResult));

      int count;

      using (AzureDevOpsWorkItemRepository repository = new AzureDevOpsWorkItemRepository(_Origin, "pat", "/Proj/", "Task", handler, 3)) {

        count = repository.CountAll();

      }

      Assert.AreEqual(3, count);
      Assert.Contains("wit/wiql?$top=3&timePrecision=true", handler.Requests[0].Url);

    }

    [TestMethod]
    public void HardResultLimit_DefaultsTo1000AndIsBoundedByWiqlMaximum() {

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(new FakeAzureDevOpsHandler())) {
        Assert.AreEqual(1000, repository.HardResultLimit);
      }

      using (AzureDevOpsWorkItemRepository repository = new AzureDevOpsWorkItemRepository(_Origin, "pat", "/Proj/", "Task", new FakeAzureDevOpsHandler(), 0)) {
        Assert.AreEqual(1000, repository.HardResultLimit);
      }

      using (AzureDevOpsWorkItemRepository repository = new AzureDevOpsWorkItemRepository(_Origin, "pat", "/Proj/", "Task", new FakeAzureDevOpsHandler(), 50000)) {
        Assert.AreEqual(20000, repository.HardResultLimit);
      }

    }

    [TestMethod]
    public void Count_ReturnsNumberOfMatchingIds() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.OK, "{\"workItems\":[{\"id\":1},{\"id\":2},{\"id\":3}]}");

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        Assert.AreEqual(3, repository.CountAll());

      }

    }

    [TestMethod]
    public void TryDeleteEntities_ReturnsOnlyDeletedKeys() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.NoContent, null);
      handler.Enqueue(HttpStatusCode.NotFound, "{}");

      WorkItemIdentity[] deleted;

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(handler)) {

        deleted = repository.TryDeleteEntities(new WorkItemIdentity[] {
          new WorkItemIdentity(_Origin, "1"),
          new WorkItemIdentity(_Origin, "2"),
          new WorkItemIdentity(_Origin, "bad")
        });

      }

      Assert.AreEqual(1, deleted.Length);
      Assert.AreEqual("1", deleted[0].OriginRelatedId);
      Assert.AreEqual(2, handler.Requests.Count);
      Assert.AreEqual("DELETE", handler.Requests[0].Method);

    }

    [TestMethod]
    public void Capabilities_DoNotAdvertiseUnsupportedFeatures() {

      using (AzureDevOpsWorkItemRepository repository = CreateRepository(new FakeAzureDevOpsHandler())) {

        RepositoryCapabilities capabilities = repository.GetCapabilities();

        Assert.IsFalse(capabilities.SupportsMassupdate);
        Assert.IsFalse(capabilities.SupportsKeyUpdate);
        Assert.IsFalse(capabilities.SupportsStringBasedSearchExpressions);
        Assert.AreEqual(_Origin, repository.GetOriginIdentity());

      }

    }

    [TestMethod]
    public void ParseTeamBoard_ReadsColumnFieldAndStateMappings() {

      JObject boardJson = JObject.Parse(
        "{\"fields\":{\"columnField\":{\"referenceName\":\"WEF_1_Kanban.Column\"}}," +
        "\"columns\":[{\"name\":\"New\",\"stateMappings\":{\"Task\":\"New\"}}," +
        "{\"name\":\"Signed-Off\",\"stateMappings\":{\"Task\":\"Closed\",\"Bug\":\"Resolved\"}}]}"
      );

      AzureDevOpsWorkItemRepository.TeamBoardInfo board = AzureDevOpsWorkItemRepository.ParseTeamBoard(boardJson);

      Assert.IsNotNull(board);
      Assert.AreEqual("WEF_1_Kanban.Column", board.ColumnFieldReferenceName);
      Assert.HasCount(2, board.Columns);
      Assert.AreEqual("Closed", board.FindColumn("signed-off").GetMappedState("Task"));
      Assert.IsNull(board.FindColumn("Signed-Off").GetMappedState("Epic"));
      Assert.IsTrue(board.MapsWorkItemType("Bug"));
      Assert.IsFalse(board.MapsWorkItemType("Epic"));

    }

    [TestMethod]
    public void ParseTeamBoard_WithoutColumnField_ReturnsNull() {

      Assert.IsNull(AzureDevOpsWorkItemRepository.ParseTeamBoard(JObject.Parse("{\"columns\":[{\"name\":\"New\"}]}")));

    }

  }

}
