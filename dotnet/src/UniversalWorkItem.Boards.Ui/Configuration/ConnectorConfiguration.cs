using Collaboration.WorkTracking.Connectors.GitHubIssues;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Well-known connector types which can be configured via the configuration UI.
  /// </summary>
  public static class ConnectorTypes {

    public const string GitHubIssues = "GitHubIssues";
    public const string AzureDevOps = "AzureDevOps";
    public const string Trello = "Trello";
    public const string FileSystem = "FileSystem";

    /// <summary>
    /// Multi-source board: combines other (single-source) connector boards via area routing.
    /// </summary>
    public const string Composite = "Composite";

  }

  /// <summary>
  /// The persisted configuration of one connector board (server-side only - contains the secret).
  /// </summary>
  public class ConnectorConfiguration {

    private string _BoardId = string.Empty;
    private string _Title = string.Empty;
    private string _ConnectorType = ConnectorTypes.GitHubIssues;
    private string _Owner = string.Empty;
    private string _RepositoryName = string.Empty;
    private string _AccessToken = string.Empty;
    private bool _IsReadOnly = false;
    private int _MaxIssues = 500;
    private string _ServerUrl = string.Empty;
    private string _ProjectName = string.Empty;
    private string _WorkItemType = string.Empty;
    private string _ExternalBoardId = string.Empty;
    private string _ApiKey = string.Empty;
    private string _DirectoryPath = string.Empty;
    private bool _AllowFullTextApproximation = false;
    private string[] _ClearableFieldNames = new string[0];
    private string _FieldSchemaJson = string.Empty;
    private string[] _PromotedFieldNames = new string[0];
    private string[] _HiddenWorkItemClasses = new string[0];
    private string[] _KnownWorkItemClasses = new string[0];
    private BoardTagSemantic[] _TagSemantics = new BoardTagSemantic[0];
    private string _TeamName = string.Empty;
    private string _TrelloListMapping = string.Empty;
    private GitHubClassLabelMapping[] _ClassLabelMappings = null;
    private string[] _GitHubRepositories = new string[0];
    private GitHubRepositoryAreaMapping[] _GitHubRepositoryAreaMappings = new GitHubRepositoryAreaMapping[0];
    private string[] _GitHubExcludedRepositories = new string[0];
    private bool _GitHubAutoIncludeRepositories = false;
    private string _GitHubRepositoryMapping = string.Empty;
    private bool _GitHubAllowRepositoryMoves = false;
    private int _GitHubClosedIssueDays = GitHubIssuesWorkItemRepository.DefaultClosedIssueDays;
    private string _IconName = string.Empty;
    private string _Color = string.Empty;
    private string[] _SourceBoardIds = new string[0];
    private string _DefaultSourceBoardId = string.Empty;
    private bool _AllowCrossSourceMoves = false;
    private RoutingFieldDefinition _RoutingDefinition = null;
    private bool _IsHiddenInNavigation = false;
    private BoardFieldLayoutEntry[] _FieldLayout = new BoardFieldLayoutEntry[0];
    private BoardColorMapping[] _WorkItemClassColors = new BoardColorMapping[0];
    private bool _SourceBasedCardColors = false;
    private BoardColorMapping[] _SourceColors = new BoardColorMapping[0];
    private BoardColorMapping[] _TagColors = new BoardColorMapping[0];

    /// <summary>
    /// Board-scoped tag colors (key = tag); tags without entry get their stable default color.
    /// </summary>
    public BoardColorMapping[] TagColors {
      get {
        return _TagColors;
      }
      set {
        _TagColors = value;
      }
    }

    /// <summary>
    /// The ordered layout of the promoted fields
    /// but not on the card.
    /// </summary>
    public BoardFieldLayoutEntry[] FieldLayout {
      get {
        return _FieldLayout;
      }
      set {
        _FieldLayout = value;
      }
    }

    /// <summary>
    /// Configured card colors per work item type (key = class, e.g. 'AzureDevOps.Bug'); others get a stable color.
    /// </summary>
    public BoardColorMapping[] WorkItemClassColors {
      get {
        return _WorkItemClassColors;
      }
      set {
        _WorkItemClassColors = value;
      }
    }

    /// <summary>
    /// Composite: true = the cards are colored by their source board (instead of their work item type).
    /// </summary>
    public bool SourceBasedCardColors {
      get {
        return _SourceBasedCardColors;
      }
      set {
        _SourceBasedCardColors = value;
      }
    }

    /// <summary>
    /// Composite: configured card colors per source board (key = source board id; others: the board color of the source).
    /// </summary>
    public BoardColorMapping[] SourceColors {
      get {
        return _SourceColors;
      }
      set {
        _SourceColors = value;
      }
    }

    /// <summary>
    /// Single-source boards: the work item types (classes) which were ever discovered for this board (including the
    /// hidden ones). The list only grows, so the type selection of the board stays stable (multi-source boards derive
    /// their types from the sources and keep this list empty).
    /// </summary>
    public string[] KnownWorkItemClasses {
      get {
        return _KnownWorkItemClasses;
      }
      set {
        _KnownWorkItemClasses = value;
      }
    }

    /// <summary>
    /// Composite: the routing table of the generic origin routing
    /// Null = legacy area routing (root segment of 'ConcernArea', D14).
    /// </summary>
    public RoutingFieldDefinition RoutingDefinition {
      get {
        return _RoutingDefinition;
      }
      set {
        _RoutingDefinition = value;
      }
    }

    /// <summary>
    /// True = the board is not offered within the board navigation (e.g. a pure source connection of a multi-source board).
    /// </summary>
    public bool IsHiddenInNavigation {
      get {
        return _IsHiddenInNavigation;
      }
      set {
        _IsHiddenInNavigation = value;
      }
    }

    /// <summary>
    /// Composite: the ids of the (single-source) connector boards which are combined by this board. The credentials
    /// stay with the referenced connector boards (configured once per connection).
    /// </summary>
    public string[] SourceBoardIds {
      get {
        return _SourceBoardIds;
      }
      set {
        _SourceBoardIds = value;
      }
    }

    /// <summary>
    /// Composite: the source board which receives new cards whose area does not address a source (empty = the first source).
    /// </summary>
    public string DefaultSourceBoardId {
      get {
        return _DefaultSourceBoardId;
      }
      set {
        _DefaultSourceBoardId = value;
      }
    }

    /// <summary>
    /// Composite: true = cards may be moved between all sources (in every direction), default: rejected.
    /// </summary>
    public bool AllowCrossSourceMoves {
      get {
        return _AllowCrossSourceMoves;
      }
      set {
        _AllowCrossSourceMoves = value;
      }
    }

    /// <summary>
    /// The name of the icon of the board within the board navigation (empty = UI default).
    /// </summary>
    public string IconName {
      get {
        return _IconName;
      }
      set {
        _IconName = value;
      }
    }

    /// <summary>
    /// The background color behind the (white) board icon, e.g. '#2563eb' (empty = UI default).
    /// </summary>
    public string Color {
      get {
        return _Color;
      }
      set {
        _Color = value;
      }
    }

    /// <summary>
    /// AzureDevOps: the team whose
    /// Empty = no team board (only the native work item states are used).
    /// </summary>
    public string TeamName {
      get {
        return _TeamName;
      }
      set {
        _TeamName = value;
      }
    }

    /// <summary>
    /// Trello: how the Trello lists are delivered - 'State' (default: the list is the progress state), 'Area' (the list
    /// is the root of the area) or 'TrelloList' (only as field 'Trello.List'). The field 'Trello.List' is always available.
    /// </summary>
    public string TrelloListMapping {
      get {
        return _TrelloListMapping;
      }
      set {
        _TrelloListMapping = value;
      }
    }

    /// <summary>
    /// GitHub: work item types derived from issue labels (e.g. 'GitHub.Epic' for the label 'EPIC'); issues without
    /// such a label are 'GitHub.Issue'. The labels are maintained by the connector and hidden from the tags.
    /// Null = never configured: the defaults apply ('bug' -> 'GitHub.Bug', 'enhancement' -> 'GitHub.FeatureRequest').
    /// </summary>
    public GitHubClassLabelMapping[] ClassLabelMappings {
      get {
        return _ClassLabelMappings;
      }
      set {
        _ClassLabelMappings = value;
      }
    }

    /// <summary>
    /// GitHub: the selected repositories ('owner/repo'). Empty = the legacy single repository ('Owner' / 'RepositoryName').
    /// More than one repository (or the automatic inclusion) = multi-repository board (doc/epics/epic-github-multi-repository.md).
    /// </summary>
    public string[] GitHubRepositories {
      get {
        return _GitHubRepositories;
      }
      set {
        _GitHubRepositories = value ?? new string[0];
      }
    }

    /// <summary>
    /// GitHub: repositories which are never included automatically ('owner/repo').
    /// </summary>
    public string[] GitHubExcludedRepositories {
      get {
        return _GitHubExcludedRepositories;
      }
      set {
        _GitHubExcludedRepositories = value ?? new string[0];
      }
    }

    /// <summary>
    /// GitHub: include new repositories of the owners of the selected repositories automatically (no forks / archived).
    /// </summary>
    public bool GitHubAutoIncludeRepositories {
      get {
        return _GitHubAutoIncludeRepositories;
      }
      set {
        _GitHubAutoIncludeRepositories = value;
      }
    }

    /// <summary>
    /// GitHub (multi-repository): how the repository is shown on the board - 'Field' (field 'GitHub.Repo', default),
    /// 'Area' (area root) or 'Tag' (emulated tag 'repo:...').
    /// </summary>
    public string GitHubRepositoryMapping {
      get {
        return _GitHubRepositoryMapping;
      }
      set {
        _GitHubRepositoryMapping = value;
      }
    }

    /// <summary>
    /// GitHub (multi-repository): issues may be moved between the repositories (GitHub issue transfer).
    /// </summary>
    public bool GitHubAllowRepositoryMoves {
      get {
        return _GitHubAllowRepositoryMoves;
      }
      set {
        _GitHubAllowRepositoryMoves = value;
      }
    }

    /// <summary>
    /// GitHub: closed issues are only loaded if they were updated within this number of days (0 = no closed issues;
    /// default 90). Open issues are always loaded first.
    /// </summary>
    public int GitHubClosedIssueDays {
      get {
        return _GitHubClosedIssueDays;
      }
      set {
        _GitHubClosedIssueDays = value;
      }
    }

    /// <summary>
    /// Work item types (classes, e.g. 'AzureDevOps.Epic') which are never shown on this board - a mandatory
    /// default filter which is combined with every query (default: none = all types are shown).
    /// </summary>
    public string[] HiddenWorkItemClasses {
      get {
        return _HiddenWorkItemClasses;
      }
      set {
        _HiddenWorkItemClasses = value;
      }
    }

    /// <summary>
    /// The meaning of tags on this board (tags without entry are plain tags), see <see cref="BoardTagSemantics"/>.
    /// </summary>
    public BoardTagSemantic[] TagSemantics {
      get {
        return _TagSemantics;
      }
      set {
        _TagSemantics = value;
      }
    }

    /// <summary>
    /// The (discovered or overlay) fields which are promoted to 'real' board fields: they are offered within the
    /// column / group / filter dropdowns and shown in the card details (default: none).
    /// </summary>
    public string[] PromotedFieldNames {
      get {
        return _PromotedFieldNames;
      }
      set {
        _PromotedFieldNames = value;
      }
    }

    /// <summary>
    /// AzureDevOps: translate 'Contains' filters on long text fields into 'CONTAINS WORDS' (default: rejected).
    /// </summary>
    public bool AllowFullTextApproximation {
      get {
        return _AllowFullTextApproximation;
      }
      set {
        _AllowFullTextApproximation = value;
      }
    }

    /// <summary>
    /// AzureDevOps: fields which may be CLEARED by full-entity updates (default: none - empty values keep the current value).
    /// </summary>
    public string[] ClearableFieldNames {
      get {
        return _ClearableFieldNames;
      }
      set {
        _ClearableFieldNames = value;
      }
    }

    /// <summary>
    /// Optional JSON overlay of the field schema (see BoardFieldSchema), empty = only the discovered fields.
    /// </summary>
    public string FieldSchemaJson {
      get {
        return _FieldSchemaJson;
      }
      set {
        _FieldSchemaJson = value;
      }
    }

    /// <summary>
    /// AzureDevOps: the organization url (e.g. 'https://dev.azure.com/MyOrg').
    /// </summary>
    public string ServerUrl {
      get {
        return _ServerUrl;
      }
      set {
        _ServerUrl = value;
      }
    }

    /// <summary>
    /// AzureDevOps: the team project.
    /// </summary>
    public string ProjectName {
      get {
        return _ProjectName;
      }
      set {
        _ProjectName = value;
      }
    }

    /// <summary>
    /// AzureDevOps: the work item type used for new cards (e.g. 'Task').
    /// </summary>
    public string WorkItemType {
      get {
        return _WorkItemType;
      }
      set {
        _WorkItemType = value;
      }
    }

    /// <summary>
    /// Trello: the id or short link of the Trello board.
    /// </summary>
    public string ExternalBoardId {
      get {
        return _ExternalBoardId;
      }
      set {
        _ExternalBoardId = value;
      }
    }

    /// <summary>
    /// Trello: the (public) API key of the Power-Up / application. The token is stored in 'AccessToken'.
    /// </summary>
    public string ApiKey {
      get {
        return _ApiKey;
      }
      set {
        _ApiKey = value;
      }
    }

    /// <summary>
    /// FileSystem: the directory containing the card files.
    /// </summary>
    public string DirectoryPath {
      get {
        return _DirectoryPath;
      }
      set {
        _DirectoryPath = value;
      }
    }

    public string BoardId {
      get {
        return _BoardId;
      }
      set {
        _BoardId = value;
      }
    }

    public string Title {
      get {
        return _Title;
      }
      set {
        _Title = value;
      }
    }

    public string ConnectorType {
      get {
        return _ConnectorType;
      }
      set {
        _ConnectorType = value;
      }
    }

    /// <summary>
    /// GitHub: the user or organization owning the repository.
    /// </summary>
    public string Owner {
      get {
        return _Owner;
      }
      set {
        _Owner = value;
      }
    }

    /// <summary>
    /// GitHub: the repository name.
    /// </summary>
    public string RepositoryName {
      get {
        return _RepositoryName;
      }
      set {
        _RepositoryName = value;
      }
    }

    /// <summary>
    /// The secret (GitHub PAT, Azure DevOps PAT or Trello token). Never returned to the UI.
    /// </summary>
    public string AccessToken {
      get {
        return _AccessToken;
      }
      set {
        _AccessToken = value;
      }
    }

    /// <summary>
    /// GitHub: optional Area-root overrides for selected repositories (empty = 'owner/repo').
    /// </summary>
    public GitHubRepositoryAreaMapping[] GitHubRepositoryAreaMappings {
      get {
        return _GitHubRepositoryAreaMappings;
      }
      set {
        _GitHubRepositoryAreaMappings = value ?? new GitHubRepositoryAreaMapping[0];
      }
    }

    public bool IsReadOnly {
      get {
        return _IsReadOnly;
      }
      set {
        _IsReadOnly = value;
      }
    }

    /// <summary>
    /// Upper limit of issues which are loaded (newest first).
    /// </summary>
    public int MaxIssues {
      get {
        return _MaxIssues;
      }
      set {
        _MaxIssues = value;
      }
    }

  }

  /// <summary>
  /// Connector configuration as exchanged with the UI: the secret is write-only
  /// (reading returns an empty token and 'HasAccessToken'; saving an empty token keeps the stored one).
  /// </summary>
  public class ConnectorConfigurationDto {

    private string _BoardId = string.Empty;
    private string _Title = string.Empty;
    private string _ConnectorType = ConnectorTypes.GitHubIssues;
    private string _Owner = string.Empty;
    private string _RepositoryName = string.Empty;
    private string _AccessToken = string.Empty;
    private bool _HasAccessToken = false;
    private bool _RemoveAccessToken = false;
    private bool _IsReadOnly = false;
    private int _MaxIssues = 500;
    private string _ServerUrl = string.Empty;
    private string _ProjectName = string.Empty;
    private string _WorkItemType = string.Empty;
    private string _ExternalBoardId = string.Empty;
    private string _ApiKey = string.Empty;
    private bool _HasApiKey = false;
    private string _DirectoryPath = string.Empty;
    private bool _AllowFullTextApproximation = false;
    private string[] _ClearableFieldNames = new string[0];
    private string _FieldSchemaJson = string.Empty;
    private string[] _PromotedFieldNames = new string[0];
    private string[] _HiddenWorkItemClasses = new string[0];
    private string[] _KnownWorkItemClasses = new string[0];
    private BoardTagSemantic[] _TagSemantics = new BoardTagSemantic[0];
    private string _TeamName = string.Empty;
    private string _TrelloListMapping = string.Empty;
    private GitHubClassLabelMapping[] _ClassLabelMappings = null;
    private string[] _GitHubRepositories = new string[0];
    private GitHubRepositoryAreaMapping[] _GitHubRepositoryAreaMappings = new GitHubRepositoryAreaMapping[0];
    private string[] _GitHubExcludedRepositories = new string[0];
    private bool _GitHubAutoIncludeRepositories = false;
    private string _GitHubRepositoryMapping = string.Empty;
    private bool _GitHubAllowRepositoryMoves = false;
    private int _GitHubClosedIssueDays = GitHubIssuesWorkItemRepository.DefaultClosedIssueDays;
    private string _IconName = string.Empty;
    private string _Color = string.Empty;
    private string[] _SourceBoardIds = new string[0];
    private string _DefaultSourceBoardId = string.Empty;
    private bool _AllowCrossSourceMoves = false;
    private RoutingFieldDefinition _RoutingDefinition = null;
    private bool _IsHiddenInNavigation = false;
    private BoardFieldLayoutEntry[] _FieldLayout = new BoardFieldLayoutEntry[0];
    private BoardColorMapping[] _WorkItemClassColors = new BoardColorMapping[0];
    private bool _SourceBasedCardColors = false;
    private BoardColorMapping[] _SourceColors = new BoardColorMapping[0];
    private BoardColorMapping[] _TagColors = new BoardColorMapping[0];

    public BoardColorMapping[] TagColors {
      get {
        return _TagColors;
      }
      set {
        _TagColors = value;
      }
    }

    public BoardFieldLayoutEntry[] FieldLayout {
      get {
        return _FieldLayout;
      }
      set {
        _FieldLayout = value;
      }
    }

    public BoardColorMapping[] WorkItemClassColors {
      get {
        return _WorkItemClassColors;
      }
      set {
        _WorkItemClassColors = value;
      }
    }

    public bool SourceBasedCardColors {
      get {
        return _SourceBasedCardColors;
      }
      set {
        _SourceBasedCardColors = value;
      }
    }

    public BoardColorMapping[] SourceColors {
      get {
        return _SourceColors;
      }
      set {
        _SourceColors = value;
      }
    }

    /// <summary>
    /// Single-source boards: the persisted known work item types (see ConnectorConfiguration.KnownWorkItemClasses).
    /// </summary>
    public string[] KnownWorkItemClasses {
      get {
        return _KnownWorkItemClasses;
      }
      set {
        _KnownWorkItemClasses = value;
      }
    }

    /// <summary>
    /// Composite: the routing table (null = legacy area routing).
    /// </summary>
    public RoutingFieldDefinition RoutingDefinition {
      get {
        return _RoutingDefinition;
      }
      set {
        _RoutingDefinition = value;
      }
    }

    public bool IsHiddenInNavigation {
      get {
        return _IsHiddenInNavigation;
      }
      set {
        _IsHiddenInNavigation = value;
      }
    }

    public string[] SourceBoardIds {
      get {
        return _SourceBoardIds;
      }
      set {
        _SourceBoardIds = value;
      }
    }

    public string DefaultSourceBoardId {
      get {
        return _DefaultSourceBoardId;
      }
      set {
        _DefaultSourceBoardId = value;
      }
    }

    public bool AllowCrossSourceMoves {
      get {
        return _AllowCrossSourceMoves;
      }
      set {
        _AllowCrossSourceMoves = value;
      }
    }

    public string IconName {
      get {
        return _IconName;
      }
      set {
        _IconName = value;
      }
    }

    public string Color {
      get {
        return _Color;
      }
      set {
        _Color = value;
      }
    }

    public string TeamName {
      get {
        return _TeamName;
      }
      set {
        _TeamName = value;
      }
    }

    /// <summary>
    /// Trello: 'State' (default), 'Area' or 'TrelloList' (see ConnectorConfiguration.TrelloListMapping).
    /// </summary>
    public string TrelloListMapping {
      get {
        return _TrelloListMapping;
      }
      set {
        _TrelloListMapping = value;
      }
    }

    /// <summary>
    /// GitHub: work item types derived from issue labels (e.g. 'GitHub.Epic' for the label 'EPIC'); issues without
    /// such a label are 'GitHub.Issue'. The labels are maintained by the connector and hidden from the tags.
    /// Null = never configured: the defaults apply ('bug' -> 'GitHub.Bug', 'enhancement' -> 'GitHub.FeatureRequest').
    /// </summary>
    public GitHubClassLabelMapping[] ClassLabelMappings {
      get {
        return _ClassLabelMappings;
      }
      set {
        _ClassLabelMappings = value;
      }
    }

    /// <summary>
    /// GitHub: the selected repositories ('owner/repo'). Empty = the legacy single repository ('Owner' / 'RepositoryName').
    /// More than one repository (or the automatic inclusion) = multi-repository board (doc/epics/epic-github-multi-repository.md).
    /// </summary>
    public string[] GitHubRepositories {
      get {
        return _GitHubRepositories;
      }
      set {
        _GitHubRepositories = value ?? new string[0];
      }
    }

    /// <summary>
    /// GitHub: repositories which are never included automatically ('owner/repo').
    /// </summary>
    public string[] GitHubExcludedRepositories {
      get {
        return _GitHubExcludedRepositories;
      }
      set {
        _GitHubExcludedRepositories = value ?? new string[0];
      }
    }

    /// <summary>
    /// GitHub: include new repositories of the owners of the selected repositories automatically (no forks / archived).
    /// </summary>
    public bool GitHubAutoIncludeRepositories {
      get {
        return _GitHubAutoIncludeRepositories;
      }
      set {
        _GitHubAutoIncludeRepositories = value;
      }
    }

    /// <summary>
    /// GitHub (multi-repository): how the repository is shown on the board - 'Field' (field 'GitHub.Repo', default),
    /// 'Area' (area root) or 'Tag' (emulated tag 'repo:...').
    /// </summary>
    public string GitHubRepositoryMapping {
      get {
        return _GitHubRepositoryMapping;
      }
      set {
        _GitHubRepositoryMapping = value;
      }
    }

    /// <summary>
    /// GitHub (multi-repository): issues may be moved between the repositories (GitHub issue transfer).
    /// </summary>
    public bool GitHubAllowRepositoryMoves {
      get {
        return _GitHubAllowRepositoryMoves;
      }
      set {
        _GitHubAllowRepositoryMoves = value;
      }
    }

    /// <summary>
    /// GitHub: closed issues are only loaded if they were updated within this number of days (0 = no closed issues;
    /// default 90). Open issues are always loaded first.
    /// </summary>
    public int GitHubClosedIssueDays {
      get {
        return _GitHubClosedIssueDays;
      }
      set {
        _GitHubClosedIssueDays = value;
      }
    }

    public string[] HiddenWorkItemClasses {
      get {
        return _HiddenWorkItemClasses;
      }
      set {
        _HiddenWorkItemClasses = value;
      }
    }

    public BoardTagSemantic[] TagSemantics {
      get {
        return _TagSemantics;
      }
      set {
        _TagSemantics = value;
      }
    }

    public string[] PromotedFieldNames {
      get {
        return _PromotedFieldNames;
      }
      set {
        _PromotedFieldNames = value;
      }
    }

    public bool AllowFullTextApproximation {
      get {
        return _AllowFullTextApproximation;
      }
      set {
        _AllowFullTextApproximation = value;
      }
    }

    public string[] ClearableFieldNames {
      get {
        return _ClearableFieldNames;
      }
      set {
        _ClearableFieldNames = value;
      }
    }

    public string FieldSchemaJson {
      get {
        return _FieldSchemaJson;
      }
      set {
        _FieldSchemaJson = value;
      }
    }

    /// <summary>
    /// Read-only information: true, if an API key is stored (the key itself is write-only like the token).
    /// </summary>
    public bool HasApiKey {
      get {
        return _HasApiKey;
      }
      set {
        _HasApiKey = value;
      }
    }

    public string ServerUrl {
      get {
        return _ServerUrl;
      }
      set {
        _ServerUrl = value;
      }
    }

    public string ProjectName {
      get {
        return _ProjectName;
      }
      set {
        _ProjectName = value;
      }
    }

    public string WorkItemType {
      get {
        return _WorkItemType;
      }
      set {
        _WorkItemType = value;
      }
    }

    public string ExternalBoardId {
      get {
        return _ExternalBoardId;
      }
      set {
        _ExternalBoardId = value;
      }
    }

    public string ApiKey {
      get {
        return _ApiKey;
      }
      set {
        _ApiKey = value;
      }
    }

    public string DirectoryPath {
      get {
        return _DirectoryPath;
      }
      set {
        _DirectoryPath = value;
      }
    }

    /// <summary>
    /// Identifier of the board; empty = derived from the connector settings (new configuration).
    /// </summary>
    public string BoardId {
      get {
        return _BoardId;
      }
      set {
        _BoardId = value;
      }
    }

    public string Title {
      get {
        return _Title;
      }
      set {
        _Title = value;
      }
    }

    public string ConnectorType {
      get {
        return _ConnectorType;
      }
      set {
        _ConnectorType = value;
      }
    }

    public string Owner {
      get {
        return _Owner;
      }
      set {
        _Owner = value;
      }
    }

    public string RepositoryName {
      get {
        return _RepositoryName;
      }
      set {
        _RepositoryName = value;
      }
    }

    /// <summary>
    /// Write-only: a new secret (empty = keep the stored secret).
    /// </summary>
    public string AccessToken {
      get {
        return _AccessToken;
      }
      set {
        _AccessToken = value;
      }
    }

    /// <summary>
    /// Read-only information: true, if a secret is stored.
    /// </summary>
    public bool HasAccessToken {
      get {
        return _HasAccessToken;
      }
      set {
        _HasAccessToken = value;
      }
    }

    /// <summary>
    /// Write-only: true = delete the stored secret (anonymous access).
    /// </summary>
    public bool RemoveAccessToken {
      get {
        return _RemoveAccessToken;
      }
      set {
        _RemoveAccessToken = value;
      }
    }

    public bool IsReadOnly {
      get {
        return _IsReadOnly;
      }
      set {
        _IsReadOnly = value;
      }
    }

    public int MaxIssues {
      get {
        return _MaxIssues;
      }
      set {
        _MaxIssues = value;
      }
    }

    /// <summary>
    /// GitHub: optional Area-root overrides for selected repositories (empty = 'owner/repo').
    /// </summary>
    public GitHubRepositoryAreaMapping[] GitHubRepositoryAreaMappings {
      get {
        return _GitHubRepositoryAreaMappings;
      }
      set {
        _GitHubRepositoryAreaMappings = value ?? new GitHubRepositoryAreaMapping[0];
      }
    }

  }

}
