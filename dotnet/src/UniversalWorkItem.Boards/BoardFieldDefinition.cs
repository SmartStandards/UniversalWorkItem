using System;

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

      return copy;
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
