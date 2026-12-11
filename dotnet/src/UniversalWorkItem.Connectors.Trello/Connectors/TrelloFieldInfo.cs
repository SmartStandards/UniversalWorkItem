using System;

namespace Collaboration.WorkTracking.Connectors.Trello {

  /// <summary>
  /// Metadata of an additional Trello field (see TrelloWorkItemRepository.GetFieldDefinitions): the list of the card
  /// ('Trello.List') and the custom fields of the board ('Trello.Custom.{name}').
  /// </summary>
  public sealed class TrelloFieldInfo {

    private readonly string _FieldName;
    private readonly string _DisplayName;
    private readonly string _TrelloType;
    private readonly bool _IsWritable;
    private readonly string[] _AllowedValues;

    /// <param name="fieldName">The name within WorkItem.AdditionalFields.</param>
    /// <param name="displayName">The label.</param>
    /// <param name="trelloType">'text', 'number', 'date', 'checkbox' or 'list' (custom field types of Trello).</param>
    /// <param name="isWritable">True, if the value can be changed via the connector.</param>
    /// <param name="allowedValues">The options of 'list' fields (in Trello order), otherwise empty.</param>
    public TrelloFieldInfo(string fieldName, string displayName, string trelloType, bool isWritable, string[] allowedValues) {
      _FieldName = fieldName ?? string.Empty;
      _DisplayName = displayName ?? string.Empty;
      _TrelloType = trelloType ?? string.Empty;
      _IsWritable = isWritable;
      _AllowedValues = allowedValues ?? new string[0];
    }

    public string FieldName {
      get {
        return _FieldName;
      }
    }

    public string DisplayName {
      get {
        return _DisplayName;
      }
    }

    public string TrelloType {
      get {
        return _TrelloType;
      }
    }

    public bool IsWritable {
      get {
        return _IsWritable;
      }
    }

    public string[] AllowedValues {
      get {
        return _AllowedValues;
      }
    }

  }

}
