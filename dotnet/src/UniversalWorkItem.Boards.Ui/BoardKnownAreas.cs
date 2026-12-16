using System;
using System.Collections.Generic;
using System.Linq;
using Collaboration.WorkTracking.Connectors.GitHubIssues;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Collects the areas which are known by the CONFIGURATION of a board (independent of existing cards): the area
  /// roots of composed sources, GitHub repositories mapped to 'ConcernArea' (explicit and automatically included),
  /// tags with the meaning 'ConcernArea' and 'ConcernArea' conditions of routing rows.
  /// </summary>
  public static class BoardKnownAreas {

    private const string _ConcernAreaFieldName = "ConcernArea";

    /// <summary>
    /// Returns the configured areas of the given board repository (normalized, with leading slash, distinct, sorted).
    /// </summary>
    /// <param name="repository">The (decorated) repository of the board.</param>
    public static string[] Collect(IWorkItemRepository repository) {

      HashSet<string> result = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      CollectInto(repository, string.Empty, result);

      return result.OrderBy((area) => area, StringComparer.OrdinalIgnoreCase).ToArray();
    }

    private static void CollectInto(IWorkItemRepository repository, string prefix, HashSet<string> result) {

      if (repository == null) {
        return;
      }

      BoardScopeWorkItemRepository scope = repository as BoardScopeWorkItemRepository;

      if (scope != null) {

        foreach (BoardTagSemantic semantic in scope.TagSemantics) {
          if (semantic != null && semantic.Semantic == BoardTagSemantics.ConcernArea) {
            Add(result, prefix, semantic.Value);
          }
        }

        CollectInto(scope.Inner, prefix, result);
        return;
      }

      AreaRoutingWorkItemRepository areaRouting = repository as AreaRoutingWorkItemRepository;

      if (areaRouting != null) {

        // reads prepend the root segment of the source, so the areas of a source are known below its root
        string[] rootSegments = areaRouting.GetRootSegments();
        IWorkItemRepository[] sources = areaRouting.GetSourceRepositories();

        for (int index = 0; index < rootSegments.Length && index < sources.Length; index++) {

          string sourcePrefix = Combine(prefix, rootSegments[index]);

          Add(result, sourcePrefix, "/");
          CollectInto(sources[index], sourcePrefix, result);
        }

        return;
      }

      RoutingWorkItemRepository routing = repository as RoutingWorkItemRepository;

      if (routing != null) {

        RoutingFieldDefinition definition = routing.Definition;

        if (definition != null) {

          foreach (RoutingRow row in definition.Rows) {
            AddBindingAreas(result, prefix, row.BindingFilter);
          }

          if (definition.WildcardRow != null && definition.WildcardRow.IsEnabled) {
            AddBindingAreas(result, prefix, definition.WildcardRow.BindingFilter);
          }

        }

        // the routing table does not rewrite the areas of its sources
        foreach (IWorkItemRepository source in routing.GetSourceRepositories()) {
          CollectInto(source, prefix, result);
        }

        return;
      }

      GitHubMultiRepositoryWorkItemRepository gitHub = repository as GitHubMultiRepositoryWorkItemRepository;

      if (gitHub != null) {

        foreach (string areaRoot in gitHub.GetRepositoryAreaRoots()) {
          Add(result, prefix, areaRoot);
        }

      }

    }

    private static void AddBindingAreas(HashSet<string> result, string prefix, string bindingFilter) {

      RoutingBindingFilter filter;

      try {
        filter = RoutingBindingFilter.Parse(bindingFilter);
      }
      catch (ArgumentException ex) {
        // invalid routing rows are reported by the routing table validation - they just contribute no areas
        System.Diagnostics.Trace.TraceWarning("Ignoring the areas of an invalid binding filter: " + ex.Message);
        return;
      }

      foreach (RoutingCondition condition in filter.Conditions) {

        bool isArea = string.Equals(condition.FieldName, _ConcernAreaFieldName, StringComparison.OrdinalIgnoreCase);

        if (isArea && !condition.IsPlaceholder) {
          Add(result, prefix, condition.Value);
        }

      }

    }

    private static void Add(HashSet<string> result, string prefix, string area) {

      string combined = Combine(prefix, area);

      if (combined.Length > 1) {
        result.Add(combined);
      }

    }

    /// <summary>
    /// Combines an area prefix and an area to a normalized area path ('/a' + '/b/c' = '/a/b/c'; '/' = root).
    /// </summary>
    private static string Combine(string prefix, string area) {

      string left = (prefix ?? string.Empty).Trim().Trim('/');
      string right = (area ?? string.Empty).Trim().Trim('/');

      if (left.Length == 0) {
        return "/" + right;
      }

      if (right.Length == 0) {
        return "/" + left;
      }

      return "/" + left + "/" + right;
    }

  }

}
