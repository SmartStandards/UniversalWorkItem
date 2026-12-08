using System;
using Newtonsoft.Json.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Persistence shape of the aggregator metadata of one board (see doc/epics/epic-origin-routing.md, section 6.9).
  /// This is the unit that is loaded and saved by an <see cref="IBoardMetadataStorage"/> strategy.
  /// </summary>
  public class BoardMetadataDocument {

    private string _BoardId = string.Empty;
    private BoardRoutingAssignment[] _RoutingAssignments = new BoardRoutingAssignment[0];
    private BoardOverrideSnapshot[] _OverrideSnapshots = new BoardOverrideSnapshot[0];

    /// <summary>
    /// Id of the board this metadata belongs to.
    /// </summary>
    public string BoardId {
      get {
        return _BoardId;
      }
      set {
        _BoardId = value;
      }
    }

    /// <summary>
    /// Routing keys per card identity, including placeholder entries (empty card identity) that keep
    /// explicitly created routing keys (columns) alive while no card is assigned to them.
    /// </summary>
    public BoardRoutingAssignment[] RoutingAssignments {
      get {
        return _RoutingAssignments;
      }
      set {
        _RoutingAssignments = value;
      }
    }

    /// <summary>
    /// Original values of overridden fields per card (see doc/epics/epic-origin-routing.md, section 6.5.1).
    /// </summary>
    public BoardOverrideSnapshot[] OverrideSnapshots {
      get {
        return _OverrideSnapshots;
      }
      set {
        _OverrideSnapshots = value;
      }
    }

  }

  /// <summary>
  /// Original values of the fields that were hidden by display overrides when a card was read,
  /// valid only for the revision ('ModifiedTimestamp') of the card at that time.
  /// </summary>
  public class BoardOverrideSnapshot {

    private string _Origin = string.Empty;
    private string _OriginRelatedId = string.Empty;
    private DateTime _ModifiedTimestamp;
    private JObject _OriginalValues = new JObject();

    /// <summary>
    /// Origin of the card.
    /// </summary>
    public string Origin {
      get {
        return _Origin;
      }
      set {
        _Origin = value;
      }
    }

    /// <summary>
    /// Origin-related id of the card.
    /// </summary>
    public string OriginRelatedId {
      get {
        return _OriginRelatedId;
      }
      set {
        _OriginRelatedId = value;
      }
    }

    /// <summary>
    /// Revision of the card the snapshot was taken from.
    /// </summary>
    public DateTime ModifiedTimestamp {
      get {
        return _ModifiedTimestamp;
      }
      set {
        _ModifiedTimestamp = value;
      }
    }

    /// <summary>
    /// Original values of the overridden fields only (field name -> value).
    /// </summary>
    public JObject OriginalValues {
      get {
        return _OriginalValues;
      }
      set {
        _OriginalValues = value;
      }
    }

  }

  /// <summary>
  /// Assignment of a routing key to a card identity. An entry with empty 'Origin' and 'OriginRelatedId'
  /// is a placeholder entry (see doc/epics/epic-origin-routing.md, section 6.6).
  /// </summary>
  public class BoardRoutingAssignment {

    private string _Origin = string.Empty;
    private string _OriginRelatedId = string.Empty;
    private string _RoutingKey = string.Empty;

    /// <summary>
    /// Origin of the assigned card (empty for placeholder entries).
    /// </summary>
    public string Origin {
      get {
        return _Origin;
      }
      set {
        _Origin = value;
      }
    }

    /// <summary>
    /// Origin-related id of the assigned card (empty for placeholder entries).
    /// </summary>
    public string OriginRelatedId {
      get {
        return _OriginRelatedId;
      }
      set {
        _OriginRelatedId = value;
      }
    }

    /// <summary>
    /// The assigned routing key.
    /// </summary>
    public string RoutingKey {
      get {
        return _RoutingKey;
      }
      set {
        _RoutingKey = value;
      }
    }

  }

}
