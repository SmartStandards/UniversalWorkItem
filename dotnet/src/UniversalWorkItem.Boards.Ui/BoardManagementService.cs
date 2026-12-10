using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// MVP implementation of <see cref="IBoardManagementService"/> on top of the in-memory <see cref="BoardRegistry"/>.
  /// Will be replaced by an implementation backed by the EF/FUSE board DataStore.
  /// </summary>
  public class BoardManagementService : IBoardManagementService {

    private readonly BoardRegistry _Registry;
    private readonly BoardMetadataStore _MetadataStore;

    public BoardManagementService(BoardRegistry registry, BoardMetadataStore metadataStore) {

      if (registry == null) {
        throw new ArgumentNullException(nameof(registry));
      }

      if (metadataStore == null) {
        throw new ArgumentNullException(nameof(metadataStore));
      }

      _Registry = registry;
      _MetadataStore = metadataStore;
    }

    /// <summary>
    /// Lists all registered boards.
    /// </summary>
    public BoardDescriptor[] GetBoards() {

      List<BoardDescriptor> result = new List<BoardDescriptor>();

      foreach (BoardRegistration board in _Registry.GetBoards()) {

        BoardDescriptor descriptor = new BoardDescriptor();
        descriptor.BoardId = board.BoardId;
        descriptor.Title = board.Title;
        descriptor.IsReadOnly = board.IsReadOnly;
        descriptor.IconName = board.IconName;
        descriptor.Color = board.Color;
        descriptor.IsHiddenInNavigation = board.IsHiddenInNavigation;
        descriptor.FieldLayout = board.FieldLayout;

        IBoardSourceInfo sourceInfo = board.Repository as IBoardSourceInfo;

        if (sourceInfo != null) {
          descriptor.Sources = sourceInfo.GetBoardSources();
          descriptor.AllowedOriginTransitions = sourceInfo.GetAllowedOriginTransitions();
        }

        if (board.FieldSchemaProvider != null) {
          descriptor.Fields = board.FieldSchemaProvider.GetFieldDefinitions();
          descriptor.FullTextFieldNames = board.FieldSchemaProvider.GetFullTextFieldNames();
        }

        RoutingWorkItemRepository routingRepository = FindRoutingRepository(board.Repository);
        BoardFieldDefinition routingField;

        if (routingRepository != null) {
          routingField = CreateRoutingFieldDefinition(routingRepository);
        }
        else {
          // the virtual routing field is backed by the board metadata store (never by the connected system)
          routingField = BoardRoutingField.CreateDefinition(_MetadataStore, board.BoardId);
        }

        routingField.IsWritable = !board.IsReadOnly;
        descriptor.RoutingFieldName = routingField.FieldName;
        descriptor.Fields = descriptor.Fields.Where(
          (field) => !string.Equals(field.FieldName, routingField.FieldName, StringComparison.OrdinalIgnoreCase)
        ).Append(routingField).ToArray();

        result.Add(descriptor);
      }

      return result.ToArray();
    }

    /// <summary>
    /// Adds a routing key (empty board column) by writing a placeholder entry into the board metadata store.
    /// </summary>
    public bool AddRoutingKey(string boardId, string routingKey) {

      this.EnsureBoardExists(boardId);

      return _MetadataStore.AddPlaceholder(boardId, routingKey);
    }

    /// <summary>
    /// Removes the placeholder entry of a routing key. The key (column) only disappears, if no card is assigned to it.
    /// </summary>
    public bool RemoveRoutingKey(string boardId, string routingKey) {

      this.EnsureBoardExists(boardId);

      return _MetadataStore.RemovePlaceholder(boardId, routingKey);
    }

    /// <summary>
    /// Renames a routing key within all card assignments and placeholder entries; returns the number of affected entries.
    /// </summary>
    public int RenameRoutingKey(string boardId, string oldRoutingKey, string newRoutingKey) {

      this.EnsureBoardExists(boardId);

      return _MetadataStore.RenameRoutingKey(boardId, oldRoutingKey, newRoutingKey);
    }

    /// <summary>
    /// Returns the generic routing decorator of the board (also behind a board scope), or null.
    /// </summary>
    internal static RoutingWorkItemRepository FindRoutingRepository(IWorkItemRepository repository) {

      BoardScopeWorkItemRepository scopeRepository = repository as BoardScopeWorkItemRepository;

      if (scopeRepository != null) {
        return FindRoutingRepository(scopeRepository.Inner);
      }

      return repository as RoutingWorkItemRepository;
    }

    /// <summary>
    /// Creates the field definition of the configured routing field (keys of the explicit rows and of the wildcard row).
    /// </summary>
    private static BoardFieldDefinition CreateRoutingFieldDefinition(RoutingWorkItemRepository routingRepository) {

      BoardFieldDefinition definition = new BoardFieldDefinition();
      definition.FieldName = routingRepository.RoutingFieldName;
      definition.Label = routingRepository.RoutingFieldName;
      definition.FieldType = BoardFieldTypes.String;
      definition.IsGroupable = true;
      definition.IsPromoted = true;
      definition.AllowedValues = routingRepository.GetRoutingKeys();

      return definition;
    }

    private void EnsureBoardExists(string boardId) {

      BoardRegistration board;

      if (!_Registry.TryGetBoard(boardId, out board)) {
        throw new ArgumentException("Unknown board '" + boardId + "'.", nameof(boardId));
      }

    }

  }

}
