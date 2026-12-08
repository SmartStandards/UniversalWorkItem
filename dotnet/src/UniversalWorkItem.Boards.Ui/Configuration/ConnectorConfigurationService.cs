using Collaboration.WorkTracking.Connectors.AzureDevOps;
using Collaboration.WorkTracking.Connectors.FileBased;
using Collaboration.WorkTracking.Connectors.GitHubIssues;
using Collaboration.WorkTracking.Connectors.Trello;
using System;
using System.Collections.Generic;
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

  }

  /// <summary>
  /// Default implementation on top of the <see cref="ConnectorConfigurationStore"/> and the <see cref="BoardRegistry"/>.
  /// </summary>
  public class ConnectorConfigurationService : IConnectorConfigurationService {

    private readonly ConnectorConfigurationStore _Store;
    private readonly BoardRegistry _Registry;

    public ConnectorConfigurationService(ConnectorConfigurationStore store, BoardRegistry registry) {

      if (store == null) {
        throw new ArgumentNullException(nameof(store));
      }

      if (registry == null) {
        throw new ArgumentNullException(nameof(registry));
      }

      _Store = store;
      _Registry = registry;
    }

    /// <summary>
    /// Registers all stored connector boards. Boards whose connector cannot be created are skipped
    /// (the returned messages describe the problems).
    /// </summary>
    public static string[] RegisterStoredBoards(ConnectorConfigurationStore store, BoardRegistry registry) {

      List<string> problems = new List<string>();

      foreach (ConnectorConfiguration configuration in store.LoadAll()) {

        try {
          RegisterBoard(registry, configuration);
        }
        catch (ArgumentException ex) {
          problems.Add("Board '" + configuration.BoardId + "': " + ex.Message);
        }

      }

      return problems.ToArray();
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
				dto.PromotedFieldNames = NormalizeFieldNames(configuration.PromotedFieldNames);
				dto.HiddenWorkItemClasses = NormalizeFieldNames(configuration.HiddenWorkItemClasses);
				dto.TagSemantics = BoardTagSemantics.Normalize(configuration.TagSemantics);
				dto.IconName = Trim(configuration.IconName);
				dto.Color = Trim(configuration.Color);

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
				IWorkItemRepository repository = CreateRepository(effective);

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
		/// Adds or updates a connector board and (re-)registers it immediately.
		/// </summary>
		public string SaveConnectorConfiguration(ConnectorConfigurationDto configuration) {

			ConnectorConfiguration effective = this.Merge(configuration);

			RegisterBoard(_Registry, effective);
			_Store.Save(effective);

			return effective.BoardId;
		}

		/// <summary>
		/// Removes a connector board.
		/// </summary>
		public bool DeleteConnectorConfiguration(string boardId) {

			bool deleted = _Store.Delete(boardId);

			if (deleted) {
				_Registry.Unregister(boardId);
			}

			return deleted;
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

				result.Owner = Trim(dto.Owner);
				result.RepositoryName = Trim(dto.RepositoryName);

				if (result.Owner.Length == 0 || result.RepositoryName.Length == 0) {
					throw new ArgumentException("Owner and repository must be specified.");
				}

				defaultTitle = "GitHub: " + result.Owner + "/" + result.RepositoryName;
				boardIdSeed = "github-" + result.Owner + "-" + result.RepositoryName;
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

				if (result.ExternalBoardId.Length == 0) {
					throw new ArgumentException("The Trello board (id, short link or url) must be specified.");
				}

				defaultTitle = "Trello: " + result.ExternalBoardId;
				boardIdSeed = "trello-" + result.ExternalBoardId;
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

			if (connectorType == ConnectorTypes.FileSystem) {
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
			result.TagSemantics = BoardTagSemantics.Normalize(dto.TagSemantics);
			result.IconName = Trim(dto.IconName);
			result.Color = Trim(dto.Color);

			// validates the overlay (throws an ArgumentException with a readable message)
			BoardFieldSchema.Parse(result.FieldSchemaJson);

			return result;
		}

		/// <summary>
		/// Discovers the additional fields of the connected system and returns them as field schema JSON.
		/// </summary>
		public string DiscoverFieldSchema(ConnectorConfigurationDto configuration) {

			ConnectorConfiguration effective = this.Merge(configuration);
			IWorkItemRepository repository = CreateRepository(effective);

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
			IWorkItemRepository repository = CreateRepository(effective);

			try {

				BoardFieldSchemaProvider provider = new BoardFieldSchemaProvider(
					() => DiscoverFields(repository), BoardFieldSchema.Parse(effective.FieldSchemaJson), effective.PromotedFieldNames,
					GetFullTextFieldNames(effective), CanSearchLongTexts(effective)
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
		/// Returns the fields of the connected system (only Azure DevOps publishes its fields
		/// return an empty array, their additional fields can be declared via the field schema overlay).
		/// </summary>
		internal static BoardFieldDefinition[] DiscoverFields(IWorkItemRepository repository) {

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
				ConnectorTypes.GitHubIssues, ConnectorTypes.AzureDevOps, ConnectorTypes.Trello, ConnectorTypes.FileSystem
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

		private static void RegisterBoard(BoardRegistry registry, ConnectorConfiguration configuration) {

			IWorkItemRepository repository = CreateRepository(configuration);
			BoardFieldSchema overlay = BoardFieldSchema.Parse(configuration.FieldSchemaJson);
			BoardFieldSchemaProvider fieldSchemaProvider = new BoardFieldSchemaProvider(
				() => DiscoverFields(repository), overlay, NormalizeFieldNames(configuration.PromotedFieldNames),
				GetFullTextFieldNames(configuration), CanSearchLongTexts(configuration)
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
				return new TrelloWorkItemRepository(configuration.ApiKey, configuration.AccessToken, configuration.ExternalBoardId);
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

		private static GitHubIssuesWorkItemRepository CreateGitHubRepository(ConnectorConfiguration configuration) {

			string accessToken = null;

			if (!string.IsNullOrEmpty(configuration.AccessToken)) {
				accessToken = configuration.AccessToken;
			}

			return new GitHubIssuesWorkItemRepository(
				configuration.Owner, configuration.RepositoryName, accessToken, configuration.MaxIssues
			);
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
