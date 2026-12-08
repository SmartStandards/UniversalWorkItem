using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Storage strategy for the <see cref="BoardMetadataStore"/> that persists one JSON file per board.
  /// The file name is derived from a hash of the (case-insensitive) board id, so any board id results in a valid file name.
  /// Writes go to a temporary file first and replace the target afterwards, so a crash never leaves a half-written document.
  /// Unreadable documents are NOT ignored: the metadata is not a cache, silently dropping it would lose information.
  /// </summary>
  public class FileSystemBoardMetadataStorage : IBoardMetadataStorage {

    private readonly string _RootDirectory;
    private readonly object _SyncRoot = new object();

    /// <summary>
    /// Creates a storage that keeps its files in the given directory (created on first save).
    /// </summary>
    public FileSystemBoardMetadataStorage(string rootDirectory) {

      if (string.IsNullOrWhiteSpace(rootDirectory)) {
        throw new ArgumentException("The root directory must not be empty.", nameof(rootDirectory));
      }

      _RootDirectory = rootDirectory;

    }

    /// <summary>
    /// Directory containing the metadata files.
    /// </summary>
    public string RootDirectory {
      get {
        return _RootDirectory;
      }
    }

    /// <summary>
    /// Loads the metadata document of the given board, or returns null if there is none yet.
    /// </summary>
    public BoardMetadataDocument Load(string boardId) {

      string filePath = this.GetFilePath(boardId);
      string json = null;

      lock (_SyncRoot) {

        if (!File.Exists(filePath)) {
          return null;
        }

        json = File.ReadAllText(filePath, Encoding.UTF8);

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

      string filePath = this.GetFilePath(document.BoardId);
      string temporaryFilePath = filePath + ".tmp";
      string json = JsonConvert.SerializeObject(document, Formatting.Indented);

      lock (_SyncRoot) {

        Directory.CreateDirectory(_RootDirectory);

        File.WriteAllText(temporaryFilePath, json, Encoding.UTF8);
        File.Move(temporaryFilePath, filePath, true);

      }

    }

    /// <summary>
    /// Deletes the metadata document of the given board. Returns false if there was none.
    /// </summary>
    public bool Delete(string boardId) {

      string filePath = this.GetFilePath(boardId);

      lock (_SyncRoot) {

        if (!File.Exists(filePath)) {
          return false;
        }

        File.Delete(filePath);

      }

      return true;
    }

    /// <summary>
    /// Returns the full path of the metadata file of the given board.
    /// </summary>
    public string GetFilePath(string boardId) {

      if (string.IsNullOrWhiteSpace(boardId)) {
        throw new ArgumentException("The board id must not be empty.", nameof(boardId));
      }

      byte[] hash = SHA256.HashData(Encoding.UTF8.GetBytes(boardId.ToLowerInvariant()));
      string fileName = "board-" + Convert.ToHexString(hash).ToLowerInvariant() + ".json";

      return Path.Combine(_RootDirectory, fileName);
    }

  }

}
