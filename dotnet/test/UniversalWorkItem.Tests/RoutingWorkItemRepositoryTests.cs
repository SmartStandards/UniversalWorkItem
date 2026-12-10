using System;
using System.Data.Fuse;
using System.Linq;
using Microsoft.VisualStudio.TestTools.UnitTesting;

#nullable disable

namespace Collaboration.WorkTracking.Boards {

  [TestClass]
  public class RoutingWorkItemRepositoryTests {

    private const string _Origin = "demo://routing";

    /// <summary>
    /// Creates a source repository with three cards: '1' tagged 'customer-a', '2' tagged 'customer-b', '3' untagged.
    /// </summary>
    private static InMemoryWorkItemRepository CreateSource() {

      InMemoryWorkItemRepository source = new InMemoryWorkItemRepository();

      source.AddOrUpdateEntity(CreateCard("1", new string[] { "customer-a" }));
      source.AddOrUpdateEntity(CreateCard("2", new string[] { "customer-b" }));
      source.AddOrUpdateEntity(CreateCard("3", new string[0]));

      return source;
    }

    private static WorkItem CreateCard(string id, string[] tags) {

      WorkItem item = new WorkItem();
      item.Origin = _Origin;
      item.OriginRelatedId = id;
      item.Title = "Card " + id;
      item.ConcernArea = "/";
      item.StorageArea = "/";
      item.ProgressState = "Open";
      item.Tags = tags;
      item.CreatedTimestamp = DateTime.UtcNow;

      return item;
    }

    private static RoutingFieldDefinition CreateTagDefinition(bool wildcard) {

      RoutingFieldDefinition definition = new RoutingFieldDefinition();
      definition.Mode = RoutingModes.Advanced;
      definition.Rows = new RoutingRow[] {
        new RoutingRow("A", "src", "TAG=customer-a", string.Empty),
        new RoutingRow("B", "src", "TAG=customer-b", string.Empty)
      };
      definition.WildcardRow.IsEnabled = wildcard;
      definition.WildcardRow.SourceBoardId = "src";

      return definition;
    }

    private static RoutingWorkItemRepository CreateRepository(IWorkItemRepository source, RoutingFieldDefinition definition, BoardMetadataStore store) {

      return new RoutingWorkItemRepository("board", definition, store, new RoutingSource[] { new RoutingSource("src", source) });
    }

    private static string ReadRoutingKey(WorkItem[] items, string id) {

      WorkItem item = items.Single((candidate) => candidate.OriginRelatedId == id);

      return Convert.ToString(item[RoutingFieldDefinition.DefaultFieldName]);
    }

    /// <summary>
    /// Verifies that explicit rows resolve the routing key via their binding filter and that cards without a
    /// matching row are not part of the board (R4) when the wildcard row is disabled.
    /// </summary>
    [TestMethod]
    public void GetEntities_ExplicitRows_ResolveRoutingKeyAndFilterBoard() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());
      RoutingWorkItemRepository repository = CreateRepository(CreateSource(), CreateTagDefinition(false), store);

      WorkItem[] items = repository.GetEntities(ExpressionTree.Empty(), new string[0], 100, 0);

