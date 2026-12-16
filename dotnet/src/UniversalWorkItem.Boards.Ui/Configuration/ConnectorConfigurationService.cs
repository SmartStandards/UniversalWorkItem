using Collaboration.WorkTracking.Connectors.AzureDevOps;
using Collaboration.WorkTracking.Connectors.FileBased;
using Collaboration.WorkTracking.Connectors.GitHubIssues;
using Collaboration.WorkTracking.Connectors.Trello;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Connector configuration (the board setup), exposed to the configuration UI via UJMW.
  /// Secrets are write-only: they are never returned to the caller.
  /// </summary>
  public interface IConnectorConfigurationService {

    /// <summary>
    /// Lists the configured connector boards (secrets masked).
    /// </summary>
    ConnectorConfigurationDto[] GetConnectorConfigurations();

    /// <summary>
    /// Verifies the given settings by connecting to the target system (nothing is saved).
    /// Returns an empty string on success, otherwise the error message.
    /// </summary>
    string TestConnectorConfiguration(ConnectorConfigurationDto configuration);

    /// <summary>
    /// Adds or updates a connector board and (re-)registers it immediately. Returns the board id.
    /// </summary>
    string SaveConnectorConfiguration(ConnectorConfigurationDto configuration);

    /// <summary>
    /// Removes a connector board.
    /// </summary>
    bool DeleteConnectorConfiguration(string boardId);

    /// <summary>
    /// Moves a connector board one position up (-1) or down (+1) in the configuration list.
    /// </summary>
    bool MoveConnectorConfiguration(string boardId, int direction);

    /// <summary>
    /// Discovers the additional fields of the connected system (e.g. Azure DevOps custom fields) and returns them as
    /// field schema JSON, which can be used as starting point for an own field schema overlay.
    /// </summary>
    string DiscoverFieldSchema(ConnectorConfigurationDto configuration);

    /// <summary>
    /// Returns the effective fields (discovered fields + field schema overlay) of the given (unsaved) settings,
    /// including the 'IsPromoted' flag according to 'PromotedFieldNames'. Used to offer the fields for promotion.
    /// </summary>
    BoardFieldDefinition[] GetFieldDefinitions(ConnectorConfigurationDto configuration);

    /// <summary>
    /// AzureDevOps: returns the teams of the project of the given (unsaved) settings. Selecting a team offers the
    /// columns of its Kanban board (e.g. 'Signed-Off') as field 'TeamBoard.Column'.
    /// </summary>
    string[] GetTeams(ConnectorConfigurationDto configuration);

    /// <summary>
    /// GitHub: lists the repositories which are visible to the token of the given (unsaved) settings (incl. private ones).
    /// </summary>
    GitHubRepositoryInfo[] GetGitHubRepositories(ConnectorConfigurationDto configuration);

    /// <summary>
    /// Trello: returns the url of the Trello authorization page for the API key of the given (unsaved) settings
    /// (scope 'read,write', or 'read' for read-only boards). Without 'returnUrl' Trello shows the token to be copied;
    /// with 'returnUrl' (absolute http(s) url whose origin is an 'Allowed origin' of the key) Trello redirects to it
    /// and appends '#token=...'.
    /// </summary>
    string GetTrelloAuthorizeUrl(ConnectorConfigurationDto configuration, string returnUrl);

    /// <summary>
    /// Trello: verifies API key and token of the given (unsaved) settings without requiring a board. Returns the
    /// member and the accessible boards, or a diagnosis with concrete hints (never throws for invalid credentials).
    /// </summary>
    TrelloCredentialCheckResult CheckTrelloCredentials(ConnectorConfigurationDto configuration);

    /// <summary>
    /// Validates the given (unsaved) routing table against the given source boards without saving anything.
    /// Used by the configuration UI for a live validation while editing.
    /// </summary>
    RoutingTableValidationResultDto ValidateRoutingDefinition(RoutingFieldDefinition routingDefinition, string[] sourceBoardIds);

    /// <summary>
    /// Returns the work item types (classes) which are available for the given (unsaved) settings - stable per board:
    /// single-source boards: the persisted known types of the board merged with the currently discovered ones
    /// (including the types hidden on this board, so they can be shown again); multi-source boards: the union of the
    /// available types of the selected source boards WITHOUT the types hidden on the respective source board
    /// (cards of those types are not available on the multi-source board at all).
    /// </summary>
    string[] GetWorkItemClasses(ConnectorConfigurationDto configuration);

  }

  /// <summary>
  /// The (serializable) result of <see cref="IConnectorConfigurationService.ValidateRoutingDefinition"/>.
  /// </summary>
  public class RoutingTableValidationResultDto {

    private string[] _Errors = new string[0];
    private string[] _Warnings = new string[0];

    /// <summary>
    /// Errors which make the routing table invalid (it cannot be saved).
    /// </summary>
    public string[] Errors {
      get {
        return _Errors;
      }
      set {

        if (value == null) {
          value = new string[0];
        }

        _Errors = value;
      }
    }

    /// <summary>
    /// Hints at possible runtime ambiguities (the table can be saved).
    /// </summary>
    public string[] Warnings {
      get {
        return _Warnings;
      }
      set {

        if (value == null) {
          value = new string[0];
        }

        _Warnings = value;
      }
    }

  }

  /// <summary>
  /// Default implementation on top of the <see cref="ConnectorConfigurationStore"/> and the <see cref="BoardRegistry"/>.
  /// </summary>
  public class ConnectorConfigurationService : IConnectorConfigurationService {

    private const int _MaxSampledCards = 2000;
    private const int _ClassDiscoveryWaitMilliseconds = 4000;

    private readonly ConnectorConfigurationStore _Store;
    private readonly BoardRegistry _Registry;
    private readonly BoardMetadataStore _MetadataStore;

    public ConnectorConfigurationService(ConnectorConfigurationStore store, BoardRegistry registry, BoardMetadataStore metadataStore) {

      if (store == null) {
        throw new ArgumentNullException(nameof(store));
      }

      if (registry == null) {
        throw new ArgumentNullException(nameof(registry));
      }

      if (metadataStore == null) {
        throw new ArgumentNullException(nameof(metadataStore));
      }

      _Store = store;
      _Registry = registry;
      _MetadataStore = metadataStore;
    }

    /// <summary>
    /// Registers all stored connector boards. Boards whose connector cannot be created are skipped
    /// (the returned messages describe the problems).
    /// </summary>
    public static string[] RegisterStoredBoards(ConnectorConfigurationStore store, BoardRegistry registry, BoardMetadataStore metadataStore) {

      List<string> problems = new List<string>();
      ConnectorConfiguration[] all = store.LoadAll();

      // single-source boards first, then the multi-source boards which combine them
      IEnumerable<ConnectorConfiguration> ordered = all.OrderBy((configuration) => IsComposite(configuration) ? 1 : 0);

      foreach (ConnectorConfiguration configuration in ordered) {

        try {
          RegisterBoard(registry, metadataStore, configuration, all);
        }
        catch (ArgumentException ex) {
          problems.Add("Board '" + configuration.BoardId + "': " + ex.Message);
        }
        catch (InvalidOperationException ex) {
          problems.Add("Board '" + configuration.BoardId + "': " + ex.Message);
        }

      }

      return problems.ToArray();
    }

    /// <summary>
    /// True, if the given configuration describes a multi-source board.
    /// </summary>
    internal static bool IsComposite(ConnectorConfiguration configuration) {

      return string.Equals(configuration.ConnectorType, ConnectorTypes.Composite, StringComparison.OrdinalIgnoreCase);

    }

		/// <summary>
		/// Lists the configured connector boards (secrets masked).
		/// </summary>
		public ConnectorConfigurationDto[] GetConnectorConfigurations() {

			List<ConnectorConfigurationDto> result = new List<ConnectorConfigurationDto>();

			foreach (ConnectorConfiguration configuration in _Store.LoadAll()) {

				ConnectorConfigurationDto dto = new ConnectorConfigurationDto();
				dto.BoardId = configuration.BoardId;
				dto.Title = configuration.Title;
				dto.ConnectorType = configuration.ConnectorType;
				dto.Owner = configuration.Owner;
				dto.RepositoryName = configuration.RepositoryName;
				dto.ServerUrl = configuration.ServerUrl;
				dto.ProjectName = configuration.ProjectName;
				dto.WorkItemType = configuration.WorkItemType;
				dto.TeamName = configuration.TeamName;
				dto.TrelloListMapping = TrelloWorkItemRepository.NormalizeListMapping(configuration.TrelloListMapping);
				dto.ClassLabelMappings = GitHubClassLabelMapping.GetEffective(configuration.ClassLabelMappings);
				dto.GitHubRepositories = GetGitHubRepositoryNames(configuration);
				dto.GitHubRepositoryAreaMappings = GitHubRepositoryAreaMapping.Normalize(
					configuration.GitHubRepositoryAreaMappings, dto.GitHubRepositories
				);
				dto.GitHubExcludedRepositories = GitHubMultiRepositoryWorkItemRepository.NormalizeRepositoryNames(configuration.GitHubExcludedRepositories);
				dto.GitHubAutoIncludeRepositories = configuration.GitHubAutoIncludeRepositories;
				dto.GitHubRepositoryMapping = GitHubMultiRepositoryWorkItemRepository.NormalizeMapping(configuration.GitHubRepositoryMapping);
				dto.GitHubAllowRepositoryMoves = configuration.GitHubAllowRepositoryMoves;
				dto.GitHubClosedIssueDays = configuration.GitHubClosedIssueDays;
				dto.ExternalBoardId = configuration.ExternalBoardId;
				dto.DirectoryPath = configuration.DirectoryPath;
				dto.IsReadOnly = configuration.IsReadOnly;
				dto.MaxIssues = configuration.MaxIssues;
				dto.AccessToken = string.Empty;
				dto.HasAccessToken = !string.IsNullOrEmpty(configuration.AccessToken);
				dto.ApiKey = string.Empty;
				dto.HasApiKey = !string.IsNullOrEmpty(configuration.ApiKey);
				dto.AllowFullTextApproximation = configuration.AllowFullTextApproximation;
				dto.ClearableFieldNames = NormalizeFieldNames(configuration.ClearableFieldNames);
				dto.FieldSchemaJson = Trim(configuration.FieldSchemaJson);
				dto.PromotedFieldNames = GetEffectivePromotedFieldNames(configuration);
				dto.HiddenWorkItemClasses = NormalizeFieldNames(configuration.HiddenWorkItemClasses);
				dto.KnownWorkItemClasses = NormalizeFieldNames(configuration.KnownWorkItemClasses);
				dto.TagSemantics = BoardTagSemantics.Normalize(configuration.TagSemantics);
				dto.IconName = Trim(configuration.IconName);
				dto.Color = Trim(configuration.Color);
				dto.SourceBoardIds = NormalizeFieldNames(configuration.SourceBoardIds);
				dto.DefaultSourceBoardId = Trim(configuration.DefaultSourceBoardId);
				dto.AllowCrossSourceMoves = configuration.AllowCrossSourceMoves;
				dto.IsHiddenInNavigation = configuration.IsHiddenInNavigation;
				dto.FieldLayout = GetEffectiveFieldLayout(configuration);
				dto.WorkItemClassColors = BoardColorMapping.Normalize(configuration.WorkItemClassColors);
				dto.SourceBasedCardColors = configuration.SourceBasedCardColors;
				dto.SourceColors = BoardColorMapping.Normalize(configuration.SourceColors);
				dto.TagColors = BoardColorMapping.Normalize(configuration.TagColors);

				if (configuration.RoutingDefinition != null) {
					dto.RoutingDefinition = configuration.RoutingDefinition.Clone();
				}

				result.Add(dto);
			}

			return result.ToArray();
		}

		/// <summary>
		/// Verifies the given settings by connecting to the target system (nothing is saved).
		/// </summary>
		public string TestConnectorConfiguration(ConnectorConfigurationDto configuration) {

			try {

				ConnectorConfiguration effective = this.Merge(configuration);
				IWorkItemRepository repository = CreateRepository(effective, _Store.LoadAll(), _MetadataStore);

				try {
					TestRepository(repository);
				}
				finally {

					IDisposable disposable = repository as IDisposable;

					if (disposable != null) {
						disposable.Dispose();
					}

				}

				return string.Empty;
			}
			catch (ArgumentException ex) {
				return ex.Message;
			}
			catch (InvalidOperationException ex) {
				return ex.Message;
			}
			catch (System.Net.Http.HttpRequestException ex) {
				return "The target system is not reachable: " + ex.Message;
			}
			catch (System.IO.IOException ex) {
				return "The directory is not accessible: " + ex.Message;
			}
			catch (UnauthorizedAccessException ex) {
				return "Access denied: " + ex.Message;
			}
			catch (UriFormatException ex) {
				return "Invalid url: " + ex.Message;
			}
			catch (Newtonsoft.Json.JsonException ex) {
				return "Unexpected response: " + ex.Message;
			}

		}

		/// <summary>
		/// Validates the given (unsaved) routing table against the given source boards without saving anything.
		/// </summary>
		public RoutingTableValidationResultDto ValidateRoutingDefinition(RoutingFieldDefinition routingDefinition, string[] sourceBoardIds) {

			RoutingTableValidationResult validation = RoutingTableValidator.Validate(routingDefinition, NormalizeFieldNames(sourceBoardIds));

			RoutingTableValidationResultDto result = new RoutingTableValidationResultDto();
			result.Errors = validation.Errors;
			result.Warnings = validation.Warnings;

			return result;
		}

		/// <summary>
		/// Adds or updates a connector board and (re-)registers it immediately.
		/// </summary>
		public string SaveConnectorConfiguration(ConnectorConfigurationDto configuration) {

			ConnectorConfiguration effective = this.Merge(configuration);

			if (IsGitHubMultiRepository(effective)) {
				foreach (ConnectorConfiguration composite in _Store.LoadAll()) {
					if (IsComposite(composite) && ReferencesSource(composite, effective.BoardId)) {
						throw new ArgumentException(
							"The board is a source of the multi-source board '" + composite.Title + "' - it can only have one repository " +
							"(without automatic inclusion) as long as it is used there."
						);
					}
				}
			}

			List<ConnectorConfiguration> all = _Store.LoadAll().Where(
				(candidate) => !string.Equals(candidate.BoardId, effective.BoardId, StringComparison.OrdinalIgnoreCase)
			).ToList();
			all.Add(effective);

			RegisterBoard(_Registry, _MetadataStore, effective, all.ToArray());
			_Store.Save(effective);

			// multi-source boards which combine this board are rebuilt (they hold own instances of the source connectors)
			foreach (ConnectorConfiguration composite in all) {

				if (IsComposite(composite) && ReferencesSource(composite, effective.BoardId)) {
					RegisterBoard(_Registry, _MetadataStore, composite, all.ToArray());
				}

			}

			return effective.BoardId;
		}

		/// <summary>
		/// Removes a connector board. Boards which are still combined by a multi-source board cannot be removed.
		/// </summary>
		public bool DeleteConnectorConfiguration(string boardId) {

			foreach (ConnectorConfiguration composite in _Store.LoadAll()) {

				if (IsComposite(composite) && ReferencesSource(composite, boardId)) {
					throw new InvalidOperationException(
						"The board '" + boardId + "' is a source of the multi-source board '" + composite.Title + "' - remove it there first."
					);
				}

			}

			bool deleted = _Store.Delete(boardId);

			if (deleted) {
				_Registry.Unregister(boardId);
			}

			return deleted;
		}

		public bool MoveConnectorConfiguration(string boardId, int direction) {

			return _Store.Move(boardId, direction);
		}

		/// <summary>
		/// Combines the settings of the UI with the stored ones (secrets are write-only, see <see cref="ConnectorConfigurationDto"/>)
		/// and validates the connector specific settings.
		/// </summary>
		private ConnectorConfiguration Merge(ConnectorConfigurationDto dto) {

			if (dto == null) {
				throw new ArgumentException("No configuration was provided.");
			}

			string connectorType = NormalizeConnectorType(dto.ConnectorType);

			ConnectorConfiguration result = new ConnectorConfiguration();
			result.ConnectorType = connectorType;
			result.IsReadOnly = dto.IsReadOnly;
			result.MaxIssues = dto.MaxIssues;

			if (result.MaxIssues <= 0) {
				result.MaxIssues = 500;
			}

			string defaultTitle;
			string boardIdSeed;

			if (connectorType == ConnectorTypes.GitHubIssues) {

				result.ClassLabelMappings = (dto.ClassLabelMappings == null) ? null : GitHubClassLabelMapping.Normalize(dto.ClassLabelMappings);

				// the selected repositories (legacy: owner + repository name)
				string[] repositories = GitHubMultiRepositoryWorkItemRepository.NormalizeRepositoryNames(dto.GitHubRepositories);

				if (repositories.Length == 0 && Trim(dto.Owner).Length > 0 && Trim(dto.RepositoryName).Length > 0) {
					repositories = new string[] { Trim(dto.Owner) + "/" + Trim(dto.RepositoryName) };
				}

				if (repositories.Length == 0) {
					throw new ArgumentException("Select at least one repository (or enter owner and repository).");
				}

				result.GitHubRepositories = repositories;
				result.GitHubRepositoryAreaMappings = GitHubRepositoryAreaMapping.Normalize(dto.GitHubRepositoryAreaMappings, repositories);
				result.GitHubExcludedRepositories = GitHubMultiRepositoryWorkItemRepository.NormalizeRepositoryNames(dto.GitHubExcludedRepositories);
				result.GitHubAutoIncludeRepositories = dto.GitHubAutoIncludeRepositories;
				result.GitHubRepositoryMapping = GitHubMultiRepositoryWorkItemRepository.NormalizeMapping(dto.GitHubRepositoryMapping);
				result.GitHubAllowRepositoryMoves = dto.GitHubAllowRepositoryMoves;
				result.GitHubClosedIssueDays = Math.Max(0, dto.GitHubClosedIssueDays);

				// the first repository stays in the legacy fields (board id, descriptions)
				result.Owner = repositories[0].Split('/')[0];
				result.RepositoryName = repositories[0].Split('/')[1];

				if (repositories.Length == 1) {
					defaultTitle = "GitHub: " + result.Owner + "/" + result.RepositoryName;
					boardIdSeed = "github-" + result.Owner + "-" + result.RepositoryName;
				}
				else {
					defaultTitle = "GitHub: " + repositories.Length + " repositories";
					boardIdSeed = "github-" + result.Owner + "-repositories";
				}
			}
			else if (connectorType == ConnectorTypes.AzureDevOps) {

				result.ServerUrl = Trim(dto.ServerUrl).TrimEnd('/');
				result.ProjectName = Trim(dto.ProjectName).Trim('/');
				result.WorkItemType = Trim(dto.WorkItemType);
				result.TeamName = Trim(dto.TeamName);

				if (result.ServerUrl.Length == 0 || result.ProjectName.Length == 0) {
					throw new ArgumentException("Organization url and project must be specified.");
				}

				Uri serverUri;

				if (!Uri.TryCreate(result.ServerUrl, UriKind.Absolute, out serverUri) || (serverUri.Scheme != Uri.UriSchemeHttps && serverUri.Scheme != Uri.UriSchemeHttp)) {
					throw new ArgumentException("The organization url must be an absolute http(s) url (e.g. 'https://dev.azure.com/MyOrg').");
				}

				if (result.WorkItemType.Length == 0) {
					result.WorkItemType = "Task";
				}

				defaultTitle = "Azure DevOps: " + result.ProjectName;
				boardIdSeed = "ado-" + GetLastUrlSegment(serverUri) + "-" + result.ProjectName;
			}
			else if (connectorType == ConnectorTypes.Trello) {

				result.ExternalBoardId = TrelloWorkItemRepository.NormalizeBoardId(dto.ExternalBoardId);
				result.TrelloListMapping = TrelloWorkItemRepository.NormalizeListMapping(dto.TrelloListMapping);

				if (result.ExternalBoardId.Length == 0) {
					throw new ArgumentException("The Trello board (id, short link or url) must be specified.");
				}

				defaultTitle = "Trello: " + result.ExternalBoardId;
				boardIdSeed = "trello-" + result.ExternalBoardId;
			}
			else if (connectorType == ConnectorTypes.Composite) {

				result.SourceBoardIds = NormalizeFieldNames(dto.SourceBoardIds);
				result.DefaultSourceBoardId = Trim(dto.DefaultSourceBoardId);
				result.AllowCrossSourceMoves = dto.AllowCrossSourceMoves;

				if (dto.RoutingDefinition != null) {
					result.SourceBoardIds = dto.RoutingDefinition.GetSourceBoardIds();
				}

				if (result.SourceBoardIds.Length == 0) {
					throw new ArgumentException("At least one source board must be selected.");
				}

				defaultTitle = "Multi-source board";
				boardIdSeed = "multi-" + Trim(dto.Title);

				if (Trim(dto.Title).Length == 0) {
					boardIdSeed = "multi-board";
				}

			}
			else {

				result.DirectoryPath = Trim(dto.DirectoryPath);

				if (result.DirectoryPath.Length == 0) {
					throw new ArgumentException("The directory must be specified.");
				}

				string fullPath = System.IO.Path.GetFullPath(Environment.ExpandEnvironmentVariables(result.DirectoryPath));
				string directoryName = System.IO.Path.GetFileName(fullPath.TrimEnd(System.IO.Path.DirectorySeparatorChar, System.IO.Path.AltDirectorySeparatorChar));

				defaultTitle = "Files: " + directoryName;
				boardIdSeed = "files-" + directoryName;
			}

			string boardId = Trim(dto.BoardId);

			if (boardId.Length == 0) {
				boardId = BuildBoardId(boardIdSeed);
			}

			result.BoardId = boardId;

			if (connectorType == ConnectorTypes.Composite) {
				this.ValidateSources(result);
			}

			ConnectorConfiguration stored = this.FindStored(boardId);

			if (stored != null && !string.Equals(stored.ConnectorType, connectorType, StringComparison.OrdinalIgnoreCase)) {
				// never reuse secrets of another connector type
				stored = null;
			}

			result.Title = Trim(dto.Title);

			if (result.Title.Length == 0) {
				result.Title = defaultTitle;
			}

			result.AccessToken = MergeSecret(dto.AccessToken, dto.RemoveAccessToken, stored, false);
			result.ApiKey = MergeSecret(dto.ApiKey, false, stored, true);

			if (connectorType == ConnectorTypes.AzureDevOps && result.AccessToken.Length == 0) {
				throw new ArgumentException("A personal access token is required for Azure DevOps.");
			}

			if (connectorType == ConnectorTypes.Trello && (result.AccessToken.Length == 0 || result.ApiKey.Length == 0)) {
				throw new ArgumentException("API key and token are required for Trello.");
			}

			if (connectorType != ConnectorTypes.Trello) {
				result.ApiKey = string.Empty;
			}

			if (connectorType == ConnectorTypes.FileSystem || connectorType == ConnectorTypes.Composite) {
				result.AccessToken = string.Empty;
			}

			if (connectorType == ConnectorTypes.AzureDevOps) {
				result.AllowFullTextApproximation = dto.AllowFullTextApproximation;
				result.ClearableFieldNames = NormalizeFieldNames(dto.ClearableFieldNames);
			}
			else {
				result.AllowFullTextApproximation = false;
				result.ClearableFieldNames = new string[0];
			}

			result.FieldSchemaJson = Trim(dto.FieldSchemaJson);
			result.PromotedFieldNames = NormalizeFieldNames(dto.PromotedFieldNames);
			result.HiddenWorkItemClasses = NormalizeFieldNames(dto.HiddenWorkItemClasses);

			// the known types of a single-source board only grow (stable type selection); multi-source boards derive them from their sources
			if (connectorType == ConnectorTypes.Composite) {
				result.KnownWorkItemClasses = new string[0];
			}
			else {

				List<string> knownClasses = new List<string>(NormalizeFieldNames(dto.KnownWorkItemClasses));

				if (stored != null) {
					knownClasses.AddRange(NormalizeFieldNames(stored.KnownWorkItemClasses));
				}

				result.KnownWorkItemClasses = SortClasses(knownClasses);
			}

			result.TagSemantics = BoardTagSemantics.Normalize(dto.TagSemantics);
			result.IconName = Trim(dto.IconName);
			result.Color = Trim(dto.Color);
			result.IsHiddenInNavigation = dto.IsHiddenInNavigation;
			result.WorkItemClassColors = BoardColorMapping.Normalize(dto.WorkItemClassColors);
			result.TagColors = BoardColorMapping.Normalize(dto.TagColors);

			if (connectorType == ConnectorTypes.Composite) {
				result.SourceBasedCardColors = dto.SourceBasedCardColors;
				result.SourceColors = BoardColorMapping.Normalize(dto.SourceColors);
			}
			else {
				result.SourceBasedCardColors = false;
				result.SourceColors = new BoardColorMapping[0];
			}

			// the layout and the promoted fields are kept in sync (every promoted field has a layout entry)
			result.FieldLayout = BoardFieldLayoutEntry.Normalize(dto.FieldLayout);
			result.FieldLayout = GetEffectiveFieldLayout(result);
			result.PromotedFieldNames = result.FieldLayout
				.Where((entry) => !BoardStandardFields.IsStandardFieldName(entry.FieldName))
				.Select((entry) => entry.FieldName)
				.ToArray();

			if (connectorType == ConnectorTypes.Composite && dto.RoutingDefinition != null) {

				RoutingFieldDefinition routingDefinition = dto.RoutingDefinition.Clone();

				// the routing table determines the source connections
				result.SourceBoardIds = routingDefinition.GetSourceBoardIds();
				result.RoutingDefinition = routingDefinition;

				this.ValidateSources(result);
				RoutingTableValidator.Validate(routingDefinition, result.SourceBoardIds).ThrowIfInvalid();

				ConnectorConfiguration previous = this.FindStored(boardId);

				if (previous != null && previous.RoutingDefinition != null) {
					routingDefinition.ConfigurationVersion = previous.RoutingDefinition.ConfigurationVersion + 1;
				}

			}

			// validates the overlay
			BoardFieldSchema.Parse(result.FieldSchemaJson);

			return result;
		}

		/// <summary>
		/// Discovers the additional fields of the connected system and returns them as field schema JSON.
		/// </summary>
		public string DiscoverFieldSchema(ConnectorConfigurationDto configuration) {

			ConnectorConfiguration effective = this.Merge(configuration);
			IWorkItemRepository repository = CreateRepository(effective, _Store.LoadAll(), _MetadataStore);

			try {
				return BoardFieldSchema.CreateTemplateJson(DiscoverFields(repository));
			}
			finally {

				IDisposable disposable = repository as IDisposable;

				if (disposable != null) {
					disposable.Dispose();
				}

			}

		}

		/// <summary>
		/// Returns the effective fields of the given settings (discovered fields + overlay, promotion applied).
		/// </summary>
		public BoardFieldDefinition[] GetFieldDefinitions(ConnectorConfigurationDto configuration) {

			ConnectorConfiguration effective = this.Merge(configuration);
			ConnectorConfiguration[] all = _Store.LoadAll();
			IWorkItemRepository repository = CreateRepository(effective, all, _MetadataStore);

			try {

				BoardFieldSchemaProvider provider = new BoardFieldSchemaProvider(
					() => DiscoverFields(repository), BoardFieldSchema.Parse(effective.FieldSchemaJson), effective.PromotedFieldNames,
					GetFullTextFieldNames(effective, all), CanSearchLongTexts(effective, all)
				);

				return provider.GetFieldDefinitions();
			}
			finally {

				IDisposable disposable = repository as IDisposable;

				if (disposable != null) {
					disposable.Dispose();
				}

			}

		}

		/// <summary>
		/// AzureDevOps: returns the teams of the project (empty for all other connectors).
		/// </summary>
		public string[] GetTeams(ConnectorConfigurationDto configuration) {

			ConnectorConfiguration effective = this.Merge(configuration);

			if (effective.ConnectorType != ConnectorTypes.AzureDevOps) {
				return new string[0];
			}

			IWorkItemRepository repository = CreateRepository(effective);

			try {

				AzureDevOpsWorkItemRepository azureDevOpsRepository = repository as AzureDevOpsWorkItemRepository;

				if (azureDevOpsRepository == null) {
					return new string[0];
				}

				return azureDevOpsRepository.GetTeamNames();
			}
			finally {

				IDisposable disposable = repository as IDisposable;

				if (disposable != null) {
					disposable.Dispose();
				}

			}

		}

		/// <summary>
		/// GitHub: the repositories visible to the token of the given (unsaved) settings (see <see cref="IConnectorConfigurationService.GetGitHubRepositories"/>).
		/// </summary>
		public GitHubRepositoryInfo[] GetGitHubRepositories(ConnectorConfigurationDto configuration) {

			if (configuration == null) {
				throw new ArgumentException("No configuration was provided.");
			}

			ConnectorConfiguration stored = null;

			if (Trim(configuration.BoardId).Length > 0) {

				stored = this.FindStored(Trim(configuration.BoardId));

				if (stored != null && !string.Equals(stored.ConnectorType, ConnectorTypes.GitHubIssues, StringComparison.OrdinalIgnoreCase)) {
					stored = null;
				}

			}

			string token = MergeSecret(configuration.AccessToken, false, stored, false);

			if (token.Length == 0) {
				throw new ArgumentException("Enter the personal access token first - without token only public repositories can be added by name.");
			}

			return GitHubMultiRepositoryWorkItemRepository.ListRepositories(token);
		}

		/// <summary>
		/// Trello: the url of the authorization page (see <see cref="IConnectorConfigurationService.GetTrelloAuthorizeUrl"/>).
		/// </summary>
		public string GetTrelloAuthorizeUrl(ConnectorConfigurationDto configuration, string returnUrl) {

			string apiKey;
			string token;
			this.ResolveTrelloCredentials(configuration, out apiKey, out token);

			if (apiKey.Length == 0) {
				throw new ArgumentException("Enter the API key of your Power-Up first (step 2).");
			}

			return TrelloAuthorization.BuildAuthorizeUrl(apiKey, "UWI Board", !configuration.IsReadOnly, returnUrl);
		}

		/// <summary>
		/// Trello: verifies API key and token (see <see cref="IConnectorConfigurationService.CheckTrelloCredentials"/>).
		/// </summary>
		public TrelloCredentialCheckResult CheckTrelloCredentials(ConnectorConfigurationDto configuration) {

			string apiKey;
			string token;
			this.ResolveTrelloCredentials(configuration, out apiKey, out token);

			return TrelloAuthorization.CheckCredentials(apiKey, token);
		}

		/// <summary>
		/// Trello: the entered API key / token, or the stored ones of the board if nothing was entered.
		/// </summary>
		private void ResolveTrelloCredentials(ConnectorConfigurationDto configuration, out string apiKey, out string token) {

			if (configuration == null) {
				throw new ArgumentException("No configuration was provided.");
			}

			ConnectorConfiguration stored = null;

			if (Trim(configuration.BoardId).Length > 0) {

				stored = this.FindStored(Trim(configuration.BoardId));

				if (stored != null && !string.Equals(stored.ConnectorType, ConnectorTypes.Trello, StringComparison.OrdinalIgnoreCase)) {
					stored = null;
				}

			}

			apiKey = MergeSecret(configuration.ApiKey, false, stored, true);
			token = MergeSecret(configuration.AccessToken, false, stored, false);
		}

		/// <summary>
		/// Returns the available work item types of the given settings (see <see cref="IConnectorConfigurationService.GetWorkItemClasses"/>).
		/// </summary>
		public string[] GetWorkItemClasses(ConnectorConfigurationDto configuration) {

			ConnectorConfiguration effective = this.Merge(configuration);

			if (!IsComposite(effective)) {
				return this.GetKnownWorkItemClasses(effective);
			}

			ConnectorConfiguration[] all = _Store.LoadAll();
			List<string> result = new List<string>();

			foreach (string sourceBoardId in NormalizeFieldNames(effective.SourceBoardIds)) {

				ConnectorConfiguration source = FindSource(all, sourceBoardId, effective.BoardId);

				// types hidden on the source board are not available on the multi-source board at all
				result.AddRange(GetAvailableWorkItemClasses(this.GetKnownWorkItemClasses(source), source.HiddenWorkItemClasses));
			}

			return SortClasses(result);
		}

		/// <summary>
		/// Removes the hidden work item types from the given known types.
		/// </summary>
		internal static string[] GetAvailableWorkItemClasses(string[] knownWorkItemClasses, string[] hiddenWorkItemClasses) {

			HashSet<string> hidden = new HashSet<string>(NormalizeFieldNames(hiddenWorkItemClasses), StringComparer.OrdinalIgnoreCase);

			return NormalizeFieldNames(knownWorkItemClasses).Where((workItemClass) => !hidden.Contains(workItemClass)).ToArray();
		}

		/// <summary>
		/// Single-source board: merges the persisted known types with the currently discovered types (including the
		/// types hidden on this board) and persists the grown list for an already stored board. If the connected system
		/// is not reachable, the persisted list is returned.
		/// </summary>
		private string[] GetKnownWorkItemClasses(ConnectorConfiguration configuration) {

			List<string> classes = new List<string>(NormalizeFieldNames(configuration.KnownWorkItemClasses));
			ConnectorConfiguration stored = null;

			if (Trim(configuration.BoardId).Length > 0) {
				stored = this.FindStored(configuration.BoardId);
			}

			if (stored != null && IsComposite(stored)) {
				stored = null;
			}

			if (stored != null) {
				classes.AddRange(NormalizeFieldNames(stored.KnownWorkItemClasses));
			}

			// the discovery may take long (many sources) - it runs on a dedicated thread and the dialog waits at most a few
			// seconds; the persisted list keeps the type selection stable meanwhile (a later call delivers the rest)
			string boardIdForTrace = configuration.BoardId;
			System.Threading.Tasks.Task<string[]> discovery = System.Threading.Tasks.Task.Factory.StartNew(() => {

				try {

					IWorkItemRepository repository = CreateRepository(configuration);

					try {
						return DiscoverWorkItemClasses(repository, CreateCatalogProvider(repository));
					}
					finally {

						IDisposable disposable = repository as IDisposable;

						if (disposable != null) {
							disposable.Dispose();
						}

					}

				}
				catch (Exception ex) {
					System.Diagnostics.Trace.TraceWarning("Discovering the work item types of board '" + boardIdForTrace + "' failed: " + ex.Message);
					return new string[0];
				}

			}, System.Threading.CancellationToken.None, System.Threading.Tasks.TaskCreationOptions.LongRunning, System.Threading.Tasks.TaskScheduler.Default);

			if (discovery.Wait(_ClassDiscoveryWaitMilliseconds)) {
				classes.AddRange(discovery.Result);
			}

			// GitHub: the configured (label derived) types are always known, even before an issue carries the label
			classes.AddRange(GetConfiguredWorkItemClasses(configuration));

			string[] known = SortClasses(classes);

			if (stored != null && known.Length > NormalizeFieldNames(stored.KnownWorkItemClasses).Length) {
				stored.KnownWorkItemClasses = known;
				_Store.Save(stored);
			}

			return known;
		}

		/// <summary>
		/// Discovers the work item types of the given (unscoped) provider repository: the types published by the catalog
		/// provider (if any) plus the types of a sample of the cards.
		/// </summary>
		internal static string[] DiscoverWorkItemClasses(IWorkItemRepository repository, IBoardCatalogProvider catalogProvider) {

			List<string> result = new List<string>();

			if (catalogProvider != null) {

				BoardCatalog catalog = catalogProvider.GetCatalog();

				if (catalog != null && catalog.WorkItemClasses != null) {
					result.AddRange(catalog.WorkItemClasses.Where((entry) => entry != null).Select((entry) => entry.Value));
				}

			}

			WorkItem[] items = repository.GetEntities(System.Data.Fuse.ExpressionTree.Empty(), new string[0], _MaxSampledCards, 0);

			if (items != null) {
				result.AddRange(items.Where((item) => item != null).Select((item) => item.Class));
			}

			return SortClasses(result);
		}

		private static string[] SortClasses(IEnumerable<string> classes) {

			return NormalizeFieldNames(classes.ToArray()).OrderBy((value) => value, StringComparer.OrdinalIgnoreCase).ToArray();

		}

		private static bool IsConnectionProblem(Exception ex) {

			return (
				ex is ArgumentException || ex is InvalidOperationException || ex is System.Net.Http.HttpRequestException ||
				ex is System.IO.IOException || ex is UnauthorizedAccessException || ex is Newtonsoft.Json.JsonException
			);

		}

		/// <summary>
		/// Returns the fields of the connected system (only Azure DevOps publishes its fields
		/// return an empty array, their additional fields can be declared via the field schema overlay).
		/// </summary>
		internal static BoardFieldDefinition[] DiscoverFields(IWorkItemRepository repository) {

			BoardScopeWorkItemRepository scopeRepository = repository as BoardScopeWorkItemRepository;

			if (scopeRepository != null) {
				return DiscoverFields(scopeRepository.Inner);
			}

			IWorkItemRepository[] sourceRepositories = null;
			AreaRoutingWorkItemRepository areaRoutingRepository = repository as AreaRoutingWorkItemRepository;
			RoutingWorkItemRepository genericRoutingRepository = repository as RoutingWorkItemRepository;

			if (areaRoutingRepository != null) {
				sourceRepositories = areaRoutingRepository.GetSourceRepositories();
			}
			else if (genericRoutingRepository != null) {
				sourceRepositories = genericRoutingRepository.GetSourceRepositories();
			}

			if (sourceRepositories != null) {

				// multi-source board: the union of the fields of all sources (first definition wins)
				List<BoardFieldDefinition> union = new List<BoardFieldDefinition>();
				HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

				foreach (IWorkItemRepository sourceRepository in sourceRepositories) {

					foreach (BoardFieldDefinition field in DiscoverFields(sourceRepository)) {

						if (seen.Add(field.FieldName)) {
							union.Add(field);
						}

					}

				}

				return union.ToArray();
			}

			TrelloWorkItemRepository trelloRepository = repository as TrelloWorkItemRepository;

			if (trelloRepository != null) {
				return trelloRepository.GetFieldDefinitions().Select((fieldInfo) => ConvertFieldInfo(fieldInfo)).ToArray();
			}

			GitHubMultiRepositoryWorkItemRepository gitHubMultiRepository = repository as GitHubMultiRepositoryWorkItemRepository;

			if (gitHubMultiRepository != null) {

				if (gitHubMultiRepository.RepositoryMapping != GitHubMultiRepositoryWorkItemRepository.MappingField) {
					return new BoardFieldDefinition[0];
				}

				BoardFieldDefinition repositoryField = new BoardFieldDefinition();
				repositoryField.FieldName = GitHubMultiRepositoryWorkItemRepository.RepositoryFieldName;
				repositoryField.Label = "Repo";
				repositoryField.FieldType = BoardFieldTypes.String;
				repositoryField.AllowedValues = gitHubMultiRepository.GetRepositoryLabels();
				repositoryField.IsGroupable = true;
				repositoryField.IsWritable = true;

				return new BoardFieldDefinition[] { repositoryField };
			}

			AzureDevOpsWorkItemRepository azureDevOpsRepository = repository as AzureDevOpsWorkItemRepository;

			if (azureDevOpsRepository == null) {
				return new BoardFieldDefinition[0];
			}

			List<BoardFieldDefinition> result = new List<BoardFieldDefinition>();

			foreach (AzureDevOpsFieldInfo fieldInfo in azureDevOpsRepository.GetFieldDefinitions()) {
				result.Add(ConvertFieldInfo(fieldInfo));
			}

			return result.ToArray();
		}

		/// <summary>
		/// Converts the Azure DevOps field metadata into the connector-neutral board field definition.
		/// </summary>
		internal static BoardFieldDefinition ConvertFieldInfo(AzureDevOpsFieldInfo fieldInfo) {

			BoardFieldDefinition definition = new BoardFieldDefinition();
			definition.FieldName = fieldInfo.ReferenceName;
			definition.Label = fieldInfo.DisplayName;
			definition.FieldType = MapAdoFieldType(fieldInfo.AdoType);
			definition.AllowedValues = fieldInfo.AllowedValues;
			definition.IsGroupable = BoardFieldTypes.IsGroupable(definition.FieldType);
			definition.IsWritable = fieldInfo.IsWritable && BoardFieldTypes.IsAssignableFromColumnValue(definition.FieldType);

			return definition;
		}

		/// <summary>
		/// Converts the Trello field metadata (list + custom fields) into the connector-neutral board field definition.
		/// </summary>
		internal static BoardFieldDefinition ConvertFieldInfo(TrelloFieldInfo fieldInfo) {

			BoardFieldDefinition definition = new BoardFieldDefinition();
			definition.FieldName = fieldInfo.FieldName;
			definition.Label = fieldInfo.DisplayName;

			switch (fieldInfo.TrelloType) {
				case "number":
					definition.FieldType = BoardFieldTypes.Double;
					break;
				case "date":
					definition.FieldType = BoardFieldTypes.DateTime;
					break;
				case "checkbox":
					definition.FieldType = BoardFieldTypes.Boolean;
					break;
				default:
					definition.FieldType = BoardFieldTypes.String;
					break;
			}

			definition.AllowedValues = fieldInfo.AllowedValues;
			definition.IsGroupable = BoardFieldTypes.IsGroupable(definition.FieldType);
			definition.IsWritable = fieldInfo.IsWritable && BoardFieldTypes.IsAssignableFromColumnValue(definition.FieldType);

			return definition;
		}

		/// <summary>
		/// Maps an Azure DevOps field type (e.g. 'picklistString', 'treePath') to one of the <see cref="BoardFieldTypes"/>.
		/// </summary>
		internal static string MapAdoFieldType(string adoType) {

			string normalized = Trim(adoType).ToLowerInvariant();

			switch (normalized) {
				case "string":
				case "pickliststring":
				case "guid":
					return BoardFieldTypes.String;
				case "integer":
				case "picklistinteger":
					return BoardFieldTypes.Integer;
				case "double":
				case "picklistdouble":
					return BoardFieldTypes.Double;
				case "boolean":
					return BoardFieldTypes.Boolean;
				case "datetime":
					return BoardFieldTypes.DateTime;
				case "treepath":
					return BoardFieldTypes.TreePath;
				case "identity":
					return BoardFieldTypes.Identity;
				case "html":
				case "history":
					return BoardFieldTypes.Html;
				case "plaintext":
					return BoardFieldTypes.PlainText;
				default:
					return BoardFieldTypes.Other;
			}

		}

		/// <summary>
		/// Trims the field names and removes empty entries and duplicates (case-insensitive).
		/// </summary>
		internal static string[] NormalizeFieldNames(string[] fieldNames) {

			List<string> result = new List<string>();

			if (fieldNames == null) {
				return result.ToArray();
			}

			HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

			foreach (string fieldName in fieldNames) {

				string trimmed = Trim(fieldName);

				if (trimmed.Length > 0 && seen.Add(trimmed)) {
					result.Add(trimmed);
				}

			}

			return result.ToArray();
		}

		/// <summary>
		/// Returns the new secret, the stored one (empty input) or an empty string (removal requested).
		/// </summary>
		private static string MergeSecret(string newValue, bool remove, ConnectorConfiguration stored, bool isApiKey) {

			string trimmed = Trim(newValue);

			if (remove) {
				return string.Empty;
			}

			if (trimmed.Length > 0) {
				return trimmed;
			}

			if (stored == null) {
				return string.Empty;
			}

			if (isApiKey) {
				return Trim(stored.ApiKey);
			}

			return Trim(stored.AccessToken);
		}

		private static string NormalizeConnectorType(string connectorType) {

			string[] knownTypes = new string[] {
				ConnectorTypes.GitHubIssues, ConnectorTypes.AzureDevOps, ConnectorTypes.Trello, ConnectorTypes.FileSystem, ConnectorTypes.Composite
			};

			foreach (string knownType in knownTypes) {

				if (string.Equals(knownType, Trim(connectorType), StringComparison.OrdinalIgnoreCase)) {
					return knownType;
				}

			}

			throw new ArgumentException("Unsupported connector type '" + connectorType + "'.");
		}

		private ConnectorConfiguration FindStored(string boardId) {

			foreach (ConnectorConfiguration candidate in _Store.LoadAll()) {

				if (string.Equals(candidate.BoardId, boardId, StringComparison.OrdinalIgnoreCase)) {
					return candidate;
				}

			}

			return null;
		}

		private static void RegisterBoard(BoardRegistry registry, BoardMetadataStore metadataStore, ConnectorConfiguration configuration, ConnectorConfiguration[] all) {

			IWorkItemRepository repository = CreateRepository(configuration, all, metadataStore);
			BoardFieldSchema overlay = BoardFieldSchema.Parse(configuration.FieldSchemaJson);
			BoardFieldSchemaProvider fieldSchemaProvider = new BoardFieldSchemaProvider(
				() => DiscoverFields(repository), overlay, GetEffectivePromotedFieldNames(configuration),
				GetFullTextFieldNames(configuration, all), CanSearchLongTexts(configuration, all), GetEffectiveFieldLayout(configuration)
			);

			IWorkItemRepository boardRepository = repository;

			if (BoardScopeWorkItemRepository.IsRequired(configuration.HiddenWorkItemClasses, configuration.TagSemantics)) {
				// the decorator owns the provider repository (disposing the board disposes the provider)
				boardRepository = new BoardScopeWorkItemRepository(repository, configuration.HiddenWorkItemClasses, configuration.TagSemantics);
			}

			registry.Register(
				configuration.BoardId, configuration.Title, configuration.IsReadOnly, boardRepository, fieldSchemaProvider, CreateCatalogProvider(repository),
				Trim(configuration.IconName), Trim(configuration.Color)
			);

			BoardRegistration registration;

			if (registry.TryGetBoard(configuration.BoardId, out registration)) {
				registration.IsHiddenInNavigation = configuration.IsHiddenInNavigation;
				registration.ConfiguredCardColorRules = CreateCardColorRules(configuration, all, repository as IBoardSourceInfo);
				registration.ConfiguredTagColors = BoardColorMapping.Normalize(configuration.TagColors);
				registration.FieldLayout = GetEffectiveFieldLayout(configuration);
				registration.AvailableWorkItemClasses = GetRegisteredWorkItemClasses(configuration, all);
				registration.HiddenWorkItemClasses = NormalizeFieldNames(configuration.HiddenWorkItemClasses);
			}

		}

		/// <summary>
		/// The work item types which can be created on the given board, based on the persisted known types (no
		/// connection to the target system): single-source boards: known types (+ configured GitHub types) without the
		/// hidden ones; multi-source boards: the union of the available types of the sources.
		/// </summary>
		internal static string[] GetRegisteredWorkItemClasses(ConnectorConfiguration configuration, ConnectorConfiguration[] all) {

			if (!IsComposite(configuration)) {
				return GetAvailableWorkItemClasses(GetConfiguredWorkItemClasses(configuration), configuration.HiddenWorkItemClasses);
			}

			List<string> result = new List<string>();

			foreach (string sourceBoardId in NormalizeFieldNames(configuration.SourceBoardIds)) {

				ConnectorConfiguration source = (all ?? new ConnectorConfiguration[0]).FirstOrDefault(
					(candidate) => string.Equals(candidate.BoardId, sourceBoardId, StringComparison.OrdinalIgnoreCase) && !IsComposite(candidate)
				);

				if (source != null) {
					result.AddRange(GetAvailableWorkItemClasses(GetConfiguredWorkItemClasses(source), source.HiddenWorkItemClasses));
				}

			}

			return SortClasses(result);
		}

		/// <summary>
		/// The work item types of a source board for the translation of the type of cards entering it (null = no type
		/// information, the type is kept - e.g. the file system connector accepts every type).
		/// </summary>
		internal static WorkItemClassTarget CreateClassTarget(ConnectorConfiguration source) {

			string defaultClass = GetDefaultWorkItemClass(source);
			string[] available = GetAvailableWorkItemClasses(GetConfiguredWorkItemClasses(source), source.HiddenWorkItemClasses);

			if (defaultClass.Length == 0) {
				return null;
			}

			return new WorkItemClassTarget(available, defaultClass);
		}

		/// <summary>
		/// The type which a connector uses if no (matching) type is given (empty = the connector accepts every type).
		/// </summary>
		internal static string GetDefaultWorkItemClass(ConnectorConfiguration configuration) {

			string connectorType = Trim(configuration.ConnectorType);

			if (string.Equals(connectorType, ConnectorTypes.GitHubIssues, StringComparison.OrdinalIgnoreCase)) {
				return GitHubIssuesWorkItemRepository.IssueClass;
			}

			if (string.Equals(connectorType, ConnectorTypes.Trello, StringComparison.OrdinalIgnoreCase)) {
				return TrelloWorkItemRepository.CardClass;
			}

			if (string.Equals(connectorType, ConnectorTypes.AzureDevOps, StringComparison.OrdinalIgnoreCase)) {

				string workItemType = Trim(configuration.WorkItemType);

				return "AzureDevOps." + (workItemType.Length > 0 ? workItemType : "Task");
			}

			return string.Empty;
		}

		/// <summary>
		/// The persisted known types of a single-source board plus the types which are defined by its configuration.
		/// </summary>
		private static string[] GetConfiguredWorkItemClasses(ConnectorConfiguration configuration) {

			List<string> classes = new List<string>(NormalizeFieldNames(configuration.KnownWorkItemClasses));

			if (string.Equals(configuration.ConnectorType, ConnectorTypes.GitHubIssues, StringComparison.OrdinalIgnoreCase)) {
				classes.Add(GitHubIssuesWorkItemRepository.IssueClass);
				classes.AddRange(GitHubClassLabelMapping.GetEffective(configuration.ClassLabelMappings).Select((mapping) => mapping.WorkItemClass));
			}

			return SortClasses(classes);
		}

		/// <summary>
		/// Creates the configured card color rules: multi-source boards with source based colors color the cards by
		/// their source board (configured color, otherwise the board color of the source); otherwise the configured
		/// work item type colors apply (types without color keep their stable default color).
		/// The cards of a source are identified by their 'Origin' (published by the composed repository); without
		/// source information the legacy area root ('/sourceBoardId') is used.
		/// </summary>
		internal static BoardColorRule[] CreateCardColorRules(ConnectorConfiguration configuration, ConnectorConfiguration[] all, IBoardSourceInfo sourceInfo) {

			List<BoardColorRule> rules = new List<BoardColorRule>();

			if (IsComposite(configuration) && configuration.SourceBasedCardColors) {

				BoardColorMapping[] sourceColors = BoardColorMapping.Normalize(configuration.SourceColors);
				Dictionary<string, string> originsByAreaRoot = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

				if (sourceInfo != null) {

					foreach (BoardSource boardSource in sourceInfo.GetBoardSources()) {

						if (boardSource != null && !string.IsNullOrEmpty(boardSource.AreaRoot) && !string.IsNullOrEmpty(boardSource.Origin)) {
							originsByAreaRoot[boardSource.AreaRoot] = boardSource.Origin;
						}

					}

				}

				foreach (string sourceBoardId in NormalizeFieldNames(configuration.SourceBoardIds)) {

					string color = string.Empty;

					foreach (BoardColorMapping mapping in sourceColors) {

						if (string.Equals(mapping.Key, sourceBoardId, StringComparison.OrdinalIgnoreCase)) {
							color = mapping.Color;
						}

					}

					if (color.Length == 0 && all != null) {

						foreach (ConnectorConfiguration source in all) {

							if (string.Equals(source.BoardId, sourceBoardId, StringComparison.OrdinalIgnoreCase)) {
								color = BoardColors.Normalize(source.Color);
							}

						}

					}

					if (color.Length == 0) {
						color = BoardColors.GetStableColor(sourceBoardId);
					}

					string origin;

					if (originsByAreaRoot.TryGetValue("/" + sourceBoardId, out origin)) {
						// the cards of a source are identified by their origin (the routing does not prefix the area)
						rules.Add(new BoardColorRule(nameof(WorkItem.Origin), BoardColorRuleOperators.Equal, origin, color));
					}
					else {
						// legacy area routing: the area of every card starts with the id of its source board
						rules.Add(new BoardColorRule("ConcernArea", BoardColorRuleOperators.StartsWith, "/" + sourceBoardId, color));
					}
				}

				return rules.ToArray();
			}

			foreach (BoardColorMapping mapping in BoardColorMapping.Normalize(configuration.WorkItemClassColors)) {
				rules.Add(new BoardColorRule("Class", BoardColorRuleOperators.Equal, mapping.Key, mapping.Color));
			}

			return rules.ToArray();
		}

		/// <summary>
		/// Returns the ordered field layout: the configured entries followed by one entry per promoted field without
		/// entry (legacy configurations / newly promoted fields: shown in the details, but not on the card), completed
		/// with the (fixed) standard fields.
		/// </summary>
		internal static BoardFieldLayoutEntry[] GetEffectiveFieldLayout(ConnectorConfiguration configuration) {

			List<BoardFieldLayoutEntry> result = new List<BoardFieldLayoutEntry>(BoardFieldLayoutEntry.Normalize(configuration.FieldLayout));
			HashSet<string> known = new HashSet<string>(result.Select((entry) => entry.FieldName), StringComparer.OrdinalIgnoreCase);

			foreach (string fieldName in NormalizeFieldNames(configuration.PromotedFieldNames)) {

				if (known.Add(fieldName)) {
					result.Add(new BoardFieldLayoutEntry(fieldName));
				}

			}

			// mandatory fields (e.g. 'Trello.List' when the Trello lists are delivered as field only) are always promoted
			// and always offered as columns / groups and in the details (new entries are also shown on the card)
			foreach (string fieldName in GetMandatoryFieldNames(configuration)) {

				BoardFieldLayoutEntry entry = result.FirstOrDefault(
					(candidate) => string.Equals(candidate.FieldName, fieldName, StringComparison.OrdinalIgnoreCase)
				);

				if (entry == null) {
					entry = new BoardFieldLayoutEntry(fieldName);
					entry.ShowOnCard = true;
					entry.AutoHide = true;
					result.Add(entry);
				}

				entry.ShowInColumns = true;
				entry.ShowInDetails = true;
			}

			return BoardStandardFields.Complete(result.ToArray());
		}

		/// <summary>
		/// The fields which are always promoted on the given board, independent of the configured layout:
		/// Trello boards with the list mapping 'TrelloList' need 'Trello.List' (the only representation of the lists).
		/// </summary>
		internal static string[] GetMandatoryFieldNames(ConnectorConfiguration configuration) {

			bool isTrello = string.Equals(configuration.ConnectorType, ConnectorTypes.Trello, StringComparison.OrdinalIgnoreCase);

			if (isTrello && TrelloWorkItemRepository.NormalizeListMapping(configuration.TrelloListMapping) == TrelloWorkItemRepository.ListMappingTrelloList) {
				return new string[] { TrelloWorkItemRepository.ListFieldName };
			}

			// multi-repository GitHub boards with the representation 'field': the repository is required for new cards
			if (IsGitHubMultiRepository(configuration) &&
				GitHubMultiRepositoryWorkItemRepository.NormalizeMapping(configuration.GitHubRepositoryMapping) == GitHubMultiRepositoryWorkItemRepository.MappingField) {
				return new string[] { GitHubMultiRepositoryWorkItemRepository.RepositoryFieldName };
			}

			return new string[0];
		}

		/// <summary>
		/// The promoted (non-standard) fields according to the effective field layout (includes the mandatory fields).
		/// </summary>
		internal static string[] GetEffectivePromotedFieldNames(ConnectorConfiguration configuration) {

			return GetEffectiveFieldLayout(configuration)
				.Where((entry) => !BoardStandardFields.IsStandardFieldName(entry.FieldName))
				.Select((entry) => entry.FieldName)
				.ToArray();
		}

		/// <summary>
		/// Creates the catalog provider of the connector (null = the catalog is built from the cards only).
		/// </summary>
		private static IBoardCatalogProvider CreateCatalogProvider(IWorkItemRepository repository) {

			AzureDevOpsWorkItemRepository azureDevOpsRepository = repository as AzureDevOpsWorkItemRepository;

			if (azureDevOpsRepository != null) {
				return new AzureDevOpsBoardCatalogProvider(azureDevOpsRepository);
			}

			return null;
		}

		/// <summary>
		/// True, if the connector can filter long text fields with 'Contains' (Azure DevOps only with 'AllowFullTextApproximation',
		/// all other connectors filter in memory).
		/// </summary>
		internal static bool CanSearchLongTexts(ConnectorConfiguration configuration) {

			if (string.Equals(configuration.ConnectorType, ConnectorTypes.AzureDevOps, StringComparison.OrdinalIgnoreCase)) {
				return configuration.AllowFullTextApproximation;
			}

			return true;
		}

		/// <summary>
		/// Returns the universal fields which are searched by the full-text search of the board.
		/// The description is only included, if the connector can filter it (see <see cref="CanSearchLongTexts"/>).
		/// </summary>
		internal static string[] GetFullTextFieldNames(ConnectorConfiguration configuration) {

			List<string> fieldNames = new List<string>(BoardFieldSchemaProvider.DefaultFullTextFieldNames);

			if (CanSearchLongTexts(configuration)) {
				fieldNames.Add(nameof(WorkItem.BodyContent));
			}

			return fieldNames.ToArray();
		}

		/// <summary>
		/// Creates the repository for the given configuration; multi-source boards are composed of new instances of the
		/// referenced (single-source) connector boards (including their board scope).
		/// </summary>
		private static IWorkItemRepository CreateRepository(ConnectorConfiguration configuration, ConnectorConfiguration[] all, BoardMetadataStore metadataStore) {

			if (!IsComposite(configuration)) {
				return CreateRepository(configuration);
			}

			if (configuration.RoutingDefinition != null) {
				return CreateRoutingRepository(configuration, all, metadataStore);
			}

			AreaRoutingWorkItemRepository routing = new AreaRoutingWorkItemRepository(configuration.BoardId);
			List<string> origins = new List<string>();
			bool completed = false;

			try {

				foreach (string sourceBoardId in NormalizeFieldNames(configuration.SourceBoardIds)) {

					ConnectorConfiguration source = FindSource(all, sourceBoardId, configuration.BoardId);
					IWorkItemRepository sourceRepository = CreateRepository(source);

					if (BoardScopeWorkItemRepository.IsRequired(source.HiddenWorkItemClasses, source.TagSemantics)) {
						sourceRepository = new BoardScopeWorkItemRepository(sourceRepository, source.HiddenWorkItemClasses, source.TagSemantics);
					}

					string origin = sourceRepository.GetOriginIdentity();
					routing.AddSource(source.BoardId, origin, sourceRepository, CreateClassTarget(source));
					origins.Add(origin);
				}

				string defaultSourceBoardId = Trim(configuration.DefaultSourceBoardId);

				if (defaultSourceBoardId.Length == 0) {
					defaultSourceBoardId = NormalizeFieldNames(configuration.SourceBoardIds)[0];
				}

				routing.DefaultRootSegment = defaultSourceBoardId;

				if (configuration.AllowCrossSourceMoves) {

					foreach (string sourceOrigin in origins) {

						foreach (string targetOrigin in origins) {

							if (!string.Equals(sourceOrigin, targetOrigin, StringComparison.OrdinalIgnoreCase)) {
								routing.AllowOriginTransition(sourceOrigin, targetOrigin);
							}

						}

					}

				}

				completed = true;
			}
			finally {

				if (!completed) {
					routing.Dispose();
				}

			}

			return routing;
		}

		/// <summary>
		/// Creates the generic routing decorator (doc/epics/epic-origin-routing.md) over new instances of the source
		/// connections referenced by the routing table (including their board scope).
		/// </summary>
		private static IWorkItemRepository CreateRoutingRepository(ConnectorConfiguration configuration, ConnectorConfiguration[] all, BoardMetadataStore metadataStore) {

			if (metadataStore == null) {
				throw new InvalidOperationException("The routing of a multi-source board requires the board metadata store.");
			}

			List<RoutingSource> sources = new List<RoutingSource>();
			bool completed = false;

			try {

				foreach (string sourceBoardId in configuration.RoutingDefinition.GetSourceBoardIds()) {

					ConnectorConfiguration source = FindSource(all, sourceBoardId, configuration.BoardId);
					IWorkItemRepository sourceRepository = CreateRepository(source);

					if (BoardScopeWorkItemRepository.IsRequired(source.HiddenWorkItemClasses, source.TagSemantics)) {
						sourceRepository = new BoardScopeWorkItemRepository(sourceRepository, source.HiddenWorkItemClasses, source.TagSemantics);
					}

					RoutingSource routingSource = new RoutingSource(source.BoardId, sourceRepository);
					routingSource.ClassTarget = CreateClassTarget(source);
					sources.Add(routingSource);
				}

				RoutingWorkItemRepository routing = new RoutingWorkItemRepository(
					configuration.BoardId, configuration.RoutingDefinition, metadataStore, sources.ToArray()
				);

				completed = true;

				return routing;
			}
			finally {

				if (!completed) {

					foreach (RoutingSource source in sources) {

						IDisposable disposable = source.Repository as IDisposable;

						if (disposable != null) {
							disposable.Dispose();
						}

					}

				}

			}

		}

		/// <summary>
		/// Resolves a source board of a multi-source board (only single-source boards can be combined).
		/// </summary>
		private static ConnectorConfiguration FindSource(ConnectorConfiguration[] all, string sourceBoardId, string compositeBoardId) {

			if (string.Equals(sourceBoardId, compositeBoardId, StringComparison.OrdinalIgnoreCase)) {
				throw new ArgumentException("A multi-source board cannot contain itself.");
			}

			foreach (ConnectorConfiguration candidate in all) {

				if (string.Equals(candidate.BoardId, sourceBoardId, StringComparison.OrdinalIgnoreCase)) {

					if (IsComposite(candidate)) {
						throw new ArgumentException("The board '" + sourceBoardId + "' is a multi-source board itself - only single-source boards can be combined.");
					}

					// D-GR10: the cards of a multi-repository board have several origins - not supported as source yet
					if (IsGitHubMultiRepository(candidate)) {
						throw new ArgumentException("The board '" + sourceBoardId + "' combines several GitHub repositories - it cannot be the source of a multi-source board yet.");
					}

					return candidate;
				}

			}

			throw new ArgumentException("The source board '" + sourceBoardId + "' does not exist.");
		}

		/// <summary>
		/// Validates the source boards of a multi-source board (existence, no nesting, valid default target).
		/// </summary>
		private void ValidateSources(ConnectorConfiguration composite) {

			ConnectorConfiguration[] all = _Store.LoadAll();

			foreach (string sourceBoardId in composite.SourceBoardIds) {
				FindSource(all, sourceBoardId, composite.BoardId);
			}

			if (composite.DefaultSourceBoardId.Length > 0 && !ReferencesSource(composite, composite.DefaultSourceBoardId)) {
				throw new ArgumentException("The target for new cards must be one of the selected source boards.");
			}

		}

		private static bool ReferencesSource(ConnectorConfiguration composite, string sourceBoardId) {

			foreach (string candidate in NormalizeFieldNames(composite.SourceBoardIds)) {

				if (string.Equals(candidate, sourceBoardId, StringComparison.OrdinalIgnoreCase)) {
					return true;
				}

			}

			return false;
		}

		/// <summary>
		/// Like <see cref="CanSearchLongTexts(ConnectorConfiguration)"/>; multi-source boards: only if ALL sources can.
		/// </summary>
		private static bool CanSearchLongTexts(ConnectorConfiguration configuration, ConnectorConfiguration[] all) {

			if (!IsComposite(configuration)) {
				return CanSearchLongTexts(configuration);
			}

			foreach (ConnectorConfiguration candidate in all) {

				if (ReferencesSource(configuration, candidate.BoardId) && !IsComposite(candidate) && !CanSearchLongTexts(candidate)) {
					return false;
				}

			}

			return true;
		}

		private static string[] GetFullTextFieldNames(ConnectorConfiguration configuration, ConnectorConfiguration[] all) {

			List<string> fieldNames = new List<string>(BoardFieldSchemaProvider.DefaultFullTextFieldNames);

			if (CanSearchLongTexts(configuration, all)) {
				fieldNames.Add(nameof(WorkItem.BodyContent));
			}

			return fieldNames.ToArray();
		}

		/// <summary>
		/// Creates the connector repository for the given configuration.
		/// </summary>
		private static IWorkItemRepository CreateRepository(ConnectorConfiguration configuration) {

			string connectorType = NormalizeConnectorType(configuration.ConnectorType);

			if (connectorType == ConnectorTypes.AzureDevOps) {

				AzureDevOpsWorkItemRepository azureDevOpsRepository = new AzureDevOpsWorkItemRepository(
					configuration.ServerUrl, configuration.AccessToken, configuration.ProjectName, configuration.WorkItemType
				);
				azureDevOpsRepository.AllowFullTextApproximation = configuration.AllowFullTextApproximation;
				azureDevOpsRepository.ClearableFieldNames = NormalizeFieldNames(configuration.ClearableFieldNames);
				azureDevOpsRepository.TeamName = Trim(configuration.TeamName);

				return azureDevOpsRepository;
			}

			if (connectorType == ConnectorTypes.Trello) {
				TrelloWorkItemRepository trelloRepository = new TrelloWorkItemRepository(configuration.ApiKey, configuration.AccessToken, configuration.ExternalBoardId);
				trelloRepository.ListMapping = TrelloWorkItemRepository.NormalizeListMapping(configuration.TrelloListMapping);

				return trelloRepository;
			}

			if (connectorType == ConnectorTypes.FileSystem) {
				return new FilebasedWorkItemRepository(configuration.DirectoryPath);
			}

			return CreateGitHubRepository(configuration);
		}

		/// <summary>
		/// Executes the connection test of the given repository (throws, if the connection fails).
		/// </summary>
		private static void TestRepository(IWorkItemRepository repository) {

			GitHubIssuesWorkItemRepository gitHubRepository = repository as GitHubIssuesWorkItemRepository;

			if (gitHubRepository != null) {
				gitHubRepository.TestConnection();
				return;
			}

			GitHubMultiRepositoryWorkItemRepository gitHubMultiRepository = repository as GitHubMultiRepositoryWorkItemRepository;

			if (gitHubMultiRepository != null) {
				gitHubMultiRepository.TestConnection();
				return;
			}

			AzureDevOpsWorkItemRepository azureDevOpsRepository = repository as AzureDevOpsWorkItemRepository;

			if (azureDevOpsRepository != null) {
				azureDevOpsRepository.TestConnection();
				return;
			}

			TrelloWorkItemRepository trelloRepository = repository as TrelloWorkItemRepository;

			if (trelloRepository != null) {
				trelloRepository.TestConnection();
				return;
			}

			FilebasedWorkItemRepository fileRepository = repository as FilebasedWorkItemRepository;

			if (fileRepository != null) {
				fileRepository.TestConnection();
				return;
			}

			repository.CountAll();
		}

		/// <summary>
		/// GitHub: the selected repositories ('owner/repo'); legacy configurations: their single repository.
		/// </summary>
		internal static string[] GetGitHubRepositoryNames(ConnectorConfiguration configuration) {

			string[] repositories = GitHubMultiRepositoryWorkItemRepository.NormalizeRepositoryNames(configuration.GitHubRepositories);

			if (repositories.Length == 0 && Trim(configuration.Owner).Length > 0 && Trim(configuration.RepositoryName).Length > 0) {
				repositories = new string[] { Trim(configuration.Owner) + "/" + Trim(configuration.RepositoryName) };
			}

			return repositories;
		}

		/// <summary>
		/// GitHub: true for multi-repository boards (more than one repository or automatic inclusion).
		/// </summary>
		internal static bool IsGitHubMultiRepository(ConnectorConfiguration configuration) {

			if (!string.Equals(configuration.ConnectorType, ConnectorTypes.GitHubIssues, StringComparison.OrdinalIgnoreCase)) {
				return false;
			}

			return configuration.GitHubAutoIncludeRepositories || GetGitHubRepositoryNames(configuration).Length > 1;
		}

		private static IWorkItemRepository CreateGitHubRepository(ConnectorConfiguration configuration) {

			string accessToken = null;

			if (!string.IsNullOrEmpty(configuration.AccessToken)) {
				accessToken = configuration.AccessToken;
			}

			if (IsGitHubMultiRepository(configuration)) {

				GitHubMultiRepositoryWorkItemRepository multiRepository = new GitHubMultiRepositoryWorkItemRepository(
					accessToken, GetGitHubRepositoryNames(configuration), configuration.MaxIssues, configuration.GitHubRepositoryMapping,
					configuration.GitHubAutoIncludeRepositories, configuration.GitHubExcludedRepositories, configuration.GitHubAllowRepositoryMoves,
					configuration.ClassLabelMappings, configuration.GitHubRepositoryAreaMappings
				);
				multiRepository.ClosedIssueDays = configuration.GitHubClosedIssueDays;

				return multiRepository;
			}

			GitHubIssuesWorkItemRepository repository = new GitHubIssuesWorkItemRepository(
				configuration.Owner, configuration.RepositoryName, accessToken, configuration.MaxIssues
			);
			repository.ClassLabelMappings = GitHubClassLabelMapping.GetEffective(configuration.ClassLabelMappings);
			repository.ClosedIssueDays = configuration.GitHubClosedIssueDays;

			return repository;
		}

		private static string GetLastUrlSegment(Uri uri) {

			string[] segments = uri.AbsolutePath.Split(new char[] { '/' }, StringSplitOptions.RemoveEmptyEntries);

			if (segments.Length == 0) {
				return uri.Host;
			}

			return segments[segments.Length - 1];
		}

		/// <summary>
		/// Builds a route-safe board id like 'github-owner-repo'.
		/// </summary>
		private static string BuildBoardId(string seed) {

			StringBuilder builder = new StringBuilder();

			foreach (char character in seed.ToLowerInvariant()) {

				if ((character >= 'a' && character <= 'z') || char.IsDigit(character) || character == '-' || character == '_') {
					builder.Append(character);
				}
				else {
					builder.Append('-');
				}

			}

			return builder.ToString().Trim('-');
		}

		private static string Trim(string value) {

			if (value == null) {
				return string.Empty;
			}

			return value.Trim();
		}

	}

}
