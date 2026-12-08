using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// The virtual board field 'Board.RoutingKey': its values are NOT stored within the connected system, but within the
  /// <see cref="BoardMetadataStore"/> (assignment store, see epic-origin-routing, 'wildcard row without placeholder').
  /// The field is published like every other additional field, so the board UI can use it as column / group dimension.
  /// </summary>
  public static class BoardRoutingField {

    /// <summary>
    /// The name of the virtual field (= key within the cards and within the field updates).
    /// </summary>
    public const string FieldName = "Board.RoutingKey";

    private const string _Label = "Board column";

    private static readonly string[] _InitialRoutingKeys = new string[] { "Column A", "Column B", "Column C" };

    /// <summary>
    /// Easy start: a board without any routing key gets the placeholder entries 'Column A', 'Column B' and 'Column C'.
    /// </summary>
    public static void EnsureInitialized(BoardMetadataStore store, string boardId) {

      if (store.GetRoutingKeys(boardId).Length > 0) {
        return;
      }

      foreach (string routingKey in _InitialRoutingKeys) {
        store.AddPlaceholder(boardId, routingKey);
      }

    }

    /// <summary>
    /// Creates the field definition of the virtual field; the routing keys of the board are offered as (droppable) columns.
    /// </summary>
    public static BoardFieldDefinition CreateDefinition(BoardMetadataStore store, string boardId) {

      EnsureInitialized(store, boardId);

      BoardFieldDefinition definition = new BoardFieldDefinition();
      definition.FieldName = FieldName;
      definition.Label = _Label;
      definition.FieldType = BoardFieldTypes.String;
      definition.IsWritable = true;
      definition.IsGroupable = true;
      definition.IsPromoted = true;
      definition.AllowedValues = store.GetRoutingKeys(boardId);

      return definition;
    }

    /// <summary>
    /// Returns true, if the given field name addresses the virtual field (case-insensitive).
    /// </summary>
    public static bool IsRoutingField(string fieldName) {
      return string.Equals(fieldName, FieldName, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Returns the (exact) key of the virtual field within the given fields, or null if it is not contained.
    /// </summary>
    public static string FindFieldKey(IEnumerable<string> fieldNames) {

      if (fieldNames == null) {
        return null;
      }

      return fieldNames.FirstOrDefault((fieldName) => IsRoutingField(fieldName));
    }

  }

}
