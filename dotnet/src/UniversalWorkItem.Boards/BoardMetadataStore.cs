using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Persistent, board-scoped aggregator metadata (see doc/epics/epic-origin-routing.md, section 6.9).
  /// In contrast to a (FUSE-level) performance cache, this data is NOT reproducible from the sources:
  /// it holds the routing keys assigned to cards plus placeholder entries that keep explicitly created
  /// routing keys (columns) alive, as well as override snapshots (original values of fields hidden by display overrides).
  /// There is intentionally no user scope - the metadata belongs to the board.
  /// Routing keys are compared case-insensitively; an already existing spelling is kept (DR7) until it is renamed explicitly.
  /// </summary>
  public class BoardMetadataStore {

    private readonly IBoardMetadataStorage _Storage;
    private readonly object _SyncRoot = new object();

    /// <summary>
    /// Creates a store on top of the given storage strategy.
    /// </summary>
    public BoardMetadataStore(IBoardMetadataStorage storage) {

      if (storage == null) {
        throw new ArgumentNullException(nameof(storage));
      }

      _Storage = storage;

    }

    /// <summary>
    /// Returns the routing key assigned to the given card, or null if the card has no assignment.
    /// </summary>
    public string GetRoutingKey(string boardId, WorkItemIdentity card) {

      ValidateCard(card);

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);
        BoardRoutingAssignment assignment = FindAssignment(document, card);

        if (assignment == null) {
          return null;
        }

        return assignment.RoutingKey;
      }

    }

    /// <summary>
    /// Returns all card assignments of the given board (placeholder entries excluded).
    /// </summary>
    public BoardRoutingAssignment[] GetAssignments(string boardId) {

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);

        return document.RoutingAssignments.Where((assignment) => !IsPlaceholder(assignment)).ToArray();
      }

    }

    /// <summary>
    /// Assigns the routing key to the given card (replacing a previous assignment).
    /// An empty routing key removes the assignment.
    /// </summary>
    public void SetRoutingKey(string boardId, WorkItemIdentity card, string routingKey) {

      ValidateCard(card);

      if (string.IsNullOrWhiteSpace(routingKey)) {
        this.RemoveAssignment(boardId, card);
        return;
      }

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);
        BoardRoutingAssignment assignment = FindAssignment(document, card);

        if (assignment == null) {
          assignment = new BoardRoutingAssignment();
          assignment.Origin = card.Origin;
          assignment.OriginRelatedId = card.OriginRelatedId;
          document.RoutingAssignments = document.RoutingAssignments.Append(assignment).ToArray();
        }

        assignment.RoutingKey = ResolveSpelling(document, routingKey);

        _Storage.Save(document);

      }

    }

    /// <summary>
    /// Removes the routing key assignment of the given card. Returns false if there was none.
    /// Placeholder entries are not affected, so the routing key (column) stays alive if it has one.
    /// </summary>
    public bool RemoveAssignment(string boardId, WorkItemIdentity card) {

      ValidateCard(card);

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);
        BoardRoutingAssignment assignment = FindAssignment(document, card);

        if (assignment == null) {
          return false;
        }

        document.RoutingAssignments = document.RoutingAssignments.Where((entry) => !ReferenceEquals(entry, assignment)).ToArray();

        _Storage.Save(document);

      }

      return true;
    }

    /// <summary>
    /// Returns the dynamic routing key set of the board: the distinct (case-insensitive) keys of all
    /// card assignments and placeholder entries, ordered alphabetically.
    /// </summary>
    public string[] GetRoutingKeys(string boardId) {

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);

        return document.RoutingAssignments
          .Select((assignment) => assignment.RoutingKey)
          .Where((routingKey) => !string.IsNullOrWhiteSpace(routingKey))
          .Distinct(StringComparer.OrdinalIgnoreCase)
          .OrderBy((routingKey) => routingKey, StringComparer.OrdinalIgnoreCase)
          .ToArray();
      }

    }

    /// <summary>
    /// Adds a placeholder entry (empty card identity) that keeps the routing key alive while no card is assigned to it.
    /// Returns false if a placeholder for this key (case-insensitive) already exists.
    /// </summary>
    public bool AddPlaceholder(string boardId, string routingKey) {

      if (string.IsNullOrWhiteSpace(routingKey)) {
        throw new ArgumentException("The routing key must not be empty.", nameof(routingKey));
      }

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);

        if (FindPlaceholder(document, routingKey) != null) {
          return false;
        }

        BoardRoutingAssignment placeholder = new BoardRoutingAssignment();
        placeholder.RoutingKey = ResolveSpelling(document, routingKey);
        document.RoutingAssignments = document.RoutingAssignments.Append(placeholder).ToArray();

        _Storage.Save(document);

      }

      return true;
    }

    /// <summary>
    /// Removes the placeholder entry of the given routing key. Returns false if there was none.
    /// The key disappears from the key set once no card assignment uses it anymore.
    /// </summary>
    public bool RemovePlaceholder(string boardId, string routingKey) {

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);
        BoardRoutingAssignment placeholder = FindPlaceholder(document, routingKey);

        if (placeholder == null) {
          return false;
        }

        document.RoutingAssignments = document.RoutingAssignments.Where((entry) => !ReferenceEquals(entry, placeholder)).ToArray();

        _Storage.Save(document);

      }

      return true;
    }

    /// <summary>
    /// Renames a routing key (case-insensitive match) in all card assignments and placeholder entries,
    /// which also allows changing only the casing. Returns the number of affected entries.
    /// </summary>
    public int RenameRoutingKey(string boardId, string oldRoutingKey, string newRoutingKey) {

      if (string.IsNullOrWhiteSpace(oldRoutingKey)) {
        throw new ArgumentException("The old routing key must not be empty.", nameof(oldRoutingKey));
      }

      if (string.IsNullOrWhiteSpace(newRoutingKey)) {
        throw new ArgumentException("The new routing key must not be empty.", nameof(newRoutingKey));
      }

      string trimmedNewRoutingKey = newRoutingKey.Trim();
      int affectedCount = 0;

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);
        bool hasTargetPlaceholder = !string.Equals(oldRoutingKey.Trim(), trimmedNewRoutingKey, StringComparison.OrdinalIgnoreCase) && FindPlaceholder(document, trimmedNewRoutingKey) != null;
        List<BoardRoutingAssignment> remaining = new List<BoardRoutingAssignment>();

        foreach (BoardRoutingAssignment entry in document.RoutingAssignments) {

          if (!IsSameKey(entry.RoutingKey, oldRoutingKey)) {
            remaining.Add(entry);
            continue;
          }

          affectedCount++;

          // merging into an existing key must not produce a second placeholder for it
          if (IsPlaceholder(entry) && hasTargetPlaceholder) {
            continue;
          }

          entry.RoutingKey = trimmedNewRoutingKey;
          remaining.Add(entry);

        }

        if (affectedCount > 0) {
          document.RoutingAssignments = remaining.ToArray();
          _Storage.Save(document);
        }

      }

      return affectedCount;
    }

    /// <summary>
    /// Stores (or replaces) the original values of the overridden fields of the given card,
    /// valid for the given revision only (see doc/epics/epic-origin-routing.md, section 6.5.1).
    /// </summary>
    public void SetOverrideSnapshot(string boardId, WorkItemIdentity card, DateTime modifiedTimestamp, JObject originalValues) {

      ValidateCard(card);

      if (originalValues == null) {
        throw new ArgumentNullException(nameof(originalValues));
      }

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);
        BoardOverrideSnapshot snapshot = FindSnapshot(document, card);

        if (snapshot == null) {
          snapshot = new BoardOverrideSnapshot();
          snapshot.Origin = card.Origin;
          snapshot.OriginRelatedId = card.OriginRelatedId;
          document.OverrideSnapshots = document.OverrideSnapshots.Append(snapshot).ToArray();
        }

        snapshot.ModifiedTimestamp = modifiedTimestamp;
        snapshot.OriginalValues = (JObject)originalValues.DeepClone();

        _Storage.Save(document);

      }

    }

    /// <summary>
    /// Returns the original values of the overridden fields of the given card, but only if the snapshot
    /// was taken from exactly the given revision. Otherwise null is returned and the caller must reload
    /// the original from the source (or block the write, hard gate P5).
    /// </summary>
    public JObject GetOverrideSnapshot(string boardId, WorkItemIdentity card, DateTime modifiedTimestamp) {

      ValidateCard(card);

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);
        BoardOverrideSnapshot snapshot = FindSnapshot(document, card);

        if (snapshot == null || snapshot.ModifiedTimestamp != modifiedTimestamp || snapshot.OriginalValues == null) {
          return null;
        }

        return (JObject)snapshot.OriginalValues.DeepClone();
      }

    }

    /// <summary>
    /// Removes the override snapshot of the given card. Returns false if there was none.
    /// </summary>
    public bool RemoveOverrideSnapshot(string boardId, WorkItemIdentity card) {

      ValidateCard(card);

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);
        BoardOverrideSnapshot snapshot = FindSnapshot(document, card);

        if (snapshot == null) {
          return false;
        }

        document.OverrideSnapshots = document.OverrideSnapshots.Where((entry) => !ReferenceEquals(entry, snapshot)).ToArray();

        _Storage.Save(document);

      }

      return true;
    }

    /// <summary>
    /// Transfers the routing key assignment of a card to its new identity after a move between sources
    /// (see doc/epics/epic-origin-routing.md, section 6.6). The override snapshot of the old identity is dropped,
    /// because it belongs to the old source. Returns false if the old identity had no assignment.
    /// </summary>
    public bool MoveCardIdentity(string boardId, WorkItemIdentity oldCard, WorkItemIdentity newCard) {

      ValidateCard(oldCard);
      ValidateCard(newCard);

      bool moved = false;

      lock (_SyncRoot) {

        BoardMetadataDocument document = this.LoadDocument(boardId);
        BoardRoutingAssignment assignment = FindAssignment(document, oldCard);
        BoardOverrideSnapshot snapshot = FindSnapshot(document, oldCard);

        if (assignment != null) {

          BoardRoutingAssignment target = FindAssignment(document, newCard);

          if (target != null) {
            document.RoutingAssignments = document.RoutingAssignments.Where((entry) => !ReferenceEquals(entry, target)).ToArray();
          }

          assignment.Origin = newCard.Origin;
          assignment.OriginRelatedId = newCard.OriginRelatedId;
          moved = true;

        }

        if (snapshot != null) {
          document.OverrideSnapshots = document.OverrideSnapshots.Where((entry) => !ReferenceEquals(entry, snapshot)).ToArray();
        }

        if (assignment != null || snapshot != null) {
          _Storage.Save(document);
        }

      }

      return moved;
    }

    /// <summary>
    /// Deletes all metadata of the given board (e.g. when the board itself is deleted).
    /// </summary>
    public bool DeleteBoard(string boardId) {

      ValidateBoardId(boardId);

      lock (_SyncRoot) {
        return _Storage.Delete(boardId);
      }

    }

    private BoardMetadataDocument LoadDocument(string boardId) {

      ValidateBoardId(boardId);

      BoardMetadataDocument document = _Storage.Load(boardId);

      if (document == null) {
        document = new BoardMetadataDocument();
      }

      document.BoardId = boardId;

      if (document.RoutingAssignments == null) {
        document.RoutingAssignments = new BoardRoutingAssignment[0];
      }

      if (document.OverrideSnapshots == null) {
        document.OverrideSnapshots = new BoardOverrideSnapshot[0];
      }

      return document;
    }

    private static BoardRoutingAssignment FindAssignment(BoardMetadataDocument document, WorkItemIdentity card) {

      return document.RoutingAssignments.FirstOrDefault((assignment) => (
        !IsPlaceholder(assignment) &&
        string.Equals(assignment.Origin, card.Origin, StringComparison.Ordinal) &&
        string.Equals(assignment.OriginRelatedId, card.OriginRelatedId, StringComparison.Ordinal)
      ));

    }

    private static BoardOverrideSnapshot FindSnapshot(BoardMetadataDocument document, WorkItemIdentity card) {

      return document.OverrideSnapshots.FirstOrDefault((snapshot) => (
        string.Equals(snapshot.Origin, card.Origin, StringComparison.Ordinal) &&
        string.Equals(snapshot.OriginRelatedId, card.OriginRelatedId, StringComparison.Ordinal)
      ));

    }

    private static BoardRoutingAssignment FindPlaceholder(BoardMetadataDocument document, string routingKey) {

      return document.RoutingAssignments.FirstOrDefault((assignment) => (
        IsPlaceholder(assignment) && IsSameKey(assignment.RoutingKey, routingKey)
      ));

    }

    /// <summary>
    /// Returns the already existing spelling of the routing key (case-insensitive match) or the trimmed given key.
    /// </summary>
    private static string ResolveSpelling(BoardMetadataDocument document, string routingKey) {

      BoardRoutingAssignment existing = document.RoutingAssignments.FirstOrDefault((assignment) => IsSameKey(assignment.RoutingKey, routingKey));

      if (existing == null) {
        return routingKey.Trim();
      }

      return existing.RoutingKey;
    }

    private static bool IsPlaceholder(BoardRoutingAssignment assignment) {

      return string.IsNullOrEmpty(assignment.Origin) && string.IsNullOrEmpty(assignment.OriginRelatedId);
    }

    private static bool IsSameKey(string left, string right) {

      if (left == null || right == null) {
        return false;
      }

      return string.Equals(left.Trim(), right.Trim(), StringComparison.OrdinalIgnoreCase);
    }

    private static void ValidateBoardId(string boardId) {

      if (string.IsNullOrWhiteSpace(boardId)) {
        throw new ArgumentException("The board id must not be empty.", nameof(boardId));
      }

    }

    private static void ValidateCard(WorkItemIdentity card) {

      if (card == null) {
        throw new ArgumentNullException(nameof(card));
      }

      // an empty identity is reserved for placeholder entries
      if (string.IsNullOrEmpty(card.Origin) && string.IsNullOrEmpty(card.OriginRelatedId)) {
        throw new ArgumentException("The card identity must not be empty (reserved for placeholder entries).", nameof(card));
      }

    }

  }

}
