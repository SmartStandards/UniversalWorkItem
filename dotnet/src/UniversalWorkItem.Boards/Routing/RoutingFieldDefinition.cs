using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// The well-known routing modes of a board (see doc/epics/epic-origin-routing.md, sections 3.1 and 3.2).
  /// </summary>
  public static class RoutingModes {

    /// <summary>
    /// Easy start: one source, a hidden routing field and an active wildcard row without binding - the columns are
    /// the dynamic key set of the board-side assignment store.
    /// </summary>
    public const string Simple = "Simple";

    /// <summary>
    /// The routing table is edited explicitly.
    /// </summary>
    public const string Advanced = "Advanced";

    /// <summary>
    /// Returns the well-known spelling of the given mode (unknown / empty = <see cref="Simple"/>).
    /// </summary>
    public static string Normalize(string mode) {

      if (string.Equals(mode, Advanced, StringComparison.OrdinalIgnoreCase)) {
        return Advanced;
      }

      return Simple;
    }

  }

  /// <summary>
  /// The routing field of a board together with its routing table (see doc/epics/epic-origin-routing.md).
  /// </summary>
  public class RoutingFieldDefinition {

    /// <summary>
    /// The internal default name of the routing field (deliberately not 'Area' or a UI label).
    /// </summary>
    public const string DefaultFieldName = "BoardColumn";

    /// <summary>
    /// The routing keys of the placeholder entries which initialize a new simple-mode board.
    /// </summary>
    public static readonly string[] DefaultSimpleModeKeys = new string[] { "Column A", "Column B", "Column C" };

    private string _FieldName = DefaultFieldName;
    private string _Mode = RoutingModes.Simple;
    private RoutingRow[] _Rows = new RoutingRow[0];
    private RoutingWildcardRow _WildcardRow = new RoutingWildcardRow();
    private int _ConfigurationVersion = 1;

    /// <summary>
    /// The (free) name of the routing field; it does not have to match a source field (R1).
    /// </summary>
    public string FieldName {
      get {
        return _FieldName;
      }
      set {

        if (string.IsNullOrWhiteSpace(value)) {
          _FieldName = DefaultFieldName;
        }
        else {
          _FieldName = value.Trim();
        }

      }
    }

    /// <summary>
    /// One of the <see cref="RoutingModes"/>.
    /// </summary>
    public string Mode {
      get {
        return _Mode;
      }
      set {
        _Mode = RoutingModes.Normalize(value);
      }
    }

    /// <summary>
    /// True, if the routing table is edited explicitly (advanced mode).
    /// </summary>
    public bool IsAdvanced {
      get {
        return string.Equals(_Mode, RoutingModes.Advanced, StringComparison.Ordinal);
      }
    }

    /// <summary>
    /// The explicit rows of the routing table (in evaluation / display order).
    /// </summary>
    public RoutingRow[] Rows {
      get {
        return _Rows;
      }
      set {

        if (value == null) {
          _Rows = new RoutingRow[0];
        }
        else {
          _Rows = value.Where((row) => row != null).ToArray();
        }

      }
    }

    /// <summary>
    /// The wildcard row (exists exactly once, R7).
    /// </summary>
    public RoutingWildcardRow WildcardRow {
      get {
        return _WildcardRow;
      }
      set {

        if (value == null) {
          _WildcardRow = new RoutingWildcardRow();
        }
        else {
          _WildcardRow = value;
        }

      }
    }

    /// <summary>
    /// Version of the routing configuration (incremented on every change, used to detect stale clients).
    /// </summary>
    public int ConfigurationVersion {
      get {
        return _ConfigurationVersion;
      }
      set {
        _ConfigurationVersion = value;
      }
    }

    /// <summary>
    /// Creates the automatically maintained configuration of simple mode for the given single source:
    /// an active wildcard row without binding (all keys live in the assignment store).
    /// </summary>
    public static RoutingFieldDefinition CreateSimple(string sourceBoardId) {

      RoutingFieldDefinition definition = new RoutingFieldDefinition();
      definition.Mode = RoutingModes.Simple;
      definition.WildcardRow.IsEnabled = true;
      definition.WildcardRow.SourceBoardId = sourceBoardId;

      return definition;
    }

    /// <summary>
    /// Creates the advanced-mode equivalent of the legacy area routing (D14): one row per source without binding,
    /// whose routing key is the source board id.
    /// </summary>
    public static RoutingFieldDefinition CreateFromSources(string[] sourceBoardIds) {

      RoutingFieldDefinition definition = new RoutingFieldDefinition();
      definition.Mode = RoutingModes.Advanced;

      List<RoutingRow> rows = new List<RoutingRow>();

      if (sourceBoardIds != null) {

        foreach (string sourceBoardId in sourceBoardIds) {

          if (!string.IsNullOrWhiteSpace(sourceBoardId)) {
            rows.Add(new RoutingRow(sourceBoardId, sourceBoardId, string.Empty, string.Empty));
          }

        }

      }

      definition.Rows = rows.ToArray();

      return definition;
    }

    /// <summary>
    /// Returns the ids of all source connections used by the routing table (explicit rows and the active
    /// wildcard row), distinct (case-insensitive) in order of appearance.
    /// </summary>
    public string[] GetSourceBoardIds() {

      List<string> result = new List<string>();
      HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      foreach (RoutingRow row in _Rows) {

        if (row.SourceBoardId.Length > 0 && seen.Add(row.SourceBoardId)) {
          result.Add(row.SourceBoardId);
        }

      }

      if (_WildcardRow.IsEnabled && _WildcardRow.SourceBoardId.Length > 0 && seen.Add(_WildcardRow.SourceBoardId)) {
        result.Add(_WildcardRow.SourceBoardId);
      }

      return result.ToArray();
    }

    /// <summary>
    /// Returns the explicit rows of the given source connection (in evaluation order).
    /// </summary>
    public RoutingRow[] GetRowsOfSource(string sourceBoardId) {

      return _Rows.Where(
        (row) => string.Equals(row.SourceBoardId, sourceBoardId, StringComparison.OrdinalIgnoreCase)
      ).ToArray();

    }

    /// <summary>
    /// Returns the explicit row with the given routing key (case-insensitive, DR7) or null.
    /// </summary>
    public RoutingRow FindRow(string routingKey) {

      if (routingKey == null) {
        return null;
      }

      string trimmed = routingKey.Trim();

      foreach (RoutingRow row in _Rows) {

        if (string.Equals(row.RoutingKey, trimmed, StringComparison.OrdinalIgnoreCase)) {
          return row;
        }

      }

      return null;
    }

    /// <summary>
    /// True, if the wildcard row is active for the given source connection.
    /// </summary>
    public bool IsWildcardActiveFor(string sourceBoardId) {

      return _WildcardRow.IsEnabled && string.Equals(_WildcardRow.SourceBoardId, sourceBoardId, StringComparison.OrdinalIgnoreCase);

    }

    /// <summary>
    /// Returns a (deep) copy of this definition.
    /// </summary>
    public RoutingFieldDefinition Clone() {

      RoutingFieldDefinition copy = new RoutingFieldDefinition();
      copy.FieldName = _FieldName;
      copy.Mode = _Mode;
      copy.Rows = _Rows.Select((row) => row.Clone()).ToArray();
      copy.WildcardRow = _WildcardRow.Clone();
      copy.ConfigurationVersion = _ConfigurationVersion;

      return copy;
    }

  }

}
