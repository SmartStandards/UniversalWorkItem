using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Data.Fuse.LinqSupport;
using System.Globalization;
using System.Linq;

namespace Collaboration.WorkTracking.Connectors.GitHubIssues {

	/// <summary>
	/// WorkItem repository for the issues of ONE GitHub repository (see epic section 8.1).
	/// </summary>
	/// <remarks>
	///   Mapping:
	///   * Origin = 'github:owner/repo', OriginRelatedId = issue number, Class = 'GitHub.Issue'
	///   * ProgressState: open -> 'New', closed (completed) -> 'Done', closed (not planned) -> 'Discontinued';
	///     a label 'state:...' refines the state (e.g. 'state:Working.Implementation')
	///   * ConcernArea: label 'area:...' (default '/'), Tags: all other labels, AssignedTo: first assignee
	///   * ProgressState of open issues: the 'state:' label wins; without label the 'Status' of the linked GitHub project
	///     ('Backlog' -> New, 'Todo' -> New.Todo, 'In Progress' -> Working, 'In Review' -> Working.InReview, ...) is used.
	///     State changes are written as label AND (optional, in the background) as project status; the label is removed
	///     after the project status represents the state exactly (see <see cref="GitHubProjectStatusSync"/>).
	///   * Class: derived from labels via <see cref="ClassLabelMappings"/> (e.g. label 'EPIC' -> 'GitHub.Epic'); the type
	///     labels are maintained by the connector and are not part of the tags
	///   * pull requests are skipped
	///   Limitations of this first version:
	///   * the issues are cached for a short time and filtered/sorted/paged in memory
	///   * 'ManualReorderedPriority' is NOT persisted in GitHub yet (epic Q13 is open): it is kept in memory
	///     and defaults to a value derived from the issue number (newest on top)
	///   * deleting issues is not supported by the GitHub REST API (issues can only be closed)
	/// </remarks>
	public class GitHubIssuesWorkItemRepository : IWorkItemRepository, IDisposable {

		public const string IssueClass = "GitHub.Issue";

		private const string _AreaLabelPrefix = "area:";
		private const string _StateLabelPrefix = "state:";
		private const int _PageSize = 100;
		private const long _PriorityStepPerIssue = 1000000;

		private readonly string _Owner;
		private readonly string _RepositoryName;
		private readonly string _Origin;
		private readonly int _MaxIssues;
		private readonly TimeSpan _CacheDuration;
		private readonly GitHubIssuesClient _Client;

		private readonly object _CacheSync = new object();
		private WorkItem[] _CachedItems = null;
		private DateTime _CacheTimestamp = DateTime.MinValue;
		// incremented by every invalidation: a background refresh which started before must not store its (older) result
		private long _CacheGeneration = 0;
		private bool _IsBackgroundRefreshRunning = false;
		private int _ProjectStatusWaitMilliseconds = 5000;
		private int _ClosedIssueDays = DefaultClosedIssueDays;

		/// <summary>
		/// Default of <see cref="ClosedIssueDays"/>.
		/// </summary>
		public const int DefaultClosedIssueDays = 90;
		private readonly Dictionary<string, long> _PriorityOverlay = new Dictionary<string, long>(StringComparer.Ordinal);
		private GitHubClassLabelMapping[] _ClassLabelMappings = GitHubClassLabelMapping.CreateDefaults();
		private readonly GitHubProjectStatusSync _ProjectSync;

		// issues written by this instance (create / update responses): the issue list endpoint of GitHub lags behind
		// for a while, so these are laid over the loaded list until GitHub delivers the same (or a newer) version
		private static readonly TimeSpan _RecentWriteDuration = TimeSpan.FromMinutes(2);
		private readonly Dictionary<string, KeyValuePair<JObject, DateTime>> _RecentWrites = new Dictionary<string, KeyValuePair<JObject, DateTime>>(StringComparer.Ordinal);

		/// <summary>
		/// Creates a repository for the issues of the given GitHub repository.
		/// </summary>
		/// <param name="owner">The user or organisation owning the repository.</param>
		/// <param name="repositoryName">The name of the repository.</param>
		/// <param name="accessToken">A personal access token (fine-grained: 'Issues' read or read/write); null = anonymous (public repositories only).</param>
		/// <param name="maxIssues">The maximum number of issues to load (newest first).</param>
		/// <param name="cacheSeconds">How long loaded issues are reused before GitHub is asked again.</param>
		public GitHubIssuesWorkItemRepository(string owner, string repositoryName, string accessToken, int maxIssues = 500, int cacheSeconds = 30) {

			_Client = new GitHubIssuesClient(owner, repositoryName, accessToken);
			_Owner = owner.Trim();
			_RepositoryName = repositoryName.Trim();
			_ProjectSync = new GitHubProjectStatusSync(_Client, _Owner, _RepositoryName, !string.IsNullOrWhiteSpace(accessToken));
			_Origin = BuildOrigin(_Owner, _RepositoryName);
			_MaxIssues = Math.Max(1, maxIssues);
			_CacheDuration = TimeSpan.FromSeconds(Math.Max(0, cacheSeconds));

		}

		/// <summary>
		/// Returns the origin used for the issues of the given repository ('github:owner/repo').
		/// </summary>
		public static string BuildOrigin(string owner, string repositoryName) {
			return "github:" + owner.Trim() + "/" + repositoryName.Trim();
		}

		public string Owner {
			get {
				return _Owner;
			}
		}

		/// <summary>
		/// Work item types derived from labels (first matching mapping wins; issues without such a label are 'GitHub.Issue').
		/// Default: 'bug' -> 'GitHub.Bug', 'enhancement' -> 'GitHub.FeatureRequest'; null = the defaults.
		/// </summary>
		public GitHubClassLabelMapping[] ClassLabelMappings {
			get {
				return _ClassLabelMappings;
			}
			set {
				_ClassLabelMappings = GitHubClassLabelMapping.GetEffective(value);
				this.InvalidateCache();
			}
		}

		/// <summary>
		/// All (cached) issues of the repository (used by the multi-repository connector).
		/// </summary>
		internal WorkItem[] GetAllCachedItems() {
			return this.GetAllItems();
		}

		/// <summary>
		/// The GraphQL node id of the repository (used for issue transfers).
		/// </summary>
		internal string GetRepositoryNodeId() {
			return GetString(_Client.GetRepository(), "node_id");
		}

