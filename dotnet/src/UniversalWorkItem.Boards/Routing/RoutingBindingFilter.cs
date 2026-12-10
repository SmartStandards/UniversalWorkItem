using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// One 'Field=Value' condition of a binding filter.
  /// </summary>
  public class RoutingCondition {

    /// <summary>
    /// The singular field name for tag containment ('TAG=x' = "the tag set contains x").
    /// </summary>
    public const string TagFieldName = "TAG";

    /// <summary>
    /// The placeholder character within a value of the wildcard row (e.g. 'TAG=Concern:*').
    /// </summary>
    public const string PlaceholderToken = "*";

    private readonly string _FieldName;
    private readonly string _Value;

    public RoutingCondition(string fieldName, string value) {

      if (string.IsNullOrWhiteSpace(fieldName)) {
        throw new ArgumentException("The field name of a binding condition must not be empty.", nameof(fieldName));
      }

      if (value == null) {
        value = string.Empty;
      }

      _FieldName = fieldName.Trim();
      _Value = value.Trim();
    }

    /// <summary>
    /// The universal WorkItem field name (or AdditionalFields key), 'TAG' for tag containment.
    /// </summary>
    public string FieldName {
      get {
        return _FieldName;
      }
    }

    /// <summary>
    /// The required value (may contain one placeholder '*' within the wildcard row).
    /// </summary>
    public string Value {
      get {
        return _Value;
      }
    }

    /// <summary>
    /// True, if this condition addresses the tag set ('TAG' or 'Tags').
    /// </summary>
    public bool IsTagCondition {
      get {
        return IsTagFieldName(_FieldName);
      }
    }

    /// <summary>
    /// True, if the value contains the placeholder '*'.
    /// </summary>
    public bool IsPlaceholder {
      get {
        return _Value.Contains(PlaceholderToken);
      }
    }

    /// <summary>
    /// The fixed text in front of the placeholder ('Concern:' for 'Concern:*').
    /// </summary>
    public string PlaceholderPrefix {
      get {

        int index = _Value.IndexOf(PlaceholderToken, StringComparison.Ordinal);

        if (index < 0) {
          return _Value;
        }

        return _Value.Substring(0, index);
      }
    }

    /// <summary>
    /// The fixed text behind the placeholder.
    /// </summary>
    public string PlaceholderSuffix {
      get {

        int index = _Value.IndexOf(PlaceholderToken, StringComparison.Ordinal);

        if (index < 0) {
          return string.Empty;
        }

        return _Value.Substring(index + PlaceholderToken.Length);
      }
    }

    /// <summary>
    /// The field name used to compare conditions of different rows (tags are always compared as 'TAG').
    /// </summary>
    public string NormalizedFieldName {
      get {

        if (this.IsTagCondition) {
          return TagFieldName;
        }

        return _FieldName;
      }
    }

    internal static bool IsTagFieldName(string fieldName) {

      return (
        string.Equals(fieldName, TagFieldName, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(fieldName, nameof(WorkItem.Tags), StringComparison.OrdinalIgnoreCase)
      );

    }

    public override string ToString() {
      return _FieldName + "=" + _Value;
    }

  }

  /// <summary>
  /// A binding filter of a routing row (see doc/epics/epic-origin-routing.md, section 6.1): conditions separated by
  /// ';' and combined with AND. 'Field=Value' means equality for scalar fields and CONTAINS for multi-valued fields;
  /// for tags the singular form 'TAG=x' is used. An empty filter matches all cards of the connection.
  /// </summary>
  /// <remarks>
  /// The binding values are also the MANDATORY values of a card that is created in or moved into the row (R8),
  /// see <see cref="ApplyMandatoryValues"/>.
  /// </remarks>
  public class RoutingBindingFilter {

    private readonly RoutingCondition[] _Conditions;

    private RoutingBindingFilter(RoutingCondition[] conditions) {
      _Conditions = conditions;
    }

    /// <summary>
    /// The conditions of the filter (AND).
    /// </summary>
    public RoutingCondition[] Conditions {
      get {
        return _Conditions.ToArray();
      }
    }

    /// <summary>
    /// True, if the filter has no conditions (matches all cards).
    /// </summary>
    public bool IsEmpty {
      get {
        return _Conditions.Length == 0;
      }
    }

    /// <summary>
    /// True, if one condition contains a placeholder.
    /// </summary>
    public bool HasPlaceholder {
      get {
        return _Conditions.Any((condition) => condition.IsPlaceholder);
      }
    }

    /// <summary>
    /// Returns the (first) placeholder condition or null.
    /// </summary>
    public RoutingCondition PlaceholderCondition {
      get {
        return _Conditions.FirstOrDefault((condition) => condition.IsPlaceholder);
      }
    }

    /// <summary>
    /// Parses a binding filter ('TAG=Public;WorkItemType=Bug'). Throws an ArgumentException with a
    /// user-readable message for invalid syntax.
    /// </summary>
    public static RoutingBindingFilter Parse(string filter) {

      List<RoutingCondition> conditions = new List<RoutingCondition>();

      if (string.IsNullOrWhiteSpace(filter)) {
        return new RoutingBindingFilter(conditions.ToArray());
      }

      foreach (string part in filter.Split(';')) {

        string trimmed = part.Trim();

        if (trimmed.Length == 0) {
          continue;
        }

        int separatorIndex = trimmed.IndexOf('=');

        if (separatorIndex <= 0) {
          throw new ArgumentException("Invalid binding condition '" + trimmed + "' (expected 'Field=Value').");
        }

        string fieldName = trimmed.Substring(0, separatorIndex).Trim();
        string value = trimmed.Substring(separatorIndex + 1).Trim();

        if (value.Length == 0) {
          throw new ArgumentException("The binding condition '" + trimmed + "' has no value.");
        }

        RoutingCondition condition = new RoutingCondition(fieldName, value);

        if (condition.IsPlaceholder && value.IndexOf(RoutingCondition.PlaceholderToken, StringComparison.Ordinal) != value.LastIndexOf(RoutingCondition.PlaceholderToken, StringComparison.Ordinal)) {
          throw new ArgumentException("The binding condition '" + trimmed + "' must not contain more than one placeholder '*'.");
        }

        conditions.Add(condition);
      }

      if (conditions.Count((condition) => condition.IsPlaceholder) > 1) {
        throw new ArgumentException("A binding filter must not contain more than one placeholder condition.");
      }

      return new RoutingBindingFilter(conditions.ToArray());
    }

    /// <summary>
    /// Returns the condition of the given field (normalized name, case-insensitive) or null.
    /// </summary>
    public RoutingCondition[] GetConditions(string normalizedFieldName) {

      return _Conditions.Where(
        (condition) => string.Equals(condition.NormalizedFieldName, normalizedFieldName, StringComparison.OrdinalIgnoreCase)
      ).ToArray();

    }

    #region " Matching "

    /// <summary>
    /// True, if the given card fulfills all conditions. A placeholder condition matches as soon as one value of the
    /// field fits the placeholder pattern (with a non-empty captured key).
    /// </summary>
    public bool Matches(WorkItem item) {

      if (item == null) {
        return false;
      }

      foreach (RoutingCondition condition in _Conditions) {

        if (!ConditionMatches(item, condition)) {
          return false;
        }

      }

      return true;
    }

    private static bool ConditionMatches(WorkItem item, RoutingCondition condition) {

      string[] values = ReadValues(item, condition.FieldName);

      if (condition.IsPlaceholder) {
        return values.Any((value) => TryCapture(condition, value) != null);
      }

      return values.Any((value) => string.Equals(value, condition.Value, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>
    /// Returns the routing keys captured by the placeholder condition (distinct, case-insensitive, in order of
    /// appearance). Empty, if the filter has no placeholder or no value fits.
    /// </summary>
    public string[] CaptureRoutingKeys(WorkItem item) {

      RoutingCondition placeholder = this.PlaceholderCondition;
      List<string> result = new List<string>();

      if (item == null || placeholder == null) {
        return result.ToArray();
      }

      HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      foreach (string value in ReadValues(item, placeholder.FieldName)) {

        string captured = TryCapture(placeholder, value);

        if (captured != null && seen.Add(captured)) {
          result.Add(captured);
        }

      }

      return result.ToArray();
    }

    private static string TryCapture(RoutingCondition condition, string value) {

      string prefix = condition.PlaceholderPrefix;
      string suffix = condition.PlaceholderSuffix;

      if (value == null || value.Length < prefix.Length + suffix.Length) {
        return null;
      }

      if (!value.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) || !value.EndsWith(suffix, StringComparison.OrdinalIgnoreCase)) {
        return null;
      }

      string captured = value.Substring(prefix.Length, value.Length - prefix.Length - suffix.Length).Trim();

      if (captured.Length == 0) {
        return null;
      }

      return captured;
    }

    #endregion

    #region " Mandatory Values "

    /// <summary>
    /// Writes all (non-placeholder) binding values into the given card: scalar fields are set, multi-valued fields
    /// (tags) get the value added. The placeholder condition receives the given routing key (if not null), replacing
    /// all other values of the field that fit the placeholder pattern.
    /// </summary>
    public void ApplyMandatoryValues(WorkItem item, string placeholderRoutingKey) {

      if (item == null) {
        throw new ArgumentNullException(nameof(item));
      }

      foreach (RoutingCondition condition in _Conditions) {

        if (condition.IsPlaceholder) {

          if (placeholderRoutingKey != null) {
            WritePlaceholderValue(item, condition, placeholderRoutingKey);
          }

          continue;
        }

        if (IsMultiValued(item, condition.FieldName)) {
          AddValue(item, condition.FieldName, condition.Value);
        }
        else {
          item[ResolveFieldName(condition.FieldName)] = condition.Value;
        }

      }

    }

    /// <summary>
    /// Removes the binding values of the given conditions from the card (used when a card leaves a row on the same
    /// connection: only the DISCRIMINATING values of the previous row are removed). Scalar fields are only cleared,
    /// if they still hold the bound value.
    /// </summary>
    public static void RemoveValues(WorkItem item, RoutingCondition[] conditions) {

      if (item == null) {
        throw new ArgumentNullException(nameof(item));
      }

      foreach (RoutingCondition condition in conditions) {

        if (condition.IsPlaceholder) {
          RemovePlaceholderValues(item, condition);
          continue;
        }

        if (IsMultiValued(item, condition.FieldName)) {
          RemoveValue(item, condition.FieldName, condition.Value);
          continue;
        }

        string current = ReadValues(item, condition.FieldName).FirstOrDefault();

        if (string.Equals(current, condition.Value, StringComparison.OrdinalIgnoreCase)) {
          item[ResolveFieldName(condition.FieldName)] = null;
        }

      }

    }

    private static void WritePlaceholderValue(WorkItem item, RoutingCondition condition, string routingKey) {

      string newValue = condition.PlaceholderPrefix + routingKey.Trim() + condition.PlaceholderSuffix;

      if (IsMultiValued(item, condition.FieldName)) {
        RemovePlaceholderValues(item, condition);
        AddValue(item, condition.FieldName, newValue);
      }
      else {
        item[ResolveFieldName(condition.FieldName)] = newValue;
      }

    }

    private static void RemovePlaceholderValues(WorkItem item, RoutingCondition condition) {

      if (IsMultiValued(item, condition.FieldName)) {

        string[] remaining = ReadValues(item, condition.FieldName).Where(
          (value) => TryCapture(condition, value) == null
        ).ToArray();

        WriteValues(item, condition.FieldName, remaining);
        return;
      }

      string current = ReadValues(item, condition.FieldName).FirstOrDefault();

      if (current != null && TryCapture(condition, current) != null) {
        item[ResolveFieldName(condition.FieldName)] = null;
      }

    }

    #endregion

    #region " Field Access "

    /// <summary>
    /// Maps the singular 'TAG' to the 'Tags' property, all other names are used as given.
    /// </summary>
    internal static string ResolveFieldName(string fieldName) {

      if (RoutingCondition.IsTagFieldName(fieldName)) {
        return nameof(WorkItem.Tags);
      }

      return fieldName;
    }

    /// <summary>
    /// Returns all values of the given field as text (scalar = one element, null = none).
    /// </summary>
    internal static string[] ReadValues(WorkItem item, string fieldName) {

      object raw = item[ResolveFieldName(fieldName)];

      if (raw == null) {
        return new string[0];
      }

      string text = raw as string;

      if (text != null) {
        return new string[] { text };
      }

      IEnumerable enumerable = raw as IEnumerable;

      if (enumerable != null && !(raw is IDictionary)) {

        List<string> result = new List<string>();

        foreach (object element in enumerable) {

          if (element != null) {
            result.Add(ToText(element));
          }

        }

        return result.ToArray();
      }

      return new string[] { ToText(raw) };
    }

    /// <summary>
    /// True, if the given field is a collection field (tags or a list-valued additional field).
    /// </summary>
    internal static bool IsMultiValued(WorkItem item, string fieldName) {

      if (RoutingCondition.IsTagFieldName(fieldName)) {
        return true;
      }

      object raw = item[fieldName];

      return raw != null && !(raw is string) && !(raw is IDictionary) && raw is IEnumerable;
    }

    internal static void AddValue(WorkItem item, string fieldName, string value) {

      string[] current = ReadValues(item, fieldName);

      if (current.Any((existing) => string.Equals(existing, value, StringComparison.OrdinalIgnoreCase))) {
        return;
      }

      WriteValues(item, fieldName, current.Concat(new string[] { value }).ToArray());
    }

    internal static void RemoveValue(WorkItem item, string fieldName, string value) {

      string[] remaining = ReadValues(item, fieldName).Where(
        (existing) => !string.Equals(existing, value, StringComparison.OrdinalIgnoreCase)
      ).ToArray();

      WriteValues(item, fieldName, remaining);
    }

    internal static void WriteValues(WorkItem item, string fieldName, string[] values) {

      if (RoutingCondition.IsTagFieldName(fieldName)) {
        item.Tags = values;
        return;
      }

      item.SetField(fieldName, values);
    }

    private static string ToText(object value) {

      if (value is DateTime) {
        return ((DateTime)value).ToString("o", CultureInfo.InvariantCulture);
      }

      return Convert.ToString(value, CultureInfo.InvariantCulture);
    }

    #endregion

    public override string ToString() {
      return string.Join(";", _Conditions.Select((condition) => condition.ToString()));
    }

  }

}
