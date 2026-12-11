using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Connectors.GitHubIssues {

  /// <summary>
  /// Selects the most important cards if a board limit is lower than the number of available cards
  /// (see doc/epics/epic-board-card-limit-selection.md).
  /// </summary>
  /// <remarks>
  ///   Importance tiers (most important first): 0 = in progress ('Working', 'Suspended'), 1 = open / new ('New'),
  ///   2 = closed ('Done', 'Discontinued'). Within a tier the most recently changed cards come first.
  ///   Several sources (e.g. repositories) are treated equally: each tier is filled round-robin in chunks from all
  ///   sources, before the next (less important) tier is used - until the limit is reached.
  ///   NOTE: first implementation within the GitHub connector; to be generalized for all connectors and the multi-source
  ///   boards (see the epic).
  /// </remarks>
  internal static class WorkItemImportance {

    public const int DefaultChunkSize = 10;

    /// <summary>
    /// The importance tier of a card (0 = most important).
    /// </summary>
    public static int GetTier(WorkItem item) {

      string state = (item == null || item.ProgressState == null) ? string.Empty : item.ProgressState.Trim();
      int separatorIndex = state.IndexOf('.');
      string root = (separatorIndex < 0) ? state : state.Substring(0, separatorIndex);

      if (string.Equals(root, "Working", StringComparison.OrdinalIgnoreCase) || string.Equals(root, "Suspended", StringComparison.OrdinalIgnoreCase)) {
        return 0;
      }

      if (string.Equals(root, "Done", StringComparison.OrdinalIgnoreCase) || string.Equals(root, "Discontinued", StringComparison.OrdinalIgnoreCase)) {
        return 2;
      }

      return 1;
    }

    private static DateTime GetRecency(WorkItem item) {
      return item.ModifiedTimestamp ?? item.CreatedTimestamp ?? DateTime.MinValue;
    }

    /// <summary>
    /// Selects at most 'limit' cards from the given sources: tier by tier, round-robin in chunks over the sources,
    /// the most recently changed cards of each source first. All cards are returned if they fit into the limit.
    /// </summary>
    public static List<WorkItem> Select(IEnumerable<IEnumerable<WorkItem>> sources, int limit, int chunkSize = DefaultChunkSize) {

      List<WorkItem[]> sourceList = sources.Select((source) => source.Where((item) => item != null).ToArray()).ToList();
      int total = sourceList.Sum((source) => source.Length);

      if (limit <= 0 || total <= limit) {
        return sourceList.SelectMany((source) => source).ToList();
      }

      List<WorkItem> result = new List<WorkItem>(limit);
      int chunk = Math.Max(1, chunkSize);

      for (int tier = 0; tier <= 2 && result.Count < limit; tier++) {

        List<Queue<WorkItem>> queues = sourceList.Select(
          (source) => new Queue<WorkItem>(source.Where((item) => GetTier(item) == tier).OrderByDescending((item) => GetRecency(item)))
        ).Where((queue) => queue.Count > 0).ToList();

        while (result.Count < limit && queues.Count > 0) {

          foreach (Queue<WorkItem> queue in queues) {
            for (int index = 0; index < chunk && queue.Count > 0 && result.Count < limit; index++) {
              result.Add(queue.Dequeue());
            }
          }

          queues.RemoveAll((queue) => queue.Count == 0);
        }

      }

      return result;
    }

  }

}
