using Collaboration.WorkTracking.Connectors.FileBased;
using System;
using System.IO;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Creates the default configuration on the very first start: ONE board based on the file system connector
  /// (with some sample cards), so the board app works out of the box without any hard-coded demo boards.
  /// Afterwards it is an ordinary connector board, which can be changed or deleted via the configuration UI.
  /// </summary>
  public static class DefaultBoardSetup {

    /// <summary>
    /// The board id of the default board.
    /// </summary>
    public const string DefaultBoardId = "default";

    private static readonly string[][] _SampleCards = new string[][] {
      new string[] { "Welcome to the UWI Board", "New", "/" },
      new string[] { "Drag me into another column", "New", "/" },
      new string[] { "Right-click a column header to create a card there", "Working.Implementation", "/" },
      new string[] { "Switch 'Columns' to 'Board column' to try the board-local columns", "Working.Implementation", "/" },
      new string[] { "Configure your own connectors via 'Connectors'", "Suspended.AwaitingExternalResponse", "/" },
      new string[] { "This card is done", "Done.Implemented", "/" }
    };

    /// <summary>
    /// Creates the default board configuration, if there is no connector configuration file yet (first start).
    /// An existing configuration file is never touched - also not if the user has deleted all boards.
    /// </summary>
    /// <param name="store">The connector configuration store.</param>
    /// <returns>True, if the default board was created.</returns>
    public static bool EnsureDefaultConfiguration(ConnectorConfigurationStore store) {

      if (store == null) {
        throw new ArgumentNullException(nameof(store));
      }

      if (File.Exists(store.FilePath)) {
        return false;
      }

      string dataDirectory = Path.GetDirectoryName(Path.GetFullPath(store.FilePath));
      string boardDirectory = Path.Combine(dataDirectory, "Boards", DefaultBoardId);

      SeedSampleCards(boardDirectory);

      ConnectorConfiguration configuration = new ConnectorConfiguration();
      configuration.BoardId = DefaultBoardId;
      configuration.Title = "My Board";
      configuration.ConnectorType = ConnectorTypes.FileSystem;
      configuration.DirectoryPath = boardDirectory;

      store.Save(configuration);

      return true;
    }

    /// <summary>
    /// Adds some sample cards, if the directory does not contain any cards yet.
    /// </summary>
    private static void SeedSampleCards(string boardDirectory) {

      Directory.CreateDirectory(boardDirectory);

      if (Directory.EnumerateFiles(boardDirectory, "*.json").Any()) {
        return;
      }

      FilebasedWorkItemRepository repository = new FilebasedWorkItemRepository(boardDirectory);
      long priority = _SampleCards.Length * 1000;

      foreach (string[] sample in _SampleCards) {

        WorkItem card = new WorkItem();
        card.Title = sample[0];
        card.ProgressState = sample[1];
        card.ConcernArea = sample[2];
        card.StorageArea = "/";
        card.AssignedTo = string.Empty;
        card.Tags = new string[] { "sample" };
        card.ManualReorderedPriority = priority;
        card.CreatedTimestamp = DateTime.UtcNow;

        repository.TryAddEntity(card);

        priority -= 1000;
      }

    }

  }

}