      Assert.AreEqual(2, items.Length);
      Assert.AreEqual("A", ReadRoutingKey(items, "1"));
      Assert.AreEqual("B", ReadRoutingKey(items, "2"));
    }

    /// <summary>
    /// Verifies that the wildcard row (without binding) catches the remaining cards and reads their key from the
    /// board-side assignment store.
    /// </summary>
    [TestMethod]
    public void GetEntities_WildcardRow_UsesAssignmentStore() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());
      store.SetRoutingKey("board", new WorkItemIdentity(_Origin, "3"), "Backlog");
      RoutingWorkItemRepository repository = CreateRepository(CreateSource(), CreateTagDefinition(true), store);

      WorkItem[] items = repository.GetEntities(ExpressionTree.Empty(), new string[0], 100, 0);

      Assert.AreEqual(3, items.Length);
      Assert.AreEqual("Backlog", ReadRoutingKey(items, "3"));
      CollectionAssert.Contains(repository.GetRoutingKeys(), "Backlog");
    }

    /// <summary>
    /// Verifies that a new card created with a routing key receives the mandatory binding values (P4) in the source.
    /// </summary>
    [TestMethod]
    public void TryAddEntity_WithRoutingKey_AppliesBindingValues() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());
      InMemoryWorkItemRepository source = CreateSource();
      RoutingWorkItemRepository repository = CreateRepository(source, CreateTagDefinition(false), store);

      WorkItem card = CreateCard("4", new string[0]);
      card[RoutingFieldDefinition.DefaultFieldName] = "B";

      WorkItemIdentity identity = repository.TryAddEntity(card);

      Assert.IsNotNull(identity);
      WorkItem stored = ((IWorkItemRepository)source).GetEntitiesByKey(new WorkItemIdentity[] { identity })[0];
      Assert.IsNotNull(stored);
      CollectionAssert.Contains(stored.Tags, "customer-b");
      Assert.IsFalse(stored.AdditionalFields.ContainsKey(RoutingFieldDefinition.DefaultFieldName));
    }

    /// <summary>
    /// Verifies that validation rejects an unknown routing key when the wildcard row is disabled.
    /// </summary>
    [TestMethod]
    public void Validate_UnknownRoutingKey_ReportsError() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());
      RoutingWorkItemRepository repository = CreateRepository(CreateSource(), CreateTagDefinition(false), store);

      WorkItem card = CreateCard("5", new string[0]);
      card[RoutingFieldDefinition.DefaultFieldName] = "Unknown";

      WorkItemValidationResult result = repository.Validate(card, true);

      Assert.IsFalse(result.IsValid);
    }

    /// <summary>
    /// Verifies that the routing table validator rejects duplicate (case-insensitive) routing keys (DR7).
    /// </summary>
    [TestMethod]
    public void RoutingTableValidator_DuplicateKeys_IsInvalid() {

      RoutingFieldDefinition definition = new RoutingFieldDefinition();
      definition.Mode = RoutingModes.Advanced;
      definition.Rows = new RoutingRow[] {
        new RoutingRow("A", "src", "TAG=x", string.Empty),
        new RoutingRow("a", "src", "TAG=y", string.Empty)
      };

      RoutingTableValidationResult result = RoutingTableValidator.Validate(definition, new string[] { "src" });

      Assert.IsFalse(result.IsValid);
    }

    /// <summary>
    /// Verifies that the legacy migration helper creates one row per source keyed by the source board id (D14).
    /// </summary>
    [TestMethod]
    public void CreateFromSources_CreatesOneRowPerSource() {

      RoutingFieldDefinition definition = RoutingFieldDefinition.CreateFromSources(new string[] { "gh", "ado" });

      Assert.AreEqual(2, definition.Rows.Length);
      Assert.AreEqual("gh", definition.FindRow("GH").SourceBoardId);
      CollectionAssert.AreEqual(new string[] { "gh", "ado" }, definition.GetSourceBoardIds());
      Assert.IsTrue(RoutingTableValidator.Validate(definition, new string[] { "gh", "ado" }).IsValid);
    }

    /// <summary>
    /// Creates a source repository containing the given cards of the given origin (untagged, class 'Generic.WorkItem').
    /// </summary>
    private static InMemoryWorkItemRepository CreateSource(string origin, string[] ids) {

      InMemoryWorkItemRepository source = new InMemoryWorkItemRepository();

      foreach (string id in ids) {
        WorkItem card = CreateCard(id, new string[0]);
        card.Origin = origin;
        source.AddOrUpdateEntity(card);
      }

      return source;
    }

    /// <summary>
    /// Verifies that the default routing table of a multi-source board (one row per source keyed by the source
    /// board id, without binding filter - as created by the configuration dialog) routes ALL cards of ALL sources
    /// through to the board.
    /// </summary>
    [TestMethod]
    public void GetEntities_DefaultPassThroughRows_RouteAllCardsOfAllSources() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());
      RoutingFieldDefinition definition = RoutingFieldDefinition.CreateFromSources(new string[] { "files-a", "files-b" });
      RoutingSource[] sources = new RoutingSource[] {
        new RoutingSource("files-a", CreateSource("file:A", new string[] { "1", "2" })),
        new RoutingSource("files-b", CreateSource("file:B", new string[] { "1", "2", "3" }))
      };

      RoutingWorkItemRepository repository = new RoutingWorkItemRepository("board", definition, store, sources);

      WorkItem[] items = repository.GetEntities(ExpressionTree.Empty(), new string[0], 100, 0);

      Assert.AreEqual(5, items.Length);
      Assert.AreEqual(2, items.Count((item) => Convert.ToString(item[RoutingFieldDefinition.DefaultFieldName]) == "files-a"));
      Assert.AreEqual(3, items.Count((item) => Convert.ToString(item[RoutingFieldDefinition.DefaultFieldName]) == "files-b"));
    }

    /// <summary>
    /// Verifies that the default routing table is valid for the selected sources and covers every one of them,
    /// so the composite board queries all selected sources.
    /// </summary>
    [TestMethod]
    public void CreateFromSources_DefaultRows_CoverAllSourcesWithoutBinding() {

      string[] sourceBoardIds = new string[] { "files-a", "files-b", "ado-c" };

      RoutingFieldDefinition definition = RoutingFieldDefinition.CreateFromSources(sourceBoardIds);

      CollectionAssert.AreEqual(sourceBoardIds, definition.GetSourceBoardIds());
      Assert.IsTrue(definition.Rows.All((row) => row.BindingFilter.Length == 0));
      Assert.IsFalse(definition.WildcardRow.IsEnabled);
      Assert.IsTrue(RoutingTableValidator.Validate(definition, sourceBoardIds).IsValid);
    }

    /// <summary>
    /// Verifies that a source which is selected for the board but missing within the routing table is reported
    /// (otherwise its cards would silently not be shown).
    /// </summary>
    [TestMethod]
    public void RoutingTableValidator_SelectedSourceWithoutRow_IsInvalid() {

      RoutingFieldDefinition definition = RoutingFieldDefinition.CreateFromSources(new string[] { "files-a" });

      RoutingTableValidationResult result = RoutingTableValidator.Validate(definition, new string[] { "files-a", "files-b" });

      Assert.IsFalse(result.IsValid);
    }

  }

}
