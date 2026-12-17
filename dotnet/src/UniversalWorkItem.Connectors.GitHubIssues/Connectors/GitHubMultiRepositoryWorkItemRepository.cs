using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;

namespace Collaboration.WorkTracking.Connectors.GitHubIssues {

	/// <summary>
	/// A repository which is visible to the access token (see <see cref="GitHubMultiRepositoryWorkItemRepository.ListRepositories"/>).
	/// </summary>
	public class GitHubRepositoryInfo {

		public string FullName { get; set; } = string.Empty;

		public string Owner { get; set; } = string.Empty;

		public string Name { get; set; } = string.Empty;

		/// <summary>
		/// The name shown on the board: '{name} ({owner})'.
		/// </summary>
		public string Label { get; set; } = string.Empty;

		public bool IsPrivate { get; set; }

		public bool IsArchived { get; set; }

		public bool IsFork { get; set; }

	}

	/// <summary>
	/// WorkItem repository for the issues of SEVERAL GitHub repositories (see doc/epics/epic-github-multi-repository.md).
	/// </summary>
	/// <remarks>
	///   * one <see cref="GitHubIssuesWorkItemRepository"/> per repository internally (origin per card stays
	///     'github:owner/repo'), loaded in parallel; a repository which cannot be loaded does not fail the board,
	///   * the repository of a card is represented as field 'GitHub.Repo', as area root or as emulated tag 'repo:...'
	///     (<see cref="RepositoryMapping"/>); Area roots default to 'owner/repo' and may be overridden per selected repository,
	///     while field / tag labels use '{name} ({owner})'; the value selects the repository of new cards - there is NO default
	///     repository (except for exactly one repository without automatic inclusion),
	///   * 'include new repositories automatically': repositories of the owners of the selected repositories (no forks,
	///     not archived, not excluded) are added at runtime,
	///   * moving issues between repositories (opt-in) uses the GitHub issue transfer only.
	/// </remarks>
	public class GitHubMultiRepositoryWorkItemRepository : IWorkItemRepository, IDisposable {

		/// <summary>
		/// The additional field which carries the repository ('{name} ({owner})') in the mapping mode 'Field'.
		/// </summary>
		public const string RepositoryFieldName = "GitHub.Repo";

		/// <summary>
		/// Prefix of the emulated (never written) tag which carries the repository in the mapping mode 'Tag'.
		/// </summary>
		public const string RepositoryTagPrefix = "repo:";

		public const string MappingField = "Field";
		public const string MappingArea = "Area";
		public const string MappingTag = "Tag";

		private static readonly TimeSpan _CatalogDuration = TimeSpan.FromMinutes(10);

		/// <summary>
		/// How long a read waits for repositories which have no cached issues yet; the others keep loading in the
		/// background and are delivered by a later read (<see cref="IsLoadingInBackground"/>).
		/// </summary>
		private const int _LoadWaitMilliseconds = 6000;

		/// <summary>
		/// At most this number of repositories are loaded at the same time (each on a dedicated thread).
		/// </summary>
		private const int _MaxParallelLoads = 8;

		private readonly System.Threading.SemaphoreSlim _LoadThrottle = new System.Threading.SemaphoreSlim(_MaxParallelLoads, _MaxParallelLoads);
		private readonly ConcurrentDictionary<GitHubIssuesWorkItemRepository, Task> _RunningLoads = new ConcurrentDictionary<GitHubIssuesWorkItemRepository, Task>();

		private readonly string _AccessToken;
		private readonly int _MaxIssues;
		private readonly string[] _ExplicitRepositories;
		private readonly HashSet<string> _ExcludedRepositories;
		private readonly bool _AutoInclude;
		private readonly string _Mapping;
		private readonly bool _AllowMoves;
		private readonly GitHubClassLabelMapping[] _ClassLabelMappings;
		private readonly Dictionary<string, string> _RepositoryAreaRoots = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
		private int _ClosedIssueDays = GitHubIssuesWorkItemRepository.DefaultClosedIssueDays;

		private readonly object _Sync = new object();
		private readonly Dictionary<string, GitHubIssuesWorkItemRepository> _Repositories = new Dictionary<string, GitHubIssuesWorkItemRepository>(StringComparer.OrdinalIgnoreCase);
		private Dictionary<string, GitHubRepositoryInfo> _Catalog = new Dictionary<string, GitHubRepositoryInfo>(StringComparer.OrdinalIgnoreCase);
		private DateTime _CatalogLoadedAt = DateTime.MinValue;
		private bool _IsCatalogLoaded = false;
		private bool _IsCatalogRefreshRunning = false;

		// the decorated cards per repository, reused as long as the repository delivers the same (cached) array
		private readonly ConcurrentDictionary<GitHubIssuesWorkItemRepository, KeyValuePair<WorkItem[], WorkItem[]>> _Decorated =
			new ConcurrentDictionary<GitHubIssuesWorkItemRepository, KeyValuePair<WorkItem[], WorkItem[]>>();