		/// <summary>
		/// Transfers an issue of this repository into the given repository (GraphQL 'transferIssue'); returns the new
		/// issue number within the target repository.
		/// </summary>
		internal int TransferIssue(int number, string targetRepositoryNodeId) {

			JObject issue = _Client.TryGetIssue(number);

			if (issue == null) {
				throw new InvalidOperationException("The issue #" + number + " does not exist anymore.");
			}

			JObject variables = new JObject();
			variables["issue"] = GetString(issue, "node_id");
			variables["repository"] = targetRepositoryNodeId;

			JObject data = _Client.PostGraphQL(
				"mutation($issue:ID!,$repository:ID!){transferIssue(input:{issueId:$issue,repositoryId:$repository}){issue{number}}}",
				variables
			);

			this.InvalidateCache();

			return data.SelectToken("transferIssue.issue.number").Value<int>();
		}

		public string RepositoryName {
			get {
				return _RepositoryName;
			}
		}

		/// <summary>
		/// Verifies the connection (repository exists and is accessible with the given token).
		/// Throws an exception with the GitHub error message otherwise.
		/// </summary>
		public void TestConnection() {

			_Client.GetRepository();

		}

		/// <summary>
		/// Discards the cached issues, so that the next read loads them from GitHub again.
		/// </summary>
		public void InvalidateCache() {

			lock (_CacheSync) {
				_CachedItems = null;
				_CacheGeneration++;
			}

		}

		/// <summary>
		/// Closed issues are only loaded if they were updated within this number of days (0 = no closed issues at all).
		/// Open issues are always loaded first (most recently updated first), closed issues only fill the rest of 'MaxIssues'.
		/// </summary>
		public int ClosedIssueDays {
			get {
				return _ClosedIssueDays;
			}
			set {
				_ClosedIssueDays = Math.Max(0, value);
				this.InvalidateCache();
			}
		}

		/// <summary>
		/// How long the FIRST load waits for the statuses of the linked GitHub project (default 5 s; the multi-repository
		/// connector uses 0 - the statuses are loaded in the background only).
		/// </summary>
		internal int ProjectStatusWaitMilliseconds {
			get {
				return _ProjectStatusWaitMilliseconds;
			}
			set {
				_ProjectStatusWaitMilliseconds = Math.Max(0, value);
			}
		}

		/// <summary>
		/// Stale-while-revalidate (multi-repository connector): returns the cached issues (also outdated ones) without
		/// loading; 'isStale' = older than the cache duration. False if nothing is cached.
		/// </summary>
		internal bool TryGetCachedItems(out WorkItem[] items, out bool isStale) {

			lock (_CacheSync) {
				items = _CachedItems;
				isStale = (items != null && DateTime.UtcNow - _CacheTimestamp >= _CacheDuration);
				return items != null;
			}

		}

		/// <summary>
		/// Reloads the issues in the background (at most one refresh at a time; failures keep the cached issues).
		/// </summary>
		internal void RefreshInBackground() {

			long generation;

			lock (_CacheSync) {

				if (_IsBackgroundRefreshRunning) {
					return;
				}

				_IsBackgroundRefreshRunning = true;
				generation = _CacheGeneration;
			}

			// dedicated thread: the synchronous HTTP calls must not block thread pool threads (would stall all requests)
			System.Threading.Tasks.Task.Factory.StartNew(() => {

				try {

					WorkItem[] items = this.LoadAllItems();

					lock (_CacheSync) {
						if (generation == _CacheGeneration) {
							_CachedItems = items;
							_CacheTimestamp = DateTime.UtcNow;
						}
					}

				}
				catch (Exception ex) {
					System.Diagnostics.Trace.TraceWarning("Refreshing the issues of '" + _Owner + "/" + _RepositoryName + "' failed: " + ex.Message);
				}
				finally {
					lock (_CacheSync) {
						_IsBackgroundRefreshRunning = false;
					}
				}

			}, System.Threading.CancellationToken.None, System.Threading.Tasks.TaskCreationOptions.LongRunning, System.Threading.Tasks.TaskScheduler.Default);

		}

		#region " Loading & Mapping "

		private WorkItem[] GetAllItems() {

			lock (_CacheSync) {

				bool isCacheValid = (_CachedItems != null && DateTime.UtcNow - _CacheTimestamp < _CacheDuration);

				if (!isCacheValid) {
					_CachedItems = this.LoadAllItems();
					_CacheTimestamp = DateTime.UtcNow;
				}

				return _CachedItems;
			}

		}

		private WorkItem[] LoadAllItems() {

			List<WorkItem> result = new List<WorkItem>();

			// optional: the statuses of the linked project are loaded in the background (never blocks / fails the load)
			_ProjectSync.EnsureFresh(_ProjectStatusWaitMilliseconds);

			// the open issues first (most recently updated first), then the recently closed ones fill the rest
			this.LoadIssues(result, "open", null);

			if (_ClosedIssueDays > 0) {
				this.LoadIssues(result, "closed", DateTime.UtcNow.AddDays(-_ClosedIssueDays));
			}

			return this.ApplyRecentWrites(result).ToArray();
		}

		private void LoadIssues(List<WorkItem> result, string state, DateTime? updatedSinceUtc) {

			int page = 1;

			while (result.Count < _MaxIssues) {

				JArray issues = _Client.GetIssuePage(state, updatedSinceUtc, page, _PageSize);

				foreach (JObject issue in issues.OfType<JObject>()) {

					if (issue["pull_request"] != null) {
						continue;
					}

					result.Add(this.MapIssue(issue));

					if (result.Count >= _MaxIssues) {
						break;
					}

				}

				if (issues.Count < _PageSize) {
					break;
				}

				page++;
			}

		}

		/// <summary>
		/// Optional, in the background: sets the status of the linked GitHub project; if the status represents the state
		/// exactly, the (then redundant) 'state:' label is removed. Never throws.
		/// </summary>
		private void SyncProjectStatus(int number, string nodeId, string state) {

			if (state.Length == 0) {
				state = "New";
			}

			_ProjectSync.SetStateInBackground(number, nodeId, state, () => {
				try {
					_Client.RemoveLabel(number, _StateLabelPrefix + state);
					this.InvalidateCache();
				}
				catch (Exception ex) {
					// the label keeps representing the state - nothing is lost
					System.Diagnostics.Trace.TraceWarning("Removing the state label of #" + number + " failed: " + ex.Message);
				}
			});

		}

		/// <summary>
		/// Remembers an issue as returned by a write of this instance (see <see cref="ApplyRecentWrites"/>).
		/// </summary>
		private void RememberWrite(JObject issue) {

			if (issue == null || issue["number"] == null) {
				return;
			}

			lock (_RecentWrites) {
				_RecentWrites[Convert.ToString(issue.Value<long>("number"), CultureInfo.InvariantCulture)] = new KeyValuePair<JObject, DateTime>(issue, DateTime.UtcNow);
			}

		}

