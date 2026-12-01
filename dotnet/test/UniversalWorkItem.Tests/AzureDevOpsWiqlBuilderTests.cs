using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Text.Json;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

#nullable disable

namespace Collaboration.WorkTracking.Connectors.AzureDevOps {

  /// <summary>
  /// Offline tests for the strict translation of FUSE ExpressionTrees into WIQL.
  /// </summary>
  [TestClass]
  public class AzureDevOpsWiqlBuilderTests {

    private const string _Origin = "https://dev.azure.com/org";
    private const string _Project = "Proj";

    #region " Helpers "

    /// <summary>
    /// Creates a builder for the test project without area scope and without field type resolver.
    /// </summary>
    private static AzureDevOpsWiqlBuilder CreateBuilder() {
      return new AzureDevOpsWiqlBuilder(_Origin, _Project, string.Empty, null);
    }

    /// <summary>
    /// Creates a builder which resolves custom field types via the given dictionary.
    /// </summary>
    private static AzureDevOpsWiqlBuilder CreateBuilder(Dictionary<string, string> fieldTypes) {

      Func<string, string> resolver = (fieldName) => {

        string fieldType;

        if (fieldTypes.TryGetValue(fieldName, out fieldType)) {
          return fieldType;
        }

        return null;
      };

      return new AzureDevOpsWiqlBuilder(_Origin, _Project, string.Empty, resolver);
    }

    /// <summary>
    /// Translates a single predicate into the WHERE condition.
    /// </summary>
    private static string Where(FieldPredicate predicate) {
      return CreateBuilder().BuildWhereClause(ExpressionTree.And(predicate));
    }

    /// <summary>
    /// Creates a predicate with an explicit operator and value.
    /// </summary>
    private static FieldPredicate Predicate(string fieldName, string fuseOperator, object value) {

      FieldPredicate predicate = new FieldPredicate();
      predicate.FieldName = fieldName;
      predicate.Operator = fuseOperator;
      predicate.ValueSerialized = Newtonsoft.Json.JsonConvert.SerializeObject(value);

      return predicate;
    }

    #endregion

    #region " Query Frame (Scope, Ordering) "

    [TestMethod]
    public void BuildQuery_WithoutFilter_ContainsProjectScopeAndStableOrder() {

      string wiql = CreateBuilder().BuildQuery(null, null);

      Assert.AreEqual("SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = 'Proj' ORDER BY [System.Id] ASC", wiql);

    }

    [TestMethod]
    public void BuildQuery_WithAreaScope_RestrictsToAreaSubTree() {

      AzureDevOpsWiqlBuilder builder = new AzureDevOpsWiqlBuilder(_Origin, _Project, "Proj\\Team\\", null);

      string wiql = builder.BuildQuery(ExpressionTree.Empty(), null);

      Assert.AreEqual(
        "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = 'Proj' AND [System.AreaPath] UNDER 'Proj\\Team' ORDER BY [System.Id] ASC",
        wiql
      );

    }

    [TestMethod]
    public void BuildQuery_WithOrFilter_KeepsFilterInParenthesesBehindScope() {

      ExpressionTree filter = ExpressionTree.Or(FieldPredicate.Equal("Title", "a"), FieldPredicate.Equal("Title", "b"));

      string wiql = CreateBuilder().BuildQuery(filter, null);

      Assert.AreEqual(
        "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = 'Proj' AND ([System.Title] = 'a' OR [System.Title] = 'b') ORDER BY [System.Id] ASC",
        wiql
      );

    }

    [TestMethod]
    public void BuildWhereClause_FullTextTreeOfTheFilterBar_IsTranslatedIntoContainsAlternatives() {

      // shape produced by the board UI: AND( OR(Title contains x, Tags contains x, Custom.Severity contains x), Custom.Severity in [..] )
      ExpressionTree fullText = new ExpressionTree();
      fullText.MatchAll = false;
      fullText.Predicates = new List<FieldPredicate> {
        Predicate("Title", FieldOperators.Contains, "login"),
        Predicate("Tags", FieldOperators.Contains, "login"),
        Predicate("Custom.Severity", FieldOperators.Contains, "login")
      };
      ExpressionTree fieldCondition = ExpressionTree.And(Predicate("Custom.Severity", FieldOperators.In, new string[] { "1 - Critical", "2 - High" }));

      ExpressionTree root = new ExpressionTree();
      root.MatchAll = true;
      root.SubTree = new List<ExpressionTree> { fullText, fieldCondition };

      AzureDevOpsWiqlBuilder builder = CreateBuilder(new Dictionary<string, string> { { "Custom.Severity", "string" } });
      string where = builder.BuildWhereClause(root);

      StringAssert.Contains(where, "[System.Title] CONTAINS 'login'");
      StringAssert.Contains(where, "[System.Tags] CONTAINS 'login'");
      StringAssert.Contains(where, "[Custom.Severity] CONTAINS 'login'");
      StringAssert.Contains(where, " OR ");
      StringAssert.Contains(where, "[Custom.Severity] IN ('1 - Critical', '2 - High')");
    }

    [TestMethod]
    public void BuildQuery_WithoutProject_UsesFilterOnly() {

      AzureDevOpsWiqlBuilder builder = new AzureDevOpsWiqlBuilder(_Origin, string.Empty, string.Empty, null);

      string wiql = builder.BuildQuery(null, null);

      Assert.AreEqual("SELECT [System.Id] FROM WorkItems WHERE [System.Id] > 0 ORDER BY [System.Id] ASC", wiql);

    }

