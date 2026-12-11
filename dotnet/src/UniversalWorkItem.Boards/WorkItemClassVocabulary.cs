using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// The (nearly) controlled vocabulary of work item types: a class consists of the connector prefix and the type name
  /// ('AzureDevOps.Bug', 'GitHub.Bug', 'Trello.Card'). When a card is moved / created into another connector, its type
  /// is translated by the type name (see doc/epics/epic-universal-board.md, 'Work item type vocabulary'):
  /// </summary>
  /// <remarks>
  ///   1. exact class (case-insensitive) available in the target,
  ///   2. same normalized type name (case, blanks, '-' and '_' are ignored: 'Product Backlog Item' = 'productbacklogitem'),
  ///   3. the well-known synonyms of the type name in their fallback order (e.g. 'Issue' -> 'Bug' and vice versa),
  ///   4. the default type of the target connector,
  ///   5. the unchanged class (target without type information, e.g. the file system connector).
  /// </remarks>
  public static class WorkItemClassVocabulary {

    /// <summary>
    /// Groups of synonymous type names (normalized) in their fallback order.
    /// </summary>
    private static readonly string[][] _SynonymGroups = new string[][] {
      new string[] { "issue", "bug" },
      new string[] { "workitem", "pbi", "productbacklogitem" },
      new string[] { "enhancement", "featurerequest", "changerequest" }
    };

    /// <summary>
    /// The type name of a class: the part behind the connector prefix ('AzureDevOps.Product Backlog Item' -> 'Product Backlog Item').
    /// </summary>
    public static string GetTypeName(string workItemClass) {

      string text = (workItemClass ?? string.Empty).Trim();
      int separatorIndex = text.IndexOf('.');

      if (separatorIndex < 0) {
        return text;
      }

      return text.Substring(separatorIndex + 1);
    }

    /// <summary>
    /// Normalizes a type name for comparisons (lower case, without blanks, '-' and '_').
    /// </summary>
    public static string NormalizeTypeName(string typeName) {

      return new string((typeName ?? string.Empty).Where(
        (character) => !char.IsWhiteSpace(character) && character != '-' && character != '_'
      ).ToArray()).ToLowerInvariant();
    }

    /// <summary>
    /// Translates the given class into a class of the target (see remarks of the class).
    /// </summary>
    /// <param name="workItemClass">The class of the card (e.g. 'AzureDevOps.Bug').</param>
    /// <param name="availableClasses">The classes of the target connector (may be empty).</param>
    /// <param name="defaultClass">The default class of the target connector (may be empty).</param>
    public static string Resolve(string workItemClass, string[] availableClasses, string defaultClass) {

      string sourceClass = (workItemClass ?? string.Empty).Trim();
      string fallback = (defaultClass ?? string.Empty).Trim();

      List<string> candidates = (availableClasses ?? new string[0])
        .Where((candidate) => !string.IsNullOrWhiteSpace(candidate))
        .Select((candidate) => candidate.Trim())
        .ToList();

      if (fallback.Length > 0 && !candidates.Any((candidate) => string.Equals(candidate, fallback, StringComparison.OrdinalIgnoreCase))) {
        candidates.Add(fallback);
      }

      if (candidates.Count == 0) {
        return sourceClass;
      }

      string exact = candidates.FirstOrDefault((candidate) => string.Equals(candidate, sourceClass, StringComparison.OrdinalIgnoreCase));

      if (exact != null) {
        return exact;
      }

      string typeName = NormalizeTypeName(GetTypeName(sourceClass));

      if (typeName.Length > 0) {

        string sameName = FindByTypeName(candidates, typeName);

        if (sameName != null) {
          return sameName;
        }

        foreach (string[] group in _SynonymGroups) {

          if (group.Contains(typeName)) {

            foreach (string synonym in group) {

              string match = FindByTypeName(candidates, synonym);

              if (match != null) {
                return match;
              }

            }

          }

        }

      }

      if (fallback.Length > 0) {
        return fallback;
      }

      return sourceClass;
    }

    private static string FindByTypeName(List<string> candidates, string normalizedTypeName) {
      return candidates.FirstOrDefault((candidate) => NormalizeTypeName(GetTypeName(candidate)) == normalizedTypeName);
    }

  }

  /// <summary>
  /// The work item types of a target connector (used to translate the type of moved / created cards).
  /// </summary>
  public class WorkItemClassTarget {

    private readonly string[] _AvailableClasses;
    private readonly string _DefaultClass;

    public WorkItemClassTarget(string[] availableClasses, string defaultClass) {
      _AvailableClasses = availableClasses ?? new string[0];
      _DefaultClass = defaultClass ?? string.Empty;
    }

    public string[] AvailableClasses {
      get {
        return _AvailableClasses;
      }
    }

    public string DefaultClass {
      get {
        return _DefaultClass;
      }
    }

    /// <summary>
    /// Translates the given class into a class of this target (see <see cref="WorkItemClassVocabulary.Resolve"/>).
    /// </summary>
    public string Resolve(string workItemClass) {
      return WorkItemClassVocabulary.Resolve(workItemClass, _AvailableClasses, _DefaultClass);
    }

  }

}
