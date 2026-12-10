using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System;
using System.Collections;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Globalization;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// In-memory evaluation of FUSE expression trees against work items. Used by the routing decorator for filters
  /// that reference the (virtual) routing field, which no source can evaluate.
  /// </summary>
  internal static class WorkItemFilterEvaluator {

    /// <summary>
    /// True, if the filter (or one of its sub trees) has a predicate on the given field (case-insensitive).
    /// </summary>
    public static bool ReferencesField(ExpressionTree filter, string fieldName) {

      if (filter == null) {
        return false;
      }

      if (filter.Predicates != null) {

        foreach (FieldPredicate predicate in filter.Predicates) {

          if (predicate != null && string.Equals(predicate.FieldName, fieldName, StringComparison.OrdinalIgnoreCase)) {
            return true;
          }

        }

      }

      if (filter.SubTree != null) {

        foreach (ExpressionTree subTree in filter.SubTree) {

          if (ReferencesField(subTree, fieldName)) {
            return true;
          }

        }

      }

      return false;
    }

    /// <summary>
    /// Evaluates the given expression tree against the given item (null = match all).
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
          throw new NotSupportedException("The filter operator '" + predicate.Operator + "' is not supported by the routing decorator.");
      }

    }

    private static bool IsTextualValue(object value) {

      if (value == null || value is string) {
        return true;
      }

      if (value is IFormattable) {
        return false;
      }

      return value is IEnumerable;
    }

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

      IEnumerable enumerable = fieldValue as IEnumerable;

      if (enumerable != null) {
        return enumerable.Cast<object>().Any((element) => FormatValue(element).IndexOf(expected, StringComparison.OrdinalIgnoreCase) >= 0);
      }

      return FormatValue(fieldValue).IndexOf(expected, StringComparison.OrdinalIgnoreCase) >= 0;
    }

    private static bool MatchesAnyValue(object fieldValue, string[] expectedValues) {

      string[] actualValues;

      if (fieldValue != null && !(fieldValue is string) && fieldValue is IEnumerable) {
        actualValues = ((IEnumerable)fieldValue).Cast<object>().Select((element) => FormatValue(element)).ToArray();
      }
      else {
        actualValues = new string[] { FormatValue(fieldValue) };
      }

      return actualValues.Any((actual) => expectedValues.Any((expected) => string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase)));
    }

    private static string[] GetRawPredicateValues(string valueSerialized) {

      if (string.IsNullOrEmpty(valueSerialized)) {
        return new string[0];
      }

      JToken token;

      try {
        token = JToken.Parse(valueSerialized);
      }
      catch (JsonReaderException) {
        return new string[] { valueSerialized };
      }

      JArray array = token as JArray;

      if (array != null) {
        return array.Select((element) => GetRawPredicateValue(element.ToString(Formatting.None))).ToArray();
      }

      return new string[] { GetRawPredicateValue(valueSerialized) };
    }

    /// <summary>
    /// Formats a field value as invariant text (collections are comma-joined).
    /// </summary>
    public static string FormatValue(object value) {

      if (value == null) {
        return string.Empty;
      }

      string text = value as string;

      if (text != null) {
        return text;
      }

      JValue jsonValue = value as JValue;

      if (jsonValue != null) {
        return FormatValue(jsonValue.Value);
      }

      IEnumerable enumerable = value as IEnumerable;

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

    private static string GetRawPredicateValue(string valueSerialized) {

      if (string.IsNullOrEmpty(valueSerialized)) {
        return string.Empty;
      }

      JToken token;

      try {
        token = JToken.Parse(valueSerialized);
      }
      catch (JsonReaderException) {
        // not valid JSON - the value is used as it is
        return valueSerialized;
      }

      if (token.Type == JTokenType.Null) {
        return string.Empty;
      }

      JArray array = token as JArray;

      if (array != null) {
        return string.Join(",", array.Select((element) => GetRawPredicateValue(element.ToString(Formatting.None))));
      }

      JValue value = token as JValue;

      if (value != null) {
        return FormatValue(value.Value);
      }

      return token.ToString();
    }

  }

}