    [TestMethod]
    public void BuildOrderByClause_MixedDirections_AppendsIdAsTieBreaker() {

      string orderBy = CreateBuilder().BuildOrderByClause(new string[] { "^ModifiedTimestamp", "Title" });

      Assert.AreEqual(" ORDER BY [System.ChangedDate] DESC, [System.Title] ASC, [System.Id] ASC", orderBy);

    }

    [TestMethod]
    public void BuildOrderByClause_SortedById_DoesNotDuplicateId() {

      string orderBy = CreateBuilder().BuildOrderByClause(new string[] { "^OriginRelatedId" });

      Assert.AreEqual(" ORDER BY [System.Id] DESC", orderBy);

    }

    [TestMethod]
    public void BuildOrderByClause_DuplicateAndConstantFields_AreIgnored() {

      string orderBy = CreateBuilder().BuildOrderByClause(new string[] { "Origin", "Title", "^Title", " ", null });

      Assert.AreEqual(" ORDER BY [System.Title] ASC, [System.Id] ASC", orderBy);

    }

    [TestMethod]
    public void BuildOrderByClause_CustomField_IsUsedByReferenceName() {

      string orderBy = CreateBuilder().BuildOrderByClause(new string[] { "^Microsoft.VSTS.Common.Priority" });

      Assert.AreEqual(" ORDER BY [Microsoft.VSTS.Common.Priority] DESC, [System.Id] ASC", orderBy);

    }

