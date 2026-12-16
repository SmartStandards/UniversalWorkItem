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
    /// True if the board repository still loads sources in the background (e.g. GitHub repositories which did not
    /// answer within the time budget of the first load).
    /// </summary>
    private static bool IsRepositoryLoadingInBackground(IWorkItemRepository repository) {

      BoardScopeWorkItemRepository scope = repository as BoardScopeWorkItemRepository;

      if (scope != null) {
        return IsRepositoryLoadingInBackground(scope.Inner);
      }

      Collaboration.WorkTracking.Connectors.GitHubIssues.GitHubMultiRepositoryWorkItemRepository gitHub =
        repository as Collaboration.WorkTracking.Connectors.GitHubIssues.GitHubMultiRepositoryWorkItemRepository;

      return gitHub != null && gitHub.IsLoadingInBackground;
    }

    /// <summary>
    /// Lists all registered boards.
    /// </summary>
    public BoardDescriptor[] GetBoards() {

      List<BoardDescriptor> result = new List<BoardDescriptor>();
      BoardRegistration[] boards = _Registry.GetBoards();

      // the field discovery of all boards runs in parallel in the background - the board list waits at most ~2 seconds
      // in total (never per board), slow boards deliver their field metadata later (IsLoadingInBackground)
      foreach (BoardRegistration board in boards) {
        BoardFieldSchemaProvider provider = board.FieldSchemaProvider as BoardFieldSchemaProvider;
        if (provider != null) {
          provider.BeginDiscovery();
        }
      }

      DateTime deadline = DateTime.UtcNow.AddMilliseconds(BoardFieldSchemaProvider.DefaultDiscoveryWaitMilliseconds);

      foreach (BoardRegistration board in boards) {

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

        BoardFieldSchemaProvider schemaProvider = board.FieldSchemaProvider as BoardFieldSchemaProvider;

        if (schemaProvider != null) {
          int remaining = Math.Max(0, (int)(deadline - DateTime.UtcNow).TotalMilliseconds);
          descriptor.Fields = schemaProvider.GetFieldDefinitions(remaining);
          descriptor.FullTextFieldNames = schemaProvider.GetFullTextFieldNames();
          descriptor.IsLoadingInBackground = schemaProvider.IsDiscoveryPending;
        }
        else if (board.FieldSchemaProvider != null) {
          descriptor.Fields = board.FieldSchemaProvider.GetFieldDefinitions();
          descriptor.FullTextFieldNames = board.FieldSchemaProvider.GetFullTextFieldNames();
        }

        if (IsRepositoryLoadingInBackground(board.Repository)) {
          descriptor.IsLoadingInBackground = true;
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
        descriptor.StorageFieldNames = GetStorageFieldNames(board.Repository, routingRepository);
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
    /// Collects the fields which decide the target store of a new card: the routing field of a routing table
    /// and the repository field of every GitHub source which spans more than one repository.
    /// </summary>
    private static string[] GetStorageFieldNames(IWorkItemRepository repository, RoutingWorkItemRepository routingRepository) {

      List<string> result = new List<string>();
      IWorkItemRepository[] sources;

      if (routingRepository != null) {
        result.Add(routingRepository.RoutingFieldName);
        sources = routingRepository.GetSourceRepositories();
      }
      else {
        sources = new IWorkItemRepository[] { repository };
      }

      foreach (IWorkItemRepository source in sources) {

        IWorkItemRepository inner = source;

        while (inner is BoardScopeWorkItemRepository) {
          inner = ((BoardScopeWorkItemRepository)inner).Inner;
        }

        Collaboration.WorkTracking.Connectors.GitHubIssues.GitHubMultiRepositoryWorkItemRepository gitHub =
          inner as Collaboration.WorkTracking.Connectors.GitHubIssues.GitHubMultiRepositoryWorkItemRepository;

        if (gitHub != null && gitHub.RequiresRepositoryValue) {
          string fieldName = gitHub.RepositoryValueFieldName;
          if (!result.Contains(fieldName, StringComparer.OrdinalIgnoreCase)) {
            result.Add(fieldName);
          }
        }

      }

      return result.ToArray();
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
