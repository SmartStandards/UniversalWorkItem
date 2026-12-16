using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Connectors.GitHubIssues {

  /// <summary>
  /// An optional area-root override for one repository on a multi-repository GitHub board.
  /// </summary>
  public class GitHubRepositoryAreaMapping {

    private string _Repository = string.Empty;
    private string _AreaRoot = string.Empty;

    /// <summary>
    /// The GitHub repository ('owner/repo').
    /// </summary>
    public string Repository {
      get {
        return _Repository;
      }
      set {
        _Repository = value;
      }
    }

    /// <summary>
    /// The area root path without leading or trailing slashes (empty = use 'owner/repo').
    /// </summary>
    public string AreaRoot {
      get {
        return _AreaRoot;
      }
      set {
        _AreaRoot = value;
      }
    }

    /// <summary>
    /// Validates and normalizes overrides, retaining only non-empty values for selected repositories.
    /// </summary>
    public static GitHubRepositoryAreaMapping[] Normalize(GitHubRepositoryAreaMapping[] mappings, string[] repositories) {

      string[] selectedRepositories = GitHubMultiRepositoryWorkItemRepository.NormalizeRepositoryNames(repositories);
      HashSet<string> selected = new HashSet<string>(selectedRepositories, StringComparer.OrdinalIgnoreCase);
      Dictionary<string, GitHubRepositoryAreaMapping> normalized = new Dictionary<string, GitHubRepositoryAreaMapping>(StringComparer.OrdinalIgnoreCase);

      foreach (GitHubRepositoryAreaMapping mapping in mappings ?? new GitHubRepositoryAreaMapping[0]) {

        if (mapping == null || string.IsNullOrWhiteSpace(mapping.Repository)) {
          throw new ArgumentException("Every GitHub area override must identify a repository.", nameof(mappings));
        }

        string[] repositoryNames = GitHubMultiRepositoryWorkItemRepository.NormalizeRepositoryNames(new string[] { mapping.Repository });
        if (repositoryNames.Length != 1 || !selected.Contains(repositoryNames[0])) {
          throw new ArgumentException("An area override can only be set for a selected repository ('" + mapping.Repository + "').", nameof(mappings));
        }

        string areaRoot = NormalizeAreaRoot(mapping.AreaRoot);
        if (areaRoot.Length == 0) {
          continue;
        }

        normalized[repositoryNames[0]] = new GitHubRepositoryAreaMapping() {
          Repository = repositoryNames[0],
          AreaRoot = areaRoot
        };
      }

      HashSet<string> areaRoots = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      foreach (string repository in selectedRepositories) {
        GitHubRepositoryAreaMapping mapping;
        string areaRoot = normalized.TryGetValue(repository, out mapping) ? mapping.AreaRoot : repository;
        if (!areaRoots.Add(areaRoot)) {
          throw new ArgumentException("GitHub repositories on the same board must have distinct Area roots ('" + areaRoot + "').", nameof(mappings));
        }
      }

      return normalized.Values.OrderBy((mapping) => mapping.Repository, StringComparer.OrdinalIgnoreCase).ToArray();
    }

    private static string NormalizeAreaRoot(string areaRoot) {

      string text = (areaRoot ?? string.Empty).Trim();
      if (text.IndexOf('\\') >= 0) {
        throw new ArgumentException("GitHub area roots must use '/' separators.", nameof(areaRoot));
      }

      text = text.Trim('/');
      if (text.Length == 0) {
        return string.Empty;
      }

      string[] segments = text.Split('/');
      if (segments.Any((segment) => segment.Length == 0 || segment == "." || segment == "..")) {
        throw new ArgumentException("GitHub area roots must contain non-empty path segments other than '.' or '..'.", nameof(areaRoot));
      }

      return string.Join("/", segments);
    }
  }
}