    [TestMethod]
    public void BuildOrderByClause_LongTextOrTags_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => CreateBuilder().BuildOrderByClause(new string[] { "BodyContent" }));
      Assert.ThrowsExactly<NotSupportedException>(() => CreateBuilder().BuildOrderByClause(new string[] { "Tags" }));

    }

    [TestMethod]
    public void BuildOrderByClause_UnknownField_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => CreateBuilder().BuildOrderByClause(new string[] { "Unknown" }));

    }

    #endregion

    #region " Tree Logic (AND / OR / NOT / Nesting) "

    [TestMethod]
    public void BuildWhereClause_NullOrEmptyTree_MatchesAll() {

      AzureDevOpsWiqlBuilder builder = CreateBuilder();

      Assert.AreEqual("[System.Id] > 0", builder.BuildWhereClause(null));
      Assert.AreEqual("[System.Id] > 0", builder.BuildWhereClause(ExpressionTree.Empty()));
      Assert.IsFalse(builder.IsAlwaysFalse(ExpressionTree.Empty()));
      Assert.IsFalse(builder.IsAlwaysFalse(null));

    }

    [TestMethod]
    public void BuildWhereClause_NegatedEmptyTree_MatchesNothing() {

      ExpressionTree filter = ExpressionTree.Empty();
      filter.Negate = true;

      AzureDevOpsWiqlBuilder builder = CreateBuilder();

      Assert.AreEqual("[System.Id] < 0", builder.BuildWhereClause(filter));
      Assert.IsTrue(builder.IsAlwaysFalse(filter));

    }

    [TestMethod]
    public void BuildWhereClause_And_JoinsWithAnd() {

      ExpressionTree filter = ExpressionTree.And(
        FieldPredicate.Equal("Title", "a"),
        FieldPredicate.Equal("ProgressState", "Working.Active")
      );

      string where = CreateBuilder().BuildWhereClause(filter);

      Assert.AreEqual("([System.Title] = 'a' AND [System.State] = 'Active')", where);

    }

    [TestMethod]
    public void BuildWhereClause_Or_JoinsWithOr() {

      ExpressionTree filter = ExpressionTree.Or(
        FieldPredicate.Equal("Title", "a"),
        FieldPredicate.Contains("Title", "b")
      );

      string where = CreateBuilder().BuildWhereClause(filter);

      Assert.AreEqual("([System.Title] = 'a' OR [System.Title] CONTAINS 'b')", where);

    }

    [TestMethod]
    public void BuildWhereClause_NegatedAnd_AppliesDeMorgan() {

      ExpressionTree filter = ExpressionTree.And(
        FieldPredicate.Equal("Title", "a"),
        FieldPredicate.Contains("Title", "b")
      );
      filter.Negate = true;

      string where = CreateBuilder().BuildWhereClause(filter);

      Assert.AreEqual("([System.Title] <> 'a' OR [System.Title] NOT CONTAINS 'b')", where);

    }

    [TestMethod]
    public void BuildWhereClause_NegatedOr_AppliesDeMorgan() {

      ExpressionTree filter = ExpressionTree.Or(
        FieldPredicate.Less("EstimatedEffort", 3),
        FieldPredicate.Greater("EstimatedEffort", 8)
      );
      filter.Negate = true;

      string where = CreateBuilder().BuildWhereClause(filter);

      Assert.AreEqual(
        "([Microsoft.VSTS.Scheduling.RemainingWork] >= 3 AND [Microsoft.VSTS.Scheduling.RemainingWork] <= 8)",
        where
      );

    }

    [TestMethod]
    public void BuildWhereClause_NestedSubTrees_AreTranslatedRecursively() {

      ExpressionTree inner = ExpressionTree.And(
        FieldPredicate.Greater("EstimatedEffort", 5),
        FieldPredicate.Contains("Tags", "urgent")
      );

      ExpressionTree filter = new ExpressionTree();
      filter.MatchAll = false;
      filter.Predicates = new List<FieldPredicate> { FieldPredicate.Contains("Title", "x") };
      filter.SubTree = new List<ExpressionTree> { inner };

      string where = CreateBuilder().BuildWhereClause(filter);

      Assert.AreEqual(
        "([System.Title] CONTAINS 'x' OR ([Microsoft.VSTS.Scheduling.RemainingWork] > 5 AND [System.Tags] CONTAINS 'urgent'))",
        where
      );

    }

    [TestMethod]
    public void BuildWhereClause_DoubleNegation_RestoresOriginalOperators() {

      ExpressionTree inner = ExpressionTree.And(FieldPredicate.Contains("Title", "x"));
      inner.Negate = true;

      ExpressionTree filter = new ExpressionTree();
      filter.Negate = true;
      filter.Predicates = new List<FieldPredicate>();
      filter.SubTree = new List<ExpressionTree> { inner };

      string where = CreateBuilder().BuildWhereClause(filter);

      Assert.AreEqual("[System.Title] CONTAINS 'x'", where);

    }

    [TestMethod]
    public void BuildWhereClause_NegatedSubTreeInsideAnd_OnlyNegatesSubTree() {

      ExpressionTree negated = ExpressionTree.Or(
        FieldPredicate.Equal("ProgressState", "Done"),
        FieldPredicate.Equal("ProgressState", "Discontinued.Removed")
      );
      negated.Negate = true;

      ExpressionTree filter = ExpressionTree.And(FieldPredicate.Contains("Title", "bug"));
      filter.SubTree = new List<ExpressionTree> { negated };

      string where = CreateBuilder().BuildWhereClause(filter);

      Assert.AreEqual("([System.Title] CONTAINS 'bug' AND [System.State] <> 'Done' AND [System.State] <> 'Removed')", where);

    }

    [TestMethod]
    public void BuildWhereClause_ConstantTrueInAnd_IsRemoved() {

      ExpressionTree filter = ExpressionTree.And(
        FieldPredicate.Equal("Origin", _Origin),
        FieldPredicate.Equal("Title", "a")
      );

      Assert.AreEqual("[System.Title] = 'a'", CreateBuilder().BuildWhereClause(filter));

    }

    [TestMethod]
    public void BuildWhereClause_ConstantTrueInOr_MatchesAll() {

      ExpressionTree filter = ExpressionTree.Or(
        FieldPredicate.Equal("Origin", _Origin),
        FieldPredicate.Equal("Title", "a")
      );

      Assert.AreEqual("[System.Id] > 0", CreateBuilder().BuildWhereClause(filter));

    }

    [TestMethod]
    public void BuildWhereClause_ConstantFalseInAnd_MatchesNothing() {

      ExpressionTree filter = ExpressionTree.And(
        FieldPredicate.Equal("Origin", "https://other.example"),
        FieldPredicate.Equal("Title", "a")
      );

      AzureDevOpsWiqlBuilder builder = CreateBuilder();

      Assert.AreEqual("[System.Id] < 0", builder.BuildWhereClause(filter));
      Assert.IsTrue(builder.IsAlwaysFalse(filter));

    }

    [TestMethod]
    public void BuildWhereClause_ConstantFalseInOr_IsRemoved() {

      ExpressionTree filter = ExpressionTree.Or(
        FieldPredicate.Equal("Class", "Jira.Bug"),
        FieldPredicate.Equal("Title", "a")
      );

      Assert.AreEqual("[System.Title] = 'a'", CreateBuilder().BuildWhereClause(filter));

    }

    [TestMethod]
    public void BuildWhereClause_NullPredicateOrSubTree_Throws() {

      ExpressionTree withNullPredicate = new ExpressionTree();
      withNullPredicate.Predicates = new List<FieldPredicate> { null };

      ExpressionTree withNullSubTree = new ExpressionTree();
      withNullSubTree.SubTree = new List<ExpressionTree> { null };

      Assert.ThrowsExactly<NotSupportedException>(() => CreateBuilder().BuildWhereClause(withNullPredicate));
      Assert.ThrowsExactly<NotSupportedException>(() => CreateBuilder().BuildWhereClause(withNullSubTree));

    }

    [TestMethod]
    public void BuildWhereClause_UnsupportedPartInsideOr_ThrowsInsteadOfDropping() {

      // dropping the unsupported part would broaden the result - so the whole translation must fail
      ExpressionTree filter = ExpressionTree.Or(
        FieldPredicate.Equal("Title", "a"),
        Predicate("Title", FieldOperators.EndsWith, "z")
      );

      Assert.ThrowsExactly<NotSupportedException>(() => CreateBuilder().BuildWhereClause(filter));

    }

    #endregion

    #region " Operators & Literals "

    [TestMethod]
    public void Contains_OnTextField_IsSubstringSearch() {

      Assert.AreEqual("[System.Title] CONTAINS 'abc'", Where(FieldPredicate.Contains("Title", "abc")));

    }

    [TestMethod]
    public void Contains_WithEmptyString_MatchesAll() {

      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.Contains("Title", "")));

    }

    [TestMethod]
    public void GreaterOrEqual_OnNumericField_IsRelational() {

      // FUSE uses the same operator constant ('>=') for 'Contains' and 'GreaterOrEqual'
      Assert.AreEqual("[Microsoft.VSTS.Scheduling.RemainingWork] >= 3", Where(FieldPredicate.GreaterOrEqual("EstimatedEffort", 3)));

    }

    [TestMethod]
    public void LessOrEqual_OnNumericField_IsRelational() {

      // FUSE uses the same operator constant ('<=') for 'SubstringOf' and 'LessOrEqual'
      Assert.AreEqual("[Microsoft.VSTS.Scheduling.CompletedWork] <= 2.5", Where(FieldPredicate.LessOrEqual("ProgressEffort", 2.5)));

    }

    [TestMethod]
    public void SubstringOf_OnTextField_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.SubstringOf("Title", "abc")));

    }

    [TestMethod]
    public void StartsWithAndEndsWith_OnTextField_Throw() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.StartsWith("Title", "abc")));
      Assert.ThrowsExactly<NotSupportedException>(() => Where(Predicate("Title", FieldOperators.EndsWith, "abc")));

    }

    [TestMethod]
    public void UnknownOperator_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(Predicate("Title", "~~", "abc")));
      Assert.ThrowsExactly<NotSupportedException>(() => Where(Predicate("Title", "", "abc")));

    }

    [TestMethod]
    public void Equal_WithSingleQuote_IsEscaped() {

      Assert.AreEqual("[System.Title] = 'O''Neil'", Where(FieldPredicate.Equal("Title", "O'Neil")));

    }

    [TestMethod]
    public void Equal_WithNull_ComparesWithEmptyString() {

      Assert.AreEqual("[System.AssignedTo] = ''", Where(FieldPredicate.Equal("AssignedTo", null)));
      Assert.AreEqual("[System.AssignedTo] <> ''", Where(FieldPredicate.NotEqual("AssignedTo", null)));

    }

    [TestMethod]
    public void RelationalOperator_OnIdentity_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Greater("AssignedTo", "a")));

    }

    [TestMethod]
    public void In_OnTextField_IsTranslatedAndDeduplicated() {

      FieldPredicate predicate = Predicate("Title", FieldOperators.In, new string[] { "a", "b", "a" });

      Assert.AreEqual("[System.Title] IN ('a', 'b')", Where(predicate));

    }

    [TestMethod]
    public void In_WithEmptyList_MatchesNothing() {

      FieldPredicate predicate = Predicate("Title", FieldOperators.In, new string[0]);

      Assert.AreEqual("[System.Id] < 0", Where(predicate));

    }

    [TestMethod]
    public void In_WithNull_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(Predicate("Title", FieldOperators.In, null)));

    }

    [TestMethod]
    public void NegatedIn_IsNotIn() {

      ExpressionTree filter = ExpressionTree.And(Predicate("Title", FieldOperators.In, new string[] { "a", "b" }));
      filter.Negate = true;

      Assert.AreEqual("[System.Title] NOT IN ('a', 'b')", CreateBuilder().BuildWhereClause(filter));

    }

    [TestMethod]
    public void ArrayValue_ForScalarOperator_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Equal("Title", new string[] { "a", "b" })));

    }

    [TestMethod]
    public void SerializedArrayValues_AreNormalized() {

      FieldPredicate predicate = Predicate("Title", FieldOperators.In, new string[] { "a", "b" });

      Assert.AreEqual("[System.Title] IN ('a', 'b')", Where(predicate));

    }

    [TestMethod]
    public void RawSerializedValues_AreNormalized() {

      FieldPredicate predicate = new FieldPredicate();
      predicate.FieldName = "OriginRelatedId";
      predicate.Operator = FieldOperators.In;
      predicate.ValueSerialized = "[1, 2]";

      Assert.AreEqual("[System.Id] IN (1, 2)", Where(predicate));

    }

    [TestMethod]
    public void NonJsonSerializedValue_IsTreatedAsText() {

      FieldPredicate predicate = new FieldPredicate();
      predicate.FieldName = "Title";
      predicate.Operator = FieldOperators.Equal;
      predicate.ValueSerialized = "x";

      Assert.AreEqual("[System.Title] = 'x'", Where(predicate));

    }

    [TestMethod]
    public void DateValue_IsFormattedAsUtcIso8601() {

      DateTime value = new DateTime(2024, 1, 2, 3, 4, 5, DateTimeKind.Utc);

      Assert.AreEqual("[System.ChangedDate] > '2024-01-02T03:04:05.000Z'", Where(FieldPredicate.Greater("ModifiedTimestamp", value)));

    }

    [TestMethod]
    public void DateValue_AsString_IsParsed() {

      Assert.AreEqual(
        "[System.CreatedDate] >= '2024-01-02T03:04:05.000Z'",
        Where(FieldPredicate.GreaterOrEqual("CreatedTimestamp", "2024-01-02T03:04:05Z"))
      );

    }

    [TestMethod]
    public void DateField_WithInvalidValue_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Greater("CreatedTimestamp", "yesterday")));

    }

    [TestMethod]
    public void NumericField_WithInvalidValue_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Greater("EstimatedEffort", "many")));

    }

    [TestMethod]
    public void NumericField_WithNumericString_IsAccepted() {

      Assert.AreEqual("[Microsoft.VSTS.Common.StackRank] < 12.5", Where(FieldPredicate.Less("ManualReorderedPriority", "12.5")));

    }

    [TestMethod]
    public void NumericField_ContainsWithNonNumericValue_Throws() {

      // '>=' on numeric fields is 'GreaterOrEqual' - a text value can not be compared
      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Contains("EstimatedEffort", "abc")));

    }

    #endregion

    #region " Universal Fields "

    [TestMethod]
    public void ProgressState_Equal_MapsToNativeState() {

      Assert.AreEqual("[System.State] = 'Active'", Where(FieldPredicate.Equal("ProgressState", "Working.Active")));
      Assert.AreEqual("[System.State] = 'Committed'", Where(FieldPredicate.Equal("ProgressState", "Working.Committed")));
      Assert.AreEqual("[System.State] = 'New'", Where(FieldPredicate.Equal("ProgressState", "New")));
      Assert.AreEqual("[System.State] = 'Done'", Where(FieldPredicate.Equal("ProgressState", "Done")));
      Assert.AreEqual("[System.State] = 'Closed'", Where(FieldPredicate.Equal("ProgressState", "Done.Closed")));
      Assert.AreEqual("[System.State] = 'My State'", Where(FieldPredicate.Equal("ProgressState", "Working.My State")));

    }

    [TestMethod]
    public void ProgressState_EqualWithImpossibleCombination_MatchesNothing() {

      // 'Closed' always maps to 'Done.Closed' - so 'Working.Closed' can never occur
      Assert.AreEqual("[System.Id] < 0", Where(FieldPredicate.Equal("ProgressState", "Working.Closed")));
      Assert.AreEqual("[System.Id] < 0", Where(FieldPredicate.Equal("ProgressState", "")));

    }

    [TestMethod]
    public void ProgressState_NotEqual_MapsToNativeState() {

      Assert.AreEqual("[System.State] <> 'Active'", Where(FieldPredicate.NotEqual("ProgressState", "Working.Active")));
      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.NotEqual("ProgressState", "Working.Closed")));

    }

    [TestMethod]
    public void ProgressState_In_IsTranslatedToAlternatives() {

      FieldPredicate predicate = Predicate("ProgressState", FieldOperators.In, new string[] { "New", "Working.Active", "Working.Closed" });

      Assert.AreEqual("([System.State] = 'New' OR [System.State] = 'Active')", Where(predicate));

    }

    [TestMethod]
    public void ProgressState_StartsWithRootState_MatchesAllStatesOfRoot() {

      Assert.AreEqual(
        "[System.State] IN ('Closed', 'Done', 'Completed')",
        Where(FieldPredicate.StartsWith("ProgressState", "Done"))
      );

    }

    [TestMethod]
    public void ProgressState_StartsWithDefaultRootState_ExcludesAllOtherKnownStates() {

      // custom states are mapped to 'Working' - so 'Working' is expressed by excluding all other known states
      Assert.AreEqual(
        "[System.State] NOT IN ('New', 'Proposed', 'To Do', 'Approved', 'Closed', 'Done', 'Completed', 'Removed', 'Cut')",
        Where(FieldPredicate.StartsWith("ProgressState", "Working"))
      );

    }

    [TestMethod]
    public void ProgressState_StartsWithRootAndDot_ExcludesBareRootState() {

      Assert.AreEqual(
        "([System.State] IN ('Closed', 'Done', 'Completed') AND [System.State] <> 'Done')",
        Where(FieldPredicate.StartsWith("ProgressState", "Done."))
      );

    }

    [TestMethod]
    public void ProgressState_StartsWithPartialRootName_MatchesAllCoveredRoots() {

      Assert.AreEqual(
        "([System.State] IN ('Closed', 'Done', 'Completed') OR [System.State] IN ('Removed', 'Cut'))",
        Where(FieldPredicate.StartsWith("ProgressState", "D"))
      );

    }

    [TestMethod]
    public void ProgressState_StartsWithUnmappedRoot_MatchesNothing() {

      Assert.AreEqual("[System.Id] < 0", Where(FieldPredicate.StartsWith("ProgressState", "Suspended")));
      Assert.AreEqual("[System.Id] < 0", Where(FieldPredicate.StartsWith("ProgressState", "Xyz")));

    }

    [TestMethod]
    public void ProgressState_StartsWithEmpty_MatchesAll() {

      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.StartsWith("ProgressState", "")));

    }

    [TestMethod]
    public void ProgressState_StartsWithPartialSubState_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.StartsWith("ProgressState", "Working.Act")));

    }

    [TestMethod]
    public void ProgressState_Contains_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Contains("ProgressState", "Act")));

    }

    [TestMethod]
    public void Class_Equal_MapsToNativeWorkItemType() {

      Assert.AreEqual("[System.WorkItemType] = 'Bug'", Where(FieldPredicate.Equal("Class", "AzureDevOps.Bug")));
      Assert.AreEqual("[System.WorkItemType] = 'User Story'", Where(FieldPredicate.Equal("Class", "AzureDevOps.UserStory")));
      Assert.AreEqual("[System.WorkItemType] = 'User Story'", Where(FieldPredicate.Equal("Class", "AzureDevOps.User Story")));
      Assert.AreEqual("[System.WorkItemType] = 'Product Backlog Item'", Where(FieldPredicate.Equal("Class", "azuredevops.ProductBacklogItem")));

    }

    [TestMethod]
    public void Class_ForeignClass_MatchesNothingOrAll() {

      Assert.AreEqual("[System.Id] < 0", Where(FieldPredicate.Equal("Class", "Jira.Bug")));
      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.NotEqual("Class", "Jira.Bug")));

    }

    [TestMethod]
    public void Class_In_IgnoresForeignClasses() {

      FieldPredicate predicate = Predicate("Class", FieldOperators.In, new string[] { "AzureDevOps.Bug", "Jira.Bug", "AzureDevOps.Task" });

      Assert.AreEqual("[System.WorkItemType] IN ('Bug', 'Task')", Where(predicate));

    }

    [TestMethod]
    public void Class_StartsWithPrefix_MatchesAllOtherwiseThrows() {

      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.StartsWith("Class", "AzureDevOps.")));
      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.StartsWith("Class", "Azure")));
      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.StartsWith("Class", "AzureDevOps.B")));

    }

    [TestMethod]
    public void ConcernArea_Equal_IsConvertedToNativeAreaPath() {

      Assert.AreEqual("[System.AreaPath] = 'Proj\\Team\\Sub'", Where(FieldPredicate.Equal("ConcernArea", "/Team/Sub/")));
      Assert.AreEqual("[System.AreaPath] = 'Proj'", Where(FieldPredicate.Equal("ConcernArea", "/")));

    }

    [TestMethod]
    public void ConcernArea_StartsWithCompletePrefix_IsUnder() {

      Assert.AreEqual("[System.AreaPath] UNDER 'Proj\\Team'", Where(FieldPredicate.StartsWith("ConcernArea", "/Team/")));

    }

    [TestMethod]
    public void ConcernArea_StartsWithRootOrForeignPrefix_IsConstant() {

      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.StartsWith("ConcernArea", "/")));
      Assert.AreEqual("[System.Id] < 0", Where(FieldPredicate.StartsWith("ConcernArea", "Team/")));

    }

    [TestMethod]
    public void ConcernArea_StartsWithIncompletePrefix_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.StartsWith("ConcernArea", "/Te")));

    }

    [TestMethod]
    public void ConcernArea_Contains_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Contains("ConcernArea", "Team")));

    }

    [TestMethod]
    public void IterationPath_StartsWithCompletePrefix_MatchesDescendantsOnly() {

      Assert.AreEqual(
        "([System.IterationPath] UNDER 'Proj\\Sprint' AND [System.IterationPath] <> 'Proj\\Sprint')",
        Where(FieldPredicate.StartsWith("System.IterationPath", "Proj\\Sprint\\"))
      );

    }

    [TestMethod]
    public void IterationPath_Equal_NormalizesSlashes() {

      Assert.AreEqual("[System.IterationPath] = 'Proj\\Sprint 1'", Where(FieldPredicate.Equal("System.IterationPath", "Proj/Sprint 1/")));

    }

    [TestMethod]
    public void OriginRelatedId_IsTranslatedToNumericId() {

      Assert.AreEqual("[System.Id] = 42", Where(FieldPredicate.Equal("OriginRelatedId", "42")));
      Assert.AreEqual("[System.Id] >= 10", Where(FieldPredicate.GreaterOrEqual("OriginRelatedId", 10)));
      Assert.AreEqual("[System.Id] <> 7", Where(FieldPredicate.NotEqual("OriginRelatedId", 7L)));

    }

    [TestMethod]
    public void OriginRelatedId_NonNumeric_IsConstant() {

      Assert.AreEqual("[System.Id] < 0", Where(FieldPredicate.Equal("OriginRelatedId", "abc")));
      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.NotEqual("OriginRelatedId", "abc")));
      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Greater("OriginRelatedId", "abc")));

    }

    [TestMethod]
    public void OriginRelatedId_In_IgnoresNonNumericIds() {

      FieldPredicate predicate = Predicate("OriginRelatedId", FieldOperators.In, new object[] { "1", "x", 3, 3.5 });

      Assert.AreEqual("[System.Id] IN (1, 3)", Where(predicate));

    }

    [TestMethod]
    public void Origin_IsEvaluatedAsConstant() {

      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.Equal("Origin", _Origin)));
      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.Equal("Origin", _Origin + "/")));
      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.Equal("Origin", _Origin.ToUpperInvariant())));
      Assert.AreEqual("[System.Id] < 0", Where(FieldPredicate.Equal("Origin", "https://dev.azure.com/other")));
      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.Contains("Origin", "azure")));
      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.StartsWith("Origin", "https://")));

    }

    [TestMethod]
    public void ConstantFields_AreEvaluatedLocally() {

      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.Equal("StorageArea", "/Proj/")));
      Assert.AreEqual("[System.Id] > 0", Where(FieldPredicate.Equal("BodyContentMimetype", "text/html")));
      Assert.AreEqual("[System.Id] < 0", Where(FieldPredicate.Equal("EffortUnit", "days")));

    }

    [TestMethod]
    public void ConstantField_RelationalOperator_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Greater("Origin", "a")));

    }

    [TestMethod]
    public void FieldNames_AreCaseInsensitive() {

      Assert.AreEqual("[System.Title] = 'a'", Where(FieldPredicate.Equal("title", "a")));
      Assert.AreEqual("[System.Title] = 'a'", Where(FieldPredicate.Equal("  TITLE ", "a")));

    }

    #endregion

    #region " Long Text & Tags "

    [TestMethod]
    public void BodyContent_ContainsWithoutOptIn_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Contains("BodyContent", "foo")));

    }

    [TestMethod]
    public void BodyContent_ContainsWithOptIn_UsesFullTextSearch() {

      AzureDevOpsWiqlBuilder builder = CreateBuilder();
      builder.AllowFullTextApproximation = true;

      string where = builder.BuildWhereClause(ExpressionTree.And(FieldPredicate.Contains("BodyContent", "foo")));

      Assert.AreEqual("[System.Description] CONTAINS WORDS 'foo'", where);

    }

    [TestMethod]
    public void BodyContent_NegatedContainsWithOptIn_UsesNegatedFullTextSearch() {

      AzureDevOpsWiqlBuilder builder = CreateBuilder();
      builder.AllowFullTextApproximation = true;

      ExpressionTree filter = ExpressionTree.And(FieldPredicate.Contains("BodyContent", "foo"));
      filter.Negate = true;

      Assert.AreEqual("[System.Description] NOT CONTAINS WORDS 'foo'", builder.BuildWhereClause(filter));

    }

    [TestMethod]
    public void BodyContent_EmptyChecks_AreSupported() {

      Assert.AreEqual("[System.Description] = ''", Where(FieldPredicate.Equal("BodyContent", null)));
      Assert.AreEqual("[System.Description] <> ''", Where(FieldPredicate.NotEqual("BodyContent", "")));

    }

    [TestMethod]
    public void BodyContent_EqualWithValue_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Equal("BodyContent", "full text")));

    }

    [TestMethod]
    public void Tags_Contains_IsHasTag() {

      Assert.AreEqual("[System.Tags] CONTAINS 'urgent'", Where(FieldPredicate.Contains("Tags", " urgent ")));

    }

    [TestMethod]
    public void Tags_NegatedContains_IsHasNotTag() {

      ExpressionTree filter = ExpressionTree.And(FieldPredicate.Contains("Tags", "urgent"));
      filter.Negate = true;

      Assert.AreEqual("[System.Tags] NOT CONTAINS 'urgent'", CreateBuilder().BuildWhereClause(filter));

    }

    [TestMethod]
    public void Tags_In_IsHasAnyTag() {

      FieldPredicate predicate = Predicate("Tags", FieldOperators.In, new string[] { "a", "b" });

      Assert.AreEqual("([System.Tags] CONTAINS 'a' OR [System.Tags] CONTAINS 'b')", Where(predicate));

    }

    [TestMethod]
    public void Tags_EmptyChecks_AreSupported() {

      Assert.AreEqual("[System.Tags] = ''", Where(FieldPredicate.Equal("Tags", null)));
      Assert.AreEqual("[System.Tags] <> ''", Where(FieldPredicate.NotEqual("Tags", new string[0])));

    }

    [TestMethod]
    public void Tags_InvalidUsages_Throw() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Equal("Tags", "a")));
      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Contains("Tags", "a;b")));
      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Contains("Tags", " ")));
      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.StartsWith("Tags", "a")));

    }

    #endregion

    #region " Custom Fields "

    [TestMethod]
    public void UnknownFieldName_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Equal("Unknown", "a")));
      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Equal("", "a")));

    }

    [TestMethod]
    public void UnmappedWorkItemProperty_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Equal("LinkedItems", "a")));

    }

    [TestMethod]
    public void UnsafeReferenceName_Throws() {

      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Equal("Custom.X] = 1 OR [System.Id", "a")));
      Assert.ThrowsExactly<NotSupportedException>(() => Where(FieldPredicate.Equal("Custom.X'", "a")));

    }

    [TestMethod]
    public void WellKnownAdoField_UsesKnownType() {

      Assert.AreEqual("[Microsoft.VSTS.Common.Priority] = 1", Where(FieldPredicate.Equal("Microsoft.VSTS.Common.Priority", 1)));
      Assert.AreEqual("[Microsoft.VSTS.Common.Priority] <= 2", Where(FieldPredicate.LessOrEqual("Microsoft.VSTS.Common.Priority", "2")));
      Assert.AreEqual("[System.Reason] CONTAINS 'x'", Where(FieldPredicate.Contains("System.Reason", "x")));

    }

    [TestMethod]
    public void CustomField_WithResolvedNumericType_IsRelational() {

      Dictionary<string, string> types = new Dictionary<string, string> { { "Custom.Score", "integer" } };
      AzureDevOpsWiqlBuilder builder = CreateBuilder(types);

      string where = builder.BuildWhereClause(ExpressionTree.And(FieldPredicate.GreaterOrEqual("Custom.Score", "5")));

      Assert.AreEqual("[Custom.Score] >= 5", where);

    }

    [TestMethod]
    public void CustomField_WithResolvedStringType_ContainsIsSubstring() {

      Dictionary<string, string> types = new Dictionary<string, string> { { "Custom.Customer", "string" } };
      AzureDevOpsWiqlBuilder builder = CreateBuilder(types);

      string where = builder.BuildWhereClause(ExpressionTree.And(FieldPredicate.Contains("Custom.Customer", "ACME")));

      Assert.AreEqual("[Custom.Customer] CONTAINS 'ACME'", where);

    }

    [TestMethod]
    public void CustomField_WithResolvedHtmlType_ContainsThrows() {

      Dictionary<string, string> types = new Dictionary<string, string> { { "Custom.Notes", "html" } };
      AzureDevOpsWiqlBuilder builder = CreateBuilder(types);

      Assert.ThrowsExactly<NotSupportedException>(() => builder.BuildWhereClause(ExpressionTree.And(FieldPredicate.Contains("Custom.Notes", "x"))));

    }

    [TestMethod]
    public void CustomField_WithResolvedBooleanType_IsTranslated() {

      Dictionary<string, string> types = new Dictionary<string, string> { { "Custom.Flag", "boolean" } };
      AzureDevOpsWiqlBuilder builder = CreateBuilder(types);

      Assert.AreEqual("[Custom.Flag] = True", builder.BuildWhereClause(ExpressionTree.And(FieldPredicate.Equal("Custom.Flag", "true"))));
      Assert.ThrowsExactly<NotSupportedException>(() => builder.BuildWhereClause(ExpressionTree.And(FieldPredicate.Equal("Custom.Flag", "maybe"))));
      Assert.ThrowsExactly<NotSupportedException>(() => builder.BuildWhereClause(ExpressionTree.And(FieldPredicate.Greater("Custom.Flag", true))));

    }

    [TestMethod]
    public void CustomField_WithResolvedDateType_IsTranslated() {

      Dictionary<string, string> types = new Dictionary<string, string> { { "Custom.Due", "dateTime" } };
      AzureDevOpsWiqlBuilder builder = CreateBuilder(types);

      string where = builder.BuildWhereClause(ExpressionTree.And(FieldPredicate.Less("Custom.Due", "2025-06-30T00:00:00Z")));

      Assert.AreEqual("[Custom.Due] < '2025-06-30T00:00:00.000Z'", where);

    }

    [TestMethod]
    public void CustomField_Untyped_DerivesSemanticFromValue() {

      Assert.AreEqual("[Custom.Score] >= 5", Where(FieldPredicate.GreaterOrEqual("Custom.Score", 5)));
      Assert.AreEqual("[Custom.Text] CONTAINS 'abc'", Where(FieldPredicate.Contains("Custom.Text", "abc")));
      Assert.AreEqual("[Custom.Flag] = False", Where(FieldPredicate.Equal("Custom.Flag", false)));

      DateTime due = new DateTime(2025, 1, 1, 0, 0, 0, DateTimeKind.Utc);
      Assert.AreEqual("[Custom.Due] > '2025-01-01T00:00:00.000Z'", Where(FieldPredicate.Greater("Custom.Due", due)));

    }

    [TestMethod]
    public void CustomField_UntypedIn_DerivesSemanticFromFirstNonNullElement() {

      FieldPredicate predicate = Predicate("Custom.Score", FieldOperators.In, new object[] { 1, 2 });

      Assert.AreEqual("[Custom.Score] IN (1, 2)", Where(predicate));

    }

    [TestMethod]
    public void ConvertAdoFieldTypeToKind_MapsAllKnownTypes() {

      Assert.AreEqual(AdoQueryFieldKind.Text, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("string"));
      Assert.AreEqual(AdoQueryFieldKind.Text, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("picklistString"));
      Assert.AreEqual(AdoQueryFieldKind.LongText, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("html"));
      Assert.AreEqual(AdoQueryFieldKind.LongText, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("plainText"));
      Assert.AreEqual(AdoQueryFieldKind.Number, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("integer"));
      Assert.AreEqual(AdoQueryFieldKind.Number, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("double"));
      Assert.AreEqual(AdoQueryFieldKind.Date, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("dateTime"));
      Assert.AreEqual(AdoQueryFieldKind.Boolean, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("boolean"));
      Assert.AreEqual(AdoQueryFieldKind.TreePath, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("treePath"));
      Assert.AreEqual(AdoQueryFieldKind.Identity, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("identity"));
      Assert.AreEqual(AdoQueryFieldKind.Untyped, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind(null));
      Assert.AreEqual(AdoQueryFieldKind.Untyped, AzureDevOpsWiqlBuilder.ConvertAdoFieldTypeToKind("somethingNew"));

    }

    [TestMethod]
    public void IsSafeAdoReferenceName_ValidatesReferenceNames() {

      Assert.IsTrue(AzureDevOpsWiqlBuilder.IsSafeAdoReferenceName("Custom.MyField"));
      Assert.IsTrue(AzureDevOpsWiqlBuilder.IsSafeAdoReferenceName("Microsoft.VSTS.Common.Priority"));
      Assert.IsTrue(AzureDevOpsWiqlBuilder.IsSafeAdoReferenceName("Custom.My_Field2"));
      Assert.IsFalse(AzureDevOpsWiqlBuilder.IsSafeAdoReferenceName("NoDot"));
      Assert.IsFalse(AzureDevOpsWiqlBuilder.IsSafeAdoReferenceName(".Leading"));
      Assert.IsFalse(AzureDevOpsWiqlBuilder.IsSafeAdoReferenceName("Trailing."));
      Assert.IsFalse(AzureDevOpsWiqlBuilder.IsSafeAdoReferenceName("Double..Dot"));
      Assert.IsFalse(AzureDevOpsWiqlBuilder.IsSafeAdoReferenceName("Custom.With Space"));
      Assert.IsFalse(AzureDevOpsWiqlBuilder.IsSafeAdoReferenceName("Custom.X]"));
      Assert.IsFalse(AzureDevOpsWiqlBuilder.IsSafeAdoReferenceName(null));

    }

    [TestMethod]
    public void FormatDateTime_TreatsUnspecifiedAsUtc() {

      DateTime unspecified = new DateTime(2024, 5, 6, 7, 8, 9, 123, DateTimeKind.Unspecified);

      Assert.AreEqual("2024-05-06T07:08:09.123Z", AzureDevOpsWiqlBuilder.FormatDateTime(unspecified));

    }

    [TestMethod]
    public void QuoteString_EscapesSingleQuotes() {

      Assert.AreEqual("'a''b'''", AzureDevOpsWiqlBuilder.QuoteString("a'b'"));
      Assert.AreEqual("''", AzureDevOpsWiqlBuilder.QuoteString(null));

    }

    #endregion

  }

}
