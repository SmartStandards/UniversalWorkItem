using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Data.Fuse.LinqSupport;
using System.Globalization;
using System.Linq;

namespace Collaboration.WorkTracking.Connectors {

  /// <summary>
  /// In-memory filtering, searching, sorting, paging and projection of work items.
  /// Shared (as linked source file) by the connectors which cannot delegate queries to the target system.
  /// </summary>
  internal static class WorkItemQueryHelper {

    /// <summary>
    /// Evaluates the given FUSE expression tree against the given item (null = match all).
    /// </summary>
    public static bool Matches(WorkItem item, ExpressionTree filter) {

      if (filter == null) {
        return true;
      }

      List<bool> results = new List<bool>();

      if (filter.Predicates != null) {
        foreach (FieldPredicate predicate in filter.Predicates) {
          results.Add(MatchesPredicate(item, predicate));
        }
      }

      if (filter.SubTree != null) {
        foreach (ExpressionTree subTree in filter.SubTree) {
          results.Add(Matches(item, subTree));
        }
      }

      bool result = true;

      if (results.Count > 0) {
        if (filter.MatchAll) {
          result = results.All((value) => value);
        }
        else {
          result = results.Any((value) => value);
        }
      }

      if (filter.Negate) {
        return !result;
      }

      return result;
    }

    private static bool MatchesPredicate(WorkItem item, FieldPredicate predicate) {

      object fieldValue = item[predicate.FieldName];
      string expected = GetRawPredicateValue(predicate.ValueSerialized);
      string actual = FormatValue(fieldValue);
      bool isTextual = IsTextualValue(fieldValue);

      switch (predicate.Operator) {

        case FieldOperators.Equal:
          return string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase);

        case FieldOperators.NotEqual:
          return !string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase);

        case FieldOperators.StartsWith:
          return actual.StartsWith(expected, StringComparison.OrdinalIgnoreCase);

        case FieldOperators.EndsWith:
          return actual.EndsWith(expected, StringComparison.OrdinalIgnoreCase);

        case FieldOperators.GreaterOrEqual:

          // NOTE: FieldOperators.Contains == FieldOperators.GreaterOrEqual (text fields: 'Contains')
          if (isTextual) {
            return ContainsText(fieldValue, expected);
          }

          return CompareValues(actual, expected) >= 0;

        case FieldOperators.LessOrEqual:

          // NOTE: FieldOperators.SubstringOf == FieldOperators.LessOrEqual (text fields: 'SubstringOf')
          if (isTextual) {
            return expected.IndexOf(actual, StringComparison.OrdinalIgnoreCase) >= 0;
          }

          return CompareValues(actual, expected) <= 0;

        case FieldOperators.Less:
          return CompareValues(actual, expected) < 0;

        case FieldOperators.Greater:
          return CompareValues(actual, expected) > 0;

        case FieldOperators.In:
          return MatchesAnyValue(fieldValue, GetRawPredicateValues(predicate.ValueSerialized));