		/// <summary>
		/// Lays the recently written issues over the loaded list: missing issues are added (newest first), outdated ones
		/// are replaced. An entry is dropped as soon as GitHub delivers the same or a newer version (or after 2 minutes).
		/// </summary>
		private List<WorkItem> ApplyRecentWrites(List<WorkItem> loaded) {

			lock (_RecentWrites) {

				if (_RecentWrites.Count == 0) {
					return loaded;
				}

				List<WorkItem> result = new List<WorkItem>(loaded);

				foreach (string number in _RecentWrites.Keys.ToArray()) {

					KeyValuePair<JObject, DateTime> recent = _RecentWrites[number];

					if (DateTime.UtcNow - recent.Value > _RecentWriteDuration) {
						_RecentWrites.Remove(number);
						continue;
					}

					WorkItem written = this.MapIssue(recent.Key);
					int index = result.FindIndex((item) => string.Equals(item.OriginRelatedId, number, StringComparison.Ordinal));

					if (index < 0) {
						result.Insert(0, written);
					}
					else if (result[index].ModifiedTimestamp.HasValue && written.ModifiedTimestamp.HasValue && result[index].ModifiedTimestamp.Value >= written.ModifiedTimestamp.Value) {
						// GitHub delivers the written version (or a newer one) itself
						_RecentWrites.Remove(number);
					}
					else {
						result[index] = written;
					}

				}

				return result;
			}

		}

		private WorkItem MapIssue(JObject issue) {

			WorkItem item = new WorkItem();

			long issueNumber = issue.Value<long>("number");
			string number = Convert.ToString(issueNumber, CultureInfo.InvariantCulture);

			item.Origin = _Origin;
			item.OriginRelatedId = number;
			item.Class = IssueClass;
			item.StorageArea = "/";
			item.Title = GetString(issue, "title");
			item.BodyContent = GetString(issue, "body");
			item.BodyContentMimetype = "text/markdown";

			string[] labels = GetLabelNames(issue);
			string areaLabel = FindPrefixedLabel(labels, _AreaLabelPrefix);
			string stateLabel = FindPrefixedLabel(labels, _StateLabelPrefix);

			item.ConcernArea = NormalizeArea(areaLabel);
			item.ProgressState = MapState(
				GetString(issue, "state"), GetString(issue, "state_reason"), stateLabel ?? _ProjectSync.TryGetState((int)issueNumber)
			);
			item.Class = this.GetClassFromLabels(labels);
			item.Tags = labels.Where((label) => !this.IsReservedLabel(label)).ToArray();

			JArray assignees = issue["assignees"] as JArray;

			if (assignees != null && assignees.Count > 0) {
				item.AssignedTo = GetLogin(assignees[0]);
			}
			else {
				item.AssignedTo = string.Empty;
			}

			item.CreatedTimestamp = GetTimestamp(issue, "created_at");
			item.ModifiedTimestamp = GetTimestamp(issue, "updated_at");
			item.CreatedBy = GetLogin(issue["user"]);
			item.ModifiedBy = string.Empty;

			DateTime? closedAt = GetTimestamp(issue, "closed_at");

			if (closedAt.HasValue) {
				item.ProgressStateTimestamp = closedAt;
				item.ModifiedBy = GetLogin(issue["closed_by"]);
			}

			long priority;

			lock (_PriorityOverlay) {
				if (!_PriorityOverlay.TryGetValue(number, out priority)) {
					priority = issueNumber * _PriorityStepPerIssue;
				}
			}

			item.ManualReorderedPriority = priority;

			return item;
		}

		private static string MapState(string gitHubState, string stateReason, string stateLabel) {

			if (string.Equals(gitHubState, "closed", StringComparison.OrdinalIgnoreCase)) {

				string closedRootState = "Done";

				if (string.Equals(stateReason, "not_planned", StringComparison.OrdinalIgnoreCase)) {
					closedRootState = "Discontinued";
				}

				// a sub-state label is only used if it refines the root state given by GitHub
				if (stateLabel != null && stateLabel.StartsWith(closedRootState + ".", StringComparison.OrdinalIgnoreCase)) {
					return stateLabel;
				}

				return closedRootState;
			}

			if (stateLabel != null) {

				string rootState = GetRootState(stateLabel);

				if (rootState == "New" || rootState == "Working" || rootState == "Suspended") {
					return stateLabel;
				}

			}

			return "New";
		}

		private static string GetRootState(string state) {

			if (string.IsNullOrWhiteSpace(state)) {
				return "New";
			}

			int separatorIndex = state.IndexOf('.');

			if (separatorIndex < 0) {
				return state.Trim();
			}

			return state.Substring(0, separatorIndex).Trim();
		}

		private static string[] GetLabelNames(JObject issue) {

			JArray labels = issue["labels"] as JArray;

			if (labels == null) {
				return new string[0];
			}

			List<string> names = new List<string>();

			foreach (JToken label in labels) {

				JObject labelObject = label as JObject;

				if (labelObject != null) {
					names.Add(GetString(labelObject, "name"));
				}
				else {
					names.Add(label.ToString());
				}

			}

			return names.Where((name) => name.Length > 0).ToArray();
		}

		private static string FindPrefixedLabel(string[] labels, string prefix) {

			foreach (string label in labels) {
				if (label.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) {
					return label.Substring(prefix.Length).Trim();
				}
			}

			return null;
		}

		private bool IsReservedLabel(string label) {

			return (
				label.StartsWith(_AreaLabelPrefix, StringComparison.OrdinalIgnoreCase) ||
				label.StartsWith(_StateLabelPrefix, StringComparison.OrdinalIgnoreCase) ||
				this.IsClassLabel(label)
			);
		}

		/// <summary>
		/// True for the labels which mark a derived work item type (see <see cref="ClassLabelMappings"/>).
		/// </summary>
		private bool IsClassLabel(string label) {

			string trimmed = label.Trim();

			return _ClassLabelMappings.Any(
				(mapping) => mapping.Labels.Any((candidate) => string.Equals(candidate, trimmed, StringComparison.OrdinalIgnoreCase))
			);
		}

		private string GetClassFromLabels(string[] labels) {

			foreach (GitHubClassLabelMapping mapping in _ClassLabelMappings) {

				bool matches = labels.Any(
					(label) => mapping.Labels.Any((candidate) => string.Equals(candidate, label.Trim(), StringComparison.OrdinalIgnoreCase))
				);

				if (matches) {
					return mapping.WorkItemClass;
				}

			}

			return IssueClass;
		}