		/// <param name="accessToken">PAT (required for private repositories and the automatic inclusion).</param>
		/// <param name="repositories">The selected repositories ('owner/repo').</param>
		/// <param name="maxIssues">The maximum number of issues per repository.</param>
		/// <param name="repositoryMapping">'Field', 'Area' or 'Tag'.</param>
		/// <param name="autoInclude">Include new repositories of the owners of the selected repositories.</param>
		/// <param name="excludedRepositories">Repositories which are never included automatically ('owner/repo').</param>
		/// <param name="allowMoves">Allow moving issues between the repositories (GitHub issue transfer).</param>
		/// <param name="classLabelMappings">Work item types derived from labels (null = defaults).</param>
		/// <param name="areaMappings">Optional area-root overrides for selected repositories.</param>
		public GitHubMultiRepositoryWorkItemRepository(
			string accessToken, string[] repositories, int maxIssues, string repositoryMapping, bool autoInclude,
			string[] excludedRepositories, bool allowMoves, GitHubClassLabelMapping[] classLabelMappings,
			GitHubRepositoryAreaMapping[] areaMappings = null
		) {

			_AccessToken = accessToken;
			_MaxIssues = Math.Max(1, maxIssues);
			_ExplicitRepositories = NormalizeRepositoryNames(repositories);
			_ExcludedRepositories = new HashSet<string>(NormalizeRepositoryNames(excludedRepositories), StringComparer.OrdinalIgnoreCase);
			_AutoInclude = autoInclude && !string.IsNullOrWhiteSpace(accessToken);
			_Mapping = NormalizeMapping(repositoryMapping);
			_AllowMoves = allowMoves;
			_ClassLabelMappings = GitHubClassLabelMapping.GetEffective(classLabelMappings);
			GitHubRepositoryAreaMapping[] normalizedAreaMappings = GitHubRepositoryAreaMapping.Normalize(areaMappings, _ExplicitRepositories);
			foreach (GitHubRepositoryAreaMapping mapping in normalizedAreaMappings) {
				_RepositoryAreaRoots[mapping.Repository] = mapping.AreaRoot;
			}

			if (_ExplicitRepositories.Length == 0) {
				throw new ArgumentException("At least one repository must be selected.", nameof(repositories));
			}

			foreach (string fullName in _ExplicitRepositories) {
				this.AddRepository(fullName);
			}

		}

		#region " Names & Settings "

		/// <summary>
		/// Normalizes 'owner/repo' names (trimmed, distinct, invalid entries removed).
		/// </summary>
		public static string[] NormalizeRepositoryNames(string[] repositories) {

			if (repositories == null) {
				return new string[0];
			}

			return repositories
				.Where((name) => !string.IsNullOrWhiteSpace(name))
				.Select((name) => name.Trim().Trim('/'))
				.Where((name) => name.IndexOf('/') > 0 && name.IndexOf('/') == name.LastIndexOf('/'))
				.Distinct(StringComparer.OrdinalIgnoreCase)
				.ToArray();
		}

		public static string NormalizeMapping(string mapping) {

			foreach (string known in new string[] { MappingField, MappingArea, MappingTag }) {
				if (string.Equals((mapping ?? string.Empty).Trim(), known, StringComparison.OrdinalIgnoreCase)) {
					return known;
				}
			}

			return MappingField;
		}

		/// <summary>
		/// The name of a repository on the board: '{name} ({owner})'.
		/// </summary>
		public static string FormatLabel(string owner, string name) {
			return name + " (" + owner + ")";
		}

		/// <summary>
		/// Closed issues are only loaded if they were updated within this number of days (0 = none), per repository.
		/// </summary>
		public int ClosedIssueDays {
			get {
				return _ClosedIssueDays;
			}
			set {

				_ClosedIssueDays = Math.Max(0, value);

				lock (_Sync) {
					foreach (GitHubIssuesWorkItemRepository repository in _Repositories.Values) {
						repository.ClosedIssueDays = _ClosedIssueDays;
					}
				}

			}
		}

		public string RepositoryMapping {
			get {
				return _Mapping;
			}
		}

		/// <summary>
		/// True if new cards need an explicit repository value (D-GR4: not for exactly one repository without automatic inclusion).
		/// </summary>
		public bool RequiresRepositoryValue {
			get {
				return _AutoInclude || this.GetRepositories().Length > 1;
			}
		}

		/// <summary>
		/// The card field which represents the repository according to the mapping ('ConcernArea', 'Tags' or 'GitHub.Repo').
		/// </summary>
		public string RepositoryValueFieldName {
			get {
				if (_Mapping == MappingArea) {
					return nameof(WorkItem.ConcernArea);
				}
				if (_Mapping == MappingTag) {
					return nameof(WorkItem.Tags);
				}
				return RepositoryFieldName;
			}
		}

		/// <summary>
		/// The names ('{name} ({owner})') of the current repositories of the board (incl. automatically included ones).
		/// </summary>
		public string[] GetRepositoryLabels() {
			return this.GetRepositories().Select((repository) => FormatLabel(repository.Owner, repository.RepositoryName))
				.OrderBy((label) => label, StringComparer.CurrentCultureIgnoreCase).ToArray();
		}

		/// <summary>
		/// The area roots ('/owner/repo' or the configured override) of all current repositories (incl. automatically
		/// included ones) - only if the repositories are mapped to 'ConcernArea', otherwise empty.
		/// </summary>
		public string[] GetRepositoryAreaRoots() {

			if (_Mapping != MappingArea) {
				return new string[0];
			}

			return this.GetRepositories().Select((repository) => this.GetRepositoryAreaRoot(repository))
				.Distinct(StringComparer.OrdinalIgnoreCase)
				.OrderBy((areaRoot) => areaRoot, StringComparer.OrdinalIgnoreCase)
				.ToArray();
		}

