namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Board management (configuration and view state), exposed to the board UI via UJMW.
  /// Version 0: lists the available boards only. Views, area tree and field constraints follow (see epic).
  /// </summary>
  public interface IBoardManagementService {

    /// <summary>
    /// Lists the boards the caller may see.
    /// </summary>
    BoardDescriptor[] GetBoards();

    /// <summary>
    /// Adds a routing key (empty column of the field 'Board.RoutingKey') to the board. Returns false if it already exists.
    /// </summary>
    bool AddRoutingKey(string boardId, string routingKey);

    /// <summary>
    /// Removes the placeholder of a routing key; the column disappears once no card is assigned to it anymore.
    /// Returns false if the key had no placeholder.
    /// </summary>
    bool RemoveRoutingKey(string boardId, string routingKey);

    /// <summary>
    /// Renames a routing key (also the assignments of the cards); returns the number of affected entries.
    /// </summary>
    int RenameRoutingKey(string boardId, string oldRoutingKey, string newRoutingKey);

  }

  /// <summary>
  /// Public description of a board (never exposes persistence entities).
  /// </summary>
  public class BoardDescriptor {

    private string _BoardId = string.Empty;
    private string _Title = string.Empty;
    private bool _IsReadOnly = false;
    private bool _IsLoadingInBackground = false;

    /// <summary>
    /// True while the board still loads data in the background (field metadata, sources which did not answer in
    /// time): the UI fetches the board (descriptor and cards) again a little later.
    /// </summary>
    public bool IsLoadingInBackground {
      get {
        return _IsLoadingInBackground;
      }
      set {
        _IsLoadingInBackground = value;
      }
    }
    private BoardSource[] _Sources = new BoardSource[0];
    private OriginTransition[] _AllowedOriginTransitions = new OriginTransition[0];
    private BoardFieldDefinition[] _Fields = new BoardFieldDefinition[0];
    private string[] _FullTextFieldNames = (string[])BoardFieldSchemaProvider.DefaultFullTextFieldNames.Clone();
    private string _IconName = string.Empty;
    private string _Color = string.Empty;
    private bool _IsHiddenInNavigation = false;
    private string _RoutingFieldName = string.Empty;
    private string[] _StorageFieldNames = new string[0];
    private BoardFieldLayoutEntry[] _FieldLayout = new BoardFieldLayoutEntry[0];

    /// <summary>
    /// The complete, ordered field layout (standard fields with reserved names like '$State' and promoted fields):
    /// determines the order of the column / group selectors and which parts are shown on the cards.
    /// </summary>
    public BoardFieldLayoutEntry[] FieldLayout {
      get {
        return _FieldLayout;
      }
      set {
        _FieldLayout = value;
      }
    }

    /// <summary>
    /// True, if the board is not listed within the board navigation (it stays addressable by its id).
    /// </summary>
    public bool IsHiddenInNavigation {
      get {
        return _IsHiddenInNavigation;
      }
      set {
        _IsHiddenInNavigation = value;
      }
    }

    /// <summary>
    /// The name of the virtual routing field of the board (see doc/epics/epic-origin-routing.md).
    /// </summary>
    public string RoutingFieldName {
      get {
        return _RoutingFieldName;
      }
      set {
        _RoutingFieldName = value;
      }
    }

    /// <summary>
    /// The fields which decide in which store (source connection / repository) a new card is persisted
    /// (e.g. the routing field of a routing table or the 'Repo' field of a multi-repository GitHub board).
    /// </summary>
    public string[] StorageFieldNames {
      get {
        return _StorageFieldNames;
      }
      set {
        _StorageFieldNames = value ?? new string[0];
      }
    }

    /// <summary>
    /// The name of the icon of the board within the board navigation (empty = UI default).
    /// </summary>
    public string IconName {
      get {
        return _IconName;
      }
      set {
        _IconName = value;
      }
    }

    /// <summary>
    /// The background color behind the (white) board icon, e.g. '#2563eb' (empty = UI default).
    /// </summary>
    public string Color {
      get {
        return _Color;
      }
      set {
        _Color = value;
      }
    }

    /// <summary>
    /// The fields which are searched by the full-text search of the board UI ('Contains' per field, sent as FUSE filter).
    /// </summary>
    public string[] FullTextFieldNames {
      get {
        return _FullTextFieldNames;
      }
      set {
        _FullTextFieldNames = value;
      }
    }

    /// <summary>
    /// The additional (e.g. custom) fields of the cards which can be used as column / sub-column / group dimension.
    /// </summary>
    public BoardFieldDefinition[] Fields {
      get {
        return _Fields;
      }
      set {
        _Fields = value;
      }
    }

    /// <summary>
    /// Identifier of the board; used as last route segment of the board-specific WorkItem endpoint.
    /// </summary>
    public string BoardId {
      get {
        return _BoardId;
      }
      set {
        _BoardId = value;
      }
    }

    public string Title {
      get {
        return _Title;
      }
      set {
        _Title = value;
      }
    }

    public bool IsReadOnly {
      get {
        return _IsReadOnly;
      }
      set {
        _IsReadOnly = value;
      }
    }

    /// <summary>
    /// The sources of a composed board (area root + origin); empty for single-source boards.
    /// </summary>
    public BoardSource[] Sources {
      get {
        return _Sources;
      }
      set {
        _Sources = value;
      }
    }

    /// <summary>
    /// The explicitly enabled (directed) transitions for moving cards between origins.
    /// </summary>
    public OriginTransition[] AllowedOriginTransitions {
      get {
        return _AllowedOriginTransitions;
      }
      set {
        _AllowedOriginTransitions = value;
      }
    }

  }

}
