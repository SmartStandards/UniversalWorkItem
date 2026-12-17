using Logging.SmartStandards;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;

#if NET5_0_OR_GREATER

namespace Collaboration.WorkTracking.Connectors.AzureDevOps {

  public sealed class AzureDevOpsWorkItemRepository : IWorkItemRepository, IDisposable {

    public static class KnownWorkItemTypes {
      public const string Epic = "AzureDevOps.Epic";
      public const string Feature = "AzureDevOps.Feature";
      public const string UserStory = "AzureDevOps.UserStory";
      public const string ChangeRequest = "AzureDevOps.ChangeRequest";
      public const string Issue = "AzureDevOps.Issue";
      public const string ProductBacklogItem = "AzureDevOps.ProductBacklogItem";
      public const string Bug = "AzureDevOps.Bug";
      public const string Task = "AzureDevOps.Task";
    }

    private readonly string _Origin;
    private readonly string _Project;
    private readonly string _DefaultWorkItemType;
    private readonly AzureDevOpsClient _Client;
    private readonly object _AdoFieldDefinitionsSync = new object();
    private Dictionary<string, AdoFieldDefinition> _AdoFieldDefinitions = null;
    private bool _AllowFullTextApproximation = false;
    private string[] _ClearableFieldNames = new string[0];
    private string _TeamName = string.Empty;
    private readonly object _TeamBoardSync = new object();
    private TeamBoardInfo _TeamBoard = null;
    private bool _TeamBoardLoaded = false;

    /// <summary>
    /// Name of the (virtual) additional field which carries the column of the card on the Kanban board of the
    /// configured team (see <see cref="TeamName"/>), e.g. 'Signed-Off'.
    /// </summary>
    public const string TeamBoardColumnFieldName = "TeamBoard.Column";

    private const string _AzureDevOpsClassPrefix = "AzureDevOps.";
    private const string _AdoFieldId = "System.Id";
    private const string _AdoFieldTitle = "System.Title";
    private const string _AdoFieldWorkItemType = "System.WorkItemType";
    private const string _AdoFieldState = "System.State";
    private const string _AdoFieldTeamProject = "System.TeamProject";
    private const string _AdoFieldAreaPath = "System.AreaPath";
    private const string _AdoFieldIterationPath = "System.IterationPath";
    private const string _AdoFieldDescription = "System.Description";
    private const string _AdoFieldTags = "System.Tags";
    private const string _AdoFieldAssignedTo = "System.AssignedTo";
    private const string _AdoFieldCreatedDate = "System.CreatedDate";
    private const string _AdoFieldChangedDate = "System.ChangedDate";
    private const int _MaxWiqlResults = 20000;
    private const int _DefaultHardResultLimit = 1000;
    private const int _MaxBatchIds = 200;
    private const string _AdoFieldCreatedBy = "System.CreatedBy";
    private const string _AdoFieldChangedBy = "System.ChangedBy";
    private const string _AdoFieldStackRank = "Microsoft.VSTS.Common.StackRank";
    private const string _AdoFieldRemainingWork = "Microsoft.VSTS.Scheduling.RemainingWork";
    private const string _AdoFieldCompletedWork = "Microsoft.VSTS.Scheduling.CompletedWork";
    private const string _AdoFieldRevision = "System.Rev";

    private static readonly Dictionary<string, string> _StateMap = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
      { "New", "New" },
      { "Working", "Active" },
      { "Suspended", "Removed" },
      { "Done", "Closed" },
      { "Discontinued", "Removed" }
    };

