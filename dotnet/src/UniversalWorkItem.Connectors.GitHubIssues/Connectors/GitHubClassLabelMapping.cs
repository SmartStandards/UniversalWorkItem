using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Connectors.GitHubIssues {

	/// <summary>
	/// Derives a work item type from issue labels (GitHub only knows issues): an issue with one of the 'Labels'
	/// (case-insensitive) gets the class 'WorkItemClass' (e.g. 'GitHub.Epic' for the label 'EPIC'). The labels are
	/// maintained by the connector (written when the type is set) and are not part of the tags.
	/// </summary>
	public class GitHubClassLabelMapping {

		private string _WorkItemClass = string.Empty;
		private string[] _Labels = new string[0];

		public GitHubClassLabelMapping() {
		}

		public GitHubClassLabelMapping(string workItemClass, string[] labels) {
			this.WorkItemClass = workItemClass;
			this.Labels = labels;
		}

		/// <summary>
		/// The derived work item type (e.g. 'GitHub.Epic').
		/// </summary>
		public string WorkItemClass {
			get {
				return _WorkItemClass;
			}
			set {
				_WorkItemClass = (value ?? string.Empty).Trim();
			}
		}

		/// <summary>
		/// The labels which mark the type; the first one is written when the type is set.
		/// </summary>
		public string[] Labels {
			get {
				return _Labels;
			}
			set {

				if (value == null) {
					_Labels = new string[0];
					return;
				}

				_Labels = value
					.Where((label) => !string.IsNullOrWhiteSpace(label))
					.Select((label) => label.Trim())
					.Distinct(StringComparer.OrdinalIgnoreCase)
					.ToArray();
			}
		}

		/// <summary>
		/// The out-of-the-box mappings for the standard labels of GitHub which represent types:
		/// 'bug' -> 'GitHub.Bug', 'enhancement' -> 'GitHub.FeatureRequest' (all other issues: 'GitHub.Issue').
		/// </summary>
		public static GitHubClassLabelMapping[] CreateDefaults() {
			return new GitHubClassLabelMapping[] {
				new GitHubClassLabelMapping("GitHub.Bug", new string[] { "bug" }),
				new GitHubClassLabelMapping("GitHub.FeatureRequest", new string[] { "enhancement" })
			};
		}

		/// <summary>
		/// The effective mappings: null (never configured) = the defaults (<see cref="CreateDefaults"/>), otherwise the
		/// normalized configured mappings (an empty array = no derived types).
		/// </summary>
		public static GitHubClassLabelMapping[] GetEffective(GitHubClassLabelMapping[] configuredMappings) {

			if (configuredMappings == null) {
				return CreateDefaults();
			}

			return Normalize(configuredMappings);
		}

		/// <summary>
		/// Removes incomplete entries (no class / no labels / the default class) and duplicate classes (first wins).
		/// </summary>
		public static GitHubClassLabelMapping[] Normalize(GitHubClassLabelMapping[] mappings) {

			List<GitHubClassLabelMapping> result = new List<GitHubClassLabelMapping>();

			if (mappings == null) {
				return result.ToArray();
			}

			HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

			foreach (GitHubClassLabelMapping mapping in mappings) {

				if (mapping == null || mapping.WorkItemClass.Length == 0 || mapping.Labels.Length == 0) {
					continue;
				}

				if (string.Equals(mapping.WorkItemClass, GitHubIssuesWorkItemRepository.IssueClass, StringComparison.OrdinalIgnoreCase)) {
					continue;
				}

				if (seen.Add(mapping.WorkItemClass)) {
					result.Add(new GitHubClassLabelMapping(mapping.WorkItemClass, mapping.Labels));
				}

			}

			return result.ToArray();
		}

	}

}
