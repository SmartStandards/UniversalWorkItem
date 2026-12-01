#if NET5_0_OR_GREATER

using Newtonsoft.Json.Linq;
using System;
using System.Collections;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.Json;

namespace Collaboration.WorkTracking.Connectors.AzureDevOps {

  /// <summary>
  /// The semantic kind
  /// </summary>
  internal enum AdoQueryFieldKind {

    /// <summary> Single-line string field (CONTAINS, =, &lt;&gt;, &lt;, &gt;, IN). </summary>
    Text,

    /// <summary> Long text / HTML field (only 'is empty' checks and - opt-in - CONTAINS WORDS). </summary>
    LongText,

    /// <summary> Identity field (persons or groups). </summary>
    Identity,

    /// <summary> The universal 'ConcernArea' ('/Area/Sub/'), mapped to 'System.AreaPath'. </summary>
    UniversalAreaPath,

    /// <summary> A native Azure DevOps tree path ('Project\Area\Sub'), e.g. 'System.IterationPath'. </summary>
    TreePath,

    /// <summary> The universal 'ProgressState' ('Working.Committed'), mapped to 'System.State'. </summary>
    UniversalState,

    /// <summary> The tag list ('System.Tags'). </summary>
    Tags,

    /// <summary> The universal 'Class' ('AzureDevOps.Bug'), mapped to 'System.WorkItemType'. </summary>
    UniversalWorkItemType,

    /// <summary> The numeric work item id. </summary>
    Id,

    /// <summary> Numeric field (integer or double). </summary>
    Number,

    /// <summary> Date/time field. </summary>
    Date,

    /// <summary> Boolean field. </summary>
    Boolean,

    /// <summary> A field which has a constant value for all work items of this repository (e.g. 'Origin'). </summary>
    Constant,

    /// <summary> A custom field whose type is unknown (operator semantics are derived from the value type). </summary>
    Untyped

  }

  /// <summary>
  /// Translates FUSE ExpressionTrees into WIQL (Work Item Query Language) for Azure DevOps Services.
  /// The translation is STRICT: every part of a filter is either translated with exactly the same semantics,
  /// or a NotSupportedException is thrown (nothing is silently dropped, which would broaden or narrow the result).
  /// Supported are arbitrary nested AND/OR groups, negation (applied via De Morgan, using the negated WIQL operators),
  /// the universal WorkItem fields, tags and all Azure DevOps fields addressed by their reference name
  /// (e.g. 'Custom.MyField' or 'Microsoft.VSTS.Common.Priority').
  /// NOTE: FUSE uses the SAME operator constants for 'Contains' and 'GreaterOrEqual' ('&gt;=') as well as for
  /// 'SubstringOf' and 'LessOrEqual' ('&lt;='). Therefore the semantic of these operators depends on the field type.
  /// </summary>
  internal sealed class AzureDevOpsWiqlBuilder {

    private const string _AlwaysTrueCondition = "[System.Id] > 0";
    private const string _AlwaysFalseCondition = "[System.Id] < 0";
    private const string _HtmlMimetype = "text/html";
    private const string _EffortUnit = "hours";

    private readonly string _Origin;
    private readonly string _ProjectName;
    private readonly string _AreaScopePath;
    private readonly Func<string, string> _FieldTypeResolver;
    private bool _AllowFullTextApproximation = false;

    /// <summary>
    /// Ctor.
    /// </summary>
    /// <param name="origin">The origin identity of the repository (used to evaluate predicates on 'Origin').</param>
    /// <param name="projectName">The Azure DevOps team project name.</param>
    /// <param name="areaScopePath">Optional native area path ('Project\Area') which restricts all queries (empty = whole project).</param>
    /// <param name="fieldTypeResolver">
    /// Optional resolver returning the Azure DevOps field type ('string', 'integer', 'double', 'dateTime', 'html', 'plainText',
    /// 'treePath', 'identity', 'boolean', 'picklistString', ...) for a field reference name (or null if unknown).
    /// </param>
    public AzureDevOpsWiqlBuilder(string origin, string projectName, string areaScopePath, Func<string, string> fieldTypeResolver) {

      _Origin = NormalizeOrigin(origin);
      _ProjectName = string.Empty;
      _AreaScopePath = string.Empty;
      _FieldTypeResolver = fieldTypeResolver;

      if (!string.IsNullOrWhiteSpace(projectName)) {
        _ProjectName = projectName.Trim();
      }

      if (!string.IsNullOrWhiteSpace(areaScopePath)) {
        _AreaScopePath = areaScopePath.Trim().Trim('\\');
      }

    }

    /// <summary>
    /// OPT-IN: if true, 'Contains' on long text fields (like 'BodyContent' / 'System.Description') is translated into
    /// the full-text operator 'CONTAINS WORDS', which matches whole words / word prefixes instead of substrings.
    /// Default is false: such predicates are rejected with a NotSupportedException.
    /// </summary>
    public bool AllowFullTextApproximation {
      get {
        return _AllowFullTextApproximation;
      }
      set {
        _AllowFullTextApproximation = value;
      }
    }

    #region " Query "

    /// <summary>
    /// Builds the complete WIQL statement (project/area scope + filter + ordering).
    /// </summary>
    public string BuildQuery(ExpressionTree filter, string[] sortedBy) {

      StringBuilder wiql = new StringBuilder();
      List<string> conditions = new List<string>();

      if (_ProjectName.Length > 0) {
        conditions.Add("[System.TeamProject] = " + QuoteString(_ProjectName));
      }

      if (_AreaScopePath.Length > 0) {
        conditions.Add("[System.AreaPath] UNDER " + QuoteString(_AreaScopePath));
      }

      string filterClause = this.BuildWhereClause(filter);

      if (!string.Equals(filterClause, _AlwaysTrueCondition, StringComparison.Ordinal) || conditions.Count == 0) {
        conditions.Add(filterClause);
      }

      wiql.Append("SELECT [System.Id] FROM WorkItems WHERE ");
      wiql.Append(string.Join(" AND ", conditions));
      wiql.Append(this.BuildOrderByClause(sortedBy));

      return wiql.ToString();
    }

    /// <summary>
    /// Translates the filter into a WIQL condition (without project scope).
    /// Returns '[System.Id] &gt; 0' for 'match all' and '[System.Id] &lt; 0' for 'match nothing'.
    /// </summary>
    public string BuildWhereClause(ExpressionTree filter) {

      if (filter == null) {
        return _AlwaysTrueCondition;
      }

      WiqlCondition condition = this.TranslateTree(filter);
      WiqlCondition simplified = Simplify(condition);

      return Render(simplified, true);
    }

    /// <summary>
    /// Returns true, if the given filter can never match any work item (so no request is required).
    /// </summary>
    public bool IsAlwaysFalse(ExpressionTree filter) {

      if (filter == null) {
        return false;
      }

      WiqlCondition simplified = Simplify(this.TranslateTree(filter));
      WiqlConstant constant = simplified as WiqlConstant;

      if (constant != null) {
        return !constant.Value;
      }

      return false;
    }