		/// <summary>
		/// Lists the repositories which are visible to the token (incl. private ones), sorted by owner and name.
		/// </summary>
		public static GitHubRepositoryInfo[] ListRepositories(string accessToken) {

			if (string.IsNullOrWhiteSpace(accessToken)) {
				throw new ArgumentException("A personal access token is required to list the repositories.");
			}

			return GitHubIssuesClient.GetVisibleRepositories(accessToken).OfType<JObject>()
				.Select((repository) => ToInfo(repository))
				.OrderBy((info) => info.Owner, StringComparer.OrdinalIgnoreCase)
				.ThenBy((info) => info.Name, StringComparer.OrdinalIgnoreCase)
				.ToArray();
		}

		private static GitHubRepositoryInfo ToInfo(JObject repository) {

			GitHubRepositoryInfo info = new GitHubRepositoryInfo();
			info.FullName = (string)repository["full_name"] ?? string.Empty;
			info.Owner = (string)repository.SelectToken("owner.login") ?? string.Empty;
			info.Name = (string)repository["name"] ?? string.Empty;
			info.Label = FormatLabel(info.Owner, info.Name);
			info.IsPrivate = repository.Value<bool?>("private") == true;
			info.IsArchived = repository.Value<bool?>("archived") == true;
			info.IsFork = repository.Value<bool?>("fork") == true;

			return info;
		}

		#endregion

		#region " Repositories "

		private GitHubIssuesWorkItemRepository AddRepository(string fullName) {

			string[] parts = fullName.Split('/');

			lock (_Sync) {

				GitHubIssuesWorkItemRepository existing;

				if (_Repositories.TryGetValue(fullName, out existing)) {
					return existing;
				}

				GitHubIssuesWorkItemRepository repository = new GitHubIssuesWorkItemRepository(parts[0], parts[1], _AccessToken, _MaxIssues);
				repository.ClassLabelMappings = _ClassLabelMappings;
				// the project statuses are only loaded in the background (never delays the board)
				repository.ProjectStatusWaitMilliseconds = 0;
				repository.ClosedIssueDays = _ClosedIssueDays;
				_Repositories[fullName] = repository;

				return repository;
			}

		}

		/// <summary>
		/// The current repositories (the automatic inclusion is refreshed at most every 10 minutes; failures are ignored).
		/// </summary>
		private GitHubIssuesWorkItemRepository[] GetRepositories() {

			this.RefreshCatalog();

			lock (_Sync) {
				return _Repositories.Values.ToArray();
			}

		}

