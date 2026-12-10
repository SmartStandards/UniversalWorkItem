using System;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// One explicit row of the routing table of a board (see doc/epics/epic-origin-routing.md, section 3.2):
  /// maps a routing key to a source connection, an optional binding filter and an optional display override.
  /// </summary>
  public class RoutingRow {

    private string _RoutingKey = string.Empty;
    private string _SourceBoardId = string.Empty;
    private string _BindingFilter = string.Empty;
    private string _DisplayOverride = string.Empty;

    /// <summary>
    /// The value of the routing field which represents this row (unique within the board, case-insensitive).
    /// </summary>
    public string RoutingKey {
      get {
        return _RoutingKey;
      }
      set {
        _RoutingKey = Normalize(value);
      }
    }

    /// <summary>
    /// The id of the (single-source) board which acts as source connection of this row (mandatory).
    /// </summary>
    public string SourceBoardId {
      get {
        return _SourceBoardId;
      }
      set {
        _SourceBoardId = Normalize(value);
      }
    }

    /// <summary>
    /// Conjunction of 'Field=Value' conditions separated by ';' (empty = all cards of the connection),
    /// see <see cref="RoutingBindingFilter"/>.
    /// </summary>
    public string BindingFilter {
      get {
        return _BindingFilter;
      }
      set {
        _BindingFilter = Normalize(value);
      }
    }

    /// <summary>
    /// Display override instructions (empty = none), see <see cref="DisplayOverride"/>.
    /// </summary>
    public string DisplayOverride {
      get {
        return _DisplayOverride;
      }
      set {
        _DisplayOverride = Normalize(value);
      }
    }

    /// <summary>
    /// Creates an empty row.
    /// </summary>
    public RoutingRow() {
    }

    /// <summary>
    /// Creates a row with the given values.
    /// </summary>
    public RoutingRow(string routingKey, string sourceBoardId, string bindingFilter, string displayOverride) {

      this.RoutingKey = routingKey;
      this.SourceBoardId = sourceBoardId;
      this.BindingFilter = bindingFilter;
      this.DisplayOverride = displayOverride;

    }

    /// <summary>
    /// Returns a (deep) copy of this row.
    /// </summary>
    public RoutingRow Clone() {

      return new RoutingRow(_RoutingKey, _SourceBoardId, _BindingFilter, _DisplayOverride);

    }

    private static string Normalize(string value) {

      if (value == null) {
        return string.Empty;
      }

      return value.Trim();
    }

  }

  /// <summary>
  /// The wildcard row ('* (any)') of the routing table: the fallback of exactly one source connection which catches
  /// all cards of that connection that no explicit row matched (evaluated last, see section 6.3).
  /// </summary>
  /// <remarks>
  /// Without binding filter (or without placeholder) the routing key of the caught cards is persisted in the
  /// board-side assignment store. With a placeholder ('*' within a value, e.g. 'TAG=Concern:*') the key is read from
  /// and written to the source field.
  /// </remarks>
  public class RoutingWildcardRow {

    private bool _IsEnabled = false;
    private string _SourceBoardId = string.Empty;
    private string _BindingFilter = string.Empty;
    private string _DisplayOverride = string.Empty;

    /// <summary>
    /// True, if the wildcard row is active (disabled by default in advanced mode, R7).
    /// </summary>
    public bool IsEnabled {
      get {
        return _IsEnabled;
      }
      set {
        _IsEnabled = value;
      }
    }

    /// <summary>
    /// The id of the (single-source) board whose otherwise unmatched cards are caught by this row.
    /// </summary>
    public string SourceBoardId {
      get {
        return _SourceBoardId;
      }
      set {

        if (value == null) {
          value = string.Empty;
        }

        _SourceBoardId = value.Trim();
      }
    }

    /// <summary>
    /// Optional binding filter; may contain one placeholder condition (e.g. 'TAG=*' or 'TAG=Concern:*').
    /// </summary>
    public string BindingFilter {
      get {
        return _BindingFilter;
      }
      set {

        if (value == null) {
          value = string.Empty;
        }

        _BindingFilter = value.Trim();
      }
    }

    /// <summary>
    /// Display override instructions for the cards caught by the wildcard row (empty = none), see <see cref="DisplayOverride"/>.
    /// The configuration UI maintains the display override per source board, so it equals the one of the explicit rows
    /// of the same source.
    /// </summary>
    public string DisplayOverride {
      get {
        return _DisplayOverride;
      }
      set {

        if (value == null) {
          value = string.Empty;
        }

        _DisplayOverride = value.Trim();
      }
    }

    /// <summary>
    /// True, if the routing key is persisted within the source (the binding filter contains a placeholder).
    /// </summary>
    public bool HasPlaceholder {
      get {
        return RoutingBindingFilter.Parse(_BindingFilter).HasPlaceholder;
      }
    }

    /// <summary>
    /// Returns a copy of this row.
    /// </summary>
    public RoutingWildcardRow Clone() {

      RoutingWildcardRow copy = new RoutingWildcardRow();
      copy.IsEnabled = _IsEnabled;
      copy.SourceBoardId = _SourceBoardId;
      copy.BindingFilter = _BindingFilter;
      copy.DisplayOverride = _DisplayOverride;

      return copy;
    }

  }

}
