using System;
using System.Data.Fuse;
using System.IO;
using System.Linq;
using Collaboration.WorkTracking.Connectors.AzureDevOps;
using Collaboration.WorkTracking.Connectors.FileBased;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

#nullable disable

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Tests of the discussion API (doc/epics/epic-work-item-discussion.md).
  /// </summary>
  [TestClass]
  public class WorkItemDiscussionTests {

    private static WorkItem CreateCard(string origin, string id) {

      WorkItem item = new WorkItem();
      item.Origin = origin;
      item.OriginRelatedId = id;
      item.Title = "Card " + id;
      item.ConcernArea = "/";
      item.StorageArea = "/";
      item.ProgressState = "Open";
      item.Tags = new string[0];
      item.CreatedTimestamp = DateTime.UtcNow;

      return item;
    }

    private static InMemoryWorkItemRepository CreateSource(string origin, params string[] ids) {

      InMemoryWorkItemRepository source = new InMemoryWorkItemRepository();

      foreach (string id in ids) {
        source.AddOrUpdateEntity(CreateCard(origin, id));
      }

      return source;
    }

    #region " Contract Helpers "

    [TestMethod]
    public void ValidateNewComment_RejectsEmptyTooLongAndUnsupportedFormats() {

      WorkItemDiscussionCapabilities capabilities = WorkItemDiscussion.CreateCapabilities(
        true, WorkItemDiscussion.MimetypeMarkdown, new string[] { WorkItemDiscussion.MimetypeMarkdown }, 5
      );

      Assert.ThrowsException<ArgumentException>(() => WorkItemDiscussion.ValidateNewComment("  ", "text/plain", capabilities));
      Assert.ThrowsException<ArgumentException>(() => WorkItemDiscussion.ValidateNewComment("123456", "text/plain", capabilities));
      Assert.ThrowsException<NotSupportedException>(() => WorkItemDiscussion.ValidateNewComment("hi", "text/html", capabilities));
      Assert.AreEqual("text/plain", WorkItemDiscussion.ValidateNewComment("hi", null, capabilities));
      Assert.AreEqual("text/markdown", WorkItemDiscussion.ValidateNewComment("hi", "Text/Markdown; charset=utf-8", capabilities));

      Assert.ThrowsException<NotSupportedException>(
        () => WorkItemDiscussion.ValidateNewComment("hi", "text/plain", WorkItemDiscussion.CreateUnsupportedCapabilities())
      );
    }

    [TestMethod]
    public void PlainTextToHtml_EncodesMarkupAndLineBreaks() {

      Assert.AreEqual("a &lt;script&gt; &amp; b<br>c", WorkItemDiscussion.PlainTextToHtml("a <script> & b\r\nc"));

    }

    [TestMethod]
    public void SortAndLimit_SortsAscendingAndKeepsTheNewest() {

      DateTime start = new DateTime(2024, 1, 1, 0, 0, 0, DateTimeKind.Utc);
      WorkItemComment[] comments = Enumerable.Range(0, WorkItemDiscussion.MaxReturnedComments + 5).Reverse().Select((index) => {
        WorkItemComment comment = new WorkItemComment();
        comment.CommentId = index.ToString();
        comment.CreatedTimestamp = start.AddMinutes(index);
        return comment;
      }).ToArray();

      WorkItemComment[] result = WorkItemDiscussion.SortAndLimit(comments);

      Assert.AreEqual(WorkItemDiscussion.MaxReturnedComments, result.Length);
      Assert.AreEqual("5", result[0].CommentId);
      Assert.AreEqual((WorkItemDiscussion.MaxReturnedComments + 4).ToString(), result[result.Length - 1].CommentId);
    }

    [TestMethod]
    public void Combine_MixedSources_IntersectsFormatsAndFallsBackToPlainText() {

      WorkItemDiscussionCapabilities html = WorkItemDiscussion.CreateCapabilities(true, "text/html", new string[] { "text/html" }, 0);
      WorkItemDiscussionCapabilities markdown = WorkItemDiscussion.CreateCapabilities(true, "text/markdown", new string[] { "text/markdown" }, 100);

      WorkItemDiscussionCapabilities result = WorkItemDiscussion.Combine(new WorkItemDiscussionCapabilities[] { html, markdown, WorkItemDiscussion.CreateUnsupportedCapabilities() });

      Assert.IsTrue(result.CanReadComments);
      Assert.IsTrue(result.CanAddComments);
      Assert.AreEqual("text/plain", result.PreferredTextMimetype);
      CollectionAssert.AreEqual(new string[] { "text/plain" }, result.AcceptedTextMimetypes);
      Assert.AreEqual(100, result.MaxCommentLength);
    }

    #endregion

    #region " InMemory "

    [TestMethod]
    public void InMemory_AddAndRead_CommentsAreIndependentFromEntityWrites() {

      InMemoryWorkItemRepository repository = CreateSource("demo://a", "1");
      IWorkItemRepository contract = repository;
      WorkItemIdentity key = new WorkItemIdentity("demo://a", "1");

      contract.AddComment(key, "first", "text/plain");
      contract.AddComment(key, "**second**", "text/markdown");

      // a full-entity update must never touch the discussion
      WorkItem card = contract.GetEntitiesByKey(new WorkItemIdentity[] { key })[0];
      card.Title = "changed";
      contract.AddOrUpdateEntity(card);

      WorkItemComment[] comments = contract.GetComments(key);

      Assert.AreEqual(2, comments.Length);
      Assert.AreEqual("first", comments[0].Text);
      Assert.AreEqual("text/markdown", comments[1].TextMimetype);
    }

    [TestMethod]
    public void InMemory_UnknownCard_Throws() {

      IWorkItemRepository repository = CreateSource("demo://a", "1");

      Assert.ThrowsException<InvalidOperationException>(() => repository.GetComments(new WorkItemIdentity("demo://a", "99")));
      Assert.ThrowsException<InvalidOperationException>(() => repository.AddComment(new WorkItemIdentity("demo://a", "99"), "x", "text/plain"));
    }

    [TestMethod]
    public void InMemory_DeleteCard_RemovesItsComments() {

      IWorkItemRepository repository = CreateSource("demo://a", "1");
      WorkItemIdentity key = new WorkItemIdentity("demo://a", "1");

      repository.AddComment(key, "x", "text/plain");
      repository.TryDeleteEntities(new WorkItemIdentity[] { key });
      repository.AddOrUpdateEntity(CreateCard("demo://a", "1"));

      Assert.AreEqual(0, repository.GetComments(key).Length);
    }

    #endregion

    #region " Decorators "

    [TestMethod]
    public void BoardScope_HiddenCard_RejectsDiscussion() {

      InMemoryWorkItemRepository inner = CreateSource("demo://a", "1", "2");
      WorkItem hidden = ((IWorkItemRepository)inner).GetEntitiesByKey(new WorkItemIdentity[] { new WorkItemIdentity("demo://a", "2") })[0];
      hidden.Class = "Secret";
      ((IWorkItemRepository)inner).AddOrUpdateEntity(hidden);

      BoardScopeWorkItemRepository scope = new BoardScopeWorkItemRepository(inner, new string[] { "Secret" }, new BoardTagSemantic[0]);

      scope.AddComment(new WorkItemIdentity("demo://a", "1"), "visible", "text/plain");

      Assert.AreEqual(1, scope.GetComments(new WorkItemIdentity("demo://a", "1")).Length);
      Assert.ThrowsException<InvalidOperationException>(() => scope.AddComment(new WorkItemIdentity("demo://a", "2"), "x", "text/plain"));
      Assert.ThrowsException<InvalidOperationException>(() => scope.GetComments(new WorkItemIdentity("demo://a", "2")));
    }

    [TestMethod]
    public void AreaRouting_ForwardsToTheSourceOfTheKey() {

      InMemoryWorkItemRepository sourceA = CreateSource("demo://a", "1");
      InMemoryWorkItemRepository sourceB = CreateSource("demo://b", "1");

      AreaRoutingWorkItemRepository routing = new AreaRoutingWorkItemRepository("board");
      routing.AddSource("a", "demo://a", sourceA);
      routing.AddSource("b", "demo://b", sourceB);

      routing.AddComment(new WorkItemIdentity("demo://b", "1"), "for b", "text/plain");

      Assert.AreEqual(0, ((IWorkItemRepository)sourceA).GetComments(new WorkItemIdentity("demo://a", "1")).Length);
      Assert.AreEqual("for b", ((IWorkItemRepository)sourceB).GetComments(new WorkItemIdentity("demo://b", "1"))[0].Text);
      Assert.AreEqual(1, routing.GetComments(new WorkItemIdentity("demo://b", "1")).Length);
    }

    /// <summary>
    /// DS-4: a move between sources deletes the card in its origin - it is rejected if the card has comments.
    /// </summary>
    [TestMethod]
    public void Routing_MoveOfCardWithComments_IsRejected() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());
      RoutingFieldDefinition definition = RoutingFieldDefinition.CreateFromSources(new string[] { "files-a", "files-b" });
      InMemoryWorkItemRepository sourceA = CreateSource("file:A", "1", "2");
      InMemoryWorkItemRepository sourceB = CreateSource("file:B", "7");

      RoutingWorkItemRepository repository = new RoutingWorkItemRepository("board", definition, store, new RoutingSource[] {
        new RoutingSource("files-a", sourceA),
        new RoutingSource("files-b", sourceB)
      });

      ((IWorkItemRepository)sourceA).AddComment(new WorkItemIdentity("file:A", "1"), "keep me", "text/plain");

      WorkItem withComments = repository.GetEntitiesByKey(new WorkItemIdentity[] { new WorkItemIdentity("file:A", "1") })[0];
      withComments[RoutingFieldDefinition.DefaultFieldName] = "files-b";

      WorkItem withoutComments = repository.GetEntitiesByKey(new WorkItemIdentity[] { new WorkItemIdentity("file:A", "2") })[0];
      withoutComments[RoutingFieldDefinition.DefaultFieldName] = "files-b";

      WorkItemValidationResult rejected = repository.Validate(withComments, false);
      WorkItemValidationResult accepted = repository.Validate(withoutComments, false);

      Assert.IsFalse(rejected.IsValid);
      Assert.IsTrue(rejected.Messages.Any((message) => message.Message.Contains("comments")));
      Assert.IsFalse(accepted.Messages.Any((message) => message.Message.Contains("comments")), accepted.GetErrorText());

      Assert.AreEqual(1, repository.GetComments(new WorkItemIdentity("file:A", "1")).Length);
    }

    #endregion

    #region " FileBased "

    [TestMethod]
    public void FileBased_CommentsAreStoredInSidecarAndDeletedWithTheCard() {

      string directory = Path.Combine(Path.GetTempPath(), "uwi-discussion-" + Guid.NewGuid().ToString("N"));

      try {

        FilebasedWorkItemRepository repository = new FilebasedWorkItemRepository(directory, "file:test");
        WorkItem card = CreateCard("file:test", null);
        WorkItemIdentity key = repository.TryAddEntity(card);

        repository.AddComment(key, "first", "text/plain");
        repository.AddComment(key, "*second*", "text/markdown");

        string sidecar = Path.Combine(directory, key.OriginRelatedId + ".comments.json");

        Assert.IsTrue(File.Exists(sidecar));
        Assert.AreEqual(1, repository.CountAll(), "the sidecar must not be loaded as card");

        // a full-entity update does not touch the sidecar
        WorkItem loaded = repository.GetEntitiesByKey(new WorkItemIdentity[] { key })[0];
        loaded.Title = "changed";
        repository.AddOrUpdateEntity(loaded);

        WorkItemComment[] comments = repository.GetComments(key);

        Assert.AreEqual(2, comments.Length);
        Assert.AreEqual("first", comments[0].Text);
        Assert.AreEqual("*second*", comments[1].Text);

        repository.TryDeleteEntities(new WorkItemIdentity[] { key });

        Assert.IsFalse(File.Exists(sidecar));
      }
      finally {
        if (Directory.Exists(directory)) {
          Directory.Delete(directory, true);
        }
      }

    }

    [TestMethod]
    public void FileBased_CorruptSidecar_ThrowsAndIsNeverOverwritten() {

      string directory = Path.Combine(Path.GetTempPath(), "uwi-discussion-" + Guid.NewGuid().ToString("N"));

      try {

        FilebasedWorkItemRepository repository = new FilebasedWorkItemRepository(directory, "file:test");
        WorkItemIdentity key = repository.TryAddEntity(CreateCard("file:test", null));
        string sidecar = Path.Combine(directory, key.OriginRelatedId + ".comments.json");

        File.WriteAllText(sidecar, "{ this is not json");

        Assert.ThrowsException<InvalidOperationException>(() => repository.GetComments(key));
        Assert.ThrowsException<InvalidOperationException>(() => repository.AddComment(key, "x", "text/plain"));
        Assert.AreEqual("{ this is not json", File.ReadAllText(sidecar));
      }
      finally {
        if (Directory.Exists(directory)) {
          Directory.Delete(directory, true);
        }
      }

    }

    #endregion

    #region " Azure DevOps Mapping "

    [TestMethod]
    public void AzureDevOps_ParseComments_SkipsDeletedAndMapsFormat() {

      JObject page = JObject.Parse(@"{
        'totalCount': 3, 'count': 3,
        'comments': [
          { 'id': 11, 'text': '<p>Hello</p>', 'createdBy': { 'displayName': 'John Doe', 'uniqueName': 'john@contoso.com' },
            'createdDate': '2024-05-01T10:00:00Z', 'modifiedDate': '2024-05-01T10:00:00Z' },
          { 'id': 12, 'text': 'gone', 'isDeleted': true, 'createdDate': '2024-05-01T11:00:00Z' },
          { 'id': 13, 'text': '**md**', 'format': 'markdown', 'createdBy': { 'displayName': 'Jane' },
            'createdDate': '2024-05-01T12:00:00Z', 'modifiedDate': '2024-05-02T12:00:00Z' }
        ]
      }");

      WorkItemComment[] comments = AzureDevOpsWorkItemRepository.ParseAdoComments(page);

      Assert.AreEqual(2, comments.Length);
      Assert.AreEqual("11", comments[0].CommentId);
      Assert.AreEqual("text/html", comments[0].TextMimetype);
      Assert.AreEqual("John Doe <john@contoso.com>", comments[0].CreatedBy);
      Assert.IsNull(comments[0].ModifiedTimestamp);
      Assert.AreEqual("text/markdown", comments[1].TextMimetype);
      Assert.AreEqual("Jane", comments[1].CreatedBy);
      Assert.IsNotNull(comments[1].ModifiedTimestamp);
    }

    [TestMethod]
    public void AzureDevOps_ParseComments_UnexpectedPage_Throws() {

      Assert.ThrowsException<InvalidOperationException>(() => AzureDevOpsWorkItemRepository.ParseAdoComments(JObject.Parse("{ 'value': [] }")));

    }

    #endregion

  }

}