		private void RefreshCatalog() {

			if (_AccessToken == null || _AccessToken.Trim().Length == 0) {
				return;
			}

			bool loadNow;

			lock (_Sync) {

				if (DateTime.UtcNow - _CatalogLoadedAt < _CatalogDuration || _IsCatalogRefreshRunning) {
					return;
				}

				// also on failures: no request storm
				_CatalogLoadedAt = DateTime.UtcNow;
				_IsCatalogRefreshRunning = true;

				// the very first automatic inclusion has to know the repositories, all other refreshes run in the background
				loadNow = _AutoInclude && !_IsCatalogLoaded;
			}

			if (loadNow) {
				this.LoadCatalog();
			}
			else {
				Task.Factory.StartNew(() => this.LoadCatalog(), System.Threading.CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
			}

		}

		private void LoadCatalog() {

			try {

				Dictionary<string, GitHubRepositoryInfo> catalog = ListRepositories(_AccessToken).ToDictionary(
					(info) => info.FullName, StringComparer.OrdinalIgnoreCase
				);

				lock (_Sync) {
					_Catalog = catalog;
				}

				if (!_AutoInclude) {
					return;
				}

				HashSet<string> owners = new HashSet<string>(_ExplicitRepositories.Select((name) => name.Split('/')[0]), StringComparer.OrdinalIgnoreCase);

				foreach (GitHubRepositoryInfo info in catalog.Values) {

					if (info.IsFork || info.IsArchived || !owners.Contains(info.Owner) || _ExcludedRepositories.Contains(info.FullName)) {
						continue;
					}

					this.AddRepository(info.FullName);
				}

			}
			catch (Exception ex) {
				System.Diagnostics.Trace.TraceWarning("Listing the GitHub repositories failed (automatic inclusion skipped): " + ex.Message);
			}
			finally {
				lock (_Sync) {
					_IsCatalogLoaded = true;
					_IsCatalogRefreshRunning = false;
				}
			}

		}

		private GitHubIssuesWorkItemRepository FindByOrigin(string origin) {

			lock (_Sync) {
				return _Repositories.Values.FirstOrDefault((repository) => string.Equals(repository.GetOriginIdentity(), origin, StringComparison.OrdinalIgnoreCase));
			}

		}

		/// <summary>
		/// Resolves a repository by its board name ('{name} ({owner})') or 'owner/repo'; null if unknown.
		/// </summary>
		private GitHubIssuesWorkItemRepository FindByLabel(string label) {

			string text = (label ?? string.Empty).Trim();

			if (text.Length == 0) {
				return null;
			}

			return this.GetRepositories().FirstOrDefault(
				(repository) =>
					string.Equals(FormatLabel(repository.Owner, repository.RepositoryName), text, StringComparison.OrdinalIgnoreCase) ||
					string.Equals(repository.Owner + "/" + repository.RepositoryName, text, StringComparison.OrdinalIgnoreCase)
			);
		}

		#endregion

		#region " Representation "

		private static WorkItem Copy(WorkItem item) {
			return (WorkItem)JsonConvert.DeserializeObject(JsonConvert.SerializeObject(item), item.GetType());
		}

		/// <summary>
		/// Adds the repository representation to a (copied) card of the given repository.
		/// </summary>
		private WorkItem Decorate(WorkItem item, GitHubIssuesWorkItemRepository repository) {

			if (item == null) {
				return null;
			}

			WorkItem result = Copy(item);
			string label = FormatLabel(repository.Owner, repository.RepositoryName);

			if (_Mapping == MappingArea) {
				string area = GitHubIssuesWorkItemRepository.NormalizeArea(result.ConcernArea);
				result.ConcernArea = this.GetRepositoryAreaRoot(repository) + (area == "/" ? string.Empty : area);
			}
			else if (_Mapping == MappingTag) {
				result.Tags = (result.Tags ?? new string[0]).Concat(new string[] { RepositoryTagPrefix + label }).ToArray();
			}
			else {
				result[RepositoryFieldName] = label;
			}

			return result;
		}

		/// <summary>
		/// The repository given by the representation of a card (null = not given). Throws for unknown / ambiguous values.
		/// </summary>
		private GitHubIssuesWorkItemRepository GetRepresentedRepository(WorkItem entity) {

			string value = null;

			if (_Mapping == MappingArea) {
				return this.ResolveAreaRepository(entity.ConcernArea);
			}
			else if (_Mapping == MappingTag) {
				value = GetRepositoryTag(entity.Tags);
			}
			else {
				object fieldValue = entity[RepositoryFieldName];
				value = (fieldValue == null) ? null : GitHubIssuesWorkItemRepository.ToText(fieldValue);
			}

			return this.ResolveRepresentedValue(value);
		}

		private GitHubIssuesWorkItemRepository GetRepresentedRepository(Dictionary<string, object> fields, out bool isGiven) {

			isGiven = false;
			string value = null;

			foreach (KeyValuePair<string, object> field in fields) {

				if (_Mapping == MappingArea && GitHubIssuesWorkItemRepository.IsField(field.Key, nameof(WorkItem.ConcernArea))) {
					value = GitHubIssuesWorkItemRepository.ToText(field.Value);
					isGiven = true;
				}
				else if (_Mapping == MappingTag && GitHubIssuesWorkItemRepository.IsField(field.Key, nameof(WorkItem.Tags))) {
					value = GetRepositoryTag(GitHubIssuesWorkItemRepository.ToStringArray(field.Value));
					isGiven = true;
				}
				else if (_Mapping == MappingField && GitHubIssuesWorkItemRepository.IsField(field.Key, RepositoryFieldName)) {
					value = GitHubIssuesWorkItemRepository.ToText(field.Value);
					isGiven = true;
				}

			}

			if (!isGiven) {
				return null;
			}
			if (_Mapping == MappingArea) {
				return this.ResolveAreaRepository(value);
			}
			return this.ResolveRepresentedValue(value);
		}

		private GitHubIssuesWorkItemRepository ResolveRepresentedValue(string value) {

			if (string.IsNullOrWhiteSpace(value)) {
				return null;
			}

			GitHubIssuesWorkItemRepository repository = this.FindByLabel(value);

			if (repository == null) {
				throw new ArgumentException("'" + value.Trim() + "' is not a repository of this board. Valid values: " + string.Join(", ", this.GetRepositoryLabels()) + ".");
			}

			return repository;
		}

		private GitHubIssuesWorkItemRepository ResolveAreaRepository(string area) {

			string normalized = GitHubIssuesWorkItemRepository.NormalizeArea(area);
			GitHubIssuesWorkItemRepository bestMatch = null;
			int bestRootLength = -1;

			foreach (GitHubIssuesWorkItemRepository repository in this.GetRepositories()) {

				string areaRoot = this.GetRepositoryAreaRoot(repository);
				if (IsAreaWithinRoot(normalized, areaRoot) && areaRoot.Length == bestRootLength && bestMatch != null && !ReferenceEquals(bestMatch, repository)) {
					throw new ArgumentException("'" + normalized + "' matches more than one GitHub repository Area root.");
				}
				if (IsAreaWithinRoot(normalized, areaRoot) && areaRoot.Length > bestRootLength) {
					bestMatch = repository;
					bestRootLength = areaRoot.Length;
				}

				string legacyRoot = "/" + FormatLabel(repository.Owner, repository.RepositoryName);
				if (IsAreaWithinRoot(normalized, legacyRoot) && legacyRoot.Length == bestRootLength && bestMatch != null && !ReferenceEquals(bestMatch, repository)) {
					throw new ArgumentException("'" + normalized + "' matches more than one GitHub repository Area root.");
				}
				if (IsAreaWithinRoot(normalized, legacyRoot) && legacyRoot.Length > bestRootLength) {
					bestMatch = repository;
					bestRootLength = legacyRoot.Length;
				}
			}

			if (bestMatch == null && normalized != "/") {
				throw new ArgumentException("'" + normalized + "' does not identify a GitHub repository area root. Valid roots: " +
					string.Join(", ", this.GetRepositories().Select((repository) => this.GetRepositoryAreaRoot(repository))) + ".");
			}

			return bestMatch;
		}

		private string GetRepositoryAreaRoot(GitHubIssuesWorkItemRepository repository) {

			string fullName = repository.Owner + "/" + repository.RepositoryName;
			string areaRoot;
			if (!_RepositoryAreaRoots.TryGetValue(fullName, out areaRoot)) {
				areaRoot = fullName;
			}

			return "/" + areaRoot.Trim('/');
		}

		private static bool IsAreaWithinRoot(string area, string areaRoot) {

			return string.Equals(area, areaRoot, StringComparison.OrdinalIgnoreCase) ||
				area.StartsWith(areaRoot + "/", StringComparison.OrdinalIgnoreCase);
		}

		private string StripAreaRoot(string area, GitHubIssuesWorkItemRepository repository) {

			string normalized = GitHubIssuesWorkItemRepository.NormalizeArea(area);
			string areaRoot = this.GetRepositoryAreaRoot(repository);
			if (!IsAreaWithinRoot(normalized, areaRoot)) {
				areaRoot = "/" + FormatLabel(repository.Owner, repository.RepositoryName);
			}

			if (!IsAreaWithinRoot(normalized, areaRoot)) {
				return normalized;
			}

			string rest = normalized.Substring(areaRoot.Length);
			return rest.Length == 0 ? "/" : rest;
		}

		private static string GetRepositoryTag(string[] tags) {

			string[] repositoryTags = (tags ?? new string[0])
				.Where((tag) => tag != null && tag.Trim().StartsWith(RepositoryTagPrefix, StringComparison.OrdinalIgnoreCase))
				.Select((tag) => tag.Trim().Substring(RepositoryTagPrefix.Length).Trim())
				.Distinct(StringComparer.OrdinalIgnoreCase)
				.ToArray();

			if (repositoryTags.Length > 1) {
				throw new ArgumentException("A card can only have one '" + RepositoryTagPrefix + "' tag (found: " + string.Join(", ", repositoryTags) + ").");
			}

			return repositoryTags.FirstOrDefault();
		}

		private static string[] StripRepositoryTags(string[] tags) {
			return (tags ?? new string[0]).Where(
				(tag) => tag != null && !tag.Trim().StartsWith(RepositoryTagPrefix, StringComparison.OrdinalIgnoreCase)
			).ToArray();
		}

		/// <summary>
		/// Removes the representation from a (copied) card before it is passed to its repository.
		/// </summary>
		private WorkItem Strip(WorkItem entity, GitHubIssuesWorkItemRepository repository) {

			WorkItem result = Copy(entity);

			if (_Mapping == MappingArea) {
				result.ConcernArea = this.StripAreaRoot(result.ConcernArea, repository);
			}
			else if (_Mapping == MappingTag) {
				result.Tags = StripRepositoryTags(result.Tags);
			}

			if (result.AdditionalFields != null) {
				result.AdditionalFields.Remove(RepositoryFieldName);
			}

			return result;
		}

		private Dictionary<string, object> Strip(Dictionary<string, object> fields, GitHubIssuesWorkItemRepository repository) {

			Dictionary<string, object> result = new Dictionary<string, object>();

			foreach (KeyValuePair<string, object> field in fields) {

				if (GitHubIssuesWorkItemRepository.IsField(field.Key, RepositoryFieldName)) {
					continue;
				}

				if (_Mapping == MappingArea && GitHubIssuesWorkItemRepository.IsField(field.Key, nameof(WorkItem.ConcernArea))) {
					result[field.Key] = this.StripAreaRoot(GitHubIssuesWorkItemRepository.ToText(field.Value), repository);
				}
				else if (_Mapping == MappingTag && GitHubIssuesWorkItemRepository.IsField(field.Key, nameof(WorkItem.Tags))) {
					result[field.Key] = StripRepositoryTags(GitHubIssuesWorkItemRepository.ToStringArray(field.Value));
				}
				else {
					result[field.Key] = field.Value;
				}

			}

			return result;
		}

		/// <summary>
		/// The repository of a new card: the represented one, or the only repository (D-GR4); otherwise an error.
		/// </summary>
		private GitHubIssuesWorkItemRepository GetTargetForNewCard(WorkItem entity) {

			GitHubIssuesWorkItemRepository target = this.GetRepresentedRepository(entity);

			if (target != null) {
				return target;
			}

			if (!this.RequiresRepositoryValue) {
				return this.GetRepositories()[0];
			}

			string where;

			if (_Mapping == MappingArea) {
				where = "the area must start with the repository";
			}
			else if (_Mapping == MappingTag) {
				where = "a tag '" + RepositoryTagPrefix + "<repository>' is required";
			}
			else {
				where = "the field 'Repo' is required";
			}

			throw new ArgumentException(
				"Choose the repository of the new card (" + where + "). Valid values: " + string.Join(", ", this.GetRepositoryLabels()) + "."
			);
		}

		#endregion

		#region " Read "

		/// <summary>
		/// The cards of all repositories. Stale-while-revalidate per repository: cached issues (also outdated ones) are
		/// used immediately and refreshed in the background; only repositories without cached issues (first load, after
		/// own writes) are loaded synchronously - in parallel.
		/// </summary>
		private WorkItem[] LoadAll() {

			List<WorkItem[]> parts = new List<WorkItem[]>();
			List<GitHubIssuesWorkItemRepository> toLoad = new List<GitHubIssuesWorkItemRepository>();

			foreach (GitHubIssuesWorkItemRepository repository in this.GetRepositories()) {

				WorkItem[] cached;
				bool isStale;

				if (repository.TryGetCachedItems(out cached, out isStale)) {

					if (isStale) {
						repository.RefreshInBackground();
					}

					parts.Add(this.GetDecorated(repository, cached));
				}
				else {
					toLoad.Add(repository);
				}

			}

			if (toLoad.Count > 0) {

				// the loads run on dedicated threads (throttled); the read waits at most a few seconds - repositories which
				// are not loaded by then are delivered by a later read (the UI reloads while IsLoadingInBackground is true)
				Task[] loads = toLoad.Select((repository) => this.StartLoad(repository)).ToArray();

				try {
					Task.WaitAll(loads, _LoadWaitMilliseconds);
				}
				catch (AggregateException) {
					// failures are traced within the loads
				}

				foreach (GitHubIssuesWorkItemRepository repository in toLoad) {

					WorkItem[] cached;
					bool isStale;

					if (repository.TryGetCachedItems(out cached, out isStale)) {
						parts.Add(this.GetDecorated(repository, cached));
					}

				}

			}

			return parts.SelectMany((part) => part).ToArray();
		}

		/// <summary>
		/// True while repositories are loaded in the background (the first load of the board did not wait for them).
		/// </summary>
		public bool IsLoadingInBackground {
			get {
				return !_RunningLoads.IsEmpty;
			}
		}

		/// <summary>
		/// Loads the issues of a repository on a dedicated thread (one load per repository at a time).
		/// </summary>
		private Task StartLoad(GitHubIssuesWorkItemRepository repository) {

			return _RunningLoads.GetOrAdd(repository, (key) => Task.Factory.StartNew(() => {

				_LoadThrottle.Wait();

				try {
					key.GetAllCachedItems();
				}
				catch (Exception ex) {
					// D-GR8: one repository must not fail the board
					System.Diagnostics.Trace.TraceWarning("Loading the issues of '" + key.Owner + "/" + key.RepositoryName + "' failed: " + ex.Message);
				}
				finally {
					_LoadThrottle.Release();
					Task removed;
					_RunningLoads.TryRemove(key, out removed);
				}

			}, System.Threading.CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default));
		}

		/// <summary>
		/// The decorated cards of a repository (decorated once per delivered issue array).
		/// </summary>
		private WorkItem[] GetDecorated(GitHubIssuesWorkItemRepository repository, WorkItem[] items) {

			KeyValuePair<WorkItem[], WorkItem[]> cached;

			if (_Decorated.TryGetValue(repository, out cached) && ReferenceEquals(cached.Key, items)) {
				return cached.Value;
			}

			WorkItem[] decorated = items.Select((item) => this.Decorate(item, repository)).ToArray();
			_Decorated[repository] = new KeyValuePair<WorkItem[], WorkItem[]>(items, decorated);

			return decorated;
		}

		public string GetOriginIdentity() {
			return "github:" + _ExplicitRepositories[0].Split('/')[0] + "/*";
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

		public WorkItemDiscussionCapabilities GetDiscussionCapabilities() {

			return WorkItemDiscussion.CreateCapabilities(
				true, WorkItemDiscussion.MimetypeMarkdown,
				new string[] { WorkItemDiscussion.MimetypeMarkdown, WorkItemDiscussion.MimetypeHtml }, 65536
			);

		}

		public WorkItemComment[] GetComments(WorkItemIdentity key) {
			return this.ResolveRepositoryForDiscussion(key).GetComments(key);
		}

		public WorkItemComment AddComment(WorkItemIdentity key, string text, string textMimetype) {
			return this.ResolveRepositoryForDiscussion(key).AddComment(key, text, textMimetype);
		}

		private GitHubIssuesWorkItemRepository ResolveRepositoryForDiscussion(WorkItemIdentity key) {

			if (key == null) {
				throw new ArgumentNullException(nameof(key));
			}

			GitHubIssuesWorkItemRepository repository = this.FindByOrigin(key.Origin);

			if (repository == null) {
				throw new InvalidOperationException("The card '" + key.OriginRelatedId + "' does not belong to any repository of this board ('" + key.Origin + "').");
			}

			return repository;
		}

		#endregion

		/// <summary>
		/// Verifies the connection of the selected repositories (throws with all problems).
		/// </summary>
		public void TestConnection() {

			List<string> problems = new List<string>();

			foreach (string fullName in _ExplicitRepositories) {
				try {
					this.AddRepository(fullName).TestConnection();
				}
				catch (Exception ex) when (ex is InvalidOperationException || ex is System.Net.Http.HttpRequestException) {
					problems.Add(fullName + ": " + ex.Message);
				}
			}

			if (problems.Count > 0) {
				throw new InvalidOperationException(string.Join(" | ", problems));
			}

		}

		public WorkItemValidationResult Validate(WorkItem item, bool isNew) {

			WorkItemValidationResult result = WorkItemValidation.ValidateBasics(this, item, isNew);

			if (item == null) {
				return result;
			}

			try {

				if (isNew) {
					this.GetTargetForNewCard(item);
				}
				else {

					GitHubIssuesWorkItemRepository current = this.FindByOrigin(item.Origin);
					GitHubIssuesWorkItemRepository target = this.GetRepresentedRepository(item);

					if (current != null && target != null && !ReferenceEquals(current, target)) {
						this.ValidateMove(current, target);
					}

				}

			}
			catch (Exception ex) when (ex is ArgumentException || ex is InvalidOperationException) {
				result.AddError(this.RepositoryValueFieldName, ex.Message);
			}

			return result;
		}

		public WorkItem[] GetEntities(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {

			// a limit below the number of cards: all repositories are treated equally - tier by tier (in progress, open,
			// closed), round-robin in chunks, the newest first (see WorkItemImportance)
			IEnumerable<IEnumerable<WorkItem>> sources = this.LoadAll()
				.Where((item) => GitHubIssuesWorkItemRepository.Matches(item, filter))
				.GroupBy((item) => item.Origin, StringComparer.OrdinalIgnoreCase)
				.Select((group) => (IEnumerable<WorkItem>)group.ToArray())
				.ToArray();

			List<WorkItem> selected = WorkItemImportance.Select(sources, limit > 0 ? limit + Math.Max(0, skip) : 0);

			return GitHubIssuesWorkItemRepository.SortAndPage(selected, sortedBy, limit, skip);
		}

		public WorkItem[] GetEntitiesBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {
			string[] terms = GitHubIssuesWorkItemRepository.ParseSearchTerms(searchExpression);
			return GitHubIssuesWorkItemRepository.SortAndPage(
				this.LoadAll().Where((item) => GitHubIssuesWorkItemRepository.MatchesSearch(item, terms)), sortedBy, limit, skip
			);
		}

		public WorkItem[] GetEntitiesByKey(WorkItemIdentity[] keysToLoad) {

			List<WorkItem> result = new List<WorkItem>();

			foreach (WorkItemIdentity key in keysToLoad ?? new WorkItemIdentity[0]) {

				GitHubIssuesWorkItemRepository repository = (key == null) ? null : this.FindByOrigin(key.Origin);

				if (repository == null) {
					continue;
				}

				foreach (WorkItem item in repository.GetEntitiesByKey(new WorkItemIdentity[] { key })) {
					if (item != null) {
						result.Add(this.Decorate(item, repository));
					}
				}

			}

			return result.ToArray();
		}

		public Dictionary<string, object>[] GetEntityFields(ExpressionTree filter, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {
			return this.GetEntities(filter, sortedBy, limit, skip).Select((item) => GitHubIssuesWorkItemRepository.ToFieldDictionary(item, includedFieldNames)).ToArray();
		}

		public Dictionary<string, object>[] GetEntityFieldsBySearchExpression(string searchExpression, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {
			return this.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip).Select((item) => GitHubIssuesWorkItemRepository.ToFieldDictionary(item, includedFieldNames)).ToArray();
		}

		public Dictionary<string, object>[] GetEntityFieldsByKey(WorkItemIdentity[] keysToLoad, string[] includedFieldNames) {
			return this.GetEntitiesByKey(keysToLoad).Select((item) => GitHubIssuesWorkItemRepository.ToFieldDictionary(item, includedFieldNames)).ToArray();
		}

		public EntityRef<WorkItemIdentity>[] GetEntityRefs(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {
			return this.GetEntities(filter, sortedBy, limit, skip).Select((item) => GitHubIssuesWorkItemRepository.ToEntityRef(item)).ToArray();
		}

		public EntityRef<WorkItemIdentity>[] GetEntityRefsBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {
			return this.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip).Select((item) => GitHubIssuesWorkItemRepository.ToEntityRef(item)).ToArray();
		}

		public EntityRef<WorkItemIdentity>[] GetEntityRefsByKey(WorkItemIdentity[] keysToLoad) {
			return this.GetEntitiesByKey(keysToLoad).Select((item) => GitHubIssuesWorkItemRepository.ToEntityRef(item)).ToArray();
		}

		public bool ContainsKey(WorkItemIdentity key) {
			GitHubIssuesWorkItemRepository repository = (key == null) ? null : this.FindByOrigin(key.Origin);
			return repository != null && repository.ContainsKey(key);
		}

		public int Count(ExpressionTree filter) {
			return this.LoadAll().Count((item) => GitHubIssuesWorkItemRepository.Matches(item, filter));
		}

		public int CountAll() {
			return this.LoadAll().Length;
		}

		public int CountBySearchExpression(string searchExpression) {
			string[] terms = GitHubIssuesWorkItemRepository.ParseSearchTerms(searchExpression);
			return this.LoadAll().Count((item) => GitHubIssuesWorkItemRepository.MatchesSearch(item, terms));
		}

		#endregion

		#region " Write "

		private void ValidateMove(GitHubIssuesWorkItemRepository current, GitHubIssuesWorkItemRepository target) {

			if (!_AllowMoves) {
				throw new InvalidOperationException("Moving issues between repositories is not enabled for this board.");
			}

			if (!string.Equals(current.Owner, target.Owner, StringComparison.OrdinalIgnoreCase)) {
				throw new InvalidOperationException(
					"GitHub can only transfer issues between repositories of the same owner ('" + current.Owner + "' -> '" + target.Owner + "')."
				);
			}

			GitHubRepositoryInfo currentInfo;
			GitHubRepositoryInfo targetInfo;

			lock (_Sync) {
				_Catalog.TryGetValue(current.Owner + "/" + current.RepositoryName, out currentInfo);
				_Catalog.TryGetValue(target.Owner + "/" + target.RepositoryName, out targetInfo);
			}

			if (currentInfo != null && targetInfo != null && currentInfo.IsPrivate && !targetInfo.IsPrivate) {
				throw new InvalidOperationException("GitHub does not transfer issues from a private into a public repository.");
			}

		}

		/// <summary>
		/// Transfers the issue (GitHub issue transfer) and re-applies its labels within the target (labels which do not
		/// exist there are dropped by GitHub). Returns the new key.
		/// </summary>
		private WorkItemIdentity Move(WorkItemIdentity key, GitHubIssuesWorkItemRepository current, GitHubIssuesWorkItemRepository target) {

			this.ValidateMove(current, target);

			WorkItem original = current.GetEntitiesByKey(new WorkItemIdentity[] { key }).FirstOrDefault();

			if (original == null) {
				throw new InvalidOperationException("The issue #" + key.OriginRelatedId + " does not exist anymore.");
			}

			int number = int.Parse(key.OriginRelatedId, CultureInfo.InvariantCulture);
			int newNumber = current.TransferIssue(number, target.GetRepositoryNodeId());
			target.InvalidateCache();

			WorkItemIdentity newKey = new WorkItemIdentity(target.GetOriginIdentity(), newNumber.ToString(CultureInfo.InvariantCulture));

			Dictionary<string, object> labelFields = new Dictionary<string, object>();
			labelFields[nameof(WorkItem.Origin)] = newKey.Origin;
			labelFields[nameof(WorkItem.OriginRelatedId)] = newKey.OriginRelatedId;
			labelFields[nameof(WorkItem.Tags)] = original.Tags ?? new string[0];
			labelFields[nameof(WorkItem.ConcernArea)] = original.ConcernArea;
			labelFields[nameof(WorkItem.ProgressState)] = original.ProgressState;
			labelFields[nameof(WorkItem.Class)] = original.Class;

			try {
				target.TryUpdateEntityFields(labelFields);
			}
			catch (Exception ex) when (ex is InvalidOperationException || ex is System.Net.Http.HttpRequestException) {
				// the issue is moved - only labels may be missing
				System.Diagnostics.Trace.TraceWarning("Re-applying the labels of the transferred issue #" + newNumber + " failed: " + ex.Message);
			}

			return newKey;
		}

		public Dictionary<string, object> TryUpdateEntityFields(Dictionary<string, object> fields) {

			if (fields == null) {
				throw new ArgumentNullException(nameof(fields));
			}

			WorkItemIdentity key = GitHubIssuesWorkItemRepository.GetKeyFromFields(fields);
			GitHubIssuesWorkItemRepository current = (key == null) ? null : this.FindByOrigin(key.Origin);

			if (current == null) {
				return null;
			}

			bool isGiven;
			GitHubIssuesWorkItemRepository target = this.GetRepresentedRepository(fields, out isGiven);
			Dictionary<string, object> providerFields = this.Strip(fields, target ?? current);
			Dictionary<string, object> result;

			if (target != null && !ReferenceEquals(target, current)) {

				WorkItemIdentity newKey = this.Move(key, current, target);
				providerFields[nameof(WorkItem.Origin)] = newKey.Origin;
				providerFields[nameof(WorkItem.OriginRelatedId)] = newKey.OriginRelatedId;

				result = target.TryUpdateEntityFields(providerFields) ?? new Dictionary<string, object>();
				result[nameof(WorkItem.Origin)] = newKey.Origin;
				result[nameof(WorkItem.OriginRelatedId)] = newKey.OriginRelatedId;
			}
			else {
				result = current.TryUpdateEntityFields(providerFields);
			}

			if (result != null) {
				foreach (KeyValuePair<string, object> field in fields) {
					if (!result.ContainsKey(field.Key)) {
						result[field.Key] = field.Value;
					}
				}
			}

			return result;
		}

		public WorkItem TryUpdateEntity(WorkItem entity) {

			if (entity == null) {
				throw new ArgumentNullException(nameof(entity));
			}

			GitHubIssuesWorkItemRepository current = this.FindByOrigin(entity.Origin);

			if (current == null) {
				return null;
			}

			GitHubIssuesWorkItemRepository target = this.GetRepresentedRepository(entity);
			WorkItem providerEntity = this.Strip(entity, target ?? current);

			if (target != null && !ReferenceEquals(target, current)) {
				WorkItemIdentity newKey = this.Move(entity, current, target);
				providerEntity.Origin = newKey.Origin;
				providerEntity.OriginRelatedId = newKey.OriginRelatedId;
				current = target;
			}

			return this.Decorate(current.TryUpdateEntity(providerEntity), current);
		}

		public WorkItemIdentity TryAddEntity(WorkItem entity) {

			if (entity == null) {
				throw new ArgumentNullException(nameof(entity));
			}

			GitHubIssuesWorkItemRepository target = this.GetTargetForNewCard(entity);

			return target.TryAddEntity(this.Strip(entity, target));
		}

		public WorkItem AddOrUpdateEntity(WorkItem entity) {

			if (entity == null) {
				throw new ArgumentNullException(nameof(entity));
			}

			if (!string.IsNullOrEmpty(entity.OriginRelatedId) && this.ContainsKey(entity)) {

				WorkItem updated = this.TryUpdateEntity(entity);

				if (updated != null) {
					return updated;
				}

			}

			WorkItemIdentity newKey = this.TryAddEntity(entity);

			return this.GetEntitiesByKey(new WorkItemIdentity[] { newKey }).FirstOrDefault();
		}

		public Dictionary<string, object> AddOrUpdateEntityFields(Dictionary<string, object> fields) {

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

			lock (_Sync) {

				foreach (GitHubIssuesWorkItemRepository repository in _Repositories.Values) {
					repository.Dispose();
				}

				_Repositories.Clear();
			}

		}

	}

}