        default:
          throw new NotSupportedException("The filter operator '" + predicate.Operator + "' is not supported by this connector.");
      }

    }

    /// <summary>
    /// True for strings and string collections (e.g. tags) - '&gt;=' / '&lt;=' mean 'Contains' / 'SubstringOf' for them.
    /// </summary>
    private static bool IsTextualValue(object value) {

      if (value == null || value is string) {
        return true;
      }

      if (value is IFormattable) {
        return false;
      }

      return value is System.Collections.IEnumerable;
    }

    /// <summary>
    /// Substring search (case-insensitive); for collections (e.g. tags): one element contains the text.
    /// </summary>
    private static bool ContainsText(object fieldValue, string expected) {

      if (expected.Length == 0) {
        return true;
      }

      if (fieldValue == null) {
        return false;
      }

      string text = fieldValue as string;

      if (text != null) {
        return text.IndexOf(expected, StringComparison.OrdinalIgnoreCase) >= 0;
      }

      System.Collections.IEnumerable enumerable = fieldValue as System.Collections.IEnumerable;

      if (enumerable != null) {
        return enumerable.Cast<object>().Any((element) => FormatValue(element).IndexOf(expected, StringComparison.OrdinalIgnoreCase) >= 0);
      }

      return FormatValue(fieldValue).IndexOf(expected, StringComparison.OrdinalIgnoreCase) >= 0;
    }

    /// <summary>
    /// 'In': the value equals one of the expected values; for collections (e.g. tags): one element equals one of them.
    /// </summary>
    private static bool MatchesAnyValue(object fieldValue, string[] expectedValues) {

      string[] actualValues;

      if (fieldValue != null && !(fieldValue is string) && fieldValue is System.Collections.IEnumerable) {
        actualValues = ((System.Collections.IEnumerable)fieldValue).Cast<object>().Select((element) => FormatValue(element)).ToArray();
      }
      else {
        actualValues = new string[] { FormatValue(fieldValue) };
      }

      return actualValues.Any((actual) => expectedValues.Any((expected) => string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase)));
    }

    /// <summary>
    /// Returns the (JSON serialized) predicate value as list of plain texts (a single value becomes a one-element array).
    /// </summary>
    private static string[] GetRawPredicateValues(string valueSerialized) {

      if (string.IsNullOrEmpty(valueSerialized)) {
        return new string[0];
      }

      JToken token;

      try {
        token = JToken.Parse(valueSerialized);
      }
      catch (Newtonsoft.Json.JsonReaderException) {
        return new string[] { valueSerialized };
      }

      JArray array = token as JArray;

      if (array != null) {
        return array.Select((element) => GetRawPredicateValue(element.ToString(Newtonsoft.Json.Formatting.None))).ToArray();
      }

      return new string[] { GetRawPredicateValue(valueSerialized) };
    }

    /// <summary>
    /// Formats a field value as invariant text (arrays are comma-joined).
    /// </summary>
    public static string FormatValue(object value) {

      if (value == null) {
        return string.Empty;
      }

      string text = value as string;

      if (text != null) {
        return text;
      }

      System.Collections.IEnumerable enumerable = value as System.Collections.IEnumerable;

      if (enumerable != null) {
        return string.Join(",", enumerable.Cast<object>().Select((element) => FormatValue(element)));
      }

      IFormattable formattable = value as IFormattable;

      if (formattable != null) {
        return formattable.ToString(null, CultureInfo.InvariantCulture);
      }

      return value.ToString();
    }

    private static int CompareValues(string actual, string expected) {

      decimal actualNumber;
      decimal expectedNumber;

      bool isActualNumeric = decimal.TryParse(actual, NumberStyles.Float, CultureInfo.InvariantCulture, out actualNumber);
      bool isExpectedNumeric = decimal.TryParse(expected, NumberStyles.Float, CultureInfo.InvariantCulture, out expectedNumber);

      if (isActualNumeric && isExpectedNumeric) {
        return actualNumber.CompareTo(expectedNumber);
      }

      return string.Compare(actual, expected, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Returns the (JSON serialized) predicate value as plain text (strings are unquoted, arrays are comma-joined).
    /// </summary>
    private static string GetRawPredicateValue(string valueSerialized) {

      if (string.IsNullOrEmpty(valueSerialized)) {
        return string.Empty;
      }

      JToken token;

      try {
        token = JToken.Parse(valueSerialized);
      }
      catch (Newtonsoft.Json.JsonReaderException) {
        // not valid JSON - the value is used as it is
        return valueSerialized;
      }

      if (token.Type == JTokenType.Null) {
        return string.Empty;
      }

      JArray array = token as JArray;

      if (array != null) {
        return string.Join(",", array.Select((element) => GetRawPredicateValue(element.ToString(Newtonsoft.Json.Formatting.None))));
      }

      JValue value = token as JValue;

      if (value != null) {
        return FormatValue(value.Value);
      }

      return token.ToString();
    }

    /// <summary>
    /// Splits a search expression into terms (separated by blanks).
    /// </summary>
    public static string[] ParseSearchTerms(string searchExpression) {

      if (string.IsNullOrWhiteSpace(searchExpression)) {
        return new string[0];
      }

      return searchExpression.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
    }

    /// <summary>
    /// True, if all terms are contained in title, body, tags or id of the item.
    /// </summary>
    public static bool MatchesSearch(WorkItem item, string[] terms) {

      string tags = string.Empty;

      if (item.Tags != null) {
        tags = string.Join(" ", item.Tags);
      }

      string text = item.Title + " " + item.BodyContent + " " + tags + " " + item.OriginRelatedId;

      return terms.All((term) => text.IndexOf(term, StringComparison.OrdinalIgnoreCase) >= 0);
    }

    /// <summary>
    /// Applies the FUSE sorting syntax ('^' prefix = descending) and paging.
    /// </summary>
    public static WorkItem[] SortAndPage(IEnumerable<WorkItem> items, string[] sortedBy, int limit, int skip) {

      IEnumerable<WorkItem> sorted = items;

      if (sortedBy != null && sortedBy.Length > 0) {
        sorted = items.ApplySorting(sortedBy);
      }

      if (skip > 0) {
        sorted = sorted.Skip(skip);
      }

      if (limit > 0) {
        sorted = sorted.Take(limit);
      }

      return sorted.ToArray();
    }

    /// <summary>
    /// Projects the item onto the given fields (all fields, if none are given).
    /// </summary>
    public static Dictionary<string, object> ToFieldDictionary(WorkItem item, string[] includedFieldNames) {

      if (item == null) {
        return null;
      }

      if (includedFieldNames == null || includedFieldNames.Length == 0) {
        return JObject.FromObject(item).ToObject<Dictionary<string, object>>();
      }

      Dictionary<string, object> fields = new Dictionary<string, object>();

      foreach (string fieldName in includedFieldNames) {
        fields[fieldName] = item[fieldName];
      }

      return fields;
    }

    public static EntityRef<WorkItemIdentity> ToEntityRef(WorkItem item) {

      if (item == null) {
        return null;
      }

      return new EntityRef<WorkItemIdentity>(new WorkItemIdentity(item.Origin, item.OriginRelatedId), item.Title);
    }

    /// <summary>
    /// Extracts the key fields 'Origin' and 'OriginRelatedId' (any casing); null if one of them is missing.
    /// </summary>
    public static WorkItemIdentity GetKeyFromFields(Dictionary<string, object> fields) {

      object origin = null;
      object id = null;

      foreach (KeyValuePair<string, object> field in fields) {
        if (IsField(field.Key, nameof(WorkItem.Origin))) {
          origin = field.Value;
        }
        else if (IsField(field.Key, nameof(WorkItem.OriginRelatedId))) {
          id = field.Value;
        }
      }

      if (origin == null || id == null) {
        return null;
      }

      return new WorkItemIdentity(ToText(origin), ToText(id));
    }

    public static bool IsField(string fieldName, string expectedName) {
      return string.Equals(fieldName, expectedName, StringComparison.OrdinalIgnoreCase);
    }

    public static string ToText(object value) {

      if (value == null) {
        return string.Empty;
      }

      return Convert.ToString(value, CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// Converts a string (comma separated), an array/list or a single value into a string array.
    /// </summary>
    public static string[] ToStringArray(object value) {

      if (value == null) {
        return new string[0];
      }

      string text = value as string;

      if (text != null) {
        return text.Split(new char[] { ',' }, StringSplitOptions.RemoveEmptyEntries).Select((tag) => tag.Trim()).ToArray();
      }

      System.Collections.IEnumerable enumerable = value as System.Collections.IEnumerable;

      if (enumerable != null) {
        return enumerable.Cast<object>().Select((element) => ToText(element)).ToArray();
      }

      return new string[] { ToText(value) };
    }

    /// <summary>
    /// Returns the root state ('Working' for 'Working.Implementation'); 'New' for empty states.
    /// </summary>
    public static string GetRootState(string state) {

      if (string.IsNullOrWhiteSpace(state)) {
        return "New";
      }

      int separatorIndex = state.IndexOf('.');

      if (separatorIndex < 0) {
        return state.Trim();
      }

      return state.Substring(0, separatorIndex).Trim();
    }

    /// <summary>
    /// Normalizes an area path to the shape '/a/b' ('/' for empty).
    /// </summary>
    public static string NormalizeArea(string area) {

      if (string.IsNullOrWhiteSpace(area)) {
        return "/";
      }

      string trimmed = area.Trim().Trim('/');

      if (trimmed.Length == 0) {
        return "/";
      }

      return "/" + trimmed;
    }

  }

}
