using System;
using System.Linq;
using Microsoft.VisualStudio.TestTools.UnitTesting;

#nullable disable

namespace Collaboration.WorkTracking.Boards {

  [TestClass]
  public class BoardFieldSchemaTests {

    private static BoardFieldDefinition CreateField(string fieldName, string label, string fieldType, bool isWritable, params string[] allowedValues) {

      BoardFieldDefinition field = new BoardFieldDefinition();
      field.FieldName = fieldName;
      field.Label = label;
      field.FieldType = fieldType;
      field.IsWritable = isWritable;
      field.AllowedValues = allowedValues;

      return field;
    }

    private static BoardFieldDefinition[] CreateDiscovered() {

      return new BoardFieldDefinition[] {
        CreateField("Custom.Severity", "Severity", BoardFieldTypes.String, true, "1 - Critical", "2 - High"),
        CreateField("System.Reason", "Reason", BoardFieldTypes.String, true),
        CreateField("System.BoardColumn", "Board Column", BoardFieldTypes.String, false)
      };
    }

    [TestMethod]
    public void Parse_EmptyJson_ReturnsDefaultSchemaWhichKeepsAllDiscoveredFields() {

      BoardFieldSchema schema = BoardFieldSchema.Parse("  ");
      BoardFieldDefinition[] result = schema.Apply(CreateDiscovered());

      Assert.IsTrue(schema.IncludeDiscoveredFields);
      Assert.AreEqual(3, result.Length);
    }

    [TestMethod]
    public void Parse_AcceptsBareArrayOfEntries() {

      BoardFieldSchema schema = BoardFieldSchema.Parse("[ { \"fieldName\": \"Custom.Team\" } ]");

      Assert.IsTrue(schema.IncludeDiscoveredFields);
      Assert.AreEqual(1, schema.Fields.Length);
      Assert.AreEqual("Custom.Team", schema.Fields[0].FieldName);
    }

    [TestMethod]
    public void Parse_IsCaseInsensitiveForPropertyNamesAndTypes() {

      BoardFieldSchema schema = BoardFieldSchema.Parse("{ \"Fields\": [ { \"FieldName\": \"Custom.Points\", \"Type\": \"INTEGER\" } ] }");

      Assert.AreEqual(BoardFieldTypes.Integer, schema.Fields[0].FieldType);
    }

    [DataTestMethod]
    [DataRow("{ invalid", "no valid JSON")]
    [DataRow("42", "must be a JSON object")]
    [DataRow("{ \"fields\": {} }", "'fields' must be an array")]
    [DataRow("{ \"includeDiscoveredFields\": \"yes\" }", "includeDiscoveredFields")]
    [DataRow("[ 1 ]", "#1 must be an object")]
    [DataRow("[ { \"label\": \"x\" } ]", "has no 'fieldName'")]
    [DataRow("[ { \"fieldName\": \"A.B\", \"type\": \"color\" } ]", "is unknown")]
    [DataRow("[ { \"fieldName\": \"A.B\", \"hidden\": \"true\" } ]", "must be true or false")]
    [DataRow("[ { \"fieldName\": \"A.B\", \"allowedValues\": \"x\" } ]", "must be an array")]
    [DataRow("[ { \"fieldName\": \"A.B\", \"allowedValues\": [ {} ] } ]", "simple values")]
    [DataRow("[ { \"fieldName\": \"A.B\" }, { \"fieldName\": \"a.b\" } ]", "more than once")]
    public void Parse_InvalidJson_ThrowsReadableArgumentException(string json, string expectedMessagePart) {

      ArgumentException exception = Assert.ThrowsExactly<ArgumentException>(() => BoardFieldSchema.Parse(json));

      StringAssert.Contains(exception.Message, expectedMessagePart);
    }

    [TestMethod]
    public void Apply_OverlayEntriesComeFirstAndOverrideLabelAndAllowedValues() {

      BoardFieldSchema schema = BoardFieldSchema.Parse(
        "{ \"fields\": [ { \"fieldName\": \"custom.severity\", \"label\": \"Sev\", \"allowedValues\": [ \"High\", \"Low\" ] } ] }"
      );

      BoardFieldDefinition[] result = schema.Apply(CreateDiscovered());

      Assert.AreEqual("Custom.Severity", result[0].FieldName, "The discovered (exact) field name must be kept.");
      Assert.AreEqual("Sev", result[0].Label);
      CollectionAssert.AreEqual(new string[] { "High", "Low" }, result[0].AllowedValues);
      Assert.AreEqual(3, result.Length);
    }

