using System;
using System.Collections.Generic;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Well-known (normalized) value types of a board field.
  /// </summary>
  public static class BoardFieldTypes {

    public const string String = "string";
    public const string Integer = "integer";
    public const string Double = "double";
    public const string Boolean = "boolean";
    public const string DateTime = "dateTime";
    public const string TreePath = "treePath";
    public const string Identity = "identity";
    public const string Html = "html";
    public const string PlainText = "plainText";
    public const string Other = "other";

    /// <summary>
    /// Returns true for types whose values can be written back from a board column/group value (a plain string).
    /// </summary>
    public static bool IsAssignableFromColumnValue(string fieldType) {

      return (
        string.Equals(fieldType, String, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(fieldType, Integer, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(fieldType, Double, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(fieldType, Boolean, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(fieldType, TreePath, StringComparison.OrdinalIgnoreCase)
      );
    }

    /// <summary>
    /// Returns true for types which make sense as board columns or groups (no long texts, no timestamps).
    /// </summary>
    public static bool IsGroupable(string fieldType) {

      if (string.Equals(fieldType, Html, StringComparison.OrdinalIgnoreCase)) {
        return false;
      }

      if (string.Equals(fieldType, PlainText, StringComparison.OrdinalIgnoreCase)) {
        return false;
      }

      if (string.Equals(fieldType, DateTime, StringComparison.OrdinalIgnoreCase)) {
        return false;
      }

      return true;
    }

  }

  /// <summary>
  /// Describes an additional (non-universal) field of the cards of a board, e.g. an Azure DevOps custom field.
  /// Used by the board UI to offer the field as column / sub-column / group dimension.
  /// </summary>
  public class BoardFieldDefinition {

    private string _FieldName = string.Empty;
    private string _Label = string.Empty;
    private string _FieldType = BoardFieldTypes.String;
    private bool _IsWritable = false;
    private bool _IsGroupable = true;
    private bool _IsPromoted = false;
    private string[] _AllowedValues = new string[0];
    private bool _ShowInColumns = true;
    private bool _ShowInDetails = true;
    private bool _ShowOnCard = false;
    private bool _AutoHide = false;
    private int _DisplayOrder = 0;

    /// <summary>
    /// Promoted fields: offered within the Columns / Sub-columns / Group by selectors (default: true).
    /// </summary>
    public bool ShowInColumns {
      get {
        return _ShowInColumns;
      }
      set {
        _ShowInColumns = value;
      }
    }

    /// <summary>
    /// Promoted fields: shown within the card details (default: true).
    /// </summary>
    public bool ShowInDetails {
      get {
        return _ShowInDetails;
      }
      set {
        _ShowInDetails = value;
      }
    }

    /// <summary>
    /// Promoted fields: shown (and inline editable, if writable) on the card itself (default: false).
    /// </summary>
    public bool ShowOnCard {
      get {
        return _ShowOnCard;
      }
      set {
        _ShowOnCard = value;
      }
    }

    /// <summary>
    /// True = the field is not shown on the card while it is used as column / sub-column / group dimension
    /// (only effective for fields which are shown on the card and offered as columns / groups).
    /// </summary>
    public bool AutoHide {
      get {
        return _AutoHide;
      }
      set {
        _AutoHide = value;
      }
    }

    /// <summary>
    /// The configured display order of the promoted fields (ascending).
    /// </summary>
    public int DisplayOrder {
      get {
        return _DisplayOrder;
      }
      set {
        _DisplayOrder = value;
      }
    }

    /// <summary>
    /// The name of the field within the card (= key within 'AdditionalFields'), e.g. 'Custom.Severity'.
    /// This is also the name which is used to write the field via 'TryUpdateEntityFields'.
    /// </summary>
    public string FieldName {
      get {
        return _FieldName;
      }
      set {
        _FieldName = value;
      }
    }

    /// <summary>
    /// Display name (e.g. 'Severity').
    /// </summary>
    public string Label {
      get {
        return _Label;
      }
      set {
        _Label = value;
      }
    }

    /// <summary>
    /// One of the <see cref="BoardFieldTypes"/>.
    /// </summary>
    public string FieldType {
      get {
        return _FieldType;
      }
      set {
        _FieldType = value;
      }
    }

    /// <summary>
    /// True, if a card can be moved into a column/group of this field (the field value is written).
    /// </summary>
    public bool IsWritable {
      get {
        return _IsWritable;
      }
      set {
        _IsWritable = value;
      }
    }

    /// <summary>
    /// True, if the field is offered as column / sub-column / group dimension.
    /// </summary>
    public bool IsGroupable {
      get {
        return _IsGroupable;
      }
      set {
        _IsGroupable = value;
      }
    }

    /// <summary>
    /// True, if the field was promoted to a 'real' board field (per connector configuration): only promoted fields are
    /// offered in the column / group / filter dropdowns and shown within the card details.
    /// </summary>
    public bool IsPromoted {
      get {
        return _IsPromoted;
      }
      set {
        _IsPromoted = value;
      }
    }

    /// <summary>
    /// The allowed values in their display order (empty = free values). They are shown as (droppable)
    /// columns even if no card has the value yet.
    /// </summary>
    public string[] AllowedValues {
      get {
        return _AllowedValues;
      }
      set {

        if (value == null) {
          _AllowedValues = new string[0];
        }
        else {
          _AllowedValues = value;
        }

      }
    }

    /// <summary>
    /// Creates a copy of this definition.
    /// </summary>
    public BoardFieldDefinition Clone() {

      BoardFieldDefinition copy = new BoardFieldDefinition();
      copy.FieldName = this.FieldName;
      copy.Label = this.Label;
      copy.FieldType = this.FieldType;
      copy.IsWritable = this.IsWritable;
      copy.IsGroupable = this.IsGroupable;
      copy.IsPromoted = this.IsPromoted;
      copy.AllowedValues = (string[])this.AllowedValues.Clone();
      copy.ShowInColumns = this.ShowInColumns;
      copy.ShowInDetails = this.ShowInDetails;
      copy.ShowOnCard = this.ShowOnCard;
      copy.AutoHide = this.AutoHide;
      copy.DisplayOrder = this.DisplayOrder;

      return copy;
    }

  }

  /// <summary>
  /// One (ordered) entry of the field layout of a board: where a promoted field is shown.
  /// New entries are shown in the card details, but not on the card.
  /// </summary>
  public class BoardFieldLayoutEntry {

    private string _FieldName = string.Empty;
    private bool _ShowInColumns = true;
    private bool _ShowInDetails = true;
    private bool _ShowOnCard = false;
    private bool _AutoHide = false;

    public BoardFieldLayoutEntry() {
    }

    public BoardFieldLayoutEntry(string fieldName) {
      this.FieldName = fieldName;
    }

    public string FieldName {
      get {
        return _FieldName;
      }
      set {

        if (value == null) {
          value = string.Empty;
        }

        _FieldName = value;
      }
    }

    /// <summary>
    /// Offered within the Columns / Sub-columns / Group by selectors.
    /// </summary>
    public bool ShowInColumns {
      get {
        return _ShowInColumns;
      }
      set {
        _ShowInColumns = value;
      }
    }

    public bool ShowInDetails {
      get {
        return _ShowInDetails;
      }
      set {
        _ShowInDetails = value;
      }
    }

    public bool ShowOnCard {
      get {
        return _ShowOnCard;
      }
      set {
        _ShowOnCard = value;
      }
    }

    /// <summary>
    /// Hides the field on the card while it is the column / group dimension (requires ShowInColumns and ShowOnCard).
    /// </summary>
    public bool AutoHide {
      get {
        return _AutoHide;
      }
      set {
        _AutoHide = value;
      }
    }

    public BoardFieldLayoutEntry Clone() {

      BoardFieldLayoutEntry copy = new BoardFieldLayoutEntry(this.FieldName);
      copy.ShowInColumns = this.ShowInColumns;
      copy.ShowInDetails = this.ShowInDetails;
      copy.ShowOnCard = this.ShowOnCard;
      copy.AutoHide = this.AutoHide;

      return copy;
    }

    /// <summary>
    /// Trims / deduplicates the entries (order preserved) and resets AutoHide where it cannot take effect.
    /// </summary>
    public static BoardFieldLayoutEntry[] Normalize(BoardFieldLayoutEntry[] entries) {

      List<BoardFieldLayoutEntry> result = new List<BoardFieldLayoutEntry>();

      if (entries == null) {
        return result.ToArray();
      }

      HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      foreach (BoardFieldLayoutEntry entry in entries) {

        if (entry == null || string.IsNullOrWhiteSpace(entry.FieldName)) {
          continue;
        }

        BoardFieldLayoutEntry copy = entry.Clone();
        copy.FieldName = entry.FieldName.Trim();

        if (!seen.Add(copy.FieldName)) {
          continue;
        }

        if (!copy.ShowInColumns || !copy.ShowOnCard) {
          copy.AutoHide = false;
        }

        result.Add(copy);
      }

      return result.ToArray();
    }

  }

  /// <summary>
  /// A configured color of a key (e.g. a work item type or a source board).
  /// </summary>
  public class BoardColorMapping {

    private string _Key = string.Empty;
    private string _Color = string.Empty;

    public BoardColorMapping() {
    }

    public BoardColorMapping(string key, string color) {
      this.Key = key;
      this.Color = color;
    }

    public string Key {
      get {
        return _Key;
      }
      set {

        if (value == null) {
          value = string.Empty;
        }

        _Key = value;
      }
    }

    /// <summary>
    /// '#RRGGBB'.
    /// </summary>
    public string Color {
      get {
        return _Color;
      }
      set {

        if (value == null) {
          value = string.Empty;
        }

        _Color = value;
      }
    }

    /// <summary>
    /// Trims / deduplicates the keys and normalizes the colors (entries with invalid colors are dropped).
    /// </summary>
    public static BoardColorMapping[] Normalize(BoardColorMapping[] mappings) {

      List<BoardColorMapping> result = new List<BoardColorMapping>();

      if (mappings == null) {
        return result.ToArray();
      }

      HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      foreach (BoardColorMapping mapping in mappings) {

        if (mapping == null || string.IsNullOrWhiteSpace(mapping.Key)) {
          continue;
        }

        string color = BoardColors.Normalize(mapping.Color);

        if (color.Length == 0 || !seen.Add(mapping.Key.Trim())) {
          continue;
        }

        result.Add(new BoardColorMapping(mapping.Key.Trim(), color));
      }

      return result.ToArray();
    }

  }

  /// <summary>
  /// The universal (standard) fields of every card which are part of the field layout of a board. They are addressed by
  /// reserved layout names (prefix '$'), so they can never collide with the names of connector fields. Standard fields
  /// can not be removed from the layout; they are always offered as columns / groups (if groupable) and in the details.
  /// </summary>
  public static class BoardStandardFields {

    public const string ReservedPrefix = "$";

    public const string State = "$State";
    public const string WorkItemType = "$WorkItemType";
    public const string Area = "$Area";
    public const string AssignedTo = "$AssignedTo";
    public const string Origin = "$Origin";
    public const string Tags = "$Tags";

    /// <summary>
    /// All standard fields in their default order.
    /// </summary>
    public static readonly string[] All = new string[] { State, WorkItemType, Area, AssignedTo, Origin, Tags };

    /// <summary>
    /// Returns true, if the given layout name addresses a standard field (reserved prefix '$').
    /// </summary>
    public static bool IsStandardFieldName(string fieldName) {

      if (string.IsNullOrEmpty(fieldName)) {
        return false;
      }

      return fieldName.StartsWith(ReservedPrefix, StringComparison.Ordinal);
    }

    /// <summary>
    /// Returns true, if the standard field can be used as column / group dimension (all except the tags).
    /// </summary>
    public static bool IsGroupable(string fieldName) {

      return !string.Equals(fieldName, Tags, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Creates the default layout entry of a standard field (the state is not shown on the card by default,
    /// because the column usually shows it already).
    /// </summary>
    public static BoardFieldLayoutEntry CreateDefaultEntry(string fieldName) {

      BoardFieldLayoutEntry entry = new BoardFieldLayoutEntry(fieldName);
      entry.ShowInColumns = IsGroupable(fieldName);
      entry.ShowInDetails = true;

      if (
        string.Equals(fieldName, WorkItemType, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(fieldName, Area, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(fieldName, AssignedTo, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(fieldName, Tags, StringComparison.OrdinalIgnoreCase)
      ) {
        entry.ShowOnCard = true;
      }
      else {
        entry.ShowOnCard = false;
      }

      entry.AutoHide = false;

      return entry;
    }

    /// <summary>
    /// Normalizes the layout and completes it with the standard fields: unknown reserved names are dropped, the fixed
    /// flags of the standard fields are enforced and missing standard fields are inserted at the top (default order).
    /// </summary>
    public static BoardFieldLayoutEntry[] Complete(BoardFieldLayoutEntry[] layout) {

      List<BoardFieldLayoutEntry> result = new List<BoardFieldLayoutEntry>();
      HashSet<string> presentStandardFields = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      foreach (BoardFieldLayoutEntry entry in BoardFieldLayoutEntry.Normalize(layout)) {

        if (!IsStandardFieldName(entry.FieldName)) {
          result.Add(entry);
          continue;
        }

        string standardFieldName = FindStandardFieldName(entry.FieldName);

        if (standardFieldName == null) {
          continue;
        }

        entry.FieldName = standardFieldName;
        entry.ShowInColumns = IsGroupable(standardFieldName);
        entry.ShowInDetails = true;

        if (!entry.ShowInColumns || !entry.ShowOnCard) {
          entry.AutoHide = false;
        }

        presentStandardFields.Add(standardFieldName);
        result.Add(entry);
      }

      List<BoardFieldLayoutEntry> missing = new List<BoardFieldLayoutEntry>();

      foreach (string standardFieldName in All) {

        if (!presentStandardFields.Contains(standardFieldName)) {
          missing.Add(CreateDefaultEntry(standardFieldName));
        }

      }

      result.InsertRange(0, missing);

      return result.ToArray();
    }

    /// <summary>
    /// Returns the well-known spelling of a standard field name (null = no standard field).
    /// </summary>
    private static string FindStandardFieldName(string fieldName) {

      foreach (string candidate in All) {

        if (string.Equals(candidate, fieldName, StringComparison.OrdinalIgnoreCase)) {
          return candidate;
        }

      }

      return null;
    }

  }

  /// <summary>
  /// Optionally attached to a board registration: publishes the additional fields of the board's cards.
  /// </summary>
  public interface IBoardFieldSchemaProvider {

    /// <summary>
    /// Returns the field definitions (never null).
    /// </summary>
    BoardFieldDefinition[] GetFieldDefinitions();

    /// <summary>
    /// Returns the names of the fields which are searched by the full-text search of the board (never null).
    /// The board UI combines them into a FUSE filter ('Contains' per field, OR-combined per search term).
    /// </summary>
    string[] GetFullTextFieldNames();

  }

}
