using System;
using System.Collections.Generic;
using Newtonsoft.Json;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Volatile storage strategy for the <see cref="BoardMetadataStore"/> (demo boards, tests).
  /// Documents are kept as serialized copies, so callers can never mutate the stored state by reference.
  /// </summary>
  public class InMemoryBoardMetadataStorage : IBoardMetadataStorage {

    private readonly Dictionary<string, string> _Documents = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// Loads the metadata document of the given board, or returns null if there is none yet.
    /// </summary>
    public BoardMetadataDocument Load(string boardId) {

      string json = null;

      lock (_Documents) {

        if (!_Documents.TryGetValue(boardId, out json)) {
          return null;
        }

      }

      return JsonConvert.DeserializeObject<BoardMetadataDocument>(json);
    }

    /// <summary>
    /// Saves (creates or replaces) the metadata document of its board.
    /// </summary>
    public void Save(BoardMetadataDocument document) {

      if (document == null) {
        throw new ArgumentNullException(nameof(document));
      }

      if (string.IsNullOrWhiteSpace(document.BoardId)) {
        throw new ArgumentException("The board id of the document must not be empty.", nameof(document));
      }

      string json = JsonConvert.SerializeObject(document);

      lock (_Documents) {
        _Documents[document.BoardId] = json;
      }

    }

    /// <summary>
    /// Deletes the metadata document of the given board. Returns false if there was none.
    /// </summary>
    public bool Delete(string boardId) {

      lock (_Documents) {
        return _Documents.Remove(boardId);
      }

    }

  }

}