    [TestMethod]
    public void Apply_HiddenRemovesTheField() {

      BoardFieldSchema schema = BoardFieldSchema.Parse("[ { \"fieldName\": \"System.Reason\", \"hidden\": true } ]");

      BoardFieldDefinition[] result = schema.Apply(CreateDiscovered());

      Assert.IsFalse(result.Any((field) => field.FieldName == "System.Reason"));
      Assert.AreEqual(2, result.Length);
    }

    [TestMethod]
    public void Apply_WithoutDiscoveredFields_OffersOnlyTheListedFields() {

      BoardFieldSchema schema = BoardFieldSchema.Parse(
        "{ \"includeDiscoveredFields\": false, \"fields\": [ { \"fieldName\": \"Custom.Severity\" } ] }"
      );

      BoardFieldDefinition[] result = schema.Apply(CreateDiscovered());

      Assert.AreEqual(1, result.Length);
      Assert.AreEqual("Severity", result[0].Label, "The discovered metadata is still used as default.");
      Assert.IsTrue(result[0].IsWritable);
    }

    [TestMethod]
    public void Apply_WritableCanOnlyRestrictDiscoveredFields() {

      BoardFieldSchema schema = BoardFieldSchema.Parse(
        "[ { \"fieldName\": \"System.BoardColumn\", \"writable\": true }, { \"fieldName\": \"Custom.Severity\", \"writable\": false } ]"
      );

      BoardFieldDefinition[] result = schema.Apply(CreateDiscovered());

      Assert.IsFalse(result.Single((field) => field.FieldName == "System.BoardColumn").IsWritable, "read-only in the system stays read-only");
      Assert.IsFalse(result.Single((field) => field.FieldName == "Custom.Severity").IsWritable);
    }

    [TestMethod]
    public void Apply_OverlayOnlyFieldsAreAddedAndReadOnlyByDefault() {

      BoardFieldSchema schema = BoardFieldSchema.Parse(
        "[ { \"fieldName\": \"Custom.Team\" }, { \"fieldName\": \"Custom.Size\", \"writable\": true, \"type\": \"integer\" } ]"
      );

      BoardFieldDefinition[] result = schema.Apply(new BoardFieldDefinition[0]);

      BoardFieldDefinition team = result.Single((field) => field.FieldName == "Custom.Team");
      Assert.AreEqual("Custom.Team", team.Label);
      Assert.AreEqual(BoardFieldTypes.String, team.FieldType);
      Assert.IsFalse(team.IsWritable);
      Assert.IsTrue(result.Single((field) => field.FieldName == "Custom.Size").IsWritable);
    }

    [TestMethod]
    public void Apply_TypesWhichCannotBeAssignedFromAColumnValueAreNeverWritable() {

      BoardFieldSchema schema = BoardFieldSchema.Parse("[ { \"fieldName\": \"Custom.Due\", \"type\": \"dateTime\", \"writable\": true } ]");

      BoardFieldDefinition[] result = schema.Apply(null);

      Assert.IsFalse(result[0].IsWritable);
    }

    [TestMethod]
    public void Apply_DoesNotModifyTheDiscoveredDefinitions() {

      BoardFieldDefinition[] discovered = CreateDiscovered();
      BoardFieldSchema schema = BoardFieldSchema.Parse("[ { \"fieldName\": \"Custom.Severity\", \"label\": \"Changed\", \"writable\": false } ]");

      schema.Apply(discovered);

      Assert.AreEqual("Severity", discovered[0].Label);
      Assert.IsTrue(discovered[0].IsWritable);
    }

