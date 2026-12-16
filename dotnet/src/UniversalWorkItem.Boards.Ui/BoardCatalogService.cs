using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Delivers the UI-specific metadata of a board: the catalogs of the known values (areas, persons, tags,
  /// work item types) for dropdowns and the rules which resolve the colors of cards and tags.
  /// Exposed to the board UI via UJMW.
  /// </summary>
  public interface IBoardCatalogService {

    /// <summary>
    /// Returns the catalogs and color rules of the given board.
    /// </summary>
    /// <param name="boardId">The id of the board.</param>
    /// <param name="refresh">True to bypass the cache (e.g. after new areas or tags were created).</param>
    BoardCatalog GetBoardCatalog(string boardId, bool refresh);

  }

  /// <summary>
  /// Default implementation of <see cref="IBoardCatalogService"/>: asks the (optional) catalog provider of the board
  /// and completes the result with the values of the cards (cached for a short time).
  /// </summary>
  public class BoardCatalogService : IBoardCatalogService {

    private static readonly TimeSpan _CacheDuration = TimeSpan.FromMinutes(5);
    private const int _MaxSampledCards = 2000;

    private readonly BoardRegistry _Registry;
    private readonly ConcurrentDictionary<string, CachedCatalog> _Cache = new ConcurrentDictionary<string, CachedCatalog>(StringComparer.OrdinalIgnoreCase);

    public BoardCatalogService(BoardRegistry registry) {

      if (registry == null) {
        throw new ArgumentNullException(nameof(registry));
      }

      _Registry = registry;
    }

    /// <summary>
    /// Returns the catalogs and color rules of the given board.
    /// </summary>
    public BoardCatalog GetBoardCatalog(string boardId, bool refresh) {

      BoardRegistration board;

      if (!_Registry.TryGetBoard(boardId, out board)) {
        throw new ArgumentException("Unknown board '" + boardId + "'.", nameof(boardId));
      }

      CachedCatalog cached;

      if (!refresh && _Cache.TryGetValue(board.BoardId, out cached) && ReferenceEquals(cached.Registration, board)) {

        if (DateTime.UtcNow - cached.CreatedUtc < _CacheDuration) {
          return cached.Catalog;
        }

      }

      BoardCatalog catalog = this.BuildCatalog(board);
      _Cache[board.BoardId] = new CachedCatalog(board, catalog, DateTime.UtcNow);

      return catalog;
    }

    private BoardCatalog BuildCatalog(BoardRegistration board) {

      BoardCatalog providerCatalog = null;

      if (board.CatalogProvider != null) {

        try {
          providerCatalog = board.CatalogProvider.GetCatalog();
        }
        catch (Exception ex) when (ex is InvalidOperationException || ex is System.Net.Http.HttpRequestException || ex is Newtonsoft.Json.JsonException) {
          // the catalogs are optional - the board stays usable with the values of its cards
          System.Diagnostics.Trace.TraceWarning("Loading the catalog of board '" + board.BoardId + "' failed: " + ex.Message);
        }

      }

      // areas known by the configuration (routing to areas, explicit or automatic) are known even without cards
      string[] configuredAreas = BoardKnownAreas.Collect(board.Repository);

      if (configuredAreas.Length > 0) {

        if (providerCatalog == null) {
          providerCatalog = new BoardCatalog();
        }

        List<BoardCatalogEntry> areas = new List<BoardCatalogEntry>(providerCatalog.Areas ?? new BoardCatalogEntry[0]);

        foreach (string configuredArea in configuredAreas) {
          areas.Add(new BoardCatalogEntry(configuredArea, string.Empty, string.Empty));
        }

        providerCatalog.Areas = areas.ToArray();
      }

      WorkItem[] items = board.Repository.GetEntities(ExpressionTree.Empty(), new string[0], _MaxSampledCards, 0);
      string[] identityFieldNames = new string[0];

      if (board.FieldSchemaProvider != null) {
        identityFieldNames = board.FieldSchemaProvider.GetFieldDefinitions()
          .Where((field) => field.IsPromoted && string.Equals(field.FieldType, BoardFieldTypes.Identity, StringComparison.OrdinalIgnoreCase))
          .Select((field) => field.FieldName)
          .ToArray();
      }

      BoardCatalog catalog = BoardCatalogBuilder.Build(providerCatalog, items, identityFieldNames);

      if (board.ConfiguredCardColorRules.Length > 0) {
        catalog.CardColorRules = board.ConfiguredCardColorRules.Concat(catalog.CardColorRules).ToArray();
      }

      if (board.ConfiguredTagColors.Length > 0) {
        catalog.Tags = ApplyTagColors(catalog.Tags, board.ConfiguredTagColors);
      }

      if (board.AvailableWorkItemClasses.Length > 0 || board.HiddenWorkItemClasses.Length > 0) {
        catalog.WorkItemClasses = ApplyAvailableClasses(catalog.WorkItemClasses, board.AvailableWorkItemClasses, board.HiddenWorkItemClasses);
      }

      return catalog;
    }

    /// <summary>
    /// Adds the available types of the board which are unknown to the type catalog (e.g. configured types which no card
    /// has yet) and removes the types which are hidden on the board.
    /// </summary>
    private static BoardCatalogEntry[] ApplyAvailableClasses(BoardCatalogEntry[] workItemClasses, string[] availableClasses, string[] hiddenClasses) {

      List<BoardCatalogEntry> result = workItemClasses.Where((entry) => entry != null).ToList();

      foreach (string availableClass in availableClasses) {

        if (!result.Any((entry) => string.Equals(entry.Value, availableClass, StringComparison.OrdinalIgnoreCase))) {
          result.Add(new BoardCatalogEntry(availableClass, string.Empty, string.Empty));
        }

      }

      result.RemoveAll((entry) => hiddenClasses.Any((hidden) => string.Equals(hidden, entry.Value, StringComparison.OrdinalIgnoreCase)));

      return result.OrderBy((entry) => entry.Value, StringComparer.OrdinalIgnoreCase).ToArray();
    }

    /// <summary>
    /// Applies the board-scoped tag colors: known tags get the configured color, configured but unknown tags are added.
    /// </summary>
    private static BoardCatalogEntry[] ApplyTagColors(BoardCatalogEntry[] tags, BoardColorMapping[] tagColors) {

      List<BoardCatalogEntry> result = new List<BoardCatalogEntry>(tags);

      foreach (BoardColorMapping mapping in tagColors) {

        BoardCatalogEntry existing = result.FirstOrDefault(
          (entry) => string.Equals(entry.Value, mapping.Key, StringComparison.OrdinalIgnoreCase)
        );

        if (existing == null) {
          result.Add(new BoardCatalogEntry(mapping.Key, string.Empty, mapping.Color));
        }
        else {
          existing.Color = mapping.Color;
        }

      }

      return result.OrderBy((entry) => entry.Value, StringComparer.OrdinalIgnoreCase).ToArray();
    }

    private sealed class CachedCatalog {

      private readonly BoardRegistration _Registration;
      private readonly BoardCatalog _Catalog;
      private readonly DateTime _CreatedUtc;

      public CachedCatalog(BoardRegistration registration, BoardCatalog catalog, DateTime createdUtc) {
        _Registration = registration;
        _Catalog = catalog;
        _CreatedUtc = createdUtc;
      }

      public BoardRegistration Registration {
        get {
          return _Registration;
        }
      }

      public BoardCatalog Catalog {
        get {
          return _Catalog;
        }
      }

      public DateTime CreatedUtc {
        get {
          return _CreatedUtc;
        }
      }

    }

  }

}
