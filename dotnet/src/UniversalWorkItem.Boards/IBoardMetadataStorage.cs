namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Storage strategy of the <see cref="BoardMetadataStore"/>. Implementations only load and save whole
  /// documents; all domain logic (placeholder entries, dynamic key set, renaming) lives in the store.
  /// Available strategies: <see cref="FileSystemBoardMetadataStorage"/>, <see cref="InMemoryBoardMetadataStorage"/>
  /// (EF Core / FUSE board DataStore planned for the next iteration).
  /// </summary>
  public interface IBoardMetadataStorage {

    /// <summary>
    /// Loads the metadata document of the given board, or returns null if there is none yet.
    /// </summary>
    BoardMetadataDocument Load(string boardId);

    /// <summary>
    /// Saves (creates or replaces) the metadata document of its board.
    /// </summary>
    void Save(BoardMetadataDocument document);

    /// <summary>
    /// Deletes the metadata document of the given board. Returns false if there was none.
    /// </summary>
    bool Delete(string boardId);

  }

}
