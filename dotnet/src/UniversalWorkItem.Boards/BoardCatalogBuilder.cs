using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Completes the (optional) catalog of a connector with the values found on the loaded cards and resolves the
  /// default colors (work item types and tags without an explicit color get a stable palette color).
  /// </summary>
  public static class BoardCatalogBuilder {

    /// <summary>
    /// The color of tags without a configured color or a color of the connected system.
    /// </summary>
    public const string DefaultTagColor = "#94A3B8";

    /// <summary>
    /// Merges the catalog of the connector (may be null) with the values of the given cards.
    /// </summary>
    /// <param name="providerCatalog">The catalog of the connected system (null = none).</param>
    /// <param name="items">The cards of the board (null = none).</param>
    /// <param name="identityFieldNames">Additional fields whose values are persons (e.g. promoted identity fields).</param>
    public static BoardCatalog Build(BoardCatalog providerCatalog, WorkItem[] items, string[] identityFieldNames) {

      BoardCatalog source = providerCatalog;

      if (source == null) {
        source = new BoardCatalog();
      }

      if (items == null) {
        items = new WorkItem[0];
      }

      if (identityFieldNames == null) {
        identityFieldNames = new string[0];
      }

      BoardCatalog result = new BoardCatalog();

      result.Areas = Merge(source.Areas, items.Select((item) => item.ConcernArea), false, StringComparer.OrdinalIgnoreCase)
        .Where((entry) => entry.Value != "/" && entry.Value.Length > 0)
        .OrderBy((entry) => entry.Value, StringComparer.OrdinalIgnoreCase)
        .ToArray();

      List<string> persons = new List<string>();

      foreach (WorkItem item in items) {

        persons.Add(item.AssignedTo);

        foreach (string identityFieldName in identityFieldNames) {
          persons.Add(Convert.ToString(item[identityFieldName], System.Globalization.CultureInfo.InvariantCulture));
        }

      }

      result.Persons = Merge(source.Persons, persons, false, StringComparer.OrdinalIgnoreCase)
        .OrderBy((entry) => GetDisplayText(entry), StringComparer.OrdinalIgnoreCase)
        .ToArray();

      // tags without a color of the connected system are gray (board-scoped colors are applied by the catalog service)
      result.Tags = Merge(source.Tags, items.Where((item) => item.Tags != null).SelectMany((item) => item.Tags), false, StringComparer.OrdinalIgnoreCase)
        .OrderBy((entry) => entry.Value, StringComparer.OrdinalIgnoreCase)
        .ToArray();

      foreach (BoardCatalogEntry tag in result.Tags) {

        if (tag.Color.Length == 0) {
          tag.Color = DefaultTagColor;
        }

      }

      result.WorkItemClasses = Merge(source.WorkItemClasses, items.Select((item) => item.Class), true, StringComparer.OrdinalIgnoreCase)
        .ToArray();

      List<BoardColorRule> rules = new List<BoardColorRule>(source.CardColorRules.Where((rule) => rule != null && rule.Color.Length > 0));
      rules.AddRange(BoardColors.CreateWorkItemClassRules(result.WorkItemClasses));
      result.CardColorRules = rules.ToArray();

      return result;
    }

    /// <summary>
    /// Returns the label of the entry or (if empty) its value.
    /// </summary>
    public static string GetDisplayText(BoardCatalogEntry entry) {

      if (entry.Label.Length > 0) {
        return entry.Label;
      }

      return entry.Value;
    }

    private static List<BoardCatalogEntry> Merge(
      BoardCatalogEntry[] knownEntries, IEnumerable<string> foundValues, bool assignStableColors, StringComparer comparer
    ) {

      List<BoardCatalogEntry> result = new List<BoardCatalogEntry>();
      HashSet<string> usedValues = new HashSet<string>(comparer);

      foreach (BoardCatalogEntry entry in knownEntries) {

        if (entry == null || string.IsNullOrWhiteSpace(entry.Value)) {
          continue;
        }

        if (!usedValues.Add(entry.Value.Trim())) {
          continue;
        }

        BoardCatalogEntry copy = new BoardCatalogEntry(entry.Value.Trim(), entry.Label, entry.Color);
        copy.Description = entry.Description;
        result.Add(copy);
      }

      foreach (string foundValue in foundValues) {

        if (string.IsNullOrWhiteSpace(foundValue)) {
          continue;
        }

        string value = foundValue.Trim();

        if (usedValues.Add(value)) {
          result.Add(new BoardCatalogEntry(value, string.Empty, string.Empty));
        }

      }

      if (assignStableColors) {

        foreach (BoardCatalogEntry entry in result) {

          if (entry.Color.Length == 0) {
            entry.Color = BoardColors.GetStableColor(entry.Value);
          }

        }

      }

      return result;
    }

  }

}
