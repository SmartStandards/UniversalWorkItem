using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Linq;
using Microsoft.VisualStudio.TestTools.UnitTesting;

#nullable disable

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Cards of work item types which are hidden on a board must not be available via this board at all - neither by
  /// query nor by key (e.g. via UJMW from outside or as source of a multi-source board).
  /// </summary>
  [TestClass]
  public class BoardScopeWorkItemRepositoryTests {

    private const string _Origin = "demo://scope";
    private const string _HiddenClass = "AzureDevOps.Epic";
    private const string _VisibleClass = "AzureDevOps.Task";

    private static InMemoryWorkItemRepository CreateInner() {

      InMemoryWorkItemRepository inner = new InMemoryWorkItemRepository();

      inner.AddOrUpdateEntity(CreateCard("1", _VisibleClass));
      inner.AddOrUpdateEntity(CreateCard("2", _HiddenClass));

      return inner;
    }

    private static BoardScopeWorkItemRepository CreateScope(InMemoryWorkItemRepository inner) {

      return new BoardScopeWorkItemRepository(inner, new string[] { _HiddenClass }, new BoardTagSemantic[0]);

    }

    private static WorkItem CreateCard(string id, string workItemClass) {

      WorkItem item = new WorkItem();
      item.Origin = _Origin;
      item.OriginRelatedId = id;
      item.Class = workItemClass;
      item.Title = "Card " + id;
      item.ConcernArea = "/";
      item.StorageArea = "/";
      item.ProgressState = "Open";
      item.Tags = new string[0];
      item.CreatedTimestamp = DateTime.UtcNow;

      return item;
    }

    private static WorkItemIdentity CreateKey(string id) {

      WorkItemIdentity key = new WorkItemIdentity();
      key.Origin = _Origin;
      key.OriginRelatedId = id;

      return key;
    }

    /// <summary>
    /// Queries do not return cards of hidden types.
    /// </summary>
    [TestMethod]
    public void GetEntities_HiddenClass_IsNotReturned() {

      BoardScopeWorkItemRepository scope = CreateScope(CreateInner());

      WorkItem[] items = scope.GetEntities(ExpressionTree.Empty(), new string[0], 100, 0);

      CollectionAssert.AreEquivalent(new string[] { "1" }, items.Select((item) => item.OriginRelatedId).ToArray());
    }

    /// <summary>
    /// Key-based reads (e.g. via UJMW from outside) do not return cards of hidden types.
    /// </summary>
    [TestMethod]
    public void KeyBasedReads_HiddenClass_AreNotAvailable() {

      BoardScopeWorkItemRepository scope = CreateScope(CreateInner());
      WorkItemIdentity[] keys = new WorkItemIdentity[] { CreateKey("1"), CreateKey("2") };

      Assert.AreEqual(1, scope.GetEntitiesByKey(keys).Length);
      Assert.AreEqual(1, scope.GetEntityRefsByKey(keys).Length);
      Assert.AreEqual(1, scope.GetEntityFieldsByKey(keys, new string[] { "Title" }).Length);
      Assert.IsTrue(scope.ContainsKey(CreateKey("1")));
      Assert.IsFalse(scope.ContainsKey(CreateKey("2")));
    }

    /// <summary>
    /// Cards of hidden types cannot be deleted, updated or added via the board.
    /// </summary>
    [TestMethod]
    public void Writes_HiddenClass_AreRejected() {

      InMemoryWorkItemRepository inner = CreateInner();
      BoardScopeWorkItemRepository scope = CreateScope(inner);

      WorkItemIdentity[] deleted = scope.TryDeleteEntities(new WorkItemIdentity[] { CreateKey("2") });
      Assert.AreEqual(0, deleted.Length);
      Assert.IsTrue(inner.ContainsKey(CreateKey("2")));

      WorkItem hiddenUpdate = CreateCard("2", _HiddenClass);
      hiddenUpdate.Title = "changed";
      Assert.IsNull(scope.TryUpdateEntity(hiddenUpdate));
      Assert.AreEqual("Card 2", ((IWorkItemRepository)inner).GetEntitiesByKey(new WorkItemIdentity[] { CreateKey("2") })[0].Title);

      Assert.IsNull(scope.TryAddEntity(CreateCard("3", _HiddenClass)));
      Assert.IsFalse(inner.ContainsKey(CreateKey("3")));

      Assert.ThrowsExactly<InvalidOperationException>(() => scope.AddOrUpdateEntity(CreateCard("2", _VisibleClass)));

      Dictionary<string, object> fields = new Dictionary<string, object>();
      fields["Title"] = "mass";
      WorkItemIdentity[] updated = scope.MassupdateByKeys(new WorkItemIdentity[] { CreateKey("1"), CreateKey("2") }, fields);
      Assert.AreEqual(1, updated.Length);
      Assert.AreEqual("1", updated[0].OriginRelatedId);
    }

  }

}