    [TestMethod]
    public void CreateTemplateJson_RoundTripsThroughParse() {

      string json = BoardFieldSchema.CreateTemplateJson(CreateDiscovered());
      BoardFieldSchema schema = BoardFieldSchema.Parse(json);
      BoardFieldDefinition[] result = schema.Apply(CreateDiscovered());

      Assert.AreEqual(3, schema.Fields.Length);
      Assert.AreEqual(3, result.Length);
      CollectionAssert.AreEqual(new string[] { "1 - Critical", "2 - High" }, result[0].AllowedValues);
      Assert.IsFalse(result.Single((field) => field.FieldName == "System.BoardColumn").IsWritable);
    }

    [TestMethod]
    public void Provider_CachesTheDiscoveryAndAppliesTheOverlay() {

      int calls = 0;
      BoardFieldSchemaProvider provider = new BoardFieldSchemaProvider(
        () => {
          calls++;
          return CreateDiscovered();
        },
        BoardFieldSchema.Parse("[ { \"fieldName\": \"System.Reason\", \"hidden\": true } ]")
      );

      Assert.AreEqual(2, provider.GetFieldDefinitions().Length);
      Assert.AreEqual(2, provider.GetFieldDefinitions().Length);
      Assert.AreEqual(1, calls);
    }

    [TestMethod]
    public void Provider_FailedDiscoveryFallsBackToTheOverlayAndIsRetried() {

      int calls = 0;
      BoardFieldSchemaProvider provider = new BoardFieldSchemaProvider(
        () => {
          calls++;
          if (calls == 1) {
            throw new InvalidOperationException("not reachable");
          }
          return CreateDiscovered();
        },
        BoardFieldSchema.Parse("[ { \"fieldName\": \"Custom.Team\" } ]")
      );

      Assert.AreEqual(1, provider.GetFieldDefinitions().Length);
      Assert.AreEqual(4, provider.GetFieldDefinitions().Length);
    }

    [TestMethod]
    public void BoardRegistry_KeepsTheFieldSchemaProvider() {

      BoardRegistry registry = new BoardRegistry();
      BoardFieldSchemaProvider provider = new BoardFieldSchemaProvider(null, null);
      BoardRegistration registration;

      IWorkItemRepository repository = new Connectors.AzureDevOps.AzureDevOpsWorkItemRepository(
        "https://dev.azure.com/MyOrg", "pat", "MyProject", "Task", new Connectors.AzureDevOps.FakeAzureDevOpsHandler()
      );

      registry.Register("b1", "Board 1", false, repository, provider);

      Assert.IsTrue(registry.TryGetBoard("b1", out registration));
      Assert.AreSame(provider, registration.FieldSchemaProvider);

      registry.Unregister("b1");
    }

    [TestMethod]
    public void Provider_MarksOnlyThePromotedFields() {

      BoardFieldSchemaProvider provider = new BoardFieldSchemaProvider(
        CreateDiscovered, null, new string[] { "custom.severity" }, null, false
      );

      BoardFieldDefinition[] result = provider.GetFieldDefinitions();

      Assert.IsTrue(result.Single((field) => field.FieldName == "Custom.Severity").IsPromoted, "Promotion is case-insensitive.");
      Assert.IsFalse(result.Single((field) => field.FieldName == "System.Reason").IsPromoted);
    }

    [TestMethod]
    public void Provider_FullTextFieldsContainTheUniversalAndThePromotedTextFields() {

      Func<BoardFieldDefinition[]> discover = () => new BoardFieldDefinition[] {
        CreateField("Custom.Severity", "Severity", BoardFieldTypes.String, true),
        CreateField("Custom.Notes", "Notes", BoardFieldTypes.Html, true),
        CreateField("Custom.Points", "Points", BoardFieldTypes.Integer, true)
      };
      string[] promoted = new string[] { "Custom.Severity", "Custom.Notes", "Custom.Points" };

      BoardFieldSchemaProvider withoutLongTexts = new BoardFieldSchemaProvider(discover, null, promoted, null, false);
      BoardFieldSchemaProvider withLongTexts = new BoardFieldSchemaProvider(discover, null, promoted, null, true);

      CollectionAssert.AreEqual(new string[] { "Title", "Tags", "Custom.Severity" }, withoutLongTexts.GetFullTextFieldNames());
      CollectionAssert.AreEqual(new string[] { "Title", "Tags", "Custom.Severity", "Custom.Notes" }, withLongTexts.GetFullTextFieldNames());
    }

  }

}
