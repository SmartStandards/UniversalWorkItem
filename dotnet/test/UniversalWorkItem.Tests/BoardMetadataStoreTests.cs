using System;
using System.IO;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

#nullable disable

namespace Collaboration.WorkTracking.Boards {

  [TestClass]
  public class BoardMetadataStoreTests {

    private static WorkItemIdentity Card(string id) {

      return new WorkItemIdentity("https://origin.example/", id);
    }

    [TestMethod]
    public void SetRoutingKey_AssignsAndReplacesAndRemoves() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());

      store.SetRoutingKey("b1", Card("1"), "Alpha");
      Assert.AreEqual("Alpha", store.GetRoutingKey("b1", Card("1")));

      store.SetRoutingKey("b1", Card("1"), "Beta");
      Assert.AreEqual("Beta", store.GetRoutingKey("b1", Card("1")));
      Assert.AreEqual(1, store.GetAssignments("b1").Length);

      store.SetRoutingKey("b1", Card("1"), null);
      Assert.IsNull(store.GetRoutingKey("b1", Card("1")));
    }

    [TestMethod]
    public void Boards_AreIsolated() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());

      store.SetRoutingKey("b1", Card("1"), "Alpha");

      Assert.IsNull(store.GetRoutingKey("b2", Card("1")));
    }

    [TestMethod]
    public void Placeholder_KeepsKeyAliveAfterLastCardLeft() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());

      Assert.IsTrue(store.AddPlaceholder("b1", "Alpha"));
      Assert.IsFalse(store.AddPlaceholder("b1", "ALPHA"));

      store.SetRoutingKey("b1", Card("1"), "alpha");
      store.RemoveAssignment("b1", Card("1"));

      CollectionAssert.AreEqual(new string[] { "Alpha" }, store.GetRoutingKeys("b1"));
      Assert.AreEqual(0, store.GetAssignments("b1").Length);

      Assert.IsTrue(store.RemovePlaceholder("b1", "alpha"));
      Assert.AreEqual(0, store.GetRoutingKeys("b1").Length);
    }

    [TestMethod]
    public void GetRoutingKeys_IsDistinctCaseInsensitive() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());

      store.SetRoutingKey("b1", Card("1"), "Beta");
      store.SetRoutingKey("b1", Card("2"), "beta");
      store.AddPlaceholder("b1", "Alpha");

      string[] keys = store.GetRoutingKeys("b1");

      CollectionAssert.AreEqual(new string[] { "Alpha", "Beta" }, keys);
      Assert.AreEqual("Beta", store.GetRoutingKey("b1", Card("2")));
    }

    [TestMethod]
    public void RenameRoutingKey_RenamesAssignmentsAndMergesPlaceholders() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());

      store.SetRoutingKey("b1", Card("1"), "Alpha");
      store.AddPlaceholder("b1", "alpha");
      store.AddPlaceholder("b1", "Beta");

      int affected = store.RenameRoutingKey("b1", "ALPHA", "Beta");

      Assert.AreEqual(2, affected);
      Assert.AreEqual("Beta", store.GetRoutingKey("b1", Card("1")));
      CollectionAssert.AreEqual(new string[] { "Beta" }, store.GetRoutingKeys("b1"));
      Assert.IsTrue(store.RemovePlaceholder("b1", "Beta"));
      Assert.IsFalse(store.RemovePlaceholder("b1", "Beta"));
    }

    [TestMethod]
    public void RenameRoutingKey_CanChangeCasingOnly() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());

      store.AddPlaceholder("b1", "alpha");
      store.RenameRoutingKey("b1", "alpha", "Alpha");

      CollectionAssert.AreEqual(new string[] { "Alpha" }, store.GetRoutingKeys("b1"));
    }

    [TestMethod]
    public void EmptyCardIdentity_IsRejected() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());

      Assert.ThrowsExactly<ArgumentException>(() => store.SetRoutingKey("b1", new WorkItemIdentity("", ""), "Alpha"));
    }

    [TestMethod]
    public void OverrideSnapshot_IsOnlyReturnedForTheSameRevision() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());
      DateTime revision = new DateTime(2025, 1, 2, 3, 4, 5, DateTimeKind.Utc);
      JObject originalValues = new JObject();
      originalValues["ConcernArea"] = "Repo\\Hidden";

      store.SetOverrideSnapshot("b1", Card("1"), revision, originalValues);
      originalValues["ConcernArea"] = "mutated";

      JObject loaded = store.GetOverrideSnapshot("b1", Card("1"), revision);

      Assert.AreEqual("Repo\\Hidden", (string)loaded["ConcernArea"]);
      Assert.IsNull(store.GetOverrideSnapshot("b1", Card("1"), revision.AddSeconds(1)));

      Assert.IsTrue(store.RemoveOverrideSnapshot("b1", Card("1")));
      Assert.IsNull(store.GetOverrideSnapshot("b1", Card("1"), revision));
    }

    [TestMethod]
    public void MoveCardIdentity_TransfersAssignmentAndDropsSnapshot() {

      BoardMetadataStore store = new BoardMetadataStore(new InMemoryBoardMetadataStorage());
      DateTime revision = new DateTime(2025, 1, 2, 0, 0, 0, DateTimeKind.Utc);
      WorkItemIdentity newCard = new WorkItemIdentity("https://other.example/", "77");

      store.SetRoutingKey("b1", Card("1"), "Alpha");
      store.SetOverrideSnapshot("b1", Card("1"), revision, new JObject());

      Assert.IsTrue(store.MoveCardIdentity("b1", Card("1"), newCard));

      Assert.IsNull(store.GetRoutingKey("b1", Card("1")));
      Assert.AreEqual("Alpha", store.GetRoutingKey("b1", newCard));
      Assert.IsNull(store.GetOverrideSnapshot("b1", Card("1"), revision));
    }

    [TestMethod]
    public void FileSystemStorage_PersistsAcrossInstances() {

      string directory = Path.Combine(Path.GetTempPath(), "BoardMetadataStoreTests-" + Guid.NewGuid().ToString("N"));

      try {

        BoardMetadataStore first = new BoardMetadataStore(new FileSystemBoardMetadataStorage(directory));
        first.SetRoutingKey("My Board/1", Card("1"), "Alpha");
        first.AddPlaceholder("My Board/1", "Beta");
        JObject originalValues = new JObject();
        originalValues["Title"] = "Original";
        DateTime revision = new DateTime(2025, 1, 2, 3, 4, 5, DateTimeKind.Utc);
        first.SetOverrideSnapshot("My Board/1", Card("1"), revision, originalValues);

        BoardMetadataStore second = new BoardMetadataStore(new FileSystemBoardMetadataStorage(directory));

        Assert.AreEqual("Original", (string)second.GetOverrideSnapshot("My Board/1", Card("1"), revision)["Title"]);

        Assert.AreEqual("Alpha", second.GetRoutingKey("MY BOARD/1", Card("1")));
        CollectionAssert.AreEqual(new string[] { "Alpha", "Beta" }, second.GetRoutingKeys("my board/1"));

        Assert.IsTrue(second.DeleteBoard("My Board/1"));
        Assert.AreEqual(0, first.GetRoutingKeys("My Board/1").Length);

      } finally {

        if (Directory.Exists(directory)) {
          Directory.Delete(directory, true);
        }

      }

    }

  }

}
