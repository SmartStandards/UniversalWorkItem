using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// The result of <see cref="RoutingTableValidator.Validate"/>: errors make the routing table invalid,
  /// warnings only point at possible runtime ambiguities.
  /// </summary>
  public class RoutingTableValidationResult {

    private readonly List<string> _Errors = new List<string>();
    private readonly List<string> _Warnings = new List<string>();

    public string[] Errors {
      get {
        return _Errors.ToArray();
      }
    }

    public string[] Warnings {
      get {
        return _Warnings.ToArray();
      }
    }

    /// <summary>
    /// True, if there is no error.
    /// </summary>
    public bool IsValid {
      get {
        return _Errors.Count == 0;
      }
    }

    internal void AddError(string message) {
      _Errors.Add(message);
    }

    internal void AddWarning(string message) {
      _Warnings.Add(message);
    }

    /// <summary>
    /// Throws an ArgumentException containing all errors, if the table is invalid.
    /// </summary>
    public void ThrowIfInvalid() {

      if (!this.IsValid) {
        throw new ArgumentException("The routing table is invalid: " + string.Join(" ", _Errors));
      }

    }

  }

  /// <summary>
  /// Validates a routing table (see doc/epics/epic-origin-routing.md, section 6.2):
  ///   1. unique routing keys (case-insensitive, DR7),
  ///   2. a source connection for every row,
  ///   3. disjointness per connection via the discriminating fields,
  ///   4. a warning for discriminating multi-valued fields (tags),
  ///   5. the wildcard row is exempt from the disjointness rule.
  /// Additionally: syntax of binding filters and display overrides, placeholders only within the wildcard row,
  /// and every source connection of the board has at least one row (R3).
  /// </summary>
  public static class RoutingTableValidator {

    /// <summary>
    /// Validates the given definition.
    /// </summary>
    /// <param name="definition">The routing definition.</param>
    /// <param name="boardSourceIds">
    /// The source connections of the board (each needs at least one row, R3); every row must reference one of them.
    /// Null = not checked.
    /// </param>
    public static RoutingTableValidationResult Validate(RoutingFieldDefinition definition, string[] boardSourceIds) {

      RoutingTableValidationResult result = new RoutingTableValidationResult();

      if (definition == null) {
        result.AddError("There is no routing definition.");
        return result;
      }

      Dictionary<RoutingRow, RoutingBindingFilter> filters = ValidateRows(definition, boardSourceIds, result);

      ValidateWildcardRow(definition, boardSourceIds, result);
      ValidateDisjointness(definition, filters, result);
      ValidateSourceCoverage(definition, boardSourceIds, result);

      if (definition.Rows.Length == 0 && !definition.WildcardRow.IsEnabled) {
        result.AddError("The routing table has neither a row nor an active wildcard row.");
      }

      return result;
    }

    private static Dictionary<RoutingRow, RoutingBindingFilter> ValidateRows(
      RoutingFieldDefinition definition, string[] boardSourceIds, RoutingTableValidationResult result
    ) {

      Dictionary<RoutingRow, RoutingBindingFilter> filters = new Dictionary<RoutingRow, RoutingBindingFilter>();
      HashSet<string> keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      int position = 0;

      foreach (RoutingRow row in definition.Rows) {

        position++;
        string rowName = "Row #" + position;

        if (row.RoutingKey.Length == 0) {
          result.AddError(rowName + " has no routing key.");
        }
        else {

          rowName = rowName + " ('" + row.RoutingKey + "')";

          if (!keys.Add(row.RoutingKey)) {
            result.AddError("The routing key '" + row.RoutingKey + "' is used more than once (keys are case-insensitive).");
          }

        }

        if (row.SourceBoardId.Length == 0) {
          result.AddError(rowName + " has no source connection.");
        }
        else if (boardSourceIds != null && !ContainsIgnoreCase(boardSourceIds, row.SourceBoardId)) {
          result.AddError(rowName + " references the source '" + row.SourceBoardId + "' which is not a source of this board.");
        }

        try {

          RoutingBindingFilter filter = RoutingBindingFilter.Parse(row.BindingFilter);

          if (filter.HasPlaceholder) {
            result.AddError(rowName + ": placeholders ('*') are only allowed within the wildcard row.");
          }

          filters[row] = filter;
        }
        catch (ArgumentException ex) {
          result.AddError(rowName + ": " + ex.Message);
        }

        try {
          DisplayOverride.Parse(row.DisplayOverride);
        }
        catch (ArgumentException ex) {
          result.AddError(rowName + ": " + ex.Message);
        }

      }

      return filters;
    }

    private static void ValidateWildcardRow(RoutingFieldDefinition definition, string[] boardSourceIds, RoutingTableValidationResult result) {

      RoutingWildcardRow wildcard = definition.WildcardRow;

      if (!wildcard.IsEnabled) {
        return;
      }

      if (wildcard.SourceBoardId.Length == 0) {
        result.AddError("The wildcard row has no source connection.");
      }
      else if (boardSourceIds != null && !ContainsIgnoreCase(boardSourceIds, wildcard.SourceBoardId)) {
        result.AddError("The wildcard row references the source '" + wildcard.SourceBoardId + "' which is not a source of this board.");
      }

      try {
        RoutingBindingFilter.Parse(wildcard.BindingFilter);
      }
      catch (ArgumentException ex) {
        result.AddError("Wildcard row: " + ex.Message);
      }

      try {
        DisplayOverride.Parse(wildcard.DisplayOverride);
      }
      catch (ArgumentException ex) {
        result.AddError("Wildcard row: " + ex.Message);
      }

    }

    /// <summary>
    /// Rule 3 and 4 of section 6.2.
    /// </summary>
    private static void ValidateDisjointness(
      RoutingFieldDefinition definition, Dictionary<RoutingRow, RoutingBindingFilter> filters, RoutingTableValidationResult result
    ) {

      IEnumerable<IGrouping<string, RoutingRow>> rowsBySource = definition.Rows.Where(
        (row) => row.SourceBoardId.Length > 0 && filters.ContainsKey(row)
      ).GroupBy((row) => row.SourceBoardId, StringComparer.OrdinalIgnoreCase);

      foreach (IGrouping<string, RoutingRow> group in rowsBySource) {

        RoutingRow[] rows = group.ToArray();

        if (rows.Length < 2) {
          continue;
        }

        string[] discriminatingFields = GetDiscriminatingFields(rows.Select((row) => filters[row]).ToArray());

        if (discriminatingFields.Length == 0) {
          result.AddError(
            "The rows of the source '" + group.Key + "' (" + string.Join(", ", rows.Select((row) => "'" + row.RoutingKey + "'")) +
            ") cannot be distinguished: their binding filters have no field in common."
          );
          continue;
        }

        if (discriminatingFields.Contains(RoutingCondition.TagFieldName, StringComparer.OrdinalIgnoreCase)) {
          result.AddWarning(
            "The rows of the source '" + group.Key + "' are distinguished by tags: a card carrying the tags of several rows is ambiguous."
          );
        }

        HashSet<string> projections = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (RoutingRow row in rows) {

          string projection = GetProjection(filters[row], discriminatingFields);

          if (!projections.Add(projection)) {
            result.AddError(
              "The row '" + row.RoutingKey + "' of the source '" + group.Key + "' has the same binding (" + projection + ") as another row of this source."
            );
          }

        }

      }

    }

    /// <summary>
    /// Returns the (normalized) field names which occur in the binding filters of ALL given rows.
    /// </summary>
    internal static string[] GetDiscriminatingFields(RoutingBindingFilter[] filters) {

      if (filters.Length == 0) {
        return new string[0];
      }

      IEnumerable<string> common = filters[0].Conditions.Select((condition) => condition.NormalizedFieldName);

      foreach (RoutingBindingFilter filter in filters.Skip(1)) {

        string[] fieldNames = filter.Conditions.Select((condition) => condition.NormalizedFieldName).ToArray();
        common = common.Where((fieldName) => ContainsIgnoreCase(fieldNames, fieldName)).ToArray();

      }

      return common.Distinct(StringComparer.OrdinalIgnoreCase).OrderBy((fieldName) => fieldName, StringComparer.OrdinalIgnoreCase).ToArray();
    }

    /// <summary>
    /// Returns the projection of a binding filter onto the given fields as comparable text.
    /// </summary>
    internal static string GetProjection(RoutingBindingFilter filter, string[] discriminatingFields) {

      List<string> parts = new List<string>();

      foreach (string fieldName in discriminatingFields) {

        string[] values = filter.GetConditions(fieldName).Select(
          (condition) => condition.Value.ToLowerInvariant()
        ).OrderBy((value) => value, StringComparer.Ordinal).ToArray();

        parts.Add(fieldName + "=" + string.Join(",", values));
      }

      return string.Join(";", parts);
    }

    /// <summary>
    /// R3: every source connection of the board needs at least one row.
    /// </summary>
    private static void ValidateSourceCoverage(RoutingFieldDefinition definition, string[] boardSourceIds, RoutingTableValidationResult result) {

      if (boardSourceIds == null) {
        return;
      }

      string[] usedSources = definition.GetSourceBoardIds();

      foreach (string sourceId in boardSourceIds) {

        if (!string.IsNullOrWhiteSpace(sourceId) && !ContainsIgnoreCase(usedSources, sourceId)) {
          result.AddError("The source '" + sourceId + "' has no row in the routing table (every source needs at least one row).");
        }

      }

    }

    private static bool ContainsIgnoreCase(IEnumerable<string> values, string value) {

      return values.Any((candidate) => string.Equals(candidate, value, StringComparison.OrdinalIgnoreCase));

    }

  }

}