		/// <summary>
		/// The type labels of the given class: the labels of the current issue which already mark the class are kept,
		/// otherwise the first label of the mapping is used ('GitHub.Issue' / unknown classes: none).
		/// </summary>
		private string[] GetClassLabels(string workItemClass, string[] currentLabels) {

			GitHubClassLabelMapping mapping = _ClassLabelMappings.FirstOrDefault(
				(candidate) => string.Equals(candidate.WorkItemClass, (workItemClass ?? string.Empty).Trim(), StringComparison.OrdinalIgnoreCase)
			);

			if (mapping == null) {
				return new string[0];
			}

			string[] kept = (currentLabels ?? new string[0]).Where(
				(label) => mapping.Labels.Any((candidate) => string.Equals(candidate, label.Trim(), StringComparison.OrdinalIgnoreCase))
			).ToArray();

			if (kept.Length > 0) {
				return kept;
			}

			return new string[] { mapping.Labels[0] };
		}

		internal static string NormalizeArea(string area) {

			if (string.IsNullOrWhiteSpace(area)) {
				return "/";
			}

			string trimmed = area.Trim().Trim('/');

			if (trimmed.Length == 0) {
				return "/";
			}

			return "/" + trimmed;
		}

		internal static string GetString(JObject source, string propertyName) {

			JToken token = source[propertyName];

			if (token == null || token.Type == JTokenType.Null) {
				return string.Empty;
			}

			return token.ToString();
		}

		private static string GetLogin(JToken user) {

			JObject userObject = user as JObject;

			if (userObject == null) {
				return string.Empty;
			}

			return GetString(userObject, "login");
		}

		private static DateTime? GetTimestamp(JObject source, string propertyName) {

			JToken token = source[propertyName];

			if (token == null || token.Type == JTokenType.Null) {
				return null;
			}

			if (token.Type == JTokenType.Date) {
				return token.Value<DateTime>().ToUniversalTime();
			}

			DateTime parsed;

			if (DateTime.TryParse(token.ToString(), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out parsed)) {
				return parsed;
			}

			return null;
		}

		private static int ParseIssueNumber(WorkItemIdentity key) {

			int number;

			if (key == null || !int.TryParse(key.OriginRelatedId, NumberStyles.Integer, CultureInfo.InvariantCulture, out number)) {
				return -1;
			}

			return number;
		}

		private bool IsOwnKey(WorkItemIdentity key) {

			if (key == null) {
				return false;
			}

			return string.Equals(key.Origin, _Origin, StringComparison.OrdinalIgnoreCase) && ParseIssueNumber(key) > 0;
		}

		#endregion

		#region " Filtering, Sorting & Projection (in memory) "

		internal static bool Matches(WorkItem item, ExpressionTree filter) {

			if (filter == null) {
				return true;
			}

			List<bool> results = new List<bool>();

			if (filter.Predicates != null) {
				foreach (FieldPredicate predicate in filter.Predicates) {
					results.Add(MatchesPredicate(item, predicate));
				}
			}

			if (filter.SubTree != null) {
				foreach (ExpressionTree subTree in filter.SubTree) {
					results.Add(Matches(item, subTree));
				}
			}

			bool result = true;

			if (results.Count > 0) {
				if (filter.MatchAll) {
					result = results.All((value) => value);
				}
				else {
					result = results.Any((value) => value);
				}
			}

			if (filter.Negate) {
				return !result;
			}

			return result;
		}

		private static bool MatchesPredicate(WorkItem item, FieldPredicate predicate) {

			object fieldValue = item[predicate.FieldName];
			string expected = GetRawPredicateValue(predicate.ValueSerialized);
			string actual = FormatValue(fieldValue);
			bool isTextual = IsTextualValue(fieldValue);

			switch (predicate.Operator) {

				case FieldOperators.Equal:
					return string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase);

				case FieldOperators.NotEqual:
					return !string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase);

				case FieldOperators.StartsWith:
					return actual.StartsWith(expected, StringComparison.OrdinalIgnoreCase);

				case FieldOperators.EndsWith:
					return actual.EndsWith(expected, StringComparison.OrdinalIgnoreCase);

				case FieldOperators.GreaterOrEqual:

					// NOTE: FieldOperators.Contains == FieldOperators.GreaterOrEqual (text fields: 'Contains')
					if (isTextual) {
						return ContainsText(fieldValue, expected);
					}

					return CompareValues(actual, expected) >= 0;

				case FieldOperators.LessOrEqual:

					// NOTE: FieldOperators.SubstringOf == FieldOperators.LessOrEqual (text fields: 'SubstringOf')
					if (isTextual) {
						return expected.IndexOf(actual, StringComparison.OrdinalIgnoreCase) >= 0;
					}

					return CompareValues(actual, expected) <= 0;

				case FieldOperators.Less:
					return CompareValues(actual, expected) < 0;

				case FieldOperators.Greater:
					return CompareValues(actual, expected) > 0;

				case FieldOperators.In:
					return MatchesAnyValue(fieldValue, GetRawPredicateValues(predicate.ValueSerialized));