    /// <summary>
    /// Builds the ' ORDER BY ...' clause. Field names prefixed with '^' are sorted descending.
    /// The work item id is always appended as last (ascending) sort criteria to provide a stable paging order.
    /// </summary>
    public string BuildOrderByClause(string[] sortedBy) {

      List<string> parts = new List<string>();
      HashSet<string> usedFields = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      if (sortedBy != null) {
        foreach (string rawEntry in sortedBy) {

          if (string.IsNullOrWhiteSpace(rawEntry)) {
            continue;
          }

          string entry = rawEntry.Trim();
          bool descending = false;

          if (entry.StartsWith("^", StringComparison.Ordinal)) {
            descending = true;
            entry = entry.Substring(1).Trim();
          }

          FieldMapping mapping = this.ResolveField(entry);

          if (mapping.Kind == AdoQueryFieldKind.Constant) {
            // all work items have the same value - sorting by it has no effect
            continue;
          }

          if (mapping.Kind == AdoQueryFieldKind.LongText || mapping.Kind == AdoQueryFieldKind.Tags) {
            throw new NotSupportedException("Sorting by the field '" + entry + "' is not supported by Azure DevOps (long text / tag fields are not sortable).");
          }

          if (!usedFields.Add(mapping.AdoField)) {
            continue;
          }

          if (descending) {
            parts.Add("[" + mapping.AdoField + "] DESC");
          }
          else {
            parts.Add("[" + mapping.AdoField + "] ASC");
          }

        }
      }

      if (!usedFields.Contains("System.Id")) {
        parts.Add("[System.Id] ASC");
      }

      return " ORDER BY " + string.Join(", ", parts);
    }

    #endregion

    #region " Tree Translation "

    private WiqlCondition TranslateTree(ExpressionTree tree) {

      List<WiqlCondition> items = new List<WiqlCondition>();

      if (tree.Predicates != null) {
        foreach (FieldPredicate predicate in tree.Predicates) {
          items.Add(this.TranslatePredicate(predicate));
        }
      }

      if (tree.SubTree != null) {
        foreach (ExpressionTree subTree in tree.SubTree) {

          if (subTree == null) {
            throw new NotSupportedException("The filter contains an empty (null) sub tree.");
          }

          items.Add(this.TranslateTree(subTree));
        }
      }

      WiqlCondition result;

      if (items.Count == 0) {
        // FUSE semantic: an empty tree matches everything
        result = new WiqlConstant(true);
      }
      else {
        result = new WiqlGroup(tree.MatchAll, items);
      }

      if (tree.Negate) {
        result = Negate(result);
      }

      return result;
    }

    private WiqlCondition TranslatePredicate(FieldPredicate predicate) {

      if (predicate == null) {
        throw new NotSupportedException("The filter contains an empty (null) predicate.");
      }

      if (string.IsNullOrWhiteSpace(predicate.FieldName)) {
        throw new NotSupportedException("The filter contains a predicate without field name.");
      }

      if (string.IsNullOrWhiteSpace(predicate.Operator)) {
        throw new NotSupportedException("The filter predicate for the field '" + predicate.FieldName + "' has no operator.");
      }

      FieldMapping mapping = this.ResolveField(predicate.FieldName.Trim());
      object value = NormalizeValue(ParseSerializedValue(predicate.ValueSerialized));
      string fieldName = predicate.FieldName.Trim();

      switch (mapping.Kind) {

        case AdoQueryFieldKind.Text:
          return TranslateTextPredicate(mapping, fieldName, predicate.Operator, value, true);

        case AdoQueryFieldKind.Identity:
          return TranslateTextPredicate(mapping, fieldName, predicate.Operator, value, false);

        case AdoQueryFieldKind.LongText:
          return this.TranslateLongTextPredicate(mapping, fieldName, predicate.Operator, value);

        case AdoQueryFieldKind.UniversalAreaPath:
          return this.TranslateUniversalAreaPathPredicate(mapping, fieldName, predicate.Operator, value);

        case AdoQueryFieldKind.TreePath:
          return TranslateTreePathPredicate(mapping, fieldName, predicate.Operator, value);

        case AdoQueryFieldKind.UniversalState:
          return TranslateUniversalStatePredicate(mapping, fieldName, predicate.Operator, value);

        case AdoQueryFieldKind.Tags:
          return TranslateTagsPredicate(mapping, fieldName, predicate.Operator, value);

        case AdoQueryFieldKind.UniversalWorkItemType:
          return TranslateUniversalWorkItemTypePredicate(mapping, fieldName, predicate.Operator, value);

        case AdoQueryFieldKind.Id:
          return TranslateIdPredicate(mapping, fieldName, predicate.Operator, value);

        case AdoQueryFieldKind.Number:
          return TranslateNumberPredicate(mapping, fieldName, predicate.Operator, value);

        case AdoQueryFieldKind.Date:
          return TranslateDatePredicate(mapping, fieldName, predicate.Operator, value);

        case AdoQueryFieldKind.Boolean:
          return TranslateBooleanPredicate(mapping, fieldName, predicate.Operator, value);

        case AdoQueryFieldKind.Constant:
          return TranslateConstantPredicate(mapping, fieldName, predicate.Operator, value);

        default:
          return TranslateUntypedPredicate(mapping, fieldName, predicate.Operator, value);
      }

    }

    #endregion

    #region " Predicates per Field Kind "

