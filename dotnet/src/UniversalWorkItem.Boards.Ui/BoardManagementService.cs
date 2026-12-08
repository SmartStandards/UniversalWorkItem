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

        IBoardSourceInfo sourceInfo = board.Repository as IBoardSourceInfo;

        if (sourceInfo != null) {
          descriptor.Sources = sourceInfo.GetBoardSources();
          descriptor.AllowedOriginTransitions = sourceInfo.GetAllowedOriginTransitions();
        }

        if (board.FieldSchemaProvider != null) {
          descriptor.Fields = board.FieldSchemaProvider.GetFieldDefinitions();
          descriptor.FullTextFieldNames = board.FieldSchemaProvider.GetFullTextFieldNames();
        }

        // the virtual routing field is backed by the board metadata store (never by the connected system)
        BoardFieldDefinition routingField = BoardRoutingField.CreateDefinition(_MetadataStore, board.BoardId);
        routingField.IsWritable = !board.IsReadOnly;
        descriptor.Fields = descriptor.Fields.Append(routingField).ToArray();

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

    private void EnsureBoardExists(string boardId) {

      BoardRegistration board;

      if (!_Registry.TryGetBoard(boardId, out board)) {
        throw new ArgumentException("Unknown board '" + boardId + "'.", nameof(boardId));
      }

    }

  }

}
