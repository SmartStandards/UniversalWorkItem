using System;
using System.Collections.Generic;
using System.Linq;
using Collaboration.WorkTracking.Connectors.AzureDevOps;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

#nullable disable

namespace Collaboration.WorkTracking.Boards {

  [TestClass]
  public class BoardCatalogTests {

    private static WorkItem CreateItem(string workItemClass, string area, string assignedTo, params string[] tags) {

      WorkItem item = new WorkItem();
      item.Class = workItemClass;
      item.ConcernArea = area;
      item.AssignedTo = assignedTo;
      item.Tags = tags;

      return item;
    }

    [TestMethod]
    public void Normalize_AcceptsAzureDevOpsArgbAndRejectsInvalidValues() {

      Assert.AreEqual("#CC293D", BoardColors.Normalize("FFcc293d"));
      Assert.AreEqual("#009CCC", BoardColors.Normalize("#009ccc"));
      Assert.AreEqual(string.Empty, BoardColors.Normalize("red"));
      Assert.AreEqual(string.Empty, BoardColors.Normalize(null));
    }

    [TestMethod]
    public void GetStableColor_IsCaseInsensitiveAndPartOfThePalette() {

      string color = BoardColors.GetStableColor("AzureDevOps.Bug");

      Assert.AreEqual(color, BoardColors.GetStableColor("azuredevops.bug"));
      Assert.IsTrue(BoardColors.Palette.Contains(color));
    }

    [TestMethod]
    public void Build_WithoutProvider_DerivesCatalogsAndClassColorRulesFromTheCards() {

      WorkItem[] items = new WorkItem[] {
        CreateItem("AzureDevOps.Bug", "/Team A/", "Jane Doe", "ui", "urgent"),
        CreateItem("AzureDevOps.Task", "/Team B/", "John Roe", "UI"),
        CreateItem("AzureDevOps.Bug", "/", "", "backend")
      };

      BoardCatalog catalog = BoardCatalogBuilder.Build(null, items, null);

      CollectionAssert.AreEqual(new string[] { "/Team A/", "/Team B/" }, catalog.Areas.Select((entry) => entry.Value).ToArray());
      CollectionAssert.AreEqual(new string[] { "Jane Doe", "John Roe" }, catalog.Persons.Select((entry) => entry.Value).ToArray());
      Assert.AreEqual(3, catalog.Tags.Length, "Tags are merged case-insensitively.");
      Assert.IsTrue(catalog.Tags.All((entry) => entry.Color.Length > 0), "Every tag gets a color.");
      Assert.AreEqual(2, catalog.CardColorRules.Length);
      Assert.IsTrue(catalog.CardColorRules.All((rule) => rule.FieldName == "Class"), "The default card color depends on the work item type.");
    }

    [TestMethod]
    public void Build_PrefersProviderColorsAndKeepsProviderRulesFirst() {

      BoardCatalog provider = new BoardCatalog();
      provider.WorkItemClasses = new BoardCatalogEntry[] { new BoardCatalogEntry("AzureDevOps.Bug", "Bug", "FFCC293D") };
      provider.Tags = new BoardCatalogEntry[] { new BoardCatalogEntry("urgent", string.Empty, "#FF0000") };
      provider.CardColorRules = new BoardColorRule[] { new BoardColorRule("Tags", BoardColorRuleOperators.Equal, "urgent", "#FF0000") };

      BoardCatalog catalog = BoardCatalogBuilder.Build(provider, new WorkItem[] { CreateItem("AzureDevOps.Bug", "/A/", "X", "Urgent") }, null);

      Assert.AreEqual("#FF0000", catalog.Tags.Single().Color);
      Assert.AreEqual("Tags", catalog.CardColorRules[0].FieldName);
      Assert.AreEqual("#CC293D", catalog.CardColorRules[1].Color);
    }

  }

  [TestClass]
  public class AzureDevOpsCatalogParserTests {

    private const string _AreasJson = @"{
      ""name"": ""MyProject"",
      ""children"": [
        { ""name"": ""Team A"", ""children"": [ { ""name"": ""Sub"" } ] },
        { ""name"": ""Team B"" }
      ]
    }";

    [TestMethod]
    public void ParseAreas_WithoutScope_ReturnsAllAreasInUniversalPathShape() {

      AzureDevOpsCatalogEntry[] areas = AzureDevOpsCatalogParser.ParseAreas(JObject.Parse(_AreasJson), "/");

      CollectionAssert.AreEqual(
        new string[] { "/Team A/", "/Team A/Sub/", "/Team B/" },
        areas.Select((entry) => entry.Value).ToArray()
      );
    }

    [TestMethod]
    public void ParseAreas_WithScope_ReturnsOnlyTheScopeAndItsChildren() {

      AzureDevOpsCatalogEntry[] areas = AzureDevOpsCatalogParser.ParseAreas(JObject.Parse(_AreasJson), "/Team A/");

      CollectionAssert.AreEqual(new string[] { "/Team A/", "/Team A/Sub/" }, areas.Select((entry) => entry.Value).ToArray());
    }

    [TestMethod]
    public void ParseWorkItemTypes_MapsToClassesWithColorsAndSkipsDisabledTypes() {

      JObject response = JObject.Parse(@"{ ""value"": [
        { ""name"": ""Bug"", ""color"": ""CC293D"" },
        { ""name"": ""Old"", ""color"": ""000000"", ""isDisabled"": true }
      ] }");

      AzureDevOpsCatalogEntry[] types = AzureDevOpsCatalogParser.ParseWorkItemTypes(response);

      Assert.AreEqual(1, types.Length);
      Assert.AreEqual("Bug", types[0].Label);
      Assert.IsTrue(types[0].Value.StartsWith("AzureDevOps.", StringComparison.Ordinal));
      Assert.AreEqual("CC293D", types[0].Color.TrimStart('#').ToUpperInvariant());
    }

    [TestMethod]
    public void AddTeamMembers_DeduplicatesByDisplayName() {

      JObject members = JObject.Parse(@"{ ""value"": [
        { ""identity"": { ""displayName"": ""Jane Doe"", ""uniqueName"": ""jane@contoso.com"" } },
        { ""identity"": { ""displayName"": ""Jane Doe"", ""uniqueName"": ""jane@contoso.com"" } }
      ] }");

      Dictionary<string, AzureDevOpsCatalogEntry> persons = new Dictionary<string, AzureDevOpsCatalogEntry>(StringComparer.OrdinalIgnoreCase);
      AzureDevOpsCatalogParser.AddTeamMembers(members, persons);

      Assert.AreEqual(1, persons.Count);
      Assert.AreEqual("jane@contoso.com", persons["Jane Doe"].Description);
    }

  }

}