    private static WiqlCondition TranslateTextPredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value, bool allowRelational) {

      QueryOperator op = ResolveOperator(fuseOperator, true, fieldName);

      switch (op) {

        case QueryOperator.Equal:
          return new WiqlComparison(mapping.AdoField, "=", FormatStringLiteral(value, fieldName));

        case QueryOperator.NotEqual:
          return new WiqlComparison(mapping.AdoField, "<>", FormatStringLiteral(value, fieldName));

        case QueryOperator.Less:
        case QueryOperator.Greater:

          if (!allowRelational) {
            throw CreateOperatorNotSupported(fuseOperator, fieldName, "identity fields cannot be compared relationally");
          }

          if (value == null) {
            throw CreateOperatorNotSupported(fuseOperator, fieldName, "a relational comparison with NULL is not possible");
          }

          if (op == QueryOperator.Less) {
            return new WiqlComparison(mapping.AdoField, "<", FormatStringLiteral(value, fieldName));
          }

          return new WiqlComparison(mapping.AdoField, ">", FormatStringLiteral(value, fieldName));

        case QueryOperator.Contains:

          string text = ConvertToText(value, fieldName);

          if (text.Length == 0) {
            // every value contains an empty string
            return new WiqlConstant(true);
          }

          return new WiqlComparison(mapping.AdoField, "CONTAINS", QuoteString(text));

        case QueryOperator.In:
          return BuildInComparison(mapping.AdoField, value, fieldName, (element) => FormatStringLiteral(element, fieldName));

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "WIQL has no equivalent operator for string fields (only =, <>, <, >, Contains and In are supported)");
      }

    }

    private WiqlCondition TranslateLongTextPredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, true, fieldName);

      switch (op) {

        case QueryOperator.Equal:
        case QueryOperator.NotEqual:

          if (!IsEmptyValue(value)) {
            throw CreateOperatorNotSupported(fuseOperator, fieldName, "long text fields can only be checked for being empty (use the value null or '')");
          }

          if (op == QueryOperator.Equal) {
            return new WiqlComparison(mapping.AdoField, "=", "''");
          }

          return new WiqlComparison(mapping.AdoField, "<>", "''");

        case QueryOperator.Contains:

          string text = ConvertToText(value, fieldName);

          if (text.Length == 0) {
            return new WiqlConstant(true);
          }

          if (!_AllowFullTextApproximation) {
            throw CreateOperatorNotSupported(
              fuseOperator, fieldName,
              "Azure DevOps supports only a full-text word search ('CONTAINS WORDS') on long text fields, which has different semantics than a substring search " +
              "(enable 'AllowFullTextApproximation' on the repository to accept this approximation)"
            );
          }

          return new WiqlComparison(mapping.AdoField, "CONTAINS WORDS", QuoteString(text));

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "long text fields only support 'Contains' and empty checks");
      }

    }

    private WiqlCondition TranslateUniversalAreaPathPredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, true, fieldName);

      switch (op) {

        case QueryOperator.Equal:
          return new WiqlComparison(mapping.AdoField, "=", QuoteString(this.ConvertUniversalAreaToAdo(value, fieldName)));

        case QueryOperator.NotEqual:
          return new WiqlComparison(mapping.AdoField, "<>", QuoteString(this.ConvertUniversalAreaToAdo(value, fieldName)));

        case QueryOperator.In:
          return BuildInComparison(mapping.AdoField, value, fieldName, (element) => QuoteString(this.ConvertUniversalAreaToAdo(element, fieldName)));

        case QueryOperator.StartsWith:

          string prefix = ConvertToText(value, fieldName).Trim().Replace('\\', '/');

          if (prefix.Length == 0 || prefix == "/") {
            // every universal area path starts with '/'
            return new WiqlConstant(true);
          }

          if (!prefix.StartsWith("/", StringComparison.Ordinal)) {
            // universal area paths always start with '/'
            return new WiqlConstant(false);
          }

          if (!prefix.EndsWith("/", StringComparison.Ordinal)) {
            throw CreateOperatorNotSupported(
              fuseOperator, fieldName,
              "only complete path prefixes ending with '/' (e.g. '/Area/Sub/') can be translated into the WIQL 'UNDER' operator"
            );
          }

          return new WiqlComparison(mapping.AdoField, "UNDER", QuoteString(this.ConvertUniversalAreaToAdo(prefix, fieldName)));

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "area paths only support =, <>, In and StartsWith (with a complete path prefix)");
      }

    }

    private static WiqlCondition TranslateTreePathPredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, true, fieldName);

      switch (op) {

        case QueryOperator.Equal:
          return new WiqlComparison(mapping.AdoField, "=", FormatStringLiteral(NormalizeTreePathValue(value, fieldName), fieldName));

        case QueryOperator.NotEqual:
          return new WiqlComparison(mapping.AdoField, "<>", FormatStringLiteral(NormalizeTreePathValue(value, fieldName), fieldName));

        case QueryOperator.In:
          return BuildInComparison(mapping.AdoField, value, fieldName, (element) => FormatStringLiteral(NormalizeTreePathValue(element, fieldName), fieldName));

        case QueryOperator.StartsWith:

          string prefix = ConvertToText(value, fieldName).Trim().Replace('/', '\\');

          if (prefix.Length == 0) {
            return new WiqlConstant(true);
          }

          if (!prefix.EndsWith("\\", StringComparison.Ordinal)) {
            throw CreateOperatorNotSupported(
              fuseOperator, fieldName,
              "only complete path prefixes ending with '\\' (e.g. 'Project\\Sprint 1\\') can be translated into the WIQL 'UNDER' operator"
            );
          }

          string node = prefix.TrimEnd('\\');

          // 'StartsWith("A\B\")' matches all descendants of 'A\B', but not 'A\B' itself
          return new WiqlGroup(true, new List<WiqlCondition> {
            new WiqlComparison(mapping.AdoField, "UNDER", QuoteString(node)),
            new WiqlComparison(mapping.AdoField, "<>", QuoteString(node))
          });

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "tree paths only support =, <>, In and StartsWith (with a complete path prefix)");
      }

    }

    private static WiqlCondition TranslateUniversalStatePredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, true, fieldName);

      switch (op) {

        case QueryOperator.Equal:
          return BuildUniversalStateEquals(mapping, ConvertToText(value, fieldName));

        case QueryOperator.NotEqual:
          return Negate(BuildUniversalStateEquals(mapping, ConvertToText(value, fieldName)));

        case QueryOperator.In:

          List<WiqlCondition> alternatives = new List<WiqlCondition>();

          foreach (object element in ConvertToArray(value, fieldName)) {
            alternatives.Add(BuildUniversalStateEquals(mapping, ConvertToText(element, fieldName)));
          }

          return new WiqlGroup(false, alternatives);

        case QueryOperator.StartsWith:
          return BuildUniversalStateStartsWith(mapping, fieldName, fuseOperator, ConvertToText(value, fieldName));

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "the progress state only supports =, <>, In and StartsWith (with a root state like 'Working' or 'Working.')");
      }

    }

    private static WiqlCondition BuildUniversalStateEquals(FieldMapping mapping, string modelState) {

      string adoState = AzureDevOpsValueMapping.TryGetExactAdoStateForModelState(modelState);

      if (adoState == null) {
        // no Azure DevOps state can produce this universal state
        return new WiqlConstant(false);
      }

      return new WiqlComparison(mapping.AdoField, "=", QuoteString(adoState));
    }

    private static WiqlCondition BuildUniversalStateStartsWith(FieldMapping mapping, string fieldName, string fuseOperator, string prefix) {

      string trimmed = prefix.Trim();

      if (trimmed.Length == 0) {
        return new WiqlConstant(true);
      }

      string[] rootStates = new string[] { "New", "Suspended", "Working", "Done", "Discontinued" };
      List<WiqlCondition> alternatives = new List<WiqlCondition>();

      foreach (string rootState in rootStates) {

        if (rootState.StartsWith(trimmed, StringComparison.OrdinalIgnoreCase)) {
          // the prefix covers the whole root state (e.g. 'Work' or 'Working')
          alternatives.Add(BuildRootStateMatch(mapping, rootState));
          continue;
        }

        if (string.Equals(trimmed, rootState + ".", StringComparison.OrdinalIgnoreCase)) {
          // 'Working.' matches all sub states of 'Working', but not the bare root state
          alternatives.Add(new WiqlGroup(true, new List<WiqlCondition> {
            BuildRootStateMatch(mapping, rootState),
            new WiqlComparison(mapping.AdoField, "<>", QuoteString(rootState))
          }));
          continue;
        }

        if (trimmed.StartsWith(rootState + ".", StringComparison.OrdinalIgnoreCase)) {
          throw CreateOperatorNotSupported(
            fuseOperator, fieldName,
            "a partial sub state prefix ('" + trimmed + "') cannot be translated - use 'Equal' for complete states or 'StartsWith' with a root state"
          );
        }

      }

      // no universal state can start with this prefix
      return new WiqlGroup(false, alternatives);
    }

    private static WiqlCondition BuildRootStateMatch(FieldMapping mapping, string rootState) {

      if (AzureDevOpsValueMapping.IsDefaultRootState(rootState)) {

        // all unknown (custom) states belong to the default root state
        string[] otherStates = AzureDevOpsValueMapping.GetKnownAdoStatesNotOfRootState(rootState);

        return new WiqlComparison(mapping.AdoField, "NOT IN", FormatList(otherStates.Select((state) => QuoteString(state))));
      }

      string[] states = AzureDevOpsValueMapping.GetKnownAdoStatesOfRootState(rootState);

      if (states.Length == 0) {
        // no Azure DevOps state is mapped to this root state (e.g. 'Suspended')
        return new WiqlConstant(false);
      }

      return new WiqlComparison(mapping.AdoField, "IN", FormatList(states.Select((state) => QuoteString(state))));
    }

    private static WiqlCondition TranslateTagsPredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, true, fieldName);

      switch (op) {

        case QueryOperator.Contains:
          return BuildHasTag(mapping, fieldName, value);

        case QueryOperator.In:

          List<WiqlCondition> alternatives = new List<WiqlCondition>();

          foreach (object element in ConvertToArray(value, fieldName)) {
            alternatives.Add(BuildHasTag(mapping, fieldName, element));
          }

          return new WiqlGroup(false, alternatives);

        case QueryOperator.Equal:
        case QueryOperator.NotEqual:

          if (!IsEmptyValue(value)) {
            throw CreateOperatorNotSupported(
              fuseOperator, fieldName,
              "tags can only be compared with an empty value (no tags) - use 'Contains' (has tag) or 'In' (has any of the tags)"
            );
          }

          if (op == QueryOperator.Equal) {
            return new WiqlComparison(mapping.AdoField, "=", "''");
          }

          return new WiqlComparison(mapping.AdoField, "<>", "''");

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "tags only support 'Contains' (has tag), 'In' (has any of the tags) and empty checks");
      }

    }

    private static WiqlCondition BuildHasTag(FieldMapping mapping, string fieldName, object value) {

      string tag = ConvertToText(value, fieldName).Trim();

      if (tag.Length == 0) {
        throw new NotSupportedException("The filter on '" + fieldName + "' contains an empty tag.");
      }

      if (tag.IndexOf(';') >= 0) {
        throw new NotSupportedException("The filter on '" + fieldName + "' contains the tag '" + tag + "' with a semicolon, which is not supported by Azure DevOps.");
      }

      return new WiqlComparison(mapping.AdoField, "CONTAINS", QuoteString(tag));
    }

    private static WiqlCondition TranslateUniversalWorkItemTypePredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, true, fieldName);

      switch (op) {

        case QueryOperator.Equal:
          return BuildWorkItemTypeEquals(mapping, fieldName, value);

        case QueryOperator.NotEqual:
          return Negate(BuildWorkItemTypeEquals(mapping, fieldName, value));

        case QueryOperator.In:

          List<string> literals = new List<string>();

          foreach (object element in ConvertToArray(value, fieldName)) {

            string adoType = AzureDevOpsValueMapping.TryConvertClassToAdoWorkItemType(ConvertToText(element, fieldName));

            if (adoType != null) {
              literals.Add(QuoteString(adoType));
            }

          }

          if (literals.Count == 0) {
            return new WiqlConstant(false);
          }

          return new WiqlComparison(mapping.AdoField, "IN", FormatList(literals));

        case QueryOperator.StartsWith:

          string prefix = ConvertToText(value, fieldName).Trim();

          if (AzureDevOpsValueMapping.ClassPrefix.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) {
            // all classes of this repository start with 'AzureDevOps.'
            return new WiqlConstant(true);
          }

          throw CreateOperatorNotSupported(fuseOperator, fieldName, "only the class prefix 'AzureDevOps.' can be used with 'StartsWith'");

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "the class only supports =, <> and In");
      }

    }

    private static WiqlCondition BuildWorkItemTypeEquals(FieldMapping mapping, string fieldName, object value) {

      string adoType = AzureDevOpsValueMapping.TryConvertClassToAdoWorkItemType(ConvertToText(value, fieldName));

      if (adoType == null) {
        // all classes of this repository are 'AzureDevOps.{WorkItemType}'
        return new WiqlConstant(false);
      }

      return new WiqlComparison(mapping.AdoField, "=", QuoteString(adoType));
    }

    private static WiqlCondition TranslateIdPredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, false, fieldName);
      long id;

      switch (op) {

        case QueryOperator.Equal:

          if (!TryConvertToInt64(value, out id)) {
            // a non-numeric id can never exist
            return new WiqlConstant(false);
          }

          return new WiqlComparison(mapping.AdoField, "=", id.ToString(CultureInfo.InvariantCulture));

        case QueryOperator.NotEqual:

          if (!TryConvertToInt64(value, out id)) {
            return new WiqlConstant(true);
          }

          return new WiqlComparison(mapping.AdoField, "<>", id.ToString(CultureInfo.InvariantCulture));

        case QueryOperator.Less:
        case QueryOperator.LessOrEqual:
        case QueryOperator.Greater:
        case QueryOperator.GreaterOrEqual:

          if (!TryConvertToInt64(value, out id)) {
            throw new NotSupportedException("The filter on '" + fieldName + "' requires a numeric id, but got '" + Convert.ToString(value, CultureInfo.InvariantCulture) + "'.");
          }

          return new WiqlComparison(mapping.AdoField, GetRelationalWiqlOperator(op), id.ToString(CultureInfo.InvariantCulture));

        case QueryOperator.In:

          List<string> literals = new List<string>();

          foreach (object element in ConvertToArray(value, fieldName)) {

            long elementId;

            if (TryConvertToInt64(element, out elementId)) {
              literals.Add(elementId.ToString(CultureInfo.InvariantCulture));
            }

          }

          if (literals.Count == 0) {
            return new WiqlConstant(false);
          }

          return new WiqlComparison(mapping.AdoField, "IN", FormatList(literals));

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "the id only supports comparisons and In");
      }

    }

    private static WiqlCondition TranslateNumberPredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, false, fieldName);

      switch (op) {

        case QueryOperator.Equal:
          return new WiqlComparison(mapping.AdoField, "=", FormatNumberLiteralOrEmpty(value, fieldName));

        case QueryOperator.NotEqual:
          return new WiqlComparison(mapping.AdoField, "<>", FormatNumberLiteralOrEmpty(value, fieldName));

        case QueryOperator.Less:
        case QueryOperator.LessOrEqual:
        case QueryOperator.Greater:
        case QueryOperator.GreaterOrEqual:
          return new WiqlComparison(mapping.AdoField, GetRelationalWiqlOperator(op), FormatNumberLiteral(value, fieldName));

        case QueryOperator.In:
          return BuildInComparison(mapping.AdoField, value, fieldName, (element) => FormatNumberLiteral(element, fieldName));

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "numeric fields only support comparisons and In");
      }

    }

    private static WiqlCondition TranslateDatePredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, false, fieldName);

      switch (op) {

        case QueryOperator.Equal:
          return new WiqlComparison(mapping.AdoField, "=", FormatDateLiteralOrEmpty(value, fieldName));

        case QueryOperator.NotEqual:
          return new WiqlComparison(mapping.AdoField, "<>", FormatDateLiteralOrEmpty(value, fieldName));

        case QueryOperator.Less:
        case QueryOperator.LessOrEqual:
        case QueryOperator.Greater:
        case QueryOperator.GreaterOrEqual:
          return new WiqlComparison(mapping.AdoField, GetRelationalWiqlOperator(op), FormatDateLiteral(value, fieldName));

        case QueryOperator.In:
          return BuildInComparison(mapping.AdoField, value, fieldName, (element) => FormatDateLiteral(element, fieldName));

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "date fields only support comparisons and In");
      }

    }

    private static WiqlCondition TranslateBooleanPredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, false, fieldName);

      switch (op) {

        case QueryOperator.Equal:
          return new WiqlComparison(mapping.AdoField, "=", FormatBooleanLiteralOrEmpty(value, fieldName));

        case QueryOperator.NotEqual:
          return new WiqlComparison(mapping.AdoField, "<>", FormatBooleanLiteralOrEmpty(value, fieldName));

        case QueryOperator.In:
          return BuildInComparison(mapping.AdoField, value, fieldName, (element) => FormatBooleanLiteralOrEmpty(element, fieldName));

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "boolean fields only support =, <> and In");
      }

    }

    private static WiqlCondition TranslateConstantPredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      QueryOperator op = ResolveOperator(fuseOperator, true, fieldName);
      string actual = mapping.ConstantValue;

      switch (op) {

        case QueryOperator.Equal:
          return new WiqlConstant(ConstantEquals(mapping, value, fieldName));

        case QueryOperator.NotEqual:
          return new WiqlConstant(!ConstantEquals(mapping, value, fieldName));

        case QueryOperator.In:

          foreach (object element in ConvertToArray(value, fieldName)) {
            if (ConstantEquals(mapping, element, fieldName)) {
              return new WiqlConstant(true);
            }
          }

          return new WiqlConstant(false);

        case QueryOperator.StartsWith:
          return new WiqlConstant(actual.StartsWith(ConvertToText(value, fieldName), StringComparison.OrdinalIgnoreCase));

        case QueryOperator.EndsWith:
          return new WiqlConstant(actual.EndsWith(ConvertToText(value, fieldName), StringComparison.OrdinalIgnoreCase));

        case QueryOperator.Contains:
          return new WiqlConstant(actual.IndexOf(ConvertToText(value, fieldName), StringComparison.OrdinalIgnoreCase) >= 0);

        case QueryOperator.SubstringOf:
          return new WiqlConstant(ConvertToText(value, fieldName).IndexOf(actual, StringComparison.OrdinalIgnoreCase) >= 0);

        default:
          throw CreateOperatorNotSupported(fuseOperator, fieldName, "this field has a constant value and only supports string operators");
      }

    }

    private static bool ConstantEquals(FieldMapping mapping, object value, string fieldName) {

      string expected = ConvertToText(value, fieldName);

      if (mapping.IsOrigin) {
        return string.Equals(NormalizeOrigin(expected), mapping.ConstantValue, StringComparison.OrdinalIgnoreCase);
      }

      return string.Equals(expected, mapping.ConstantValue, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Custom fields with unknown type: the semantic is derived from the type of the given value.
    /// </summary>
    private static WiqlCondition TranslateUntypedPredicate(FieldMapping mapping, string fieldName, string fuseOperator, object value) {

      object sample = value;

      if (string.Equals(fuseOperator, FieldOperators.In, StringComparison.Ordinal)) {

        object[] elements = ConvertToArray(value, fieldName);
        sample = null;

        foreach (object element in elements) {
          if (element != null) {
            sample = element;
            break;
          }
        }

      }

      if (sample is bool) {
        return TranslateBooleanPredicate(mapping, fieldName, fuseOperator, value);
      }

      if (sample is DateTime) {
        return TranslateDatePredicate(mapping, fieldName, fuseOperator, value);
      }

      if (IsNumericType(sample)) {
        return TranslateNumberPredicate(mapping, fieldName, fuseOperator, value);
      }

      return TranslateTextPredicate(mapping, fieldName, fuseOperator, value, true);
    }

    #endregion

    #region " Field Resolution "

    /// <summary>
    /// Resolves a (universal or Azure DevOps) field name to the Azure DevOps field reference name and its query semantic.
    /// Throws a NotSupportedException for fields which cannot be queried.
    /// </summary>
    internal FieldMapping ResolveField(string fieldName) {

      if (string.IsNullOrWhiteSpace(fieldName)) {
        throw new NotSupportedException("An empty field name cannot be queried.");
      }

      string name = fieldName.Trim();

      if (IsName(name, nameof(WorkItem.Title))) {
        return new FieldMapping("System.Title", AdoQueryFieldKind.Text);
      }
      if (IsName(name, nameof(WorkItem.BodyContent))) {
        return new FieldMapping("System.Description", AdoQueryFieldKind.LongText);
      }
      if (IsName(name, nameof(WorkItem.ProgressState))) {
        return new FieldMapping("System.State", AdoQueryFieldKind.UniversalState);
      }
      if (IsName(name, nameof(WorkItem.AssignedTo))) {
        return new FieldMapping("System.AssignedTo", AdoQueryFieldKind.Identity);
      }
      if (IsName(name, nameof(WorkItem.CreatedBy))) {
        return new FieldMapping("System.CreatedBy", AdoQueryFieldKind.Identity);
      }
      if (IsName(name, nameof(WorkItem.ModifiedBy))) {
        return new FieldMapping("System.ChangedBy", AdoQueryFieldKind.Identity);
      }
      if (IsName(name, nameof(WorkItem.ConcernArea))) {
        return new FieldMapping("System.AreaPath", AdoQueryFieldKind.UniversalAreaPath);
      }
      if (IsName(name, nameof(WorkItem.Tags))) {
        return new FieldMapping("System.Tags", AdoQueryFieldKind.Tags);
      }
      if (IsName(name, nameof(WorkItem.CreatedTimestamp))) {
        return new FieldMapping("System.CreatedDate", AdoQueryFieldKind.Date);
      }
      if (IsName(name, nameof(WorkItem.ModifiedTimestamp))) {
        return new FieldMapping("System.ChangedDate", AdoQueryFieldKind.Date);
      }
      if (IsName(name, nameof(WorkItem.Class))) {
        return new FieldMapping("System.WorkItemType", AdoQueryFieldKind.UniversalWorkItemType);
      }
      if (IsName(name, nameof(WorkItem.OriginRelatedId))) {
        return new FieldMapping("System.Id", AdoQueryFieldKind.Id);
      }
      if (IsName(name, nameof(WorkItem.ManualReorderedPriority))) {
        return new FieldMapping("Microsoft.VSTS.Common.StackRank", AdoQueryFieldKind.Number);
      }
      if (IsName(name, nameof(WorkItem.EstimatedEffort))) {
        return new FieldMapping("Microsoft.VSTS.Scheduling.RemainingWork", AdoQueryFieldKind.Number);
      }
      if (IsName(name, nameof(WorkItem.ProgressEffort))) {
        return new FieldMapping("Microsoft.VSTS.Scheduling.CompletedWork", AdoQueryFieldKind.Number);
      }
      if (IsName(name, nameof(WorkItem.Origin))) {
        return FieldMapping.CreateConstant(_Origin, true);
      }
      if (IsName(name, nameof(WorkItem.StorageArea))) {
        return FieldMapping.CreateConstant("/" + _ProjectName + "/", false);
      }
      if (IsName(name, nameof(WorkItem.BodyContentMimetype))) {
        return FieldMapping.CreateConstant(_HtmlMimetype, false);
      }
      if (IsName(name, nameof(WorkItem.EffortUnit))) {
        return FieldMapping.CreateConstant(_EffortUnit, false);
      }

      PropertyInfo modelProperty = typeof(WorkItem).GetProperty(name, BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase);

      if (modelProperty != null) {
        throw new NotSupportedException("The field '" + name + "' is not mapped to an Azure DevOps field and cannot be used in queries of this repository.");
      }

      if (!IsSafeAdoReferenceName(name)) {
        throw new NotSupportedException(
          "The field '" + name + "' is neither a known WorkItem field nor a valid Azure DevOps field reference name (like 'Custom.MyField')."
        );
      }

      AdoQueryFieldKind wellKnownKind;

      if (TryGetWellKnownAdoFieldKind(name, out wellKnownKind)) {
        return new FieldMapping(name, wellKnownKind);
      }

      string adoFieldType = null;

      if (_FieldTypeResolver != null) {
        adoFieldType = _FieldTypeResolver.Invoke(name);
      }

      return new FieldMapping(name, ConvertAdoFieldTypeToKind(adoFieldType));
    }

    private static bool TryGetWellKnownAdoFieldKind(string referenceName, out AdoQueryFieldKind kind) {

      switch (referenceName.ToLowerInvariant()) {

        case "system.id":
          kind = AdoQueryFieldKind.Id;
          return true;

        case "system.title":
        case "system.state":
        case "system.reason":
        case "system.workitemtype":
        case "system.teamproject":
        case "system.boardcolumn":
        case "system.boardlane":
          kind = AdoQueryFieldKind.Text;
          return true;

        case "system.description":
        case "system.history":
        case "microsoft.vsts.common.acceptancecriteria":
        case "microsoft.vsts.tcm.reprosteps":
        case "microsoft.vsts.tcm.systeminfo":
          kind = AdoQueryFieldKind.LongText;
          return true;

        case "system.areapath":
        case "system.iterationpath":
          kind = AdoQueryFieldKind.TreePath;
          return true;

        case "system.tags":
          kind = AdoQueryFieldKind.Tags;
          return true;

        case "system.assignedto":
        case "system.createdby":
        case "system.changedby":
          kind = AdoQueryFieldKind.Identity;
          return true;

        case "system.createddate":
        case "system.changeddate":
        case "microsoft.vsts.common.closeddate":
        case "microsoft.vsts.common.activateddate":
        case "microsoft.vsts.common.resolveddate":
        case "microsoft.vsts.common.statechangedate":
        case "microsoft.vsts.scheduling.startdate":
        case "microsoft.vsts.scheduling.finishdate":
        case "microsoft.vsts.scheduling.targetdate":
        case "microsoft.vsts.scheduling.duedate":
          kind = AdoQueryFieldKind.Date;
          return true;

        case "system.rev":
        case "microsoft.vsts.common.priority":
        case "microsoft.vsts.common.stackrank":
        case "microsoft.vsts.common.backlogpriority":
        case "microsoft.vsts.scheduling.remainingwork":
        case "microsoft.vsts.scheduling.completedwork":
        case "microsoft.vsts.scheduling.originalestimate":
        case "microsoft.vsts.scheduling.storypoints":
        case "microsoft.vsts.scheduling.effort":
        case "microsoft.vsts.scheduling.size":
          kind = AdoQueryFieldKind.Number;
          return true;

        case "system.boardcolumndone":
          kind = AdoQueryFieldKind.Boolean;
          return true;

        default:
          kind = AdoQueryFieldKind.Untyped;
          return false;
      }

    }

    /// <summary>
    /// Maps the Azure DevOps field type (as returned by the 'wit/fields' API) to the query semantic.
    /// </summary>
    internal static AdoQueryFieldKind ConvertAdoFieldTypeToKind(string adoFieldType) {

      if (string.IsNullOrWhiteSpace(adoFieldType)) {
        return AdoQueryFieldKind.Untyped;
      }

      switch (adoFieldType.Trim().ToLowerInvariant()) {

        case "string":
        case "pickliststring":
        case "guid":
          return AdoQueryFieldKind.Text;

        case "plaintext":
        case "html":
        case "history":
          return AdoQueryFieldKind.LongText;

        case "integer":
        case "double":
        case "picklistinteger":
        case "picklistdouble":
          return AdoQueryFieldKind.Number;

        case "datetime":
          return AdoQueryFieldKind.Date;

        case "boolean":
          return AdoQueryFieldKind.Boolean;

        case "treepath":
          return AdoQueryFieldKind.TreePath;

        case "identity":
          return AdoQueryFieldKind.Identity;

        default:
          return AdoQueryFieldKind.Untyped;
      }

    }

    /// <summary>
    /// Determines whether a field name is a safe Azure DevOps reference name (letters, digits, '_' and at least one '.').
    /// </summary>
    internal static bool IsSafeAdoReferenceName(string fieldReferenceName) {

      if (string.IsNullOrWhiteSpace(fieldReferenceName)) {
        return false;
      }

      bool hasDot = false;

      for (int i = 0; i < fieldReferenceName.Length; i++) {

        char c = fieldReferenceName[i];

        if (c == '.') {

          if (i == 0 || i == fieldReferenceName.Length - 1 || fieldReferenceName[i - 1] == '.') {
            return false;
          }

          hasDot = true;
          continue;
        }

        if (c == '_' || char.IsLetterOrDigit(c)) {
          continue;
        }

        return false;
      }

      return hasDot;
    }

    private static bool IsName(string candidate, string expected) {
      return string.Equals(candidate, expected, StringComparison.OrdinalIgnoreCase);
    }

    private string ConvertUniversalAreaToAdo(object value, string fieldName) {

      string universalPath = "/";

      if (value != null) {
        universalPath = ConvertToText(value, fieldName);
      }

      return AzureDevOpsValueMapping.ConvertUniversalPathToAdoPath(universalPath, _ProjectName);
    }

    private static object NormalizeTreePathValue(object value, string fieldName) {

      if (value == null) {
        return null;
      }

      return ConvertToText(value, fieldName).Trim().Replace('/', '\\').TrimEnd('\\');
    }

    private static string NormalizeOrigin(string origin) {

      if (string.IsNullOrWhiteSpace(origin)) {
        return string.Empty;
      }

      return origin.Trim().TrimEnd('/');
    }

    #endregion

    #region " Operators "

    private enum QueryOperator {
      Equal,
      NotEqual,
      Less,
      LessOrEqual,
      Greater,
      GreaterOrEqual,
      StartsWith,
      EndsWith,
      Contains,
      SubstringOf,
      In
    }

    /// <summary>
    /// Resolves the FUSE operator. Because FUSE uses '&gt;=' for 'Contains' and '&lt;=' for 'SubstringOf',
    /// these operators are interpreted as string operators for string fields and as relational operators otherwise.
    /// </summary>
    private static QueryOperator ResolveOperator(string fuseOperator, bool isStringField, string fieldName) {

      string op = fuseOperator.Trim();

      if (string.Equals(op, FieldOperators.Equal, StringComparison.Ordinal)) {
        return QueryOperator.Equal;
      }
      if (string.Equals(op, FieldOperators.NotEqual, StringComparison.Ordinal)) {
        return QueryOperator.NotEqual;
      }
      if (string.Equals(op, FieldOperators.Less, StringComparison.Ordinal)) {
        return QueryOperator.Less;
      }
      if (string.Equals(op, FieldOperators.Greater, StringComparison.Ordinal)) {
        return QueryOperator.Greater;
      }
      if (string.Equals(op, FieldOperators.StartsWith, StringComparison.Ordinal)) {
        return QueryOperator.StartsWith;
      }
      if (string.Equals(op, FieldOperators.EndsWith, StringComparison.Ordinal)) {
        return QueryOperator.EndsWith;
      }
      if (string.Equals(op, FieldOperators.In, StringComparison.OrdinalIgnoreCase)) {
        return QueryOperator.In;
      }

      // NOTE: FieldOperators.Contains == FieldOperators.GreaterOrEqual
      if (string.Equals(op, FieldOperators.GreaterOrEqual, StringComparison.Ordinal)) {

        if (isStringField) {
          return QueryOperator.Contains;
        }

        return QueryOperator.GreaterOrEqual;
      }

      // NOTE: FieldOperators.SubstringOf == FieldOperators.LessOrEqual
      if (string.Equals(op, FieldOperators.LessOrEqual, StringComparison.Ordinal)) {

        if (isStringField) {
          return QueryOperator.SubstringOf;
        }

        return QueryOperator.LessOrEqual;
      }

      throw new NotSupportedException("The filter operator '" + fuseOperator + "' (used for the field '" + fieldName + "') is not supported.");
    }

    private static string GetRelationalWiqlOperator(QueryOperator op) {

      switch (op) {

        case QueryOperator.Less:
          return "<";

        case QueryOperator.LessOrEqual:
          return "<=";

        case QueryOperator.Greater:
          return ">";

        case QueryOperator.GreaterOrEqual:
          return ">=";

        default:
          throw new NotSupportedException("The operator '" + op + "' is not a relational operator.");
      }

    }

    private static NotSupportedException CreateOperatorNotSupported(string fuseOperator, string fieldName, string reason) {
      return new NotSupportedException(
        "The filter operator '" + fuseOperator + "' cannot be translated for the field '" + fieldName + "': " + reason + "."
      );
    }

    /// <summary>
    /// Returns the WIQL operator with the inverse semantic.
    /// </summary>
    private static string NegateWiqlOperator(string wiqlOperator) {

      switch (wiqlOperator) {

        case "=":
          return "<>";

        case "<>":
          return "=";

        case "<":
          return ">=";

        case ">=":
          return "<";

        case ">":
          return "<=";

        case "<=":
          return ">";

        case "CONTAINS":
          return "NOT CONTAINS";

        case "NOT CONTAINS":
          return "CONTAINS";

        case "CONTAINS WORDS":
          return "NOT CONTAINS WORDS";

        case "NOT CONTAINS WORDS":
          return "CONTAINS WORDS";

        case "IN":
          return "NOT IN";

        case "NOT IN":
          return "IN";

        case "UNDER":
          return "NOT UNDER";

        case "NOT UNDER":
          return "UNDER";

        default:
          throw new NotSupportedException("The WIQL operator '" + wiqlOperator + "' cannot be negated.");
      }

    }

    #endregion

    #region " Values & Literals "

    /// <summary>
    /// Parses the JSON-serialized predicate value ('FieldPredicate.ValueSerialized').
    /// Text which is no valid JSON is treated as the (string) value itself.
    /// </summary>
    internal static object ParseSerializedValue(string valueSerialized) {

      if (string.IsNullOrEmpty(valueSerialized)) {
        return null;
      }

      try {
        return JToken.Parse(valueSerialized);
      }
      catch (Newtonsoft.Json.JsonReaderException) {
        return valueSerialized;
      }

    }

    /// <summary>
    /// Normalizes a predicate value (JSON tokens, JsonElements, collections) to plain CLR values.
    /// Collections are returned as object[].
    /// </summary>
    internal static object NormalizeValue(object value) {

      if (value == null) {
        return null;
      }

      if (value is string) {
        return value;
      }

      JToken token = value as JToken;

      if (token != null) {
        return NormalizeJToken(token);
      }

      if (value is JsonElement) {
        return NormalizeJsonElement((JsonElement)value);
      }

      if (value is DateTimeOffset) {
        DateTimeOffset offset = (DateTimeOffset)value;
        return offset.UtcDateTime;
      }

      IEnumerable enumerable = value as IEnumerable;

      if (enumerable != null) {

        List<object> elements = new List<object>();

        foreach (object element in enumerable) {
          elements.Add(NormalizeValue(element));
        }

        return elements.ToArray();
      }

      return value;
    }

    private static object NormalizeJToken(JToken token) {

      if (token.Type == JTokenType.Null || token.Type == JTokenType.Undefined) {
        return null;
      }

      JArray array = token as JArray;

      if (array != null) {
        return array.Select((element) => NormalizeJToken(element)).ToArray();
      }

      JValue jsonValue = token as JValue;

      if (jsonValue != null) {
        return NormalizeValue(jsonValue.Value);
      }

      throw new NotSupportedException("Complex (object) values are not supported in filter predicates.");
    }

    private static object NormalizeJsonElement(JsonElement element) {

      switch (element.ValueKind) {

        case JsonValueKind.Null:
        case JsonValueKind.Undefined:
          return null;

        case JsonValueKind.String:

          DateTime parsedDate;
          string text = element.GetString();

          if (element.TryGetDateTime(out parsedDate) && text != null && text.IndexOf('T') > 0) {
            return parsedDate;
          }

          return text;

        case JsonValueKind.True:
          return true;

        case JsonValueKind.False:
          return false;

        case JsonValueKind.Number:

          long longValue;

          if (element.TryGetInt64(out longValue)) {
            return longValue;
          }

          decimal decimalValue;

          if (element.TryGetDecimal(out decimalValue)) {
            return decimalValue;
          }

          return element.GetDouble();

        case JsonValueKind.Array:

          List<object> elements = new List<object>();

          foreach (JsonElement child in element.EnumerateArray()) {
            elements.Add(NormalizeJsonElement(child));
          }

          return elements.ToArray();

        default:
          throw new NotSupportedException("Complex (object) values are not supported in filter predicates.");
      }

    }

    private static object[] ConvertToArray(object value, string fieldName) {

      if (value == null) {
        throw new NotSupportedException("The 'In' operator (used for the field '" + fieldName + "') requires an array of values.");
      }

      object[] array = value as object[];

      if (array != null) {
        return array;
      }

      // tolerate a scalar value as single element list
      return new object[] { value };
    }

    private static bool IsEmptyValue(object value) {

      if (value == null) {
        return true;
      }

      string text = value as string;

      if (text != null) {
        return text.Length == 0;
      }

      object[] array = value as object[];

      if (array != null) {
        return array.Length == 0;
      }

      return false;
    }

    private static string ConvertToText(object value, string fieldName) {

      if (value == null) {
        return string.Empty;
      }

      if (value is object[]) {
        throw new NotSupportedException("The filter on '" + fieldName + "' requires a scalar value (arrays are only allowed for the 'In' operator).");
      }

      string text = value as string;

      if (text != null) {
        return text;
      }

      if (value is DateTime) {
        return FormatDateTime((DateTime)value);
      }

      if (value is bool) {
        if ((bool)value) {
          return "True";
        }
        return "False";
      }

      IFormattable formattable = value as IFormattable;

      if (formattable != null) {
        return formattable.ToString(null, CultureInfo.InvariantCulture);
      }

      return value.ToString();
    }

    private static string FormatStringLiteral(object value, string fieldName) {

      if (value == null) {
        return "''";
      }

      return QuoteString(ConvertToText(value, fieldName));
    }

    /// <summary>
    /// Quotes a WIQL string literal (single quotes are escaped by doubling them).
    /// </summary>
    internal static string QuoteString(string text) {

      if (text == null) {
        return "''";
      }

      return "'" + text.Replace("'", "''") + "'";
    }

    private static bool IsNumericType(object value) {
      return value is byte || value is sbyte || value is short || value is ushort || value is int || value is uint
        || value is long || value is ulong || value is float || value is double || value is decimal;
    }

    private static bool TryConvertToInt64(object value, out long result) {

      result = 0;

      if (value == null) {
        return false;
      }

      if (value is double || value is float || value is decimal) {

        decimal numeric = Convert.ToDecimal(value, CultureInfo.InvariantCulture);

        if (decimal.Truncate(numeric) != numeric) {
          return false;
        }

        result = decimal.ToInt64(numeric);
        return true;
      }

      if (IsNumericType(value)) {
        result = Convert.ToInt64(value, CultureInfo.InvariantCulture);
        return true;
      }

      string text = value as string;

      if (text != null) {
        return long.TryParse(text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out result);
      }

      return false;
    }

    private static string FormatNumberLiteralOrEmpty(object value, string fieldName) {

      if (IsEmptyValue(value)) {
        return "''";
      }

      return FormatNumberLiteral(value, fieldName);
    }

    private static string FormatNumberLiteral(object value, string fieldName) {

      if (value is double || value is float) {

        double doubleValue = Convert.ToDouble(value, CultureInfo.InvariantCulture);

        if (double.IsNaN(doubleValue) || double.IsInfinity(doubleValue)) {
          throw new NotSupportedException("The filter on '" + fieldName + "' contains an invalid number.");
        }

        return doubleValue.ToString("R", CultureInfo.InvariantCulture);
      }

      if (IsNumericType(value)) {
        return Convert.ToString(value, CultureInfo.InvariantCulture);
      }

      string text = value as string;
      decimal parsed;

      if (text != null && decimal.TryParse(text.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out parsed)) {
        return parsed.ToString(CultureInfo.InvariantCulture);
      }

      throw new NotSupportedException(
        "The filter on '" + fieldName + "' requires a numeric value, but got '" + Convert.ToString(value, CultureInfo.InvariantCulture) + "'."
      );
    }

    private static string FormatDateLiteralOrEmpty(object value, string fieldName) {

      if (IsEmptyValue(value)) {
        return "''";
      }

      return FormatDateLiteral(value, fieldName);
    }

    private static string FormatDateLiteral(object value, string fieldName) {

      if (value is DateTime) {
        return "'" + FormatDateTime((DateTime)value) + "'";
      }

      string text = value as string;

      if (text != null) {

        DateTimeOffset parsedOffset;

        if (DateTimeOffset.TryParse(text.Trim(), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out parsedOffset)) {
          return "'" + FormatDateTime(parsedOffset.UtcDateTime) + "'";
        }

      }

      throw new NotSupportedException(
        "The filter on '" + fieldName + "' requires a date value, but got '" + Convert.ToString(value, CultureInfo.InvariantCulture) + "'."
      );
    }

    /// <summary>
    /// Formats a DateTime value for WIQL date comparisons (UTC, ISO 8601; unspecified kinds are treated as UTC).
    /// NOTE: the WIQL request must be sent with 'timePrecision=true', otherwise the time part is ignored.
    /// </summary>
    internal static string FormatDateTime(DateTime value) {

      DateTime normalized;

      if (value.Kind == DateTimeKind.Unspecified) {
        normalized = DateTime.SpecifyKind(value, DateTimeKind.Utc);
      }
      else {
        normalized = value.ToUniversalTime();
      }

      return normalized.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture);
    }

    private static string FormatBooleanLiteralOrEmpty(object value, string fieldName) {

      if (IsEmptyValue(value)) {
        return "''";
      }

      if (value is bool) {

        if ((bool)value) {
          return "True";
        }

        return "False";
      }

      string text = value as string;
      bool parsed;

      if (text != null && bool.TryParse(text.Trim(), out parsed)) {

        if (parsed) {
          return "True";
        }

        return "False";
      }

      throw new NotSupportedException(
        "The filter on '" + fieldName + "' requires a boolean value, but got '" + Convert.ToString(value, CultureInfo.InvariantCulture) + "'."
      );
    }

    private static WiqlCondition BuildInComparison(string adoField, object value, string fieldName, Func<object, string> formatElement) {

      List<string> literals = new List<string>();

      foreach (object element in ConvertToArray(value, fieldName)) {

        string literal = formatElement.Invoke(element);

        if (!literals.Contains(literal)) {
          literals.Add(literal);
        }

      }

      if (literals.Count == 0) {
        // FUSE semantic: an empty 'In' list matches nothing
        return new WiqlConstant(false);
      }

      return new WiqlComparison(adoField, "IN", FormatList(literals));
    }

    private static string FormatList(IEnumerable<string> literals) {
      return "(" + string.Join(", ", literals) + ")";
    }

    #endregion

    #region " Condition Model (Negation, Simplification, Rendering) "

    private static WiqlCondition Negate(WiqlCondition condition) {

      WiqlConstant constant = condition as WiqlConstant;

      if (constant != null) {
        return new WiqlConstant(!constant.Value);
      }

      WiqlComparison comparison = condition as WiqlComparison;

      if (comparison != null) {
        return new WiqlComparison(comparison.Field, NegateWiqlOperator(comparison.Operator), comparison.Literal);
      }

      WiqlGroup group = (WiqlGroup)condition;
      List<WiqlCondition> negatedItems = new List<WiqlCondition>();

      foreach (WiqlCondition item in group.Items) {
        negatedItems.Add(Negate(item));
      }

      // De Morgan: NOT (A AND B) == (NOT A) OR (NOT B)
      return new WiqlGroup(!group.IsAnd, negatedItems);
    }

    private static WiqlCondition Simplify(WiqlCondition condition) {

      WiqlGroup group = condition as WiqlGroup;

      if (group == null) {
        return condition;
      }

      List<WiqlCondition> items = new List<WiqlCondition>();

      foreach (WiqlCondition rawItem in group.Items) {

        WiqlCondition item = Simplify(rawItem);
        WiqlConstant constant = item as WiqlConstant;

        if (constant != null) {

          if (constant.Value == group.IsAnd) {
            // neutral element (TRUE in AND / FALSE in OR)
            continue;
          }

          // dominant element (FALSE in AND / TRUE in OR)
          return new WiqlConstant(!group.IsAnd);
        }

        WiqlGroup subGroup = item as WiqlGroup;

        if (subGroup != null && subGroup.IsAnd == group.IsAnd) {
          items.AddRange(subGroup.Items);
          continue;
        }

        items.Add(item);
      }

      if (items.Count == 0) {
        return new WiqlConstant(group.IsAnd);
      }

      if (items.Count == 1) {
        return items[0];
      }

      return new WiqlGroup(group.IsAnd, items);
    }

    private static string Render(WiqlCondition condition, bool isRoot) {

      WiqlConstant constant = condition as WiqlConstant;

      if (constant != null) {

        if (constant.Value) {
          return _AlwaysTrueCondition;
        }

        return _AlwaysFalseCondition;
      }

      WiqlComparison comparison = condition as WiqlComparison;

      if (comparison != null) {
        return "[" + comparison.Field + "] " + comparison.Operator + " " + comparison.Literal;
      }

      WiqlGroup group = (WiqlGroup)condition;
      List<string> parts = new List<string>();

      foreach (WiqlCondition item in group.Items) {
        parts.Add(Render(item, false));
      }

      string joined;

      if (group.IsAnd) {
        joined = string.Join(" AND ", parts);
      }
      else {
        joined = string.Join(" OR ", parts);
      }

      return "(" + joined + ")";
    }

    private abstract class WiqlCondition {
    }

    private sealed class WiqlConstant : WiqlCondition {

      private readonly bool _Value;

      public WiqlConstant(bool value) {
        _Value = value;
      }

      public bool Value {
        get {
          return _Value;
        }
      }

    }

    private sealed class WiqlComparison : WiqlCondition {

      private readonly string _Field;
      private readonly string _Operator;
      private readonly string _Literal;

      public WiqlComparison(string field, string wiqlOperator, string literal) {
        _Field = field;
        _Operator = wiqlOperator;
        _Literal = literal;
      }

      public string Field {
        get {
          return _Field;
        }
      }

      public string Operator {
        get {
          return _Operator;
        }
      }

      public string Literal {
        get {
          return _Literal;
        }
      }

    }

    private sealed class WiqlGroup : WiqlCondition {

      private readonly bool _IsAnd;
      private readonly List<WiqlCondition> _Items;

      public WiqlGroup(bool isAnd, List<WiqlCondition> items) {
        _IsAnd = isAnd;
        _Items = items;
      }

      public bool IsAnd {
        get {
          return _IsAnd;
        }
      }

      public List<WiqlCondition> Items {
        get {
          return _Items;
        }
      }

    }

    #endregion

    /// <summary>
    /// Result of the field resolution: Azure DevOps reference name + query semantic.
    /// </summary>
    internal sealed class FieldMapping {

      private readonly string _AdoField;
      private readonly AdoQueryFieldKind _Kind;
      private readonly string _ConstantValue;
      private readonly bool _IsOrigin;

      public FieldMapping(string adoField, AdoQueryFieldKind kind) {
        _AdoField = adoField;
        _Kind = kind;
        _ConstantValue = string.Empty;
        _IsOrigin = false;
      }

      private FieldMapping(string constantValue, bool isOrigin) {
        _AdoField = string.Empty;
        _Kind = AdoQueryFieldKind.Constant;
        _ConstantValue = constantValue;
        _IsOrigin = isOrigin;
      }

      /// <summary>
      /// Creates a mapping for a field which has the same value for all work items of the repository.
      /// </summary>
      public static FieldMapping CreateConstant(string constantValue, bool isOrigin) {

        string value = string.Empty;

        if (constantValue != null) {
          value = constantValue;
        }

        return new FieldMapping(value, isOrigin);
      }

      public string AdoField {
        get {
          return _AdoField;
        }
      }

      public AdoQueryFieldKind Kind {
        get {
          return _Kind;
        }
      }

      public string ConstantValue {
        get {
          return _ConstantValue;
        }
      }

      public bool IsOrigin {
        get {
          return _IsOrigin;
        }
      }

    }

  }

}

#endif