				default:
					throw new NotSupportedException("The filter operator '" + predicate.Operator + "' is not supported by the GitHub connector.");
			}

		}

		/// <summary>
		/// True for strings and string collections (e.g. labels) - '&gt;=' / '&lt;=' mean 'Contains' / 'SubstringOf' for them.
		/// </summary>
		private static bool IsTextualValue(object value) {

			if (value == null || value is string) {
				return true;
			}

			if (value is IFormattable) {
				return false;
			}

			return value is System.Collections.IEnumerable;
		}

		/// <summary>
		/// Substring search (case-insensitive); for collections (e.g. labels): one element contains the text.
		/// </summary>
		private static bool ContainsText(object fieldValue, string expected) {

			if (expected.Length == 0) {
				return true;
			}

			if (fieldValue == null) {
				return false;
			}

			string text = fieldValue as string;

			if (text != null) {
				return text.IndexOf(expected, StringComparison.OrdinalIgnoreCase) >= 0;
			}

			System.Collections.IEnumerable enumerable = fieldValue as System.Collections.IEnumerable;

			if (enumerable != null) {
				return enumerable.Cast<object>().Any((element) => FormatValue(element).IndexOf(expected, StringComparison.OrdinalIgnoreCase) >= 0);
			}

			return FormatValue(fieldValue).IndexOf(expected, StringComparison.OrdinalIgnoreCase) >= 0;
		}

		/// <summary>
		/// 'In': the value equals one of the expected values; for collections (e.g. labels): one element equals one of them.
		/// </summary>
		private static bool MatchesAnyValue(object fieldValue, string[] expectedValues) {

			string[] actualValues;

			if (fieldValue != null && !(fieldValue is string) && fieldValue is System.Collections.IEnumerable) {
				actualValues = ((System.Collections.IEnumerable)fieldValue).Cast<object>().Select((element) => FormatValue(element)).ToArray();
			}
			else {
				actualValues = new string[] { FormatValue(fieldValue) };
			}

			return actualValues.Any((actual) => expectedValues.Any((expected) => string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase)));
		}

		/// <summary>
		/// Returns the (JSON serialized) predicate value as list of plain texts (a single value becomes a one-element array).
		/// </summary>
		private static string[] GetRawPredicateValues(string valueSerialized) {

			if (string.IsNullOrEmpty(valueSerialized)) {
				return new string[0];
			}

			JToken token;

			try {
				token = JToken.Parse(valueSerialized);
			}
			catch (Newtonsoft.Json.JsonReaderException) {
				return new string[] { valueSerialized };
			}

			JArray array = token as JArray;

			if (array != null) {
				return array.Select((element) => GetRawPredicateValue(element.ToString(Newtonsoft.Json.Formatting.None))).ToArray();
			}

			return new string[] { GetRawPredicateValue(valueSerialized) };
		}

		private static string FormatValue(object value) {

			if (value == null) {
				return string.Empty;
			}

			string[] array = value as string[];

			if (array != null) {
				return string.Join(",", array);
			}

			IFormattable formattable = value as IFormattable;

			if (formattable != null) {
				return formattable.ToString(null, CultureInfo.InvariantCulture);
			}

			return value.ToString();
		}

		private static int CompareValues(string actual, string expected) {

			decimal actualNumber;
			decimal expectedNumber;

			bool isActualNumeric = decimal.TryParse(actual, NumberStyles.Float, CultureInfo.InvariantCulture, out actualNumber);
			bool isExpectedNumeric = decimal.TryParse(expected, NumberStyles.Float, CultureInfo.InvariantCulture, out expectedNumber);

			if (isActualNumeric && isExpectedNumeric) {
				return actualNumber.CompareTo(expectedNumber);
			}

			return string.Compare(actual, expected, StringComparison.OrdinalIgnoreCase);
		}

		/// <summary>
		/// Returns the (JSON serialized) predicate value as plain text (strings are unquoted, arrays are comma-joined).
		/// </summary>
		private static string GetRawPredicateValue(string valueSerialized) {

			if (string.IsNullOrEmpty(valueSerialized)) {
				return string.Empty;
			}

			JToken token;

			try {
				token = JToken.Parse(valueSerialized);
			}
			catch (Newtonsoft.Json.JsonReaderException) {
				// not valid JSON - the value is used as it is
				return valueSerialized;
			}

			if (token.Type == JTokenType.Null) {
				return string.Empty;
			}

			JArray array = token as JArray;

			if (array != null) {
				return string.Join(",", array.Select((element) => GetRawPredicateValue(element.ToString(Newtonsoft.Json.Formatting.None))));
			}

			JValue value = token as JValue;

			if (value != null) {
				return FormatValue(value.Value);
			}

			return token.ToString();
		}

		internal static string[] ParseSearchTerms(string searchExpression) {

			if (string.IsNullOrWhiteSpace(searchExpression)) {
				return new string[0];
			}

			return searchExpression.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
		}

		internal static bool MatchesSearch(WorkItem item, string[] terms) {

			string text = item.Title + " " + item.BodyContent + " " + string.Join(" ", item.Tags) + " " + item.OriginRelatedId;

			return terms.All((term) => text.IndexOf(term, StringComparison.OrdinalIgnoreCase) >= 0);
		}

		internal static WorkItem[] SortAndPage(IEnumerable<WorkItem> items, string[] sortedBy, int limit, int skip) {

			IEnumerable<WorkItem> sorted = items;

			if (sortedBy != null && sortedBy.Length > 0) {
				sorted = items.ApplySorting(sortedBy);
			}

			if (skip > 0) {
				sorted = sorted.Skip(skip);
			}

			if (limit > 0) {
				sorted = sorted.Take(limit);
			}

			return sorted.ToArray();
		}

		internal static Dictionary<string, object> ToFieldDictionary(WorkItem item, string[] includedFieldNames) {

			if (item == null) {
				return null;
			}

			if (includedFieldNames == null || includedFieldNames.Length == 0) {
				return JObject.FromObject(item).ToObject<Dictionary<string, object>>();
			}

			Dictionary<string, object> fields = new Dictionary<string, object>();

			foreach (string fieldName in includedFieldNames) {
				fields[fieldName] = item[fieldName];
			}

			return fields;
		}

		internal static EntityRef<WorkItemIdentity> ToEntityRef(WorkItem item) {

			if (item == null) {
				return null;
			}

			return new EntityRef<WorkItemIdentity>(new WorkItemIdentity(item.Origin, item.OriginRelatedId), item.Title);
		}

		#endregion

		#region " Read "

		public string GetOriginIdentity() {
			return _Origin;
		}

		/// <summary>
		/// Validates the generic preconditions of a write (nothing is written).
		/// </summary>
		public WorkItemValidationResult Validate(WorkItem item, bool isNew) {
			return WorkItemValidation.ValidateBasics(this, item, isNew);
		}

		public RepositoryCapabilities GetCapabilities() {
			return new RepositoryCapabilities {
				CanReadContent = true,
				CanUpdateContent = true,
				CanAddNewEntities = true,
				CanDeleteEntities = false,
				SupportsMassupdate = false,
				SupportsKeyUpdate = false,
				SupportsStringBasedSearchExpressions = true,
				RequiresExternalKeys = false
			};
		}

		#region " Discussion "

		private const int _CommentsPageSize = 100;
		private const int _MaxCommentLength = 65536;

		/// <summary>
		/// Issue comments are markdown (GitHub renders simple inline HTML as well).
		/// </summary>
		public WorkItemDiscussionCapabilities GetDiscussionCapabilities() {

			return WorkItemDiscussion.CreateCapabilities(
				true, WorkItemDiscussion.MimetypeMarkdown,
				new string[] { WorkItemDiscussion.MimetypeMarkdown, WorkItemDiscussion.MimetypeHtml }, _MaxCommentLength
			);

		}

		public WorkItemComment[] GetComments(WorkItemIdentity key) {

			int number = this.EnsureIssueForDiscussion(key);
			List<WorkItemComment> comments = new List<WorkItemComment>();

			// GitHub returns the comments ascending - all pages are loaded, the newest are kept by the safety cap
			for (int page = 1; page <= 100; page++) {

				JArray pageItems = _Client.GetIssueCommentPage(number, page, _CommentsPageSize);

				comments.AddRange(ParseGitHubComments(pageItems));

				if (pageItems.Count < _CommentsPageSize) {
					break;
				}

			}

			return WorkItemDiscussion.SortAndLimit(comments);
		}

		/// <summary>
		/// Appends a comment (markdown; plain text and simple HTML are rendered by GitHub as well).
		/// </summary>
		public WorkItemComment AddComment(WorkItemIdentity key, string text, string textMimetype) {

			WorkItemDiscussion.ValidateNewComment(text, textMimetype, this.GetDiscussionCapabilities());

			int number = this.EnsureIssueForDiscussion(key);
			WorkItemComment comment = ParseGitHubComment(_Client.CreateIssueComment(number, text));

			if (comment == null) {
				throw new InvalidOperationException("GitHub did not return the created comment - reload the discussion before adding the comment again.");
			}

			return comment;
		}

		private int EnsureIssueForDiscussion(WorkItemIdentity key) {

			if (key == null) {
				throw new ArgumentNullException(nameof(key));
			}

			if (!this.IsOwnKey(key)) {
				throw new InvalidOperationException("The card '" + key.OriginRelatedId + "' does not belong to '" + _Origin + "'.");
			}

			int number = ParseIssueNumber(key);

			if (_Client.TryGetIssue(number) == null) {
				throw new InvalidOperationException("The issue '" + key.OriginRelatedId + "' does not exist.");
			}

			return number;
		}

		/// <summary>
		/// Maps a page of the issue comments API.
		/// </summary>
		internal static WorkItemComment[] ParseGitHubComments(JArray comments) {

			if (comments == null) {
				throw new InvalidOperationException("GitHub returned no comments.");
			}

			List<WorkItemComment> result = new List<WorkItemComment>();

			foreach (JToken token in comments) {

				WorkItemComment comment = ParseGitHubComment(token as JObject);

				if (comment != null) {
					result.Add(comment);
				}

			}

			return result.ToArray();
		}

		/// <summary>
		/// Maps a single issue comment (null if it has no id).
		/// </summary>
		internal static WorkItemComment ParseGitHubComment(JObject commentJson) {

			if (commentJson == null || commentJson["id"] == null) {
				return null;
			}

			WorkItemComment comment = new WorkItemComment();
			comment.CommentId = commentJson["id"].ToString();
			comment.Text = GetString(commentJson, "body");
			comment.TextMimetype = WorkItemDiscussion.MimetypeMarkdown;
			comment.CreatedBy = GetLogin(commentJson["user"]);
			comment.CreatedTimestamp = GetTimestamp(commentJson, "created_at");

			DateTime? modified = GetTimestamp(commentJson, "updated_at");

			if (modified.HasValue && comment.CreatedTimestamp.HasValue && modified.Value > comment.CreatedTimestamp.Value) {
				comment.ModifiedTimestamp = modified;
			}

			return comment;
		}

		#endregion

		public WorkItem[] GetEntities(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {

			// a limit below the number of cards keeps the most important ones (in progress, open, closed - newest first)
			List<WorkItem> matching = this.GetAllItems().Where((item) => Matches(item, filter)).ToList();
			List<WorkItem> selected = WorkItemImportance.Select(new IEnumerable<WorkItem>[] { matching }, limit > 0 ? limit + Math.Max(0, skip) : 0);

			return SortAndPage(selected, sortedBy, limit, skip);
		}

		public WorkItem[] GetEntitiesBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {

			string[] terms = ParseSearchTerms(searchExpression);

			return SortAndPage(this.GetAllItems().Where((item) => MatchesSearch(item, terms)), sortedBy, limit, skip);
		}

		public WorkItem[] GetEntitiesByKey(WorkItemIdentity[] keysToLoad) {

			if (keysToLoad == null) {
				return new WorkItem[0];
			}

			List<WorkItem> result = new List<WorkItem>();

			foreach (WorkItemIdentity key in keysToLoad) {

				if (!this.IsOwnKey(key)) {
					continue;
				}

				JObject issue = _Client.TryGetIssue(ParseIssueNumber(key));

				if (issue != null && issue["pull_request"] == null) {
					result.Add(this.MapIssue(issue));
				}

			}

			return result.ToArray();
		}

		public Dictionary<string, object>[] GetEntityFields(ExpressionTree filter, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {

			return this.GetEntities(filter, sortedBy, limit, skip).Select((item) => ToFieldDictionary(item, includedFieldNames)).ToArray();

		}

		public Dictionary<string, object>[] GetEntityFieldsBySearchExpression(string searchExpression, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {

			return this.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip).Select((item) => ToFieldDictionary(item, includedFieldNames)).ToArray();

		}

		public Dictionary<string, object>[] GetEntityFieldsByKey(WorkItemIdentity[] keysToLoad, string[] includedFieldNames) {

			return this.GetEntitiesByKey(keysToLoad).Select((item) => ToFieldDictionary(item, includedFieldNames)).ToArray();

		}

		public EntityRef<WorkItemIdentity>[] GetEntityRefs(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {

			return this.GetEntities(filter, sortedBy, limit, skip).Select((item) => ToEntityRef(item)).ToArray();

		}

		public EntityRef<WorkItemIdentity>[] GetEntityRefsBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {

			return this.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip).Select((item) => ToEntityRef(item)).ToArray();

		}

		public EntityRef<WorkItemIdentity>[] GetEntityRefsByKey(WorkItemIdentity[] keysToLoad) {

			return this.GetEntitiesByKey(keysToLoad).Select((item) => ToEntityRef(item)).ToArray();

		}

		public bool ContainsKey(WorkItemIdentity key) {

			if (!this.IsOwnKey(key)) {
				return false;
			}

			foreach (WorkItem item in this.GetAllItems()) {
				if (string.Equals(item.OriginRelatedId, key.OriginRelatedId, StringComparison.Ordinal)) {
					return true;
				}
			}

			JObject issue = _Client.TryGetIssue(ParseIssueNumber(key));

			return (issue != null && issue["pull_request"] == null);
		}

		public int Count(ExpressionTree filter) {

			return this.GetAllItems().Count((item) => Matches(item, filter));

		}

		public int CountAll() {

			return this.GetAllItems().Length;

		}

		public int CountBySearchExpression(string searchExpression) {

			string[] terms = ParseSearchTerms(searchExpression);

			return this.GetAllItems().Count((item) => MatchesSearch(item, terms));
		}

		#endregion

		#region " Write "

		/// <summary>
		/// Updates the given fields of an existing issue. Supported fields: Title, BodyContent, ProgressState,
		/// ConcernArea, Tags, AssignedTo and ManualReorderedPriority (in memory only, see remarks of the class).
		/// Returns the fields which were updated, or null if the issue does not exist.
		/// </summary>
		public Dictionary<string, object> TryUpdateEntityFields(Dictionary<string, object> fields) {

			if (fields == null) {
				throw new ArgumentNullException(nameof(fields));
			}

			WorkItemIdentity key = GetKeyFromFields(fields);

			if (!this.IsOwnKey(key)) {
				return null;
			}

			int number = ParseIssueNumber(key);
			JObject current = _Client.TryGetIssue(number);

			if (current == null || current["pull_request"] != null) {
				return null;
			}

			WorkItem currentItem = this.MapIssue(current);
			Dictionary<string, object> updatedFields = new Dictionary<string, object>();
			JObject patch = this.BuildPatch(currentItem, GetLabelNames(current), fields, updatedFields);

			if (patch.Count > 0) {
				this.RememberWrite(_Client.PatchIssue(number, patch));
			}

			this.InvalidateCache();

			foreach (KeyValuePair<string, object> field in fields) {
				// only real state changes are synchronized (full-entity updates always contain the state)
				if (IsField(field.Key, nameof(WorkItem.ProgressState)) && !string.Equals(ToText(field.Value).Trim(), currentItem.ProgressState, StringComparison.OrdinalIgnoreCase)) {
					this.SyncProjectStatus(number, GetString(current, "node_id"), ToText(field.Value).Trim());
				}
			}

			return updatedFields;
		}

		private JObject BuildPatch(WorkItem currentItem, string[] currentLabels, Dictionary<string, object> fields, Dictionary<string, object> updatedFields) {

			JObject patch = new JObject();
			string area = currentItem.ConcernArea;
			string state = currentItem.ProgressState;
			string[] tags = currentItem.Tags;
			string workItemClass = currentItem.Class;
			bool labelsChanged = false;

			foreach (KeyValuePair<string, object> field in fields) {

				string fieldName = field.Key;

				if (IsField(fieldName, nameof(WorkItem.Origin)) || IsField(fieldName, nameof(WorkItem.OriginRelatedId))) {
					continue;
				}

				if (IsField(fieldName, nameof(WorkItem.Class))) {

					string newClass = ToText(field.Value).Trim();

					if (newClass.Length > 0 && !string.Equals(newClass, workItemClass, StringComparison.OrdinalIgnoreCase)) {
						workItemClass = newClass;
						labelsChanged = true;
					}

					updatedFields[fieldName] = field.Value;
					continue;
				}

				if (IsField(fieldName, nameof(WorkItem.Title))) {
					patch["title"] = ToText(field.Value);
				}
				else if (IsField(fieldName, nameof(WorkItem.BodyContent))) {
					patch["body"] = ToText(field.Value);
				}
				else if (IsField(fieldName, nameof(WorkItem.AssignedTo))) {

					string assignee = ToText(field.Value).Trim();
					JArray assignees = new JArray();

					if (assignee.Length > 0) {
						assignees.Add(assignee);
					}

					patch["assignees"] = assignees;
				}
				else if (IsField(fieldName, nameof(WorkItem.ProgressState))) {
					state = ToText(field.Value).Trim();
					ApplyState(patch, state);
					labelsChanged = true;
				}
				else if (IsField(fieldName, nameof(WorkItem.ConcernArea))) {
					area = NormalizeArea(ToText(field.Value));
					labelsChanged = true;
				}
				else if (IsField(fieldName, nameof(WorkItem.Tags))) {
					tags = ToStringArray(field.Value);
					labelsChanged = true;
				}
				else if (IsField(fieldName, nameof(WorkItem.ManualReorderedPriority))) {
					lock (_PriorityOverlay) {
						_PriorityOverlay[currentItem.OriginRelatedId] = Convert.ToInt64(field.Value, CultureInfo.InvariantCulture);
					}
				}
				else {
					throw new NotSupportedException("The field '" + fieldName + "' cannot be updated by the GitHub connector.");
				}

				updatedFields[fieldName] = field.Value;
			}

			if (labelsChanged) {
				patch["labels"] = new JArray(this.BuildLabels(area, state, tags, workItemClass, currentLabels));
			}

			return patch;
		}

		private static void ApplyState(JObject patch, string state) {

			string rootState = GetRootState(state);

			if (string.Equals(rootState, "Done", StringComparison.OrdinalIgnoreCase)) {
				patch["state"] = "closed";
				patch["state_reason"] = "completed";
			}
			else if (string.Equals(rootState, "Discontinued", StringComparison.OrdinalIgnoreCase)) {
				patch["state"] = "closed";
				patch["state_reason"] = "not_planned";
			}
			else {
				patch["state"] = "open";
			}

		}

		private string[] BuildLabels(string area, string state, string[] tags, string workItemClass, string[] currentLabels) {

			List<string> labels = new List<string>();

			foreach (string tag in tags) {
				if (!string.IsNullOrWhiteSpace(tag) && !this.IsReservedLabel(tag)) {
					labels.Add(tag.Trim());
				}
			}

			labels.AddRange(this.GetClassLabels(workItemClass, currentLabels));

			string normalizedArea = NormalizeArea(area);

			if (normalizedArea != "/") {
				labels.Add(_AreaLabelPrefix + normalizedArea.Substring(1));
			}

			// the plain root states 'New', 'Done' and 'Discontinued' are fully represented by the GitHub state
			string rootState = GetRootState(state);

			bool needsStateLabel = (
				!string.Equals(state, rootState, StringComparison.Ordinal) ||
				string.Equals(rootState, "Working", StringComparison.OrdinalIgnoreCase) ||
				string.Equals(rootState, "Suspended", StringComparison.OrdinalIgnoreCase)
			);

			if (needsStateLabel && !string.IsNullOrWhiteSpace(state)) {
				labels.Add(_StateLabelPrefix + state);
			}

			return labels.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
		}

		internal static string ToText(object value) {

			if (value == null) {
				return string.Empty;
			}

			return Convert.ToString(value, CultureInfo.InvariantCulture);
		}

		internal static string[] ToStringArray(object value) {

			if (value == null) {
				return new string[0];
			}

			string text = value as string;

			if (text != null) {
				return text.Split(new char[] { ',' }, StringSplitOptions.RemoveEmptyEntries).Select((tag) => tag.Trim()).ToArray();
			}

			System.Collections.IEnumerable enumerable = value as System.Collections.IEnumerable;

			if (enumerable != null) {
				return enumerable.Cast<object>().Select((element) => ToText(element)).ToArray();
			}

			return new string[] { ToText(value) };
		}

		internal static bool IsField(string fieldName, string expectedName) {
			return string.Equals(fieldName, expectedName, StringComparison.OrdinalIgnoreCase);
		}

		internal static WorkItemIdentity GetKeyFromFields(Dictionary<string, object> fields) {

			object origin = null;
			object id = null;

			foreach (KeyValuePair<string, object> field in fields) {
				if (IsField(field.Key, nameof(WorkItem.Origin))) {
					origin = field.Value;
				}
				else if (IsField(field.Key, nameof(WorkItem.OriginRelatedId))) {
					id = field.Value;
				}
			}

			if (origin == null || id == null) {
				return null;
			}

			return new WorkItemIdentity(ToText(origin), ToText(id));
		}

		private WorkItem LoadSingle(WorkItemIdentity key) {

			WorkItem[] loaded = this.GetEntitiesByKey(new WorkItemIdentity[] { key });

			if (loaded.Length == 0) {
				return null;
			}

			return loaded[0];
		}

		public WorkItem TryUpdateEntity(WorkItem entity) {

			if (entity == null) {
				throw new ArgumentNullException(nameof(entity));
			}

			Dictionary<string, object> fields = new Dictionary<string, object>();
			fields[nameof(WorkItem.Origin)] = entity.Origin;
			fields[nameof(WorkItem.OriginRelatedId)] = entity.OriginRelatedId;
			fields[nameof(WorkItem.Title)] = entity.Title;
			fields[nameof(WorkItem.BodyContent)] = entity.BodyContent;
			fields[nameof(WorkItem.ProgressState)] = entity.ProgressState;
			fields[nameof(WorkItem.ConcernArea)] = entity.ConcernArea;
			fields[nameof(WorkItem.Tags)] = entity.Tags;
			fields[nameof(WorkItem.AssignedTo)] = entity.AssignedTo;
			fields[nameof(WorkItem.ManualReorderedPriority)] = entity.ManualReorderedPriority;

			if (!string.IsNullOrWhiteSpace(entity.Class)) {
				fields[nameof(WorkItem.Class)] = entity.Class;
			}

			if (this.TryUpdateEntityFields(fields) == null) {
				return null;
			}

			return this.LoadSingle(entity);
		}

		/// <summary>
		/// Creates a new issue (the key of the given entity is ignored - GitHub assigns the issue number).
		/// </summary>
		public WorkItemIdentity TryAddEntity(WorkItem entity) {

			if (entity == null) {
				throw new ArgumentNullException(nameof(entity));
			}

			string[] tags = entity.Tags;

			if (tags == null) {
				tags = new string[0];
			}

			string[] labels = this.BuildLabels(entity.ConcernArea, entity.ProgressState, tags, entity.Class, new string[0]);

			JObject body = new JObject();
			body["title"] = entity.Title;
			body["body"] = entity.BodyContent;
			body["labels"] = new JArray(labels);

			if (!string.IsNullOrWhiteSpace(entity.AssignedTo)) {
				body["assignees"] = new JArray(entity.AssignedTo.Trim());
			}

			JObject created = _Client.CreateIssue(body);
			int number = created.Value<int>("number");
			string numberText = Convert.ToString(number, CultureInfo.InvariantCulture);

			// GitHub silently drops the labels of a new issue in some cases (e.g. missing push access) - the labels carry
			// the type, area and state, so they are added explicitly if they are missing
			string[] createdLabels = GetLabelNames(created);
			string[] missingLabels = labels.Where(
				(label) => !createdLabels.Any((createdLabel) => string.Equals(createdLabel, label, StringComparison.OrdinalIgnoreCase))
			).ToArray();

			if (missingLabels.Length > 0) {

				JArray assignedLabels = _Client.AddLabels(number, missingLabels);
				created["labels"] = assignedLabels;

				string[] stillMissing = missingLabels.Where(
					(label) => !GetLabelNames(created).Any((assigned) => string.Equals(assigned, label, StringComparison.OrdinalIgnoreCase))
				).ToArray();

				if (stillMissing.Length > 0) {
					this.RememberWrite(created);
					this.InvalidateCache();
					throw new InvalidOperationException(
						"The issue #" + numberText + " was created, but the label(s) '" + string.Join("', '", stillMissing) + "' could not be " +
						"assigned. The token needs write access to the issues of the repository (fine-grained PAT: 'Issues: Read and write')."
					);
				}

			}

			string rootState = GetRootState(entity.ProgressState);

			if (rootState == "Done" || rootState == "Discontinued") {
				JObject patch = new JObject();
				ApplyState(patch, entity.ProgressState);
				created = _Client.PatchIssue(number, patch);
			}

			this.RememberWrite(created);
			this.SyncProjectStatus(number, GetString(created, "node_id"), (entity.ProgressState ?? string.Empty).Trim());

			if (entity.ManualReorderedPriority != 0) {
				lock (_PriorityOverlay) {
					_PriorityOverlay[numberText] = entity.ManualReorderedPriority;
				}
			}

			this.InvalidateCache();

			return new WorkItemIdentity(_Origin, numberText);
		}

		public WorkItem AddOrUpdateEntity(WorkItem entity) {

			if (entity == null) {
				throw new ArgumentNullException(nameof(entity));
			}

			if (this.IsOwnKey(entity)) {

				WorkItem updated = this.TryUpdateEntity(entity);

				if (updated != null) {
					return updated;
				}

			}

			WorkItemIdentity newKey = this.TryAddEntity(entity);

			return this.LoadSingle(newKey);
		}

		public Dictionary<string, object> AddOrUpdateEntityFields(Dictionary<string, object> fields) {

			if (fields == null) {
				throw new ArgumentNullException(nameof(fields));
			}

			Dictionary<string, object> updated = this.TryUpdateEntityFields(fields);

			if (updated != null) {
				return updated;
			}

			throw new NotSupportedException("Creating issues from a field dictionary is not supported by the GitHub connector - use 'TryAddEntity'.");
		}

		public WorkItemIdentity[] TryDeleteEntities(WorkItemIdentity[] keysToDelete) {
			throw new NotSupportedException("GitHub issues cannot be deleted via the REST API - set the state to 'Discontinued' instead.");
		}

		public WorkItemIdentity[] Massupdate(ExpressionTree filter, Dictionary<string, object> fields) {
			throw new NotSupportedException("Mass updates are not supported by the GitHub connector.");
		}

		public WorkItemIdentity[] MassupdateByKeys(WorkItemIdentity[] keysToUpdate, Dictionary<string, object> fields) {
			throw new NotSupportedException("Mass updates are not supported by the GitHub connector.");
		}

		public WorkItemIdentity[] MassupdateBySearchExpression(string searchExpression, Dictionary<string, object> fields) {
			throw new NotSupportedException("Mass updates are not supported by the GitHub connector.");
		}

		public bool TryUpdateKey(WorkItemIdentity currentKey, WorkItemIdentity newKey) {
			throw new NotSupportedException("Issue numbers are assigned by GitHub and cannot be changed.");
		}

		#endregion

		public void Dispose() {
			_Client.Dispose();
		}

	}

}