    /// <summary>
    /// Maps the well-known Azure DevOps process states (Agile, Scrum, CMMI, Basic) to the universal root states.
    /// </summary>
    private static readonly Dictionary<string, string> _AdoStateToRootStateMap = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
      { "New", "New" },
      { "Proposed", "New" },
      { "To Do", "New" },
      { "Approved", "New" },
      { "Active", "Working" },
      { "Committed", "Working" },
      { "In Progress", "Working" },
      { "Doing", "Working" },
      { "Open", "Working" },
      { "Resolved", "Working" },
      { "Closed", "Done" },
      { "Done", "Done" },
      { "Completed", "Done" },
      { "Removed", "Discontinued" },
      { "Cut", "Discontinued" }
    };

    private static readonly HashSet<string> _MappedAdoFields = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      _AdoFieldId,
      _AdoFieldTitle,
      _AdoFieldWorkItemType,
      _AdoFieldState,
      _AdoFieldTeamProject,
      _AdoFieldAreaPath,
      _AdoFieldDescription,
      _AdoFieldTags,
      _AdoFieldAssignedTo,
      _AdoFieldCreatedDate,
      _AdoFieldChangedDate,
      _AdoFieldCreatedBy,
      _AdoFieldChangedBy,
      _AdoFieldStackRank,
      _AdoFieldRemainingWork,
      _AdoFieldCompletedWork
    };

    private static readonly HashSet<string> _WritableSystemAdoFields = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      _AdoFieldTitle,
      _AdoFieldWorkItemType,
      _AdoFieldState,
      _AdoFieldAreaPath,
      _AdoFieldIterationPath,
      _AdoFieldDescription,
      _AdoFieldTags,
      _AdoFieldAssignedTo
    };

    /// <summary>
    /// 
    /// </summary>
    /// <param name="originBaseUrl">https://dev.azure.com/YOUR-ORG-NAME></param>
    /// <param name="personalAccessToken"></param>
    /// <param name="storageArea">YOUT-TEAM-PROJECT/OPTIONAL-SUB-AREA</param>
    /// <param name="defaultWorkItemType">For example: 'AzureDevOpsWorkItemRepository.KnownWorkItemTypes.ProductBacklogItem'</param>
    /// <param name="hardResultLimit">
    /// Hard upper bound for the number of work items processed by any query (including counts).
    /// Results beyond this limit are silently truncated (no exception). Values &lt;= 0 fall back to 1000,
    /// values above 20000 (the Azure DevOps WIQL maximum) are reduced to 20000.
    /// </param>
    public AzureDevOpsWorkItemRepository(
      string originBaseUrl, string personalAccessToken, string storageArea, string defaultWorkItemType, int hardResultLimit = _DefaultHardResultLimit
    ) : this(originBaseUrl, personalAccessToken, storageArea, defaultWorkItemType, new HttpClientHandler(), hardResultLimit) {
    }

    /// <summary>
    /// Ctor which allows to inject the HTTP message handler (e.g. for proxies or offline tests).
    /// </summary>
    public AzureDevOpsWorkItemRepository(
      string originBaseUrl, string personalAccessToken, string storageArea, string defaultWorkItemType, HttpMessageHandler httpMessageHandler,
      int hardResultLimit = _DefaultHardResultLimit
    ) {
      _Origin = originBaseUrl;
      _Client = new AzureDevOpsClient(originBaseUrl, personalAccessToken, httpMessageHandler);
      _Project = NormalizeStorageAreaToProject(storageArea);
      _DefaultWorkItemType = string.IsNullOrWhiteSpace(defaultWorkItemType) ? "Task" : defaultWorkItemType.Trim();
      _HardResultLimit = NormalizeHardResultLimit(hardResultLimit);
    }

    private readonly int _HardResultLimit;

    /// <summary>
    /// Hard upper bound for the number of work items processed by any query (including counts).
    /// </summary>
    public int HardResultLimit {
      get {
        return _HardResultLimit;
      }
    }

    /// <summary>
    /// Ensures the hard result limit is within 1..20000 (falls back to the default for non-positive values).
    /// </summary>
    private static int NormalizeHardResultLimit(int hardResultLimit) {

      if (hardResultLimit <= 0) {
        return _DefaultHardResultLimit;
      }

      if (hardResultLimit > _MaxWiqlResults) {
        return _MaxWiqlResults;
      }

      return hardResultLimit;
    }

    /// <summary>
    /// Parses the numeric Azure DevOps work item id (returns false for non-numeric or non-positive ids).
    /// </summary>
    private static bool TryParseWorkItemId(string originRelatedId, out int id) {

      id = 0;

      if (string.IsNullOrWhiteSpace(originRelatedId)) {
        return false;
      }

      if (!int.TryParse(originRelatedId.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out id)) {
        return false;
      }

      return id > 0;
    }

    /// <summary>
    /// Extract project name from StorageArea "/ProjectX/".
    /// </summary>
    private static string NormalizeStorageAreaToProject(string storageArea) {
      if (string.IsNullOrWhiteSpace(storageArea)) {
        return "";
      }

      string trimmed = storageArea.Trim();
      if (trimmed.StartsWith("/", StringComparison.Ordinal)) {
        trimmed = trimmed.Substring(1);
      }
      if (trimmed.EndsWith("/", StringComparison.Ordinal)) {
        trimmed = trimmed.Substring(0, trimmed.Length - 1);
      }
      return trimmed;
    }

    /// <summary>
    /// Verifies the connection (organization url, PAT and project) by loading the project.
    /// Throws an InvalidOperationException containing the reason if the connection fails.
    /// </summary>
    public void TestConnection() {

      string projectName = _Project;
      int separatorIndex = projectName.IndexOf('/');

      if (separatorIndex >= 0) {
        projectName = projectName.Substring(0, separatorIndex);
      }

      if (string.IsNullOrWhiteSpace(projectName)) {
        throw new InvalidOperationException("The Azure DevOps project must be specified.");
      }

      string url = _Client.BuildOrgApiUrl("projects/" + Uri.EscapeDataString(projectName) + "?api-version=7.1");

      _Client.GetJson(url);
    }

    /// <summary>
    /// Releases the underlying HTTP client.
    /// </summary>
    public void Dispose() {

      _Client.Dispose();

    }

    // ------------------------------------------------------------
    // IRepository members
    // ------------------------------------------------------------

    /// <summary>
    /// Returns the technical origin identity (Base URL).
    /// </summary>
    public string GetOriginIdentity() {
      return _Origin;
    }

    /// <summary>
    /// Validates the generic preconditions of a write (nothing is written).
    /// </summary>
    public WorkItemValidationResult Validate(WorkItem item, bool isNew) {
      return WorkItemValidation.ValidateBasics(this, item, isNew);
    }

    /// <summary>
    /// Returns supported capabilities.
    /// </summary>
    public RepositoryCapabilities GetCapabilities() {
      return new RepositoryCapabilities {
        CanReadContent = true,
        CanUpdateContent = true,
        CanAddNewEntities = true,
        CanDeleteEntities = true,
        SupportsMassupdate = false,
        SupportsKeyUpdate = false,
        SupportsStringBasedSearchExpressions = false,
        RequiresExternalKeys = false
      };
    }

    #region " Discussion "

    private const string _CommentsApiVersion = "7.1-preview.4";
    private const int _CommentsPageSize = 200;

    /// <summary>
    /// Comments are stored as HTML by Azure DevOps; plain text is converted (encoded) before it is sent.
    /// </summary>
    public WorkItemDiscussionCapabilities GetDiscussionCapabilities() {

      return WorkItemDiscussion.CreateCapabilities(
        true, WorkItemDiscussion.MimetypeHtml, new string[] { WorkItemDiscussion.MimetypeHtml }, 0
      );

    }

    /// <summary>
    /// Loads all (non-deleted) comments of the work item via the comments API (paged, newest first,
    /// up to the safety cap) and returns them ascending by their creation date.
    /// </summary>
    public WorkItemComment[] GetComments(WorkItemIdentity key) {

      int numericId;
      string project = this.ResolveCommentProject(key, out numericId);

      List<WorkItemComment> comments = new List<WorkItemComment>();
      string continuationToken = null;
      int pageCount = 0;

      do {

        string relative = "wit/workItems/" + numericId.ToString(CultureInfo.InvariantCulture) + "/comments?$top=" +
          _CommentsPageSize.ToString(CultureInfo.InvariantCulture) + "&order=desc&api-version=" + _CommentsApiVersion;

        if (!string.IsNullOrEmpty(continuationToken)) {
          relative += "&continuationToken=" + Uri.EscapeDataString(continuationToken);
        }

        JObject page = _Client.GetJson(_Client.BuildProjectApiUrl(project, relative));

        comments.AddRange(ParseAdoComments(page));
        continuationToken = (string)page["continuationToken"];
        pageCount++;

        // protection against endless paging (the newest comments are loaded first)
        if (comments.Count >= WorkItemDiscussion.MaxReturnedComments || pageCount > 100) {
          break;
        }

      } while (!string.IsNullOrEmpty(continuationToken));

      return WorkItemDiscussion.SortAndLimit(comments);
    }

    /// <summary>
    /// Appends a comment (exactly one POST, never retried after it was sent).
    /// </summary>
    public WorkItemComment AddComment(WorkItemIdentity key, string text, string textMimetype) {

      string mimetype = WorkItemDiscussion.ValidateNewComment(text, textMimetype, this.GetDiscussionCapabilities());

      int numericId;
      string project = this.ResolveCommentProject(key, out numericId);

      string html = text;

      if (mimetype != WorkItemDiscussion.MimetypeHtml) {
        html = WorkItemDiscussion.PlainTextToHtml(text);
      }

      JObject body = new JObject();
      body["text"] = html;

      string url = _Client.BuildProjectApiUrl(
        project, "wit/workItems/" + numericId.ToString(CultureInfo.InvariantCulture) + "/comments?api-version=" + _CommentsApiVersion
      );

      JObject created = _Client.PostJson(url, body, false);
      WorkItemComment comment = ParseAdoComment(created);

      if (comment == null) {
        throw new InvalidOperationException(
          "Azure DevOps did not return the created comment - reload the discussion before adding the comment again."
        );
      }

      return comment;
    }

    /// <summary>
    /// Verifies that the work item exists within the configured project and returns that project
    /// (the comments API is project scoped).
    /// </summary>
    private string ResolveCommentProject(WorkItemIdentity key, out int numericId) {

      if (key == null) {
        throw new ArgumentNullException(nameof(key));
      }

      if (!TryParseWorkItemId(key.OriginRelatedId, out numericId)) {
        throw new ArgumentException("The key '" + key.OriginRelatedId + "' is not a valid Azure DevOps work item id.", nameof(key));
      }

      string url = _Client.BuildOrgApiUrl(
        "wit/workitems/" + numericId.ToString(CultureInfo.InvariantCulture) + "?api-version=7.1-preview.3&fields=" + _AdoFieldTeamProject
      );
      JObject workItem = _Client.TryGetJson(url);

      if (workItem == null) {
        throw new InvalidOperationException("The work item '" + key.OriginRelatedId + "' does not exist.");
      }

      string teamProject = null;
      JObject fields = workItem["fields"] as JObject;

      if (fields != null) {
        teamProject = (string)fields[_AdoFieldTeamProject];
      }

      if (string.IsNullOrWhiteSpace(teamProject) || !string.Equals(teamProject.Trim(), this.ProjectName, StringComparison.OrdinalIgnoreCase)) {
        throw new InvalidOperationException("The work item '" + key.OriginRelatedId + "' does not belong to the project '" + this.ProjectName + "'.");
      }

      return teamProject.Trim();
    }

    /// <summary>
    /// Maps one page of the comments API ('comments' array) - deleted comments are skipped.
    /// </summary>
    internal static WorkItemComment[] ParseAdoComments(JObject page) {

      if (page == null) {
        throw new InvalidOperationException("Azure DevOps returned no comments page.");
      }

      JArray comments = page["comments"] as JArray;

      if (comments == null) {
        throw new InvalidOperationException("Azure DevOps returned an unexpected comments page (no 'comments').");
      }

      List<WorkItemComment> result = new List<WorkItemComment>();

      foreach (JToken token in comments) {

        JObject commentJson = token as JObject;

        if (commentJson == null) {
          continue;
        }

        JToken isDeleted = commentJson["isDeleted"];

        if (isDeleted != null && isDeleted.Type == JTokenType.Boolean && (bool)isDeleted) {
          continue;
        }

        WorkItemComment comment = ParseAdoComment(commentJson);

        if (comment != null) {
          result.Add(comment);
        }

      }

      return result.ToArray();
    }

    /// <summary>
    /// Maps a single comment of the comments API (null if it has no id).
    /// </summary>
    internal static WorkItemComment ParseAdoComment(JObject commentJson) {

      if (commentJson == null || commentJson["id"] == null) {
        return null;
      }

      WorkItemComment comment = new WorkItemComment();
      comment.CommentId = commentJson["id"].ToString();
      comment.Text = (string)commentJson["text"] ?? string.Empty;

      string format = (string)commentJson["format"];

      if (string.Equals(format, "markdown", StringComparison.OrdinalIgnoreCase)) {
        comment.TextMimetype = WorkItemDiscussion.MimetypeMarkdown;
      }
      else {
        comment.TextMimetype = WorkItemDiscussion.MimetypeHtml;
      }

      comment.CreatedBy = FormatAdoCommentAuthor(commentJson["createdBy"] as JObject);
      comment.CreatedTimestamp = ReadAdoCommentDate(commentJson["createdDate"]);

      DateTime? modified = ReadAdoCommentDate(commentJson["modifiedDate"]);

      if (modified.HasValue && comment.CreatedTimestamp.HasValue && modified.Value > comment.CreatedTimestamp.Value) {
        comment.ModifiedTimestamp = modified;
      }

      return comment;
    }

    private static string FormatAdoCommentAuthor(JObject identity) {

      if (identity == null) {
        return string.Empty;
      }

      string displayName = (string)identity["displayName"] ?? string.Empty;
      string uniqueName = (string)identity["uniqueName"];

      if (string.IsNullOrWhiteSpace(uniqueName) || string.Equals(uniqueName, displayName, StringComparison.OrdinalIgnoreCase)) {
        return displayName;
      }

      return displayName + " <" + uniqueName + ">";
    }

    private static DateTime? ReadAdoCommentDate(JToken token) {

      if (token == null || token.Type == JTokenType.Null) {
        return null;
      }

      if (token.Type == JTokenType.Date) {
        return ((DateTime)token).ToUniversalTime();
      }

      DateTime parsed;

      if (DateTime.TryParse(token.ToString(), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out parsed)) {
        return parsed;
      }

      return null;
    }

    #endregion

    /// <summary>
    /// The Azure DevOps team project name (the first segment of the storage area 'Project/Optional/Sub/Area').
    /// </summary>
    private string ProjectName {
      get {

        int separatorIndex = _Project.IndexOf('/');

        if (separatorIndex >= 0) {
          return _Project.Substring(0, separatorIndex).Trim();
        }

        return _Project.Trim();
      }
    }

    /// <summary>
    /// The native area path ('Project\Sub\Area') which restricts all queries, or an empty string if the
    /// storage area addresses the whole team project.
    /// </summary>
    private string AreaScopePath {
      get {

        int separatorIndex = _Project.IndexOf('/');

        if (separatorIndex < 0) {
          return string.Empty;
        }

        string subArea = _Project.Substring(separatorIndex + 1).Trim('/').Trim();

        if (subArea.Length == 0) {
          return string.Empty;
        }

        return this.ProjectName + "\\" + subArea.Replace('/', '\\');
      }
    }

    /// <summary>
    /// OPT-IN: if true, 'Contains' filters on long text fields (like 'BodyContent') are translated into the
    /// Azure DevOps full-text operator 'CONTAINS WORDS' (word/prefix matching instead of substring matching).
    /// Default is false: such filters are rejected with a NotSupportedException.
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
    /// OPT-IN: names of the fields (universal names like 'Tags' or ADO reference names like 'Custom.Foo') which may be
    /// CLEARED by full-entity updates if the given entity contains an empty value. By default no field is cleared by
    /// 'AddOrUpdateEntity'/'TryUpdateEntity' (empty/default values just keep the current value, so no data gets lost).
    /// Field-based updates ('TryUpdateEntityFields'/'AddOrUpdateEntityFields') may always clear the explicitly given fields.
    /// </summary>
    public string[] ClearableFieldNames {
      get {
        return _ClearableFieldNames;
      }
      set {

        if (value == null) {
          _ClearableFieldNames = new string[0];
        }
        else {
          _ClearableFieldNames = value;
        }

      }
    }

    /// <summary>
    /// OPT-IN: the team whose Kanban board columns (e.g. 'Signed-Off') are offered via the additional field
    /// <see cref="TeamBoardColumnFieldName"/>. Empty (default) = no team board columns.
    /// </summary>
    public string TeamName {
      get {
        return _TeamName;
      }
      set {

        string normalized = string.Empty;

        if (value != null) {
          normalized = value.Trim();
        }

        lock (_TeamBoardSync) {
          _TeamName = normalized;
          _TeamBoard = null;
          _TeamBoardLoaded = false;
        }

      }
    }

    /// <summary>
    /// Returns the names of the teams of the project (ordered by name).
    /// </summary>
    public string[] GetTeamNames() {

      string projectSegment = Uri.EscapeDataString(this.ProjectName);
      JObject response = _Client.GetJson(_Client.BuildOrgApiUrl("projects/" + projectSegment + "/teams?$top=500&api-version=7.1"));
      JArray values = response["value"] as JArray;
      List<string> result = new List<string>();

      if (values == null) {
        return result.ToArray();
      }

      foreach (JObject team in values.OfType<JObject>()) {

        string name = (string)team["name"];

        if (!string.IsNullOrWhiteSpace(name)) {
          result.Add(name.Trim());
        }

      }

      result.Sort(StringComparer.OrdinalIgnoreCase);

      return result.ToArray();
    }

    /// <summary>
    /// Returns the ordered column names of the team board (empty, if no team is configured or the board cannot be loaded).
    /// </summary>
    public string[] GetTeamBoardColumnNames() {

      TeamBoardInfo board = this.GetTeamBoard();

      if (board == null) {
        return new string[0];
      }

      return board.Columns.Select((column) => column.Name).ToArray();
    }

    /// <summary>
    /// Returns the (cached) Kanban board of the configured team which contains the default work item type
    /// (null = no team configured or the board could not be loaded).
    /// </summary>
    private TeamBoardInfo GetTeamBoard() {

      lock (_TeamBoardSync) {

        if (_TeamBoardLoaded) {
          return _TeamBoard;
        }

        if (_TeamName.Length > 0) {
          _TeamBoard = this.TryLoadTeamBoard(_TeamName);
        }

        _TeamBoardLoaded = true;

        return _TeamBoard;
      }

    }

    /// <summary>
    /// Loads the boards of the team and picks the one whose columns map the default work item type (else the first one).
    /// Failures are not fatal (the board columns are optional).
    /// </summary>
    private TeamBoardInfo TryLoadTeamBoard(string teamName) {

      try {

        JObject boards = _Client.GetJson(_Client.BuildTeamApiUrl(this.ProjectName, teamName, "work/boards?api-version=7.1"));
        JArray boardArray = boards["value"] as JArray;
        TeamBoardInfo fallback = null;

        if (boardArray == null) {
          return null;
        }

        foreach (JObject boardReference in boardArray.OfType<JObject>()) {

          string boardId = (string)boardReference["id"];

          if (string.IsNullOrWhiteSpace(boardId)) {
            continue;
          }

          JObject boardJson = _Client.GetJson(_Client.BuildTeamApiUrl(
            this.ProjectName, teamName, "work/boards/" + Uri.EscapeDataString(boardId) + "?api-version=7.1"
          ));

          TeamBoardInfo board = ParseTeamBoard(boardJson);

          if (board == null) {
            continue;
          }

          if (board.MapsWorkItemType(_DefaultWorkItemType)) {
            return board;
          }

          if (fallback == null) {
            fallback = board;
          }

        }

        return fallback;
      }
      catch (Exception ex) when (ex is InvalidOperationException || ex is HttpRequestException || ex is JsonException) {
        System.Diagnostics.Trace.TraceWarning("Loading the board of the Azure DevOps team '" + teamName + "' failed: " + ex.Message);
        return null;
      }

    }

    /// <summary>
    /// Parses a team board document (columns with their state mappings and the reference name of the column field).
    /// </summary>
    internal static TeamBoardInfo ParseTeamBoard(JObject boardJson) {

      if (boardJson == null) {
        return null;
      }

      string columnFieldReferenceName = (string)boardJson.SelectToken("fields.columnField.referenceName");

      if (string.IsNullOrWhiteSpace(columnFieldReferenceName)) {
        return null;
      }

      JArray columnArray = boardJson["columns"] as JArray;
      List<TeamBoardColumn> columns = new List<TeamBoardColumn>();

      if (columnArray != null) {

        foreach (JObject column in columnArray.OfType<JObject>()) {

          string name = (string)column["name"];

          if (string.IsNullOrWhiteSpace(name)) {
            continue;
          }

          Dictionary<string, string> stateMappings = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
          JObject mappings = column["stateMappings"] as JObject;

          if (mappings != null) {

            foreach (JProperty mapping in mappings.Properties()) {

              string state = (string)mapping.Value;

              if (!string.IsNullOrWhiteSpace(state)) {
                stateMappings[mapping.Name] = state.Trim();
              }

            }

          }

          columns.Add(new TeamBoardColumn(name.Trim(), stateMappings));
        }

      }

      if (columns.Count == 0) {
        return null;
      }

      return new TeamBoardInfo(columnFieldReferenceName.Trim(), columns.ToArray());
    }

    /// <summary>
    /// Creates the (strict) WIQL builder for this repository.
    /// </summary>
    internal AzureDevOpsWiqlBuilder CreateWiqlBuilder() {

      AzureDevOpsWiqlBuilder builder = new AzureDevOpsWiqlBuilder(_Origin, this.ProjectName, this.AreaScopePath, this.ResolveAdoFieldType);
      builder.AllowFullTextApproximation = _AllowFullTextApproximation;

      return builder;
    }

    /// <summary>
    /// Returns the Azure DevOps field type (e.g. 'string', 'integer', 'dateTime', 'html') of a field reference name,
    /// or null if the field is unknown.
    /// </summary>
    private string ResolveAdoFieldType(string fieldReferenceName) {

      Dictionary<string, AdoFieldDefinition> definitions = this.GetAdoFieldDefinitions();
      AdoFieldDefinition definition;

      if (definitions.TryGetValue(fieldReferenceName, out definition)) {
        return definition.Type;
      }

      return null;
    }

    /// <summary>
    /// Builds the url of the WIQL endpoint
    /// (Azure DevOps rejects queries returning more than 20000 work items, so '$top' is always
    /// bounded by the configured hard result limit).
    /// 'timePrecision=true' is required, otherwise the time part of date comparisons is ignored.
    /// </summary>
    private string BuildWiqlUrl(int top) {

      if (top <= 0) {
        top = 200;
      }

      if (top > _HardResultLimit) {
        top = _HardResultLimit;
      }

      return _Client.BuildProjectApiUrl(
        this.ProjectName, "wit/wiql?$top=" + top.ToString(CultureInfo.InvariantCulture) + "&timePrecision=true&api-version=7.1"
      );
    }

    /// <summary>
    /// Executes a WIQL query and returns the ids of the matching work items (in query order).
    /// </summary>
    private int[] ExecuteWiql(string wiql, int top) {

      DevLogger.LogTrace(0, 99999, "WIQL: " + wiql);

      JObject wiqlBody = new JObject {
        ["query"] = wiql
      };

      JObject wiqlResult = _Client.PostJson(this.BuildWiqlUrl(top), wiqlBody, true);
      JArray workItems = wiqlResult["workItems"] as JArray;

      if (workItems == null) {
        return new int[0];
      }

      return workItems.Select((t) => (int)t["id"]).ToArray();
    }

    /// <summary>
    /// Gets EntityRefs by filter.
    /// </summary>
    public EntityRef<WorkItemIdentity>[] GetEntityRefs(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {
      WorkItem[] items = GetEntities(filter, sortedBy, limit, skip);
      EntityRef<WorkItemIdentity>[] refsArr = items.Select(ToEntityRef).ToArray();
      return refsArr;
    }

    /// <summary>
    /// NOT IMPLEMENTED: string search expressions (capability disabled).
    /// </summary>
    public EntityRef<WorkItemIdentity>[] GetEntityRefsBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {
      throw new NotSupportedException("String-based search expressions are not supported by this repository configuration.");
    }

    /// <summary>
    /// Reads EntityRefs by keys.
    /// </summary>
    public EntityRef<WorkItemIdentity>[] GetEntityRefsByKey(WorkItemIdentity[] keysToLoad) {
      WorkItem[] ents = GetEntitiesByKey(keysToLoad);
      EntityRef<WorkItemIdentity>[] refsArr = ents.Select(ToEntityRef).ToArray();
      return refsArr;
    }

    /// <summary>
    /// Loads WorkItems by filter using WIQL and field expansion.
    /// </summary>
    public WorkItem[] GetEntities(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {
      try {

        if (skip < 0) {
          skip = 0;
        }

        if (limit <= 0) {
          limit = 100;
        }

        // everything beyond the hard result limit is silently truncated (never an exception)
        if (skip >= _HardResultLimit) {
          DevLogger.LogTrace(0, 99999, "GetEntities: skip exceeds the hard result limit of " + _HardResultLimit.ToString(CultureInfo.InvariantCulture) + " - returning an empty result.");
          return new WorkItem[0];
        }

        if ((long)limit + skip > _HardResultLimit) {
          DevLogger.LogTrace(0, 99999, "GetEntities: limit + skip exceeds the hard result limit of " + _HardResultLimit.ToString(CultureInfo.InvariantCulture) + " - result is truncated.");
          limit = _HardResultLimit - skip;
        }

        AzureDevOpsWiqlBuilder builder = this.CreateWiqlBuilder();

        if (builder.IsAlwaysFalse(filter)) {
          return new WorkItem[0];
        }

        string wiql = builder.BuildQuery(filter, sortedBy);

        // include skip, the first 'skip' items are dropped locally
        int[] ids = this.ExecuteWiql(wiql, limit + skip);

        if (ids.Length == 0) {
          return new WorkItem[0];
        }

        // Apply skip / limit
        int[] sliced = ids.Skip(skip).ToArray();
        if (limit > 0 && sliced.Length > limit) {
          sliced = sliced.Take(limit).ToArray();
        }
        if (sliced.Length == 0) {
          return new WorkItem[0];
        }

        // Batch load fields
        WorkItem[] result = LoadWorkItemsByIds(sliced);
        return result;
      }
      catch (Exception ex) {
        DevLogger.LogCritical(ex);
        throw;
      }
    }

    /// <summary>
    /// NOT IMPLEMENTED: string search expressions (capability disabled).
    /// </summary>
    public WorkItem[] GetEntitiesBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {
      throw new NotSupportedException("String-based search expressions are not supported by this repository configuration.");
    }

    /// <summary>
    /// Loads WorkItems by Keys.
    /// </summary>
    public WorkItem[] GetEntitiesByKey(WorkItemIdentity[] keysToLoad) {
      if (keysToLoad == null || keysToLoad.Length == 0) {
        return new WorkItem[0];
      }

      try {
        List<int> ids = new List<int>();

        foreach (WorkItemIdentity key in keysToLoad) {

          int numericId;

          // non-numeric ids can never exist in Azure DevOps
          if (key != null && TryParseWorkItemId(key.OriginRelatedId, out numericId) && !ids.Contains(numericId)) {
            ids.Add(numericId);
          }

        }

        WorkItem[] result = LoadWorkItemsByIds(ids.ToArray());
        return result;
      }
      catch (Exception ex) {
        DevLogger.LogCritical(ex);
        throw;
      }
    }

    /// <summary>
    /// Loads a set of work items by numeric IDs with field and relation expansion.
    /// </summary>
    private WorkItem[] LoadWorkItemsByIds(int[] ids) {
      if (ids == null || ids.Length == 0) {
        return new WorkItem[0];
      }

      string url = _Client.BuildOrgApiUrl("wit/workitemsbatch?api-version=7.1");
      List<WorkItem> items = new List<WorkItem>();

      // the batch endpoint accepts at most 200 ids per request
      for (int offset = 0; offset < ids.Length; offset += _MaxBatchIds) {

        int[] chunk = ids.Skip(offset).Take(_MaxBatchIds).ToArray();

        // 'Omit': non-existing (deleted) ids are returned as null instead of failing the whole batch
        JObject body = new JObject {
          ["ids"] = new JArray(chunk),
          ["$expand"] = "Relations",
          ["errorPolicy"] = "Omit"
        };

        JObject result = _Client.PostJson(url, body, true);
        JArray value = result["value"] as JArray;

        if (value == null) {
          continue;
        }

        foreach (JToken token in value) {

          JObject workItem = token as JObject;

          if (workItem == null || workItem["id"] == null) {
            continue;
          }

          items.Add(FromAdoWorkItem(workItem));
        }

      }

      return items.ToArray();
    }

    /// <summary>
    /// Returns a dictionary projection (subset) by filter.
    /// </summary>
    public Dictionary<string, object>[] GetEntityFields(ExpressionTree filter, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {
      WorkItem[] items = GetEntities(filter, sortedBy, limit, skip);
      return items.Select(e => ProjectFields(e, includedFieldNames)).ToArray();
    }

    /// <summary>
    /// NOT IMPLEMENTED: string search expressions (capability disabled).
    /// </summary>
    public Dictionary<string, object>[] GetEntityFieldsBySearchExpression(string searchExpression, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {
      throw new NotSupportedException("String-based search expressions are not supported by this repository configuration.");
    }

    /// <summary>
    /// Returns a dictionary projection (subset) by keys.
    /// </summary>
    public Dictionary<string, object>[] GetEntityFieldsByKey(WorkItemIdentity[] keysToLoad, string[] includedFieldNames) {
      WorkItem[] items = GetEntitiesByKey(keysToLoad);
      return items.Select(e => ProjectFields(e, includedFieldNames)).ToArray();
    }

    /// <summary>
    /// Counts all work items in project.
    /// </summary>
    public int CountAll() {
      ExpressionTree any = ExpressionTree.Empty();
      return Count(any);
    }

    /// <summary>
    /// Counts by filter using WIQL.
    /// The result is capped at the hard result limit (counts beyond it are reported as the limit, never an exception).
    /// </summary>
    public int Count(ExpressionTree filter) {
      AzureDevOpsWiqlBuilder builder = this.CreateWiqlBuilder();

      if (builder.IsAlwaysFalse(filter)) {
        return 0;
      }

      string wiql = builder.BuildQuery(filter, new string[0]);
      int[] ids = this.ExecuteWiql(wiql, _HardResultLimit);

      if (ids.Length >= _HardResultLimit) {
        DevLogger.LogTrace(0, 99999, "Count: the query matches at least " + _HardResultLimit.ToString(CultureInfo.InvariantCulture) + " work items (hard result limit) - count is capped.");
        return _HardResultLimit;
      }

      return ids.Length;
    }

    /// <summary>
    /// NOT IMPLEMENTED: string search expressions (capability disabled).
    /// </summary>
    public int CountBySearchExpression(string searchExpression) {
      throw new NotSupportedException("String-based search expressions are not supported by this repository configuration.");
    }

    /// <summary>
    /// Checks for existence by single key.
    /// Only 'not found' results in false - other failures (authentication, network, ...) are thrown.
    /// </summary>
    public bool ContainsKey(WorkItemIdentity key) {

      int numericId;

      if (key == null || !TryParseWorkItemId(key.OriginRelatedId, out numericId)) {
        return false;
      }

      string url = _Client.BuildOrgApiUrl(
        "wit/workitems/" + numericId.ToString(CultureInfo.InvariantCulture) + "?api-version=7.1-preview.3&fields=System.Id"
      );
      JObject obj = _Client.TryGetJson(url);

      if (obj == null || obj["id"] == null) {
        return false;
      }

      return (int)obj["id"] > 0;
    }

    /// <summary>
    /// Adds or Updates selected fields. Returns fields that differ from input or null if not found (per contract).
    /// For ADO we simply return the persisted current state as dictionary.
    /// </summary>
    public Dictionary<string, object> AddOrUpdateEntityFields(Dictionary<string, object> fields) {

      WorkItem entity = this.TryLoadAndApplyFields(fields);

      if (entity == null) {

        entity = DictionaryToEntity(fields);

        // a given id which does not exist cannot be honored (ids are generated by Azure DevOps)
        entity.OriginRelatedId = string.Empty;

        WorkItem created = this.AddOrUpdateEntity(entity);

        if (created == null) {
          return null;
        }

        return EntityToDictionary(created);
      }

      if (!this.UpdateWorkItem(entity, CollectGivenFieldNames(fields))) {
        return null;
      }

      WorkItem updated = this.GetEntitiesByKey(new[] { WorkItemIdentity.FromModel(entity) }).FirstOrDefault();

      if (updated == null) {
        return null;
      }

      return EntityToDictionary(updated);
    }

    /// <summary>
    /// Collects the names of the explicitly given fields (these may be cleared by a field-based update).
    /// </summary>
    private static HashSet<string> CollectGivenFieldNames(Dictionary<string, object> fields) {

      HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      foreach (string key in fields.Keys) {
        names.Add(key);
      }

      return names;
    }

    /// <summary>
    /// Add or Update a WorkItem. If OriginRelatedId is present, we update; otherwise create.
    /// </summary>
    public WorkItem AddOrUpdateEntity(WorkItem entity) {
      try {
        if (entity == null) {
          throw new ArgumentNullException(nameof(entity));
        }

        if (string.IsNullOrWhiteSpace(entity.OriginRelatedId)) {
          string newId = CreateWorkItem(entity);
          entity.OriginRelatedId = newId;
          WorkItem fresh = GetEntitiesByKey(new[] { WorkItemIdentity.FromModel(entity) }).FirstOrDefault();
          return fresh;
        }
        else {

          if (!this.UpdateWorkItem(entity, null)) {
            throw new NotSupportedException(
              "The work item id '" + entity.OriginRelatedId + "' does not exist - ids are generated by Azure DevOps and cannot be specified when adding work items."
            );
          }

          WorkItem fresh = GetEntitiesByKey(new[] { WorkItemIdentity.FromModel(entity) }).FirstOrDefault();
          return fresh;
        }
      }
      catch (Exception ex) {
        DevLogger.LogCritical(ex);
        throw;
      }
    }

    /// <summary>
    /// Tries to update certain fields for an existing entity; returns final field snapshot or null if not found.
    /// </summary>
    public Dictionary<string, object> TryUpdateEntityFields(Dictionary<string, object> fields) {
      try {
        WorkItem entity = this.TryLoadAndApplyFields(fields);

        if (entity == null) {
          return null;
        }

        if (!this.UpdateWorkItem(entity, CollectGivenFieldNames(fields))) {
          return null;
        }

        WorkItem updated = this.GetEntitiesByKey(new[] { WorkItemIdentity.FromModel(entity) }).FirstOrDefault();

        if (updated == null) {
          return null;
        }

        return EntityToDictionary(updated);
      }
      catch (Exception ex) {
        DevLogger.LogCritical(ex);
        throw;
      }
    }

    /// <summary>
    /// Updates all updatable fields; returns updated entity or null if not found.
    /// </summary>
    public WorkItem TryUpdateEntity(WorkItem entity) {
      try {
        if (entity == null || string.IsNullOrWhiteSpace(entity.OriginRelatedId)) {
          throw new ArgumentException("TryUpdateEntity requires an existing OriginRelatedId.");
        }

        if (!this.UpdateWorkItem(entity, null)) {
          return null;
        }

        WorkItem fresh = this.GetEntitiesByKey(new[] { WorkItemIdentity.FromModel(entity) }).FirstOrDefault();
        return fresh;
      }
      catch (Exception ex) {
        DevLogger.LogCritical(ex);
        throw;
      }
    }

    /// <summary>
    /// Tries to add entity, returns the new key or null if the work item already exists.
    /// Failures (authentication, validation, network) are thrown and NOT reported as 'duplicate'.
    /// Because Azure DevOps generates the ids, a given (but not existing) 'OriginRelatedId' cannot be honored
    /// and results in a NotSupportedException.
    /// </summary>
    public WorkItemIdentity TryAddEntity(WorkItem entity) {
      try {
        if (entity == null) {
          throw new ArgumentNullException(nameof(entity));
        }

        if (!string.IsNullOrWhiteSpace(entity.OriginRelatedId)) {

          if (this.ContainsKey(new WorkItemIdentity(_Origin, entity.OriginRelatedId))) {
            return null;
          }

          throw new NotSupportedException(
            "The work item id '" + entity.OriginRelatedId + "' does not exist - ids are generated by Azure DevOps and cannot be specified when adding work items."
          );
        }

        string id = CreateWorkItem(entity);
        WorkItemIdentity key = new WorkItemIdentity {
          Origin = _Origin,
          OriginRelatedId = id
        };
        return key;
      }
      catch (Exception ex) {
        DevLogger.LogCritical(ex);
        throw;
      }
    }

    /// <summary>
    /// Massupdate by keys: not supported in this minimal version.
    /// </summary>
    public WorkItemIdentity[] MassupdateByKeys(WorkItemIdentity[] keysToUpdate, Dictionary<string, object> fields) {
      throw new NotSupportedException("Massupdate is not enabled in this repository.");
    }

    /// <summary>
    /// Massupdate by filter: not supported in this minimal version.
    /// </summary>
    public WorkItemIdentity[] Massupdate(ExpressionTree filter, Dictionary<string, object> fields) {
      throw new NotSupportedException("Massupdate is not enabled in this repository.");
    }

    /// <summary>
    /// Massupdate by search expression: not supported in this minimal version.
    /// </summary>
    public WorkItemIdentity[] MassupdateBySearchExpression(string searchExpression, Dictionary<string, object> fields) {
      throw new NotSupportedException("Massupdate is not enabled in this repository.");
    }

    /// <summary>
    /// Tries to delete entities by keys. Returns only deleted keys.
    /// </summary>
    public WorkItemIdentity[] TryDeleteEntities(WorkItemIdentity[] keysToDelete) {
      if (keysToDelete == null || keysToDelete.Length == 0) {
        return new WorkItemIdentity[0];
      }

      List<WorkItemIdentity> deleted = new List<WorkItemIdentity>();
      foreach (WorkItemIdentity key in keysToDelete) {

        int numericId;

        if (key == null || !TryParseWorkItemId(key.OriginRelatedId, out numericId)) {
          continue;
        }

        try {
          string url = _Client.BuildOrgApiUrl("wit/workitems/" + numericId.ToString(CultureInfo.InvariantCulture) + "?api-version=7.1-preview.3");
          bool ok = _Client.Delete(url);
          if (ok) {
            deleted.Add(key);
          }
        }
        catch (Exception ex) {
          DevLogger.LogCritical(ex);
        }
      }

      return deleted.ToArray();
    }

    /// <summary>
    /// Loads the existing work item addressed by the key fields ('Origin', 'OriginRelatedId') and applies the
    /// given fields onto it, so that a partial update does not reset the fields which were not given.
    /// Returns null if the key is missing or the work item does not exist.
    /// </summary>
    private WorkItem TryLoadAndApplyFields(Dictionary<string, object> fields) {

      if (fields == null) {
        throw new ArgumentNullException(nameof(fields));
      }

      string id = string.Empty;

      foreach (KeyValuePair<string, object> field in fields) {
        if (string.Equals(field.Key, nameof(WorkItem.OriginRelatedId), StringComparison.OrdinalIgnoreCase) && field.Value != null) {
          id = Convert.ToString(field.Value, CultureInfo.InvariantCulture);
        }
      }

      int numericId;

      if (!TryParseWorkItemId(id, out numericId)) {
        return null;
      }

      WorkItem[] loaded = this.LoadWorkItemsByIds(new int[] { numericId });

      if (loaded.Length == 0 || loaded[0] == null) {
        return null;
      }

      WorkItem entity = loaded[0];

      // only the given additional fields are patched (loaded ones like 'System.Reason' must not be written back)
      entity.AdditionalFields = null;

      foreach (KeyValuePair<string, object> field in fields) {

        if (string.Equals(field.Key, nameof(WorkItem.Origin), StringComparison.OrdinalIgnoreCase)) {
          continue;
        }

        entity[field.Key] = field.Value;
      }

      // linked items were loaded from ADO - re-adding them would duplicate the relations
      entity.LinkedItems = new LinkedItem[0];

      return entity;
    }

    /// <summary>
    /// Updating the key is not supported in ADO in a simple way.
    /// </summary>
    public bool TryUpdateKey(WorkItemIdentity currentKey, WorkItemIdentity newKey) {
      throw new NotSupportedException("Key updates are not supported for Azure DevOps Work Items.");
    }

    // ------------------------------------------------------------
    // Mapping and helpers
    // ------------------------------------------------------------

    /// <summary>
    /// Discovers the additional (non-universal) fields of the default work item type, e.g. 'Custom.Severity'
    /// or 'Microsoft.VSTS.Common.Priority', including their allowed values (picklists) and writeability.
    /// Fields which are already mapped to universal WorkItem properties (title, state, area, ...) are not returned.
    /// Throws (AzureDevOpsApiException / HttpRequestException) if Azure DevOps cannot be reached.
    /// </summary>
    public AzureDevOpsFieldInfo[] GetFieldDefinitions() {

      Dictionary<string, AdoFieldDefinition> organizationFields = this.GetAdoFieldDefinitions();

      string url = _Client.BuildProjectApiUrl(
        this.ProjectName,
        "wit/workitemtypes/" + Uri.EscapeDataString(_DefaultWorkItemType) + "/fields?$expand=allowedValues&api-version=7.1"
      );

      JObject response = _Client.GetJson(url);
      JArray values = response["value"] as JArray;
      List<AzureDevOpsFieldInfo> result = new List<AzureDevOpsFieldInfo>();

      if (values == null) {
        return result.ToArray();
      }

      foreach (JObject field in values.OfType<JObject>()) {

        string referenceName = (string)field["referenceName"];

        if (string.IsNullOrWhiteSpace(referenceName) || IsMappedAdoField(referenceName)) {
          continue;
        }

        string displayName = (string)field["name"];

        if (string.IsNullOrWhiteSpace(displayName)) {
          displayName = referenceName;
        }

        string adoType = string.Empty;
        AdoFieldDefinition organizationField;

        if (organizationFields.TryGetValue(referenceName, out organizationField) && organizationField.Type != null) {
          adoType = organizationField.Type;
        }

        List<string> allowedValues = new List<string>();
        JArray allowedValuesArray = field["allowedValues"] as JArray;

        if (allowedValuesArray != null) {

          foreach (JToken allowedValue in allowedValuesArray) {

            if (allowedValue.Type == JTokenType.Object || allowedValue.Type == JTokenType.Array || allowedValue.Type == JTokenType.Null) {
              continue;
            }

            allowedValues.Add(Convert.ToString(((JValue)allowedValue).Value, CultureInfo.InvariantCulture));
          }

        }

        result.Add(new AzureDevOpsFieldInfo(
          referenceName, displayName, adoType, this.IsWritableAdditionalAdoField(referenceName), allowedValues.ToArray()
        ));
      }

      string[] teamBoardColumns = this.GetTeamBoardColumnNames();

      if (teamBoardColumns.Length > 0) {
        result.Add(new AzureDevOpsFieldInfo(
          TeamBoardColumnFieldName, "Board column (" + _TeamName + ")", "string", true, teamBoardColumns
        ));
      }

      return result.ToArray();
    }

    /// <summary>
    /// Loads the catalogs of the project: the area paths (restricted to the area scope of the storage area), the members
    /// of all teams of the project, the tags and the enabled work item types including their colors.
    /// Every part is loaded independently - a part which cannot be loaded (e.g. missing PAT scope) stays empty.
    /// </summary>
    public AzureDevOpsCatalog GetCatalog() {

      AzureDevOpsCatalog catalog = new AzureDevOpsCatalog();

      catalog.Areas = this.TryLoadCatalogPart("areas", () => {

        JObject rootNode = _Client.GetJson(_Client.BuildProjectApiUrl(
          this.ProjectName, "wit/classificationnodes/areas?$depth=10&api-version=7.1"
        ));

        return AzureDevOpsCatalogParser.ParseAreas(rootNode, ConvertAdoPathToUniversalPath(this.AreaScopePath, this.ProjectName));
      });

      catalog.Tags = this.TryLoadCatalogPart("tags", () => {
        return AzureDevOpsCatalogParser.ParseTags(_Client.GetJson(_Client.BuildProjectApiUrl(this.ProjectName, "wit/tags?api-version=7.1")));
      });

      catalog.WorkItemTypes = this.TryLoadCatalogPart("work item types", () => {
        return AzureDevOpsCatalogParser.ParseWorkItemTypes(_Client.GetJson(_Client.BuildProjectApiUrl(this.ProjectName, "wit/workitemtypes?api-version=7.1")));
      });

      catalog.Persons = this.TryLoadCatalogPart("team members", () => {

        string projectSegment = Uri.EscapeDataString(this.ProjectName);
        JObject teams = _Client.GetJson(_Client.BuildOrgApiUrl("projects/" + projectSegment + "/teams?$top=200&api-version=7.1"));
        Dictionary<string, AzureDevOpsCatalogEntry> persons = new Dictionary<string, AzureDevOpsCatalogEntry>(StringComparer.OrdinalIgnoreCase);

        foreach (string teamId in AzureDevOpsCatalogParser.ParseTeamIds(teams)) {

          JObject members = _Client.GetJson(_Client.BuildOrgApiUrl(
            "projects/" + projectSegment + "/teams/" + Uri.EscapeDataString(teamId) + "/members?$top=1000&api-version=7.1"
          ));

          AzureDevOpsCatalogParser.AddTeamMembers(members, persons);
        }

        return persons.Values.ToArray();
      });

      return catalog;
    }

    private AzureDevOpsCatalogEntry[] TryLoadCatalogPart(string partName, Func<AzureDevOpsCatalogEntry[]> load) {

      try {
        return load.Invoke();
      }
      catch (Exception ex) when (ex is InvalidOperationException || ex is HttpRequestException || ex is JsonException) {
        // the catalogs are optional (e.g. the PAT may lack the scope to read the teams)
        System.Diagnostics.Trace.TraceWarning("Loading the " + partName + " of Azure DevOps failed: " + ex.Message);
        return new AzureDevOpsCatalogEntry[0];
      }

    }

    /// <summary>
    /// Determines whether the ADO field is already mapped to a typed WorkItem property.
    /// </summary>
    private static bool IsMappedAdoField(string fieldReferenceName) {
      if (string.IsNullOrWhiteSpace(fieldReferenceName)) {
        return false;
      }
      return _MappedAdoFields.Contains(fieldReferenceName);
    }

    /// <summary>
    /// Determines whether a field name is a safe Azure DevOps reference name.
    /// </summary>
    private static bool IsSafeAdoReferenceName(string fieldReferenceName) {
      if (string.IsNullOrWhiteSpace(fieldReferenceName)) {
        return false;
      }

      bool hasDot = false;
      for (int i = 0; i < fieldReferenceName.Length; i++) {
        char c = fieldReferenceName[i];
        if (c == '.') {
          hasDot = true;
          continue;
        }
        if (c == '_') {
          continue;
        }
        if (char.IsLetterOrDigit(c)) {
          continue;
        }
        return false;
      }
      return hasDot;
    }

    /// <summary>
    /// Determines whether an additional ADO field may be patched back to Azure DevOps.
    /// </summary>
    private bool IsWritableAdditionalAdoField(string fieldReferenceName) {
      if (!IsSafeAdoReferenceName(fieldReferenceName)) {
        return false;
      }
      if (IsMappedAdoField(fieldReferenceName)) {
        return false;
      }

      Dictionary<string, AdoFieldDefinition> definitions = this.GetAdoFieldDefinitions();
      AdoFieldDefinition definition;
      if (definitions.TryGetValue(fieldReferenceName, out definition)) {
        return !definition.IsReadOnly;
      }

      if (fieldReferenceName.StartsWith("System.", StringComparison.OrdinalIgnoreCase)) {
        return _WritableSystemAdoFields.Contains(fieldReferenceName);
      }

      return true;
    }

    /// <summary>
    /// Returns cached Azure DevOps field definitions for writeability checks.
    /// </summary>
    private Dictionary<string, AdoFieldDefinition> GetAdoFieldDefinitions() {
      if (_AdoFieldDefinitions != null) {
        return _AdoFieldDefinitions;
      }

      lock (_AdoFieldDefinitionsSync) {
        if (_AdoFieldDefinitions == null) {
          _AdoFieldDefinitions = LoadAdoFieldDefinitions();
        }
        return _AdoFieldDefinitions;
      }
    }

    /// <summary>
    /// Loads Azure DevOps field definitions from the project collection.
    /// </summary>
    private Dictionary<string, AdoFieldDefinition> LoadAdoFieldDefinitions() {
      Dictionary<string, AdoFieldDefinition> definitions = new Dictionary<string, AdoFieldDefinition>(StringComparer.OrdinalIgnoreCase);
      try {
        string url = _Client.BuildOrgApiUrl("wit/fields?api-version=7.1-preview.3");
        JObject response = _Client.GetJson(url);
        JArray values = response["value"] as JArray;
        if (values == null) {
          return definitions;
        }

        foreach (JObject field in values.OfType<JObject>()) {
          string referenceName = (string)field["referenceName"];
          if (string.IsNullOrWhiteSpace(referenceName)) {
            continue;
          }

          bool isReadOnly = false;
          JToken readOnlyToken = field["readOnly"];
          if (readOnlyToken != null && readOnlyToken.Type != JTokenType.Null) {
            isReadOnly = readOnlyToken.ToObject<bool>();
          }

          definitions[referenceName] = new AdoFieldDefinition(referenceName, (string)field["type"], isReadOnly);
        }
      }
      catch (Exception ex) {
        DevLogger.LogTrace(0, 99999, "Could not load Azure DevOps field definitions. Falling back to reference-name based write checks: " + ex.Message);
      }
      return definitions;
    }

    /// <summary>
    /// Creates a new Work Item and returns the new numeric id as string.
    /// </summary>
    private string CreateWorkItem(WorkItem entity) {

      string workItemType = _DefaultWorkItemType;

      if (!string.IsNullOrWhiteSpace(entity.Class)) {
        // Allow Class like "AzureDevOps.Bug" to select type
        if (entity.Class.StartsWith(_AzureDevOpsClassPrefix, StringComparison.OrdinalIgnoreCase)) {
          workItemType = entity.Class.Substring(_AzureDevOpsClassPrefix.Length);
        }
      }

      string url = _Client.BuildProjectApiUrl(this.ProjectName, "wit/workitems/$" + Uri.EscapeDataString(workItemType) + "?api-version=7.1-preview.3");
      JArray patch = this.BuildCreatePatch(entity);
      JObject created = _Client.PatchJson(url, patch);
      int id = (int)created["id"];

      return id.ToString(CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// Updates an existing work item NON-DESTRUCTIVELY: the current server state is loaded and only fields whose
    /// value really differs are patched. Empty/default values (like empty 'Tags' or 'EstimatedEffort' = 0) never
    /// clear a field, unless the field is listed in 'ClearableFieldNames' or was explicitly given in a field-based update.
    /// A revision given via the additional field 'System.Rev' is checked (optimistic concurrency) - in any case the
    /// patch contains a '/rev' test operation, so that changes made between loading and patching are not overwritten.
    /// Returns false if the work item does not exist.
    /// </summary>
    private bool UpdateWorkItem(WorkItem entity, HashSet<string> explicitlyGivenFieldNames) {

      int numericId;

      if (!TryParseWorkItemId(entity.OriginRelatedId, out numericId)) {
        return false;
      }

      string idText = numericId.ToString(CultureInfo.InvariantCulture);
      JObject current = _Client.TryGetJson(_Client.BuildOrgApiUrl("wit/workitems/" + idText + "?$expand=relations&api-version=7.1"));

      if (current == null) {
        return false;
      }

      int currentRevision = 0;
      bool hasRevision = TryReadRevision(current["rev"], out currentRevision);

      int expectedRevision;

      if (TryGetExpectedRevision(entity, out expectedRevision)) {

        if (hasRevision && expectedRevision != currentRevision) {
          throw new System.Data.DBConcurrencyException(
            "The work item " + idText + " was modified concurrently (expected revision " + expectedRevision.ToString(CultureInfo.InvariantCulture) +
            ", current revision " + currentRevision.ToString(CultureInfo.InvariantCulture) + ")."
          );
        }

      }
      else {
        expectedRevision = currentRevision;
      }

      JArray patch = this.BuildUpdatePatch(entity, current, hasRevision, expectedRevision, explicitlyGivenFieldNames);

      if (!ContainsFieldOrRelationOperation(patch)) {
        // nothing changed - no request (and no new revision) is required
        return true;
      }

      _Client.PatchJson(_Client.BuildOrgApiUrl("wit/workitems/" + idText + "?api-version=7.1-preview.3"), patch);

      return true;
    }

    /// <summary>
    /// Determines whether the patch contains at least one operation besides the revision test.
    /// </summary>
    private static bool ContainsFieldOrRelationOperation(JArray patch) {

      foreach (JToken operation in patch) {
        if (!string.Equals((string)operation["op"], "test", StringComparison.Ordinal)) {
          return true;
        }
      }

      return false;
    }

    /// <summary>
    /// Reads the expected revision from the additional field 'System.Rev' (if present and numeric).
    /// </summary>
    private static bool TryGetExpectedRevision(WorkItem entity, out int revision) {

      revision = 0;

      if (entity.AdditionalFields == null) {
        return false;
      }

      foreach (KeyValuePair<string, object> field in entity.AdditionalFields) {
        if (string.Equals(field.Key, _AdoFieldRevision, StringComparison.OrdinalIgnoreCase)) {
          return TryReadRevision(field.Value, out revision);
        }
      }

      return false;
    }

    /// <summary>
    /// Reads a positive revision number from a JSON token or CLR value.
    /// </summary>
    private static bool TryReadRevision(object value, out int revision) {

      revision = 0;

      if (value == null) {
        return false;
      }

      JToken token = value as JToken;

      if (token != null) {

        if (token.Type == JTokenType.Null) {
          return false;
        }

        value = token.ToString();
      }

      string text = Convert.ToString(value, CultureInfo.InvariantCulture);

      if (!int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out revision)) {
        return false;
      }

      return revision > 0;
    }

    /// <summary>
    /// Determines whether a field may be cleared (opt-in via 'ClearableFieldNames' or explicitly given field names).
    /// Both the universal name and the Azure DevOps reference name are accepted.
    /// </summary>
    private bool IsClearable(HashSet<string> explicitlyGivenFieldNames, string universalFieldName, string adoReferenceName) {

      if (explicitlyGivenFieldNames != null) {

        if (explicitlyGivenFieldNames.Contains(universalFieldName) || explicitlyGivenFieldNames.Contains(adoReferenceName)) {
          return true;
        }

      }

      foreach (string clearableFieldName in _ClearableFieldNames) {

        if (string.Equals(clearableFieldName, universalFieldName, StringComparison.OrdinalIgnoreCase)) {
          return true;
        }

        if (string.Equals(clearableFieldName, adoReferenceName, StringComparison.OrdinalIgnoreCase)) {
          return true;
        }

      }

      return false;
    }

    /// <summary>
    /// Builds JSON Patch operations for creating a work item (empty values are omitted).
    /// </summary>
    private JArray BuildCreatePatch(WorkItem entity) {

      List<JObject> ops = new List<JObject>();

      AddFieldPatch(ops, _AdoFieldTitle, entity.Title);

      if (!string.IsNullOrWhiteSpace(entity.BodyContent)) {
        AddFieldPatch(ops, _AdoFieldDescription, ConvertBodyContentToAdoHtml(entity.BodyContent, entity.BodyContentMimetype));
      }

      string[] tags = NormalizeTags(entity.Tags);

      if (tags.Length > 0) {
        AddFieldPatch(ops, _AdoFieldTags, string.Join("; ", tags));
      }

      if (!string.IsNullOrWhiteSpace(entity.AssignedTo)) {
        AddFieldPatch(ops, _AdoFieldAssignedTo, entity.AssignedTo.Trim());
      }

      if (!string.IsNullOrWhiteSpace(entity.ProgressState)) {
        AddFieldPatch(ops, _AdoFieldState, ConvertModelStateToAdo(entity.ProgressState));
      }

      if (!IsRootPath(entity.ConcernArea)) {
        AddFieldPatch(ops, _AdoFieldAreaPath, ConvertUniversalPathToAdoPath(entity.ConcernArea, this.ProjectName));
      }

      if (entity.ManualReorderedPriority > 0) {
        AddFieldPatch(ops, _AdoFieldStackRank, entity.ManualReorderedPriority);
      }

      if (entity.EstimatedEffort > 0) {
        AddFieldPatch(ops, _AdoFieldRemainingWork, entity.EstimatedEffort);
      }

      if (entity.ProgressEffort > 0) {
        AddFieldPatch(ops, _AdoFieldCompletedWork, entity.ProgressEffort);
      }

      this.AddAdditionalFieldPatchOperations(ops, entity);
      AddRelationPatchOperations(ops, entity, new HashSet<string>(StringComparer.Ordinal));

      return new JArray(ops.ToArray());
    }

    /// <summary>
    /// Builds the JSON Patch operations for a non-destructive update (diff against the current server state).
    /// </summary>
    private JArray BuildUpdatePatch(WorkItem entity, JObject current, bool hasRevision, int expectedRevision, HashSet<string> explicitlyGivenFieldNames) {

      List<JObject> ops = new List<JObject>();
      JObject currentFields = current["fields"] as JObject;

      if (currentFields == null) {
        currentFields = new JObject();
      }

      if (hasRevision) {
        ops.Add(new JObject {
          ["op"] = "test",
          ["path"] = "/rev",
          ["value"] = expectedRevision
        });
      }

      // the title is mandatory in Azure DevOps and therefore never cleared
      if (!string.IsNullOrWhiteSpace(entity.Title)) {

        string currentTitle = GetField<string>(currentFields, _AdoFieldTitle, "");

        if (!string.Equals(entity.Title, currentTitle, StringComparison.Ordinal)) {
          AddFieldPatch(ops, _AdoFieldTitle, entity.Title);
        }

      }

      string currentDescription = GetField<string>(currentFields, _AdoFieldDescription, "");

      if (!string.IsNullOrWhiteSpace(entity.BodyContent)) {

        string description = ConvertBodyContentToAdoHtml(entity.BodyContent, entity.BodyContentMimetype);

        if (!string.Equals(description, currentDescription, StringComparison.Ordinal)) {
          AddFieldPatch(ops, _AdoFieldDescription, description);
        }

      }
      else if (currentDescription.Length > 0 && this.IsClearable(explicitlyGivenFieldNames, nameof(WorkItem.BodyContent), _AdoFieldDescription)) {
        AddFieldRemove(ops, _AdoFieldDescription);
      }

      string[] desiredTags = NormalizeTags(entity.Tags);
      string[] currentTags = SplitTags(GetField<string>(currentFields, _AdoFieldTags, ""));

      if (desiredTags.Length > 0) {

        if (!AreSameTags(desiredTags, currentTags)) {
          AddFieldPatch(ops, _AdoFieldTags, string.Join("; ", desiredTags));
        }

      }
      else if (currentTags.Length > 0 && this.IsClearable(explicitlyGivenFieldNames, nameof(WorkItem.Tags), _AdoFieldTags)) {
        AddFieldRemove(ops, _AdoFieldTags);
      }

      JToken currentAssignee = currentFields[_AdoFieldAssignedTo];
      bool hasCurrentAssignee = currentAssignee != null && currentAssignee.Type != JTokenType.Null;

      if (!string.IsNullOrWhiteSpace(entity.AssignedTo)) {

        if (!IsSameIdentity(entity.AssignedTo.Trim(), currentAssignee)) {
          AddFieldPatch(ops, _AdoFieldAssignedTo, entity.AssignedTo.Trim());
        }

      }
      else if (hasCurrentAssignee && this.IsClearable(explicitlyGivenFieldNames, nameof(WorkItem.AssignedTo), _AdoFieldAssignedTo)) {
        AddFieldRemove(ops, _AdoFieldAssignedTo);
      }

      // the state cannot be cleared - an empty state just keeps the current one
      if (!string.IsNullOrWhiteSpace(entity.ProgressState)) {

        string currentState = GetField<string>(currentFields, _AdoFieldState, "");

        if (!IsEquivalentState(entity.ProgressState, currentState)) {
          AddFieldPatch(ops, _AdoFieldState, ConvertModelStateToAdo(entity.ProgressState));
        }

      }

      string currentArea = GetField<string>(currentFields, _AdoFieldAreaPath, "");

      if (!IsRootPath(entity.ConcernArea)) {

        string desiredArea = ConvertUniversalPathToAdoPath(entity.ConcernArea, this.ProjectName);

        if (!string.Equals(desiredArea, currentArea, StringComparison.OrdinalIgnoreCase)) {
          AddFieldPatch(ops, _AdoFieldAreaPath, desiredArea);
        }

      }
      else if (this.IsClearable(explicitlyGivenFieldNames, nameof(WorkItem.ConcernArea), _AdoFieldAreaPath)) {

        // an area path cannot be removed - 'clearing' resets it to the project root
        if (currentArea.Length > 0 && !string.Equals(currentArea, this.ProjectName, StringComparison.OrdinalIgnoreCase)) {
          AddFieldPatch(ops, _AdoFieldAreaPath, this.ProjectName);
        }

      }

      this.AddNumberUpdatePatch(ops, currentFields, _AdoFieldStackRank, nameof(WorkItem.ManualReorderedPriority), entity.ManualReorderedPriority, explicitlyGivenFieldNames);
      this.AddNumberUpdatePatch(ops, currentFields, _AdoFieldRemainingWork, nameof(WorkItem.EstimatedEffort), entity.EstimatedEffort, explicitlyGivenFieldNames);
      this.AddNumberUpdatePatch(ops, currentFields, _AdoFieldCompletedWork, nameof(WorkItem.ProgressEffort), entity.ProgressEffort, explicitlyGivenFieldNames);

      this.AddAdditionalFieldUpdatePatchOperations(ops, entity, currentFields, explicitlyGivenFieldNames);

      HashSet<string> existingRelations = CollectRelationKeys(current["relations"] as JArray);
      AddRelationPatchOperations(ops, entity, existingRelations);

      return new JArray(ops.ToArray());
    }

    /// <summary>
    /// Adds a patch for a numeric field. Values are compared after rounding (like they are read), so that fractional
    /// server values are not overwritten by their rounded representation. 0 only resets the field if it is clearable.
    /// </summary>
    private void AddNumberUpdatePatch(List<JObject> ops, JObject currentFields, string adoReferenceName, string universalFieldName, long desiredValue, HashSet<string> explicitlyGivenFieldNames) {

      JToken currentToken = currentFields[adoReferenceName];
      bool hasCurrent = currentToken != null && currentToken.Type != JTokenType.Null;
      double currentValue = 0;

      if (hasCurrent) {
        currentValue = GetField<double>(currentFields, adoReferenceName, 0);
      }

      if (desiredValue > 0) {

        if (!hasCurrent || Math.Round(currentValue) != desiredValue) {
          AddFieldPatch(ops, adoReferenceName, desiredValue);
        }

        return;
      }

      if (hasCurrent && currentValue != 0 && this.IsClearable(explicitlyGivenFieldNames, universalFieldName, adoReferenceName)) {
        AddFieldPatch(ops, adoReferenceName, 0);
      }

    }

    /// <summary>
    /// Adds patch operations for changed dynamic ADO fields (AdditionalFields). Unchanged values (e.g. loaded
    /// identity objects) are skipped, empty values only clear the field if it is clearable.
    /// </summary>
    private void AddAdditionalFieldUpdatePatchOperations(List<JObject> ops, WorkItem entity, JObject currentFields, HashSet<string> explicitlyGivenFieldNames) {

      if (entity.AdditionalFields == null) {
        return;
      }

      foreach (KeyValuePair<string, object> field in entity.AdditionalFields) {

        if (string.Equals(field.Key, TeamBoardColumnFieldName, StringComparison.OrdinalIgnoreCase)) {
          this.AddTeamBoardColumnUpdatePatch(ops, field.Value, currentFields);
          continue;
        }

        if (!this.IsWritableAdditionalAdoField(field.Key)) {
          continue;
        }

        JToken desiredToken = ToJToken(field.Value);
        JToken currentToken = currentFields[field.Key];
        bool hasCurrent = currentToken != null && currentToken.Type != JTokenType.Null;

        if (IsEmptyToken(desiredToken)) {

          if (hasCurrent && this.IsClearable(explicitlyGivenFieldNames, field.Key, field.Key)) {
            AddFieldRemove(ops, field.Key);
          }

          continue;
        }

        if (hasCurrent && JToken.DeepEquals(desiredToken, currentToken)) {
          continue;
        }

        AddFieldPatch(ops, field.Key, desiredToken);
      }

    }

    /// <summary>
    /// Adds an 'add' operation for a field.
    /// </summary>
    private static void AddFieldPatch(List<JObject> ops, string adoReferenceName, object value) {
      AddPatch(ops, "add", "/fields/" + EscapeJsonPointerSegment(adoReferenceName), value);
    }

    /// <summary>
    /// Adds a 'remove' operation for a field (clears the field).
    /// </summary>
    private static void AddFieldRemove(List<JObject> ops, string adoReferenceName) {

      JObject operation = new JObject {
        ["op"] = "remove",
        ["path"] = "/fields/" + EscapeJsonPointerSegment(adoReferenceName)
      };

      ops.Add(operation);
    }

    /// <summary>
    /// Adds one patch op.
    /// </summary>
    private static void AddPatch(List<JObject> ops, string op, string path, object value) {

      JObject operation = new JObject {
        ["op"] = op,
        ["path"] = path,
        ["value"] = ToJToken(value)
      };

      ops.Add(operation);
    }

    /// <summary>
    /// Converts a CLR value (or JSON token) to a JSON token.
    /// </summary>
    private static JToken ToJToken(object value) {

      if (value == null) {
        return JValue.CreateNull();
      }

      JToken token = value as JToken;

      if (token != null) {
        return token.DeepClone();
      }

      return JToken.FromObject(value);
    }

    /// <summary>
    /// Determines whether a JSON token represents an empty value (null or whitespace string).
    /// </summary>
    private static bool IsEmptyToken(JToken token) {

      if (token == null || token.Type == JTokenType.Null || token.Type == JTokenType.Undefined) {
        return true;
      }

      if (token.Type == JTokenType.String) {
        return string.IsNullOrWhiteSpace((string)token);
      }

      return false;
    }

    /// <summary>
    /// Adds patch operations for dynamic ADO fields stored in AdditionalFields (used on create, empty values are omitted).
    /// </summary>
    private void AddAdditionalFieldPatchOperations(List<JObject> ops, WorkItem entity) {

      if (entity == null || entity.AdditionalFields == null) {
        return;
      }

      foreach (KeyValuePair<string, object> field in entity.AdditionalFields) {

        // the team board column of a new work item results from its state
        if (string.Equals(field.Key, TeamBoardColumnFieldName, StringComparison.OrdinalIgnoreCase)) {
          continue;
        }

        if (!this.IsWritableAdditionalAdoField(field.Key)) {
          continue;
        }

        JToken value = ToJToken(field.Value);

        if (IsEmptyToken(value)) {
          continue;
        }

        AddFieldPatch(ops, field.Key, value);
      }

    }

    /// <summary>
    /// Adds relation operations for all linked items which do not exist yet (existing relations are never duplicated).
    /// </summary>
    private static void AddRelationPatchOperations(List<JObject> ops, WorkItem entity, HashSet<string> existingRelationKeys) {

      if (entity.LinkedItems == null) {
        return;
      }

      foreach (LinkedItem link in entity.LinkedItems) {

        JObject relation = ConvertLinkedItemToRelation(link);

        if (relation == null) {
          continue;
        }

        string key = BuildRelationKey((string)relation["rel"], (string)relation["url"]);

        if (!existingRelationKeys.Add(key)) {
          continue;
        }

        JObject operation = new JObject {
          ["op"] = "add",
          ["path"] = "/relations/-",
          ["value"] = relation
        };

        ops.Add(operation);
      }

    }

    /// <summary>
    /// Collects the identity keys of the existing relations of a work item.
    /// </summary>
    private static HashSet<string> CollectRelationKeys(JArray relations) {

      HashSet<string> keys = new HashSet<string>(StringComparer.Ordinal);

      if (relations == null) {
        return keys;
      }

      foreach (JObject relation in relations.OfType<JObject>()) {
        keys.Add(BuildRelationKey((string)relation["rel"], (string)relation["url"]));
      }

      return keys;
    }

    /// <summary>
    /// Builds a comparable key for a relation. Work item links are compared by link type and target id
    /// (Azure DevOps may return urls containing the project guid), other relations by their full url.
    /// </summary>
    internal static string BuildRelationKey(string rel, string url) {

      string relation = string.Empty;
      string target = string.Empty;

      if (rel != null) {
        relation = rel.Trim().ToLowerInvariant();
      }

      if (url != null) {
        target = url.Trim().ToLowerInvariant();
      }

      if (relation.StartsWith("system.linktypes.", StringComparison.Ordinal)) {

        int lastSlash = target.TrimEnd('/').LastIndexOf('/');

        if (lastSlash >= 0) {
          target = target.TrimEnd('/').Substring(lastSlash + 1);
        }

      }

      return relation + "|" + target;
    }

    /// <summary>
    /// Converts the body content to the HTML stored in 'System.Description'.
    /// HTML content is preserved as-is, any other content (e.g. 'text/plain') is HTML-encoded (line breaks become '&lt;br/&gt;').
    /// </summary>
    internal static string ConvertBodyContentToAdoHtml(string content, string mimetype) {

      if (content == null) {
        return string.Empty;
      }

      if (mimetype != null && mimetype.IndexOf("html", StringComparison.OrdinalIgnoreCase) >= 0) {
        return content;
      }

      string encoded = WebUtility.HtmlEncode(content);

      return encoded.Replace("\r\n", "<br/>").Replace("\n", "<br/>");
    }

    /// <summary>
    /// Trims tags and removes empty and duplicate (case-insensitive) entries.
    /// </summary>
    private static string[] NormalizeTags(string[] tags) {

      List<string> result = new List<string>();

      if (tags == null) {
        return result.ToArray();
      }

      HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      foreach (string tag in tags) {

        if (string.IsNullOrWhiteSpace(tag)) {
          continue;
        }

        string trimmed = tag.Trim();

        if (seen.Add(trimmed)) {
          result.Add(trimmed);
        }

      }

      return result.ToArray();
    }

    /// <summary>
    /// Splits the Azure DevOps tag string ('a; b').
    /// </summary>
    private static string[] SplitTags(string tags) {

      if (string.IsNullOrWhiteSpace(tags)) {
        return new string[0];
      }

      return NormalizeTags(tags.Split(new char[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries));
    }

    /// <summary>
    /// Compares two tag sets (order and casing are irrelevant for Azure DevOps tags).
    /// </summary>
    private static bool AreSameTags(string[] left, string[] right) {

      HashSet<string> leftSet = new HashSet<string>(left, StringComparer.OrdinalIgnoreCase);
      HashSet<string> rightSet = new HashSet<string>(right, StringComparer.OrdinalIgnoreCase);

      return leftSet.SetEquals(rightSet);
    }

    /// <summary>
    /// Determines whether the given identity text matches the current identity value
    /// (display name, unique name or 'Display Name &lt;unique name&gt;').
    /// </summary>
    private static bool IsSameIdentity(string identity, JToken currentIdentity) {

      if (currentIdentity == null || currentIdentity.Type == JTokenType.Null) {
        return false;
      }

      if (currentIdentity.Type != JTokenType.Object) {
        return string.Equals(identity, currentIdentity.ToString().Trim(), StringComparison.OrdinalIgnoreCase);
      }

      string displayName = (string)currentIdentity["displayName"];
      string uniqueName = (string)currentIdentity["uniqueName"];

      if (!string.IsNullOrWhiteSpace(displayName) && string.Equals(identity, displayName.Trim(), StringComparison.OrdinalIgnoreCase)) {
        return true;
      }

      if (!string.IsNullOrWhiteSpace(uniqueName) && string.Equals(identity, uniqueName.Trim(), StringComparison.OrdinalIgnoreCase)) {
        return true;
      }

      if (!string.IsNullOrWhiteSpace(displayName) && !string.IsNullOrWhiteSpace(uniqueName)) {

        string combined = displayName.Trim() + " <" + uniqueName.Trim() + ">";

        return string.Equals(identity, combined, StringComparison.OrdinalIgnoreCase);
      }

      return false;
    }

    /// <summary>
    /// Determines whether a universal state is equivalent to the current ADO state. A root-only state (e.g. 'Working')
    /// is equivalent to every ADO state of the same root (e.g. 'Committed'), so that the concrete state is not reset.
    /// </summary>
    internal static bool IsEquivalentState(string modelState, string adoState) {

      if (string.IsNullOrWhiteSpace(adoState)) {
        return false;
      }

      string desiredAdoState = ConvertModelStateToAdo(modelState);

      if (string.Equals(desiredAdoState, adoState.Trim(), StringComparison.OrdinalIgnoreCase)) {
        return true;
      }

      string trimmedModelState = modelState.Trim();

      if (trimmedModelState.IndexOf('.') >= 0) {
        return false;
      }

      string currentModelState = ConvertAdoStateToModel(adoState);
      string currentRootState = currentModelState;
      int separatorIndex = currentModelState.IndexOf('.');

      if (separatorIndex >= 0) {
        currentRootState = currentModelState.Substring(0, separatorIndex);
      }

      return string.Equals(trimmedModelState, currentRootState, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Determines whether a universal path addresses the root ('/' or empty).
    /// </summary>
    private static bool IsRootPath(string universalPath) {

      if (string.IsNullOrWhiteSpace(universalPath)) {
        return true;
      }

      return universalPath.Trim().Trim('/').Trim().Length == 0;
    }

    /// <summary>
    /// Escapes one JSON pointer path segment.
    /// </summary>
    private static string EscapeJsonPointerSegment(string segment) {
      if (segment == null) {
        return "";
      }
      return segment.Replace("~", "~0").Replace("/", "~1");
    }

    /// <summary>
    /// Converts our LinkedItem to an ADO relation object.
    /// </summary>
    private static JObject ConvertLinkedItemToRelation(LinkedItem li) {
      if (li == null || string.IsNullOrWhiteSpace(li.LinkType)) {
        return null;
      }

      string linkType = li.LinkType;
      if (string.Equals(linkType, "Parent", StringComparison.OrdinalIgnoreCase)) {
        return new JObject {
          ["rel"] = "System.LinkTypes.Hierarchy-Reverse",
          ["url"] = BuildWorkItemUrl(li.Origin, li.Target),
          ["attributes"] = new JObject { ["comment"] = "Parent link" }
        };
      }
      if (string.Equals(linkType, "Child", StringComparison.OrdinalIgnoreCase)) {
        return new JObject {
          ["rel"] = "System.LinkTypes.Hierarchy-Forward",
          ["url"] = BuildWorkItemUrl(li.Origin, li.Target),
          ["attributes"] = new JObject { ["comment"] = "Child link" }
        };
      }
      if (linkType.StartsWith("Related", StringComparison.OrdinalIgnoreCase)) {
        return new JObject {
          ["rel"] = "System.LinkTypes.Related",
          ["url"] = BuildWorkItemUrl(li.Origin, li.Target),
          ["attributes"] = new JObject { ["comment"] = linkType }
        };
      }
      if (string.Equals(linkType, "Hyperlink", StringComparison.OrdinalIgnoreCase)) {
        return new JObject {
          ["rel"] = "Hyperlink",
          ["url"] = li.Target,
          ["attributes"] = new JObject { ["comment"] = li.Origin }
        };
      }
      if (string.Equals(linkType, "Attachment", StringComparison.OrdinalIgnoreCase)) {
        // For simplicity: accept "Target" as a already-uploaded attachment URL (RFC-2397 inline not directly supported here)
        return new JObject {
          ["rel"] = "AttachedFile",
          ["url"] = li.Target,
          ["attributes"] = new JObject { ["comment"] = li.Origin }
        };
      }

      DevLogger.LogTrace(0, 99999, "Skipping unsupported LinkedItem type: " + linkType);
      return null;
    }

    /// <summary>
    /// Builds a work item URL for relation from base origin + numeric id.
    /// </summary>
    private static string BuildWorkItemUrl(string origin, string idStr) {
      string baseUrl = origin.TrimEnd('/');
      string rel = baseUrl + "/_apis/wit/workItems/" + idStr;
      return rel;
    }

    /// <summary>
    /// Maps model state to ADO process state via _StateMap.
    /// </summary>
    private static string ConvertModelStateToAdo(string state) {
      if (string.IsNullOrWhiteSpace(state)) {
        return "New";
      }

      // 'Working.Committed' -> the sub state is the native ADO state
      int separatorIndex = state.IndexOf('.');
      if (separatorIndex >= 0) {
        string subState = state.Substring(separatorIndex + 1).Trim();
        if (subState.Length > 0) {
          return subState;
        }
        state = state.Substring(0, separatorIndex);
      }

      string mapped;
      if (_StateMap.TryGetValue(state, out mapped)) {
        return mapped;
      }
      return state;
    }

    /// <summary>
    /// Maps an ADO process state to the universal shape '{RootState}.{AdoState}' (e.g. 'Working.Committed').
    /// If the ADO state equals the root state (e.g. 'New', 'Done') only the root state is returned.
    /// Unknown (custom) states are treated as 'Working'.
    /// </summary>
    private static string ConvertAdoStateToModel(string adoState) {

      if (string.IsNullOrWhiteSpace(adoState)) {
        return "New";
      }

      string trimmed = adoState.Trim();
      string rootState;

      if (!_AdoStateToRootStateMap.TryGetValue(trimmed, out rootState)) {
        rootState = "Working";
      }

      if (string.Equals(rootState, trimmed, StringComparison.OrdinalIgnoreCase)) {
        return rootState;
      }

      return rootState + "." + trimmed;
    }

    /// <summary>
    /// Converts an ADO work item JSON to our model.
    /// </summary>
    private WorkItem FromAdoWorkItem(JObject wi) {
      JObject fields = wi["fields"] as JObject;
      if (fields == null) {
        fields = new JObject();
      }

      WorkItem e = new WorkItem();
      e.Origin = _Origin;
      e.StorageArea = "/" + _Project + "/";
      e.OriginRelatedId = ((int)wi["id"]).ToString(CultureInfo.InvariantCulture);

      string workItemType = GetField<string>(fields, _AdoFieldWorkItemType, "");
      if (!string.IsNullOrWhiteSpace(workItemType)) {
        e.Class = _AzureDevOpsClassPrefix + workItemType;
      }

      string teamProject = GetField<string>(fields, _AdoFieldTeamProject, _Project);
      if (!string.IsNullOrWhiteSpace(teamProject)) {
        e.StorageArea = "/" + teamProject + "/";
      }

      e.ConcernArea = ConvertAdoPathToUniversalPath(GetField<string>(fields, _AdoFieldAreaPath, ""), teamProject);
      e.Title = GetField<string>(fields, _AdoFieldTitle, "Untitled");
      e.ProgressState = ConvertAdoStateToModel(GetField<string>(fields, _AdoFieldState, "New"));
      e.BodyContent = GetField<string>(fields, _AdoFieldDescription, "");
      e.BodyContentMimetype = "text/html";

      string tags = GetField<string>(fields, _AdoFieldTags, "");
      if (string.IsNullOrWhiteSpace(tags)) {
        e.Tags = new string[0];
      }
      else {
        e.Tags = tags.Split(new[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries).Select(s => s.Trim()).ToArray();
      }

      string assignedTo = ExtractIdentityDisplay(fields, _AdoFieldAssignedTo);
      e.AssignedTo = assignedTo;

      e.CreatedTimestamp = GetNullableDateTimeField(fields, _AdoFieldCreatedDate);
      e.CreatedBy = ExtractIdentityDisplay(fields, _AdoFieldCreatedBy);

      e.ModifiedTimestamp = GetNullableDateTimeField(fields, _AdoFieldChangedDate);
      e.ModifiedBy = ExtractIdentityDisplay(fields, _AdoFieldChangedBy);

      double stack = GetField<double>(fields, _AdoFieldStackRank, 0);
      if (stack > 0) {
        long l = Convert.ToInt64(Math.Round(stack), CultureInfo.InvariantCulture);
        e.ManualReorderedPriority = l;
      }

      int rem = (int)Math.Round(GetField<double>(fields, _AdoFieldRemainingWork, 0.0), 0);
      int comp = (int)Math.Round(GetField<double>(fields, _AdoFieldCompletedWork, 0.0), 0);
      e.EstimatedEffort = rem;
      e.ProgressEffort = comp;
      e.EffortUnit = "hours";

      StoreAdditionalAdoFields(e, fields);
      this.StoreTeamBoardColumn(e, fields);

      // Relations -> LinkedItems
      if (wi["relations"] is JArray rels && rels.Count > 0) {
        List<LinkedItem> links = new List<LinkedItem>();
        foreach (JObject r in rels) {
          string rel = (string)r["rel"];
          string url = (string)r["url"];
          LinkedItem li = ConvertRelationToLinkedItem(rel, url);
          if (li != null) {
            links.Add(li);
          }
        }
        e.LinkedItems = links.ToArray();
      }
      else {
        e.LinkedItems = new LinkedItem[0];
      }

      return e;
    }

    /// <summary>
    /// Stores every non-universal ADO field as additional field under its ADO reference name.
    /// </summary>
    private static void StoreAdditionalAdoFields(WorkItem entity, JObject fields) {
      if (entity == null || fields == null) {
        return;
      }

      foreach (JProperty field in fields.Properties()) {
        if (IsMappedAdoField(field.Name)) {
          continue;
        }
        entity.SetField(field.Name, field.Value);
      }
    }

    /// <summary>
    /// Adds the patch operations for a changed team board column (no-op, if no team is configured).
    /// </summary>
    private void AddTeamBoardColumnUpdatePatch(List<JObject> ops, object desiredValue, JObject currentFields) {

      if (_TeamName.Length == 0) {
        return;
      }

      TeamBoardInfo board = this.GetTeamBoard();
      string currentColumn = string.Empty;

      if (board != null) {
        currentColumn = GetField<string>(currentFields, board.ColumnFieldReferenceName, "");
      }

      string currentState = GetField<string>(currentFields, _AdoFieldState, "");
      string workItemType = GetField<string>(currentFields, _AdoFieldWorkItemType, _DefaultWorkItemType);

      this.AddTeamBoardColumnPatch(ops, desiredValue, currentColumn, currentState, workItemType);
    }

    /// <summary>
    /// Exposes the column of the team board (if a team is configured) as additional field 'TeamBoard.Column'.
    /// </summary>
    private void StoreTeamBoardColumn(WorkItem entity, JObject fields) {

      if (_TeamName.Length == 0) {
        return;
      }

      TeamBoardInfo board = this.GetTeamBoard();

      if (board == null) {
        return;
      }

      string column = GetField<string>(fields, board.ColumnFieldReferenceName, "");

      if (string.IsNullOrWhiteSpace(column)) {
        entity.SetField<object>(TeamBoardColumnFieldName, null);
      }
      else {
        entity.SetField(TeamBoardColumnFieldName, column.Trim());
      }

    }

    /// <summary>
    /// Adds the patch operations which move a work item into the given column of the team board: the (team specific)
    /// column field and - if the column maps another state for this work item type - the state.
    /// </summary>
    private void AddTeamBoardColumnPatch(List<JObject> ops, object desiredValue, string currentColumn, string currentState, string workItemType) {

      string desiredColumn = string.Empty;
      JToken desiredToken = ToJToken(desiredValue);

      if (!IsEmptyToken(desiredToken) && desiredToken.Type != JTokenType.Object && desiredToken.Type != JTokenType.Array) {
        desiredColumn = Convert.ToString(((JValue)desiredToken).Value, CultureInfo.InvariantCulture).Trim();
      }

      if (desiredColumn.Length == 0) {
        return;
      }

      if (string.Equals(desiredColumn, currentColumn, StringComparison.OrdinalIgnoreCase)) {
        return;
      }

      TeamBoardInfo board = this.GetTeamBoard();

      if (board == null) {
        throw new InvalidOperationException("The board of the team '" + _TeamName + "' is not available - the board column cannot be changed.");
      }

      TeamBoardColumn column = board.FindColumn(desiredColumn);

      if (column == null) {
        throw new ArgumentException("The column '" + desiredColumn + "' does not exist on the board of the team '" + _TeamName + "'.");
      }

      string mappedState = column.GetMappedState(workItemType);

      if (mappedState == null) {
        throw new ArgumentException("The column '" + column.Name + "' does not accept work items of the type '" + workItemType + "'.");
      }

      if (!string.Equals(mappedState, currentState, StringComparison.OrdinalIgnoreCase)) {
        ops.RemoveAll((operation) => string.Equals((string)operation["path"], "/fields/" + EscapeJsonPointerSegment(_AdoFieldState), StringComparison.Ordinal));
        AddFieldPatch(ops, _AdoFieldState, mappedState);
      }

      AddFieldPatch(ops, board.ColumnFieldReferenceName, column.Name);
    }

    /// <summary>
    /// Converts an Azure DevOps path to the slash-based universal path shape.
    /// </summary>
    private static string ConvertAdoPathToUniversalPath(string adoPath, string projectName) {
      if (string.IsNullOrWhiteSpace(adoPath)) {
        return "/";
      }

      string normalized = adoPath.Trim().Replace('\\', '/');
      string project = string.IsNullOrWhiteSpace(projectName) ? "" : projectName.Trim().Replace('\\', '/');
      if (!string.IsNullOrWhiteSpace(project)) {
        if (string.Equals(normalized, project, StringComparison.OrdinalIgnoreCase)) {
          normalized = "";
        }
        else if (normalized.StartsWith(project + "/", StringComparison.OrdinalIgnoreCase)) {
          normalized = normalized.Substring(project.Length + 1);
        }
      }

      normalized = normalized.Trim('/');
      if (string.IsNullOrWhiteSpace(normalized)) {
        return "/";
      }
      return "/" + normalized + "/";
    }

    /// <summary>
    /// Converts a slash-based universal path to an Azure DevOps area path.
    /// </summary>
    private static string ConvertUniversalPathToAdoPath(string universalPath, string projectName) {
      string project = string.IsNullOrWhiteSpace(projectName) ? "" : projectName.Trim().Trim('/').Replace('/', '\\');
      string path = string.IsNullOrWhiteSpace(universalPath) ? "" : universalPath.Trim().Trim('/').Replace('/', '\\');

      if (string.IsNullOrWhiteSpace(project)) {
        return path;
      }
      if (string.IsNullOrWhiteSpace(path)) {
        return project;
      }
      if (string.Equals(path, project, StringComparison.OrdinalIgnoreCase)) {
        return project;
      }
      if (path.StartsWith(project + "\\", StringComparison.OrdinalIgnoreCase)) {
        return path;
      }
      return project + "\\" + path;
    }

    /// <summary>
    /// Extracts a string display name from an ADO identity field.
    /// </summary>
    private static string ExtractIdentityDisplay(JObject fields, string name) {
      if (fields == null || fields[name] == null) {
        return "";
      }

      JToken token = fields[name];
      if (token.Type == JTokenType.Object) {
        string displayName = (string)token["displayName"];
        if (string.IsNullOrWhiteSpace(displayName)) {
          return token.ToString(Formatting.None);
        }
        return displayName;
      }

      return token.ToString();
    }

    /// <summary>
    /// Converts ADO relation (rel + url) to LinkedItem.
    /// </summary>
    private static LinkedItem ConvertRelationToLinkedItem(string rel, string url) {
      if (string.IsNullOrWhiteSpace(rel) || string.IsNullOrWhiteSpace(url)) {
        return null;
      }

      if (rel.Equals("System.LinkTypes.Hierarchy-Forward", StringComparison.OrdinalIgnoreCase)) {
        return new LinkedItem {
          LinkType = "Child",
          Origin = url.Split(new[] { "/_apis/" }, StringSplitOptions.None)[0],
          Target = url.Substring(url.LastIndexOf("/", StringComparison.Ordinal) + 1)
        };
      }
      if (rel.Equals("System.LinkTypes.Hierarchy-Reverse", StringComparison.OrdinalIgnoreCase)) {
        return new LinkedItem {
          LinkType = "Parent",
          Origin = url.Split(new[] { "/_apis/" }, StringSplitOptions.None)[0],
          Target = url.Substring(url.LastIndexOf("/", StringComparison.Ordinal) + 1)
        };
      }
      if (rel.Equals("System.LinkTypes.Related", StringComparison.OrdinalIgnoreCase)) {
        return new LinkedItem {
          LinkType = "Related",
          Origin = url.Split(new[] { "/_apis/" }, StringSplitOptions.None)[0],
          Target = url.Substring(url.LastIndexOf("/", StringComparison.Ordinal) + 1)
        };
      }
      if (rel.Equals("Hyperlink", StringComparison.OrdinalIgnoreCase)) {
        return new LinkedItem {
          LinkType = "Hyperlink",
          Origin = "Hyperlink",
          Target = url
        };
      }
      if (rel.Equals("AttachedFile", StringComparison.OrdinalIgnoreCase)) {
        return new LinkedItem {
          LinkType = "Attachment",
          Origin = "Attachment",
          Target = url
        };
      }

      return null;
    }

    /// <summary>
    /// Reads a typed field with default.
    /// </summary>
    private static T GetField<T>(JObject fields, string name, T defaultValue) {
      if (fields == null || fields[name] == null) {
        return defaultValue;
      }

      try {
        T v = fields[name].ToObject<T>();
        return v;
      }
      catch {
        return defaultValue;
      }
    }

    /// <summary>
    /// Reads an Azure DevOps date field as nullable DateTime.
    /// </summary>
    private static DateTime? GetNullableDateTimeField(JObject fields, string name) {
      if (fields == null || fields[name] == null || fields[name].Type == JTokenType.Null) {
        return null;
      }

      try {
        JToken token = fields[name];
        if (token.Type == JTokenType.Date) {
          return token.ToObject<DateTime>();
        }

        string text = token.ToString();
        DateTime parsedDateTime;
        if (DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out parsedDateTime)) {
          return parsedDateTime;
        }

        DateTimeOffset parsedOffset;
        if (DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out parsedOffset)) {
          return parsedOffset.UtcDateTime;
        }
      }
      catch {
        return null;
      }

      return null;
    }

    /// <summary>
    /// Minimal field projection helper.
    /// </summary>
    private static Dictionary<string, object> ProjectFields(WorkItem e, string[] includedFieldNames) {
      Dictionary<string, object> dict = EntityToDictionary(e);
      if (includedFieldNames == null || includedFieldNames.Length == 0) {
        return dict;
      }

      HashSet<string> set = new HashSet<string>(includedFieldNames, StringComparer.OrdinalIgnoreCase);
      Dictionary<string, object> projected = new Dictionary<string, object>(StringComparer.Ordinal);
      foreach (KeyValuePair<string, object> kv in dict) {
        if (set.Contains(kv.Key)) {
          projected[kv.Key] = kv.Value;
        }
      }
      return projected;
    }

    /// <summary>
    /// Converts entity to a simple dictionary (flat).
    /// </summary>
    private static Dictionary<string, object> EntityToDictionary(WorkItem e) {
      Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.Ordinal);
      d[nameof(WorkItem.Origin)] = e.Origin;
      d[nameof(WorkItem.StorageArea)] = e.StorageArea;
      d[nameof(WorkItem.OriginRelatedId)] = e.OriginRelatedId;
      d[nameof(WorkItem.Class)] = e.Class;
      d[nameof(WorkItem.ConcernArea)] = e.ConcernArea;
      d[nameof(WorkItem.Title)] = e.Title;
      d[nameof(WorkItem.BodyContent)] = e.BodyContent;
      d[nameof(WorkItem.BodyContentMimetype)] = e.BodyContentMimetype;
      d[nameof(WorkItem.Tags)] = e.Tags;
      d[nameof(WorkItem.AssignedTo)] = e.AssignedTo;
      d[nameof(WorkItem.ProgressState)] = e.ProgressState;
      d[nameof(WorkItem.CreatedTimestamp)] = e.CreatedTimestamp;
      d[nameof(WorkItem.CreatedBy)] = e.CreatedBy;
      d[nameof(WorkItem.ModifiedTimestamp)] = e.ModifiedTimestamp;
      d[nameof(WorkItem.ModifiedBy)] = e.ModifiedBy;
      d[nameof(WorkItem.ManualReorderedPriority)] = e.ManualReorderedPriority;
      d[nameof(WorkItem.EstimatedEffort)] = e.EstimatedEffort;
      d[nameof(WorkItem.ProgressEffort)] = e.ProgressEffort;
      d[nameof(WorkItem.EffortUnit)] = e.EffortUnit;
      if (e.AdditionalFields != null) {
        foreach (KeyValuePair<string, object> field in e.AdditionalFields) {
          d[field.Key] = field.Value;
        }
      }
      return d;
    }

    /// <summary>
    /// Builds an entity from a flat dictionary (subset).
    /// </summary>
    private static WorkItem DictionaryToEntity(Dictionary<string, object> dict) {
      if (dict == null) {
        throw new ArgumentNullException(nameof(dict));
      }

      WorkItem e = new WorkItem();
      e.Origin = Read<string>(dict, nameof(WorkItem.Origin), "");
      e.StorageArea = Read<string>(dict, nameof(WorkItem.StorageArea), "/");
      e.OriginRelatedId = Read<string>(dict, nameof(WorkItem.OriginRelatedId), "");
      e.Class = ReadAny<string>(dict, "Generic.WorkItem", nameof(WorkItem.Class));
      string adoWorkItemType = Read<string>(dict, _AdoFieldWorkItemType, "");
      if (!string.IsNullOrWhiteSpace(adoWorkItemType)) {
        e.Class = _AzureDevOpsClassPrefix + adoWorkItemType;
      }
      e.ConcernArea = ReadAny<string>(dict, "/", nameof(WorkItem.ConcernArea));
      string adoAreaPath = Read<string>(dict, _AdoFieldAreaPath, "");
      if (!string.IsNullOrWhiteSpace(adoAreaPath)) {
        e.ConcernArea = ConvertAdoPathToUniversalPath(adoAreaPath, Read<string>(dict, _AdoFieldTeamProject, ""));
      }
      e.Title = ReadAny<string>(dict, "Untitled", nameof(WorkItem.Title), _AdoFieldTitle);
      e.BodyContent = ReadAny<string>(dict, "", nameof(WorkItem.BodyContent), _AdoFieldDescription);
      e.BodyContentMimetype = Read<string>(dict, nameof(WorkItem.BodyContentMimetype), "text/plain");
      e.AssignedTo = ReadAny<string>(dict, "", nameof(WorkItem.AssignedTo), _AdoFieldAssignedTo);
      e.ProgressState = ReadAny<string>(dict, "New", nameof(WorkItem.ProgressState), _AdoFieldState);
      e.CreatedTimestamp = ReadAnyNullableDateTime(dict, nameof(WorkItem.CreatedTimestamp), _AdoFieldCreatedDate);
      e.CreatedBy = ReadAny<string>(dict, "Unknown", nameof(WorkItem.CreatedBy), _AdoFieldCreatedBy);
      e.ModifiedTimestamp = ReadAnyNullableDateTime(dict, nameof(WorkItem.ModifiedTimestamp), _AdoFieldChangedDate);
      e.ModifiedBy = ReadAny<string>(dict, "Unknown", nameof(WorkItem.ModifiedBy), _AdoFieldChangedBy);
      e.ManualReorderedPriority = ReadAny<long>(dict, 0, nameof(WorkItem.ManualReorderedPriority), _AdoFieldStackRank);
      e.EstimatedEffort = ReadAny<int>(dict, 0, nameof(WorkItem.EstimatedEffort), _AdoFieldRemainingWork);
      e.ProgressEffort = ReadAny<int>(dict, 0, nameof(WorkItem.ProgressEffort), _AdoFieldCompletedWork);
      e.EffortUnit = Read<string>(dict, nameof(WorkItem.EffortUnit), "");
      string[] tags = ReadTags(dict, nameof(WorkItem.Tags), _AdoFieldTags);
      if (tags != null) {
        e.Tags = tags;
      }

      foreach (KeyValuePair<string, object> field in dict) {
        if (IsMappedAdoField(field.Key)) {
          continue;
        }
        e.SetField(field.Key, field.Value);
      }
      return e;
    }

    /// <summary>
    /// Reads a typed value from dictionary with default.
    /// </summary>
    private static T Read<T>(Dictionary<string, object> d, string key, T def) {
      object v;
      if (!d.TryGetValue(key, out v) || v == null) {
        return def;
      }

      try {
        if (typeof(T) == typeof(string)) {
          string s = Convert.ToString(v, CultureInfo.InvariantCulture);
          return (T)(object)s;
        }
        if (typeof(T) == typeof(int)) {
          int i = Convert.ToInt32(v, CultureInfo.InvariantCulture);
          return (T)(object)i;
        }
        if (typeof(T) == typeof(long)) {
          long l = Convert.ToInt64(v, CultureInfo.InvariantCulture);
          return (T)(object)l;
        }
        if (typeof(T) == typeof(double)) {
          double dval = Convert.ToDouble(v, CultureInfo.InvariantCulture);
          return (T)(object)dval;
        }
        return (T)v;
      }
      catch {
        return def;
      }
    }

    /// <summary>
    /// Reads the first present key from a dictionary.
    /// </summary>
    private static T ReadAny<T>(Dictionary<string, object> d, T def, params string[] keys) {
      if (keys == null) {
        return def;
      }

      foreach (string key in keys) {
        object value;
        if (d.TryGetValue(key, out value) && value != null) {
          return Read<T>(d, key, def);
        }
      }
      return def;
    }

    /// <summary>
    /// Reads the first present date/time key from a dictionary.
    /// </summary>
    private static DateTime? ReadAnyNullableDateTime(Dictionary<string, object> d, params string[] keys) {
      if (keys == null) {
        return null;
      }

      foreach (string key in keys) {
        object value;
        if (d.TryGetValue(key, out value) && value != null) {
          return ConvertToNullableDateTime(value);
        }
      }
      return null;
    }

    /// <summary>
    /// Converts a dictionary value to nullable DateTime.
    /// </summary>
    private static DateTime? ConvertToNullableDateTime(object value) {
      if (value == null) {
        return null;
      }

      if (value is DateTime) {
        return (DateTime)value;
      }
      if (value is DateTimeOffset) {
        DateTimeOffset offset = (DateTimeOffset)value;
        return offset.UtcDateTime;
      }

      JToken token = value as JToken;
      if (token != null) {
        if (token.Type == JTokenType.Null) {
          return null;
        }
        if (token.Type == JTokenType.Date) {
          return token.ToObject<DateTime>();
        }
        value = token.ToString();
      }

      string text = Convert.ToString(value, CultureInfo.InvariantCulture);
      if (string.IsNullOrWhiteSpace(text)) {
        return null;
      }

      DateTime parsedDateTime;
      if (DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out parsedDateTime)) {
        return parsedDateTime;
      }

      DateTimeOffset parsedOffset;
      if (DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out parsedOffset)) {
        return parsedOffset.UtcDateTime;
      }

      return null;
    }

    /// <summary>
    /// Reads tags from WorkItem shape or Azure DevOps semicolon-separated shape.
    /// </summary>
    private static string[] ReadTags(Dictionary<string, object> d, params string[] keys) {
      if (keys == null) {
        return null;
      }

      foreach (string key in keys) {
        object value;
        if (!d.TryGetValue(key, out value) || value == null) {
          continue;
        }

        string text = value as string;
        if (text != null) {
          if (string.IsNullOrWhiteSpace(text)) {
            return new string[0];
          }
          return text.Split(new[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries).Select(s => s.Trim()).ToArray();
        }

        string[] stringArray = value as string[];
        if (stringArray != null) {
          return stringArray;
        }

        IEnumerable<object> objectSequence = value as IEnumerable<object>;
        if (objectSequence != null) {
          return objectSequence.Select(o => Convert.ToString(o, CultureInfo.InvariantCulture)).ToArray();
        }
      }

      return null;
    }

    /// <summary>
    /// Converts a WorkItem to an EntityRef.
    /// </summary>
    private static EntityRef<WorkItemIdentity> ToEntityRef(WorkItem e) {
      EntityRef<WorkItemIdentity> r = new EntityRef<WorkItemIdentity> {
        Key = new WorkItemIdentity() {
           Origin = e.Origin, 
          OriginRelatedId = e.OriginRelatedId
        },
        Label = e.Title
      };
      return r;
    }

    private sealed class AdoFieldDefinition {

      private readonly string _ReferenceName;
      private readonly string _Type;
      private readonly bool _IsReadOnly;

      public AdoFieldDefinition(string referenceName, string type, bool isReadOnly) {
        _ReferenceName = referenceName;
        _Type = type;
        _IsReadOnly = isReadOnly;
      }

      public string ReferenceName {
        get {
          return _ReferenceName;
        }
      }

      public string Type {
        get {
          return _Type;
        }
      }

      public bool IsReadOnly {
        get {
          return _IsReadOnly;
        }
      }

    }

    /// <summary>
    /// The Kanban board of a team: the (team specific) column field and the ordered columns.
    /// </summary>
    internal sealed class TeamBoardInfo {

      private readonly string _ColumnFieldReferenceName;
      private readonly TeamBoardColumn[] _Columns;

      public TeamBoardInfo(string columnFieldReferenceName, TeamBoardColumn[] columns) {
        _ColumnFieldReferenceName = columnFieldReferenceName;
        _Columns = columns;
      }

      /// <summary>
      /// The reference name of the column field, e.g. 'WEF_6B1F..._Kanban.Column'.
      /// </summary>
      public string ColumnFieldReferenceName {
        get {
          return _ColumnFieldReferenceName;
        }
      }

      public TeamBoardColumn[] Columns {
        get {
          return _Columns;
        }
      }

      /// <summary>
      /// Returns the column with the given name (null = unknown).
      /// </summary>
      public TeamBoardColumn FindColumn(string name) {

        if (name == null) {
          return null;
        }

        foreach (TeamBoardColumn column in _Columns) {

          if (string.Equals(column.Name, name.Trim(), StringComparison.OrdinalIgnoreCase)) {
            return column;
          }

        }

        return null;
      }

      /// <summary>
      /// True, if any column maps the given work item type (i.e. the board shows this type).
      /// </summary>
      public bool MapsWorkItemType(string workItemType) {

        foreach (TeamBoardColumn column in _Columns) {

          if (column.GetMappedState(workItemType) != null) {
            return true;
          }

        }

        return false;
      }

    }

    /// <summary>
    /// One column of a team board including the states it maps per work item type.
    /// </summary>
    internal sealed class TeamBoardColumn {

      private readonly string _Name;
      private readonly Dictionary<string, string> _StateMappings;

      public TeamBoardColumn(string name, Dictionary<string, string> stateMappings) {
        _Name = name;
        _StateMappings = stateMappings;
      }

      public string Name {
        get {
          return _Name;
        }
      }

      /// <summary>
      /// Returns the state which a work item of the given type gets in this column (null = not mapped).
      /// </summary>
      public string GetMappedState(string workItemType) {

        string state;

        if (workItemType != null && _StateMappings.TryGetValue(workItemType.Trim(), out state)) {
          return state;
        }

        return null;
      }

    }

  }

}

#endif
