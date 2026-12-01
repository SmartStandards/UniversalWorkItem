using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// A known value of a catalog (e.g. an area, a person, a tag or a work item type) including optional display
  /// information. Used by the board UI to offer dropdowns and to color cards / tags.
  /// </summary>
  public class BoardCatalogEntry {

    private string _Value = string.Empty;
    private string _Label = string.Empty;
    private string _Color = string.Empty;
    private string _Description = string.Empty;

    public BoardCatalogEntry() {
    }

    public BoardCatalogEntry(string value, string label, string color) {
      this.Value = value;
      this.Label = label;
      this.Color = color;
    }

    /// <summary>
    /// The value which is written into the card field (e.g. '/Team A/' or 'Jane Doe').
    /// </summary>
    public string Value {
      get {
        return _Value;
      }
      set {

        if (value == null) {
          _Value = string.Empty;
        }
        else {
          _Value = value;
        }

      }
    }

    /// <summary>
    /// The display text (empty = the value is displayed).
    /// </summary>
    public string Label {
      get {
        return _Label;
      }
      set {

        if (value == null) {
          _Label = string.Empty;
        }
        else {
          _Label = value;
        }

      }
    }

    /// <summary>
    /// The color as CSS hex color '#RRGGBB' (empty = no specific color).
    /// </summary>
    public string Color {
      get {
        return _Color;
      }
      set {
        _Color = BoardColors.Normalize(value);
      }
    }

    /// <summary>
    /// An optional additional text (e.g. the unique name / mail address of a person).
    /// </summary>
    public string Description {
      get {
        return _Description;
      }
      set {

        if (value == null) {
          _Description = string.Empty;
        }
        else {
          _Description = value;
        }

      }
    }

  }

  /// <summary>
  /// A formatting rule: if the condition (field / operator / value) matches a card, the color is applied.
  /// The rules are evaluated in their order, the first matching rule wins.
  /// </summary>
  public class BoardColorRule {

    private string _FieldName = string.Empty;
    private string _Operator = BoardColorRuleOperators.Equal;
    private string _Value = string.Empty;
    private string _Color = string.Empty;

    public BoardColorRule() {
    }

    public BoardColorRule(string fieldName, string ruleOperator, string value, string color) {
      this.FieldName = fieldName;
      this.Operator = ruleOperator;
      this.Value = value;
      this.Color = color;
    }

    /// <summary>
    /// The card field which is evaluated (universal name like 'Class' or provider field name like 'Custom.Severity').
    /// </summary>
    public string FieldName {
      get {
        return _FieldName;
      }
      set {

        if (value == null) {
          _FieldName = string.Empty;
        }
        else {
          _FieldName = value;
        }

      }
    }

    /// <summary>
    /// One of the <see cref="BoardColorRuleOperators"/> (default: '=').
    /// </summary>
    public string Operator {
      get {
        return _Operator;
      }
      set {

        if (string.IsNullOrWhiteSpace(value)) {
          _Operator = BoardColorRuleOperators.Equal;
        }
        else {
          _Operator = value.Trim();
        }

      }
    }

    /// <summary>
    /// The compared value (case-insensitive).
    /// </summary>
    public string Value {
      get {
        return _Value;
      }
      set {

        if (value == null) {
          _Value = string.Empty;
        }
        else {
          _Value = value;
        }

      }
    }

    /// <summary>
    /// The color as CSS hex color '#RRGGBB'.
    /// </summary>
    public string Color {
      get {
        return _Color;
      }
      set {
        _Color = BoardColors.Normalize(value);
      }
    }

  }

  /// <summary>
  /// The operators which are supported by <see cref="BoardColorRule"/>.
  /// </summary>
  public static class BoardColorRuleOperators {

    /// <summary> The field value equals the rule value (for lists: one element equals it). </summary>
    public const string Equal = "=";

    /// <summary> The field value contains the rule value (for lists: one element contains it). </summary>
    public const string Contains = "contains";

    /// <summary> The field value starts with the rule value (e.g. a state and its sub states). </summary>
    public const string StartsWith = "startsWith";

  }

  /// <summary>
  /// The catalogs of the known values of a board (for dropdowns) and the color rules of its cards and tags.
  /// </summary>
  public class BoardCatalog {

    private BoardCatalogEntry[] _Areas = new BoardCatalogEntry[0];
    private BoardCatalogEntry[] _Persons = new BoardCatalogEntry[0];
    private BoardCatalogEntry[] _Tags = new BoardCatalogEntry[0];
    private BoardCatalogEntry[] _WorkItemClasses = new BoardCatalogEntry[0];
    private BoardColorRule[] _CardColorRules = new BoardColorRule[0];

    /// <summary>
    /// The known areas ('ConcernArea', universal path shape like '/Team A/Sub/').
    /// </summary>
    public BoardCatalogEntry[] Areas {
      get {
        return _Areas;
      }
      set {
        _Areas = EnsureArray(value);
      }
    }

    /// <summary>
    /// The known persons (values for 'AssignedTo' and identity fields).
    /// </summary>
    public BoardCatalogEntry[] Persons {
      get {
        return _Persons;
      }
      set {
        _Persons = EnsureArray(value);
      }
    }

    /// <summary>
    /// The known tags including their colors.
    /// </summary>
    public BoardCatalogEntry[] Tags {
      get {
        return _Tags;
      }
      set {
        _Tags = EnsureArray(value);
      }
    }

    /// <summary>
    /// The known work item types ('Class', e.g. 'AzureDevOps.Bug') including their colors.
    /// </summary>
    public BoardCatalogEntry[] WorkItemClasses {
      get {
        return _WorkItemClasses;
      }
      set {
        _WorkItemClasses = EnsureArray(value);
      }
    }

    /// <summary>
    /// The ordered rules which resolve the color of a card (first matching rule wins).
    /// Default: one rule per work item type ('Class').
    /// </summary>
    public BoardColorRule[] CardColorRules {
      get {
        return _CardColorRules;
      }
      set {

        if (value == null) {
          _CardColorRules = new BoardColorRule[0];
        }
        else {
          _CardColorRules = value;
        }

      }
    }

    private static BoardCatalogEntry[] EnsureArray(BoardCatalogEntry[] value) {

      if (value == null) {
        return new BoardCatalogEntry[0];
      }

      return value;
    }

  }

  /// <summary>
  /// Optional provider of the catalogs of a board (e.g. the areas, team members, tags and work item types of an
  /// Azure DevOps project). Every part may be empty - the board service completes it from the loaded cards.
  /// </summary>
  public interface IBoardCatalogProvider {

    /// <summary>
    /// Loads the catalogs of the connected system. May throw if the system cannot be reached.
    /// </summary>
    BoardCatalog GetCatalog();

  }

  /// <summary>
  /// Helpers for colors (normalization and stable fallback colors).
  /// </summary>
  public static class BoardColors {

    /// <summary>
    /// The palette of the fallback colors (well distinguishable, readable with white text).
    /// </summary>
    public static readonly string[] Palette = new string[] {
      "#009CCC", "#CC293D", "#339947", "#773B93", "#F2CB1D", "#E87025", "#0078D4", "#B4009E",
      "#5C7E2F", "#8A6D3B", "#00A2AD", "#D13438", "#6B69D6", "#498205", "#CA5010", "#4F6BED"
    };

    /// <summary>
    /// Normalizes a color to '#RRGGBB' (accepts 'RRGGBB', '#RRGGBB' and 'AARRGGBB' as used by Azure DevOps).
    /// Returns an empty string for empty or invalid values.
    /// </summary>
    public static string Normalize(string color) {

      if (string.IsNullOrWhiteSpace(color)) {
        return string.Empty;
      }

      string hex = color.Trim().TrimStart('#');

      if (hex.Length == 8) {
        hex = hex.Substring(2);
      }

      if (hex.Length != 6) {
        return string.Empty;
      }

      int ignored;

      if (!int.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out ignored)) {
        return string.Empty;
      }

      return "#" + hex.ToUpperInvariant();
    }

    /// <summary>
    /// Returns a stable (hash-based, case-insensitive) palette color for the given value.
    /// The same algorithm is implemented by the board UI (for values which are not part of a catalog).
    /// </summary>
    public static string GetStableColor(string value) {

      if (string.IsNullOrEmpty(value)) {
        return Palette[0];
      }

      // FNV-1a (32 bit) over the lower-case UTF-16 code units
      uint hash = 2166136261;
      string normalized = value.Trim().ToLowerInvariant();

      foreach (char character in normalized) {
        hash = hash ^ character;
        hash = unchecked(hash * 16777619);
      }

      return Palette[(int)(hash % (uint)Palette.Length)];
    }

    /// <summary>
    /// Creates the default card color rules: one rule per work item type (Class).
    /// </summary>
    public static BoardColorRule[] CreateWorkItemClassRules(IEnumerable<BoardCatalogEntry> workItemClasses) {

      List<BoardColorRule> rules = new List<BoardColorRule>();

      foreach (BoardCatalogEntry entry in workItemClasses.Where((candidate) => !string.IsNullOrWhiteSpace(candidate.Value))) {

        string color = entry.Color;

        if (color.Length == 0) {
          color = GetStableColor(entry.Value);
        }

        rules.Add(new BoardColorRule("Class", BoardColorRuleOperators.Equal, entry.Value, color));
      }

      return rules.ToArray();
    }

  }

}
