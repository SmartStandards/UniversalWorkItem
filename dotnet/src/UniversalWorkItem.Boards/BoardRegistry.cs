using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Holds the composed WorkItem repository of every board, addressed by its board id.
  /// This is the MVP (in-memory) registry; it will later be fed from the persisted board configuration.
  /// </summary>
  public class BoardRegistry {

    private readonly Dictionary<string, BoardRegistration> _Boards = new Dictionary<string, BoardRegistration>(
      StringComparer.OrdinalIgnoreCase
    );

    /// <summary>
    /// Registers (or replaces) the board with the given id.
    /// </summary>
    public void Register(string boardId, string title, bool isReadOnly, IWorkItemRepository repository) {

      this.Register(boardId, title, isReadOnly, repository, null);

    }

    /// <summary>
    /// Registers (or replaces) the board with the given id including the (optional) schema of its additional fields.
    /// </summary>
    public void Register(string boardId, string title, bool isReadOnly, IWorkItemRepository repository, IBoardFieldSchemaProvider fieldSchemaProvider) {

      this.Register(boardId, title, isReadOnly, repository, fieldSchemaProvider, null);

    }

    /// <summary>
    /// Registers (or replaces) the board with the given id including the (optional) schema of its additional fields
    /// and the (optional) provider of its catalogs (areas, persons, tags, work item types and colors).
    /// </summary>
    public void Register(
      string boardId, string title, bool isReadOnly, IWorkItemRepository repository,
      IBoardFieldSchemaProvider fieldSchemaProvider, IBoardCatalogProvider catalogProvider
    ) {

      this.Register(boardId, title, isReadOnly, repository, fieldSchemaProvider, catalogProvider, string.Empty, string.Empty);

    }

    /// <summary>
    /// Registers (or replaces) the board with the given id including its appearance within the board navigation
    /// (icon name and background color of the icon, both optional = UI defaults).
    /// </summary>
    public void Register(
      string boardId, string title, bool isReadOnly, IWorkItemRepository repository,
      IBoardFieldSchemaProvider fieldSchemaProvider, IBoardCatalogProvider catalogProvider, string iconName, string color
    ) {

      if (string.IsNullOrWhiteSpace(boardId)) {
        throw new ArgumentException("The board id must not be empty.", nameof(boardId));
      }

      if (repository == null) {
        throw new ArgumentNullException(nameof(repository));
      }

      BoardRegistration registration = new BoardRegistration(boardId, title, isReadOnly, repository, fieldSchemaProvider, catalogProvider);
      registration.IconName = iconName;
      registration.Color = color;
      BoardRegistration replaced = null;

      lock (_Boards) {
        _Boards.TryGetValue(boardId, out replaced);
        _Boards[boardId] = registration;
      }

      DisposeRepository(replaced, repository);

    }

    /// <summary>
    /// Removes the board with the given id (its repository is disposed, if disposable).
    /// Returns false if there was no such board.
    /// </summary>
    public bool Unregister(string boardId) {

      if (string.IsNullOrWhiteSpace(boardId)) {
        return false;
      }

      BoardRegistration removed = null;

      lock (_Boards) {

        if (!_Boards.TryGetValue(boardId, out removed)) {
          return false;
        }

        _Boards.Remove(boardId);
      }

      DisposeRepository(removed, null);

      return true;
    }

    private static void DisposeRepository(BoardRegistration registration, IWorkItemRepository stillUsedRepository) {

      if (registration == null || ReferenceEquals(registration.Repository, stillUsedRepository)) {
        return;
      }

      IDisposable disposable = registration.Repository as IDisposable;

      if (disposable != null) {
        disposable.Dispose();
      }

    }

    /// <summary>
    /// Returns all registered boards ordered by title.
    /// </summary>
    public BoardRegistration[] GetBoards() {

      lock (_Boards) {
        return _Boards.Values.OrderBy((board) => board.Title).ToArray();
      }

    }

    /// <summary>
    /// Tries to resolve the board with the given id.
    /// </summary>
    public bool TryGetBoard(string boardId, out BoardRegistration registration) {

      registration = null;

      if (string.IsNullOrWhiteSpace(boardId)) {
        return false;
      }

      lock (_Boards) {
        return _Boards.TryGetValue(boardId, out registration);
      }

    }

  }

  /// <summary>
  /// A board as known by the <see cref="BoardRegistry"/>.
  /// </summary>
  public class BoardRegistration {

    private readonly string _BoardId;
    private readonly string _Title;
    private readonly bool _IsReadOnly;
    private readonly IWorkItemRepository _Repository;
    private readonly IBoardFieldSchemaProvider _FieldSchemaProvider;
    private readonly IBoardCatalogProvider _CatalogProvider;
    private string _IconName = string.Empty;
    private string _Color = string.Empty;
    private bool _IsHiddenInNavigation = false;
    private BoardColorRule[] _ConfiguredCardColorRules = new BoardColorRule[0];
    private BoardColorMapping[] _ConfiguredTagColors = new BoardColorMapping[0];
    private string[] _AvailableWorkItemClasses = new string[0];
    private string[] _HiddenWorkItemClasses = new string[0];
    private BoardFieldLayoutEntry[] _FieldLayout = BoardStandardFields.Complete(new BoardFieldLayoutEntry[0]);

    /// <summary>
    /// Board-scoped tag colors (key = tag): override the colors of the catalog; configured tags are always part of
    /// the tag catalog of the board.
    /// </summary>
    public BoardColorMapping[] ConfiguredTagColors {
      get {
        return _ConfiguredTagColors;
      }
      set {

        if (value == null) {
          value = new BoardColorMapping[0];
        }

        _ConfiguredTagColors = value;
      }
    }

    /// <summary>
    /// The configured work item types which can be created on this board (known types without the hidden ones, incl.
    /// types which no card has yet, e.g. label derived GitHub types). They are always part of the type catalog of the board.
    /// </summary>
    public string[] AvailableWorkItemClasses {
      get {
        return _AvailableWorkItemClasses;
      }
      set {

        if (value == null) {
          value = new string[0];
        }

        _AvailableWorkItemClasses = value;
      }
    }

    /// <summary>
    /// The work item types which are hidden on this board (removed from the type catalog of the board).
    /// </summary>
    public string[] HiddenWorkItemClasses {
      get {
        return _HiddenWorkItemClasses;
      }
      set {

        if (value == null) {
          value = new string[0];
        }

        _HiddenWorkItemClasses = value;
      }
    }

    /// <summary>
    /// The complete, ordered field layout of the board (standard fields and promoted fields): where the fields are
    /// shown (columns / groups, details, card). Always contains all standard fields.
    /// </summary>
    public BoardFieldLayoutEntry[] FieldLayout {
      get {
        return _FieldLayout;
      }
      set {
        _FieldLayout = BoardStandardFields.Complete(value);
      }
    }

    /// <summary>
    /// Configured card color rules
    /// catalog provider and the generated default rules (first matching rule wins).
    /// </summary>
    public BoardColorRule[] ConfiguredCardColorRules {
      get {
        return _ConfiguredCardColorRules;
      }
      set {

        if (value == null) {
          value = new BoardColorRule[0];
        }

        _ConfiguredCardColorRules = value;
      }
    }

    /// <summary>
    /// True, if the board is not listed within the board navigation (e.g. a source connection which is only used by
    /// a multi-source board). The board stays addressable by its id.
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
    /// The name of the icon of the board within the board navigation (empty = UI default).
    /// </summary>
    public string IconName {
      get {
        return _IconName;
      }
      set {

        if (value == null) {
          value = string.Empty;
        }

        _IconName = value;
      }
    }

    /// <summary>
    /// The background color behind the (white) icon, e.g. '#2563eb' (empty = UI default).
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

    public BoardRegistration(string boardId, string title, bool isReadOnly, IWorkItemRepository repository)
      : this(boardId, title, isReadOnly, repository, null, null) {
    }

    public BoardRegistration(
      string boardId, string title, bool isReadOnly, IWorkItemRepository repository, IBoardFieldSchemaProvider fieldSchemaProvider
    ) : this(boardId, title, isReadOnly, repository, fieldSchemaProvider, null) {
    }

    public BoardRegistration(
      string boardId, string title, bool isReadOnly, IWorkItemRepository repository,
      IBoardFieldSchemaProvider fieldSchemaProvider, IBoardCatalogProvider catalogProvider
    ) {
      _BoardId = boardId;
      _Title = title;
      _IsReadOnly = isReadOnly;
      _Repository = repository;
      _FieldSchemaProvider = fieldSchemaProvider;
      _CatalogProvider = catalogProvider;
    }

    /// <summary>
    /// The provider of the catalogs of the connected system (null = the catalogs are collected from the cards only).
    /// </summary>
    public IBoardCatalogProvider CatalogProvider {
      get {
        return _CatalogProvider;
      }
    }

    /// <summary>
    /// The schema of the additional fields (null = the board does not publish its additional fields).
    /// </summary>
    public IBoardFieldSchemaProvider FieldSchemaProvider {
      get {
        return _FieldSchemaProvider;
      }
    }

    public string BoardId {
      get {
        return _BoardId;
      }
    }

    public string Title {
      get {
        return _Title;
      }
    }

    public bool IsReadOnly {
      get {
        return _IsReadOnly;
      }
    }

    public IWorkItemRepository Repository {
      get {
        return _Repository;
      }
    }

  }

}
