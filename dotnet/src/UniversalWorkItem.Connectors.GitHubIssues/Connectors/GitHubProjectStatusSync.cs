using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;

namespace Collaboration.WorkTracking.Connectors.GitHubIssues {

  /// <summary>
  /// OPTIONAL background synchronization of the 'Status' field of the GitHub project (Projects v2: 'Backlog', 'Todo',
  /// 'In Progress', 'In Review', 'Done', ...) which is linked to the repository. Uses the GraphQL API.
  /// </summary>
  /// <remarks>
  ///   Robustness rules (the board must never get a problem because of this feature):
  ///   * active only with a token and exactly ONE open project linked to the repository which has a single select
  ///     field 'Status' - otherwise silently inactive,
  ///   * nothing is thrown to the caller: every failure is traced and pauses the synchronization for 10 minutes,
  ///   * reads never wait (except up to 5 seconds for the very first status load), the statuses are refreshed in the
  ///     background (at most every 60 seconds),
  ///   * writes run in the background; the state is always ALSO written as 'state:' label by the connector, the label
  ///     is only removed after the project status was set successfully (see GitHubIssuesWorkItemRepository).
  /// </remarks>
  internal sealed class GitHubProjectStatusSync {

    private static readonly TimeSpan _RefreshInterval = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan _FailurePause = TimeSpan.FromMinutes(10);
    private const int _MaxItemPages = 20;

    private readonly GitHubIssuesClient _Client;
    private readonly string _Owner;
    private readonly string _RepositoryName;
    private readonly bool _IsEnabled;

    private readonly object _Sync = new object();
    private ProjectInfo _Project = null;
    private bool _ProjectResolved = false;
    private Dictionary<int, ItemStatus> _Statuses = null;
    private DateTime _StatusesLoadedAt = DateTime.MinValue;
    private Task _RefreshTask = null;
    private DateTime _PausedUntil = DateTime.MinValue;

    public GitHubProjectStatusSync(GitHubIssuesClient client, string owner, string repositoryName, bool hasToken) {
      _Client = client;
      _Owner = owner;
      _RepositoryName = repositoryName;
      _IsEnabled = hasToken;
    }

    #region " Mapping "

    private static readonly Dictionary<string, string> _KnownOptionStates = new Dictionary<string, string>(StringComparer.Ordinal) {
      { "backlog", "New" },
      { "new", "New" },
      { "todo", "New.Todo" },
      { "ready", "New.Ready" },
      { "inprogress", "Working" },
      { "doing", "Working" },
      { "working", "Working" },
      { "inreview", "Working.InReview" },
      { "review", "Working.InReview" },
      { "blocked", "Suspended" },
      { "onhold", "Suspended" },
      { "waiting", "Suspended" },
      { "done", "Done" },
      { "closed", "Done" },
      { "wontdo", "Discontinued" },
      { "discontinued", "Discontinued" }
    };

    private static readonly string[] _RootStates = new string[] { "New", "Working", "Suspended", "Done", "Discontinued" };

    private static string Normalize(string text) {
      return new string((text ?? string.Empty).Where((character) => char.IsLetterOrDigit(character) || character == '.').ToArray()).ToLowerInvariant();
    }

    /// <summary>
    /// Maps a status option onto a state ('In Review' -> 'Working.InReview'); options named like a state are used as
    /// they are. Returns null for unknown options.
    /// </summary>
    internal static string MapOptionToState(string optionName) {

      string normalized = Normalize(optionName);
      string state;

      if (_KnownOptionStates.TryGetValue(normalized, out state)) {
        return state;
      }

      string trimmed = (optionName ?? string.Empty).Trim();
      int separatorIndex = trimmed.IndexOf('.');
      string root = (separatorIndex < 0) ? trimmed : trimmed.Substring(0, separatorIndex);
      string knownRoot = _RootStates.FirstOrDefault((candidate) => string.Equals(candidate, root, StringComparison.OrdinalIgnoreCase));

      if (knownRoot != null && trimmed.IndexOf(' ') < 0) {
        return knownRoot + trimmed.Substring(root.Length);
      }

      return null;
    }

    private static string GetRoot(string state) {
      string text = (state ?? string.Empty).Trim();
      int separatorIndex = text.IndexOf('.');
      return (separatorIndex < 0) ? text : text.Substring(0, separatorIndex);
    }

    /// <summary>
    /// The option for a state: the option of exactly this state, otherwise the option of its root state, otherwise
    /// the first option of the same root state. Null = no matching option.
    /// </summary>
    private static ProjectOption FindOption(ProjectInfo project, string state, out bool isExact) {

      isExact = false;
      string root = GetRoot(state);

      ProjectOption exact = project.Options.FirstOrDefault((option) => string.Equals(option.State, state, StringComparison.OrdinalIgnoreCase));

      if (exact != null) {
        isExact = true;
        return exact;
      }

      ProjectOption rootOption = project.Options.FirstOrDefault((option) => string.Equals(option.State, root, StringComparison.OrdinalIgnoreCase));

      if (rootOption != null) {
        return rootOption;
      }

      return project.Options.FirstOrDefault((option) => string.Equals(GetRoot(option.State), root, StringComparison.OrdinalIgnoreCase));
    }

    #endregion

    #region " Read "

    /// <summary>
    /// Starts a background refresh of the project statuses if they are outdated; waits at most 'maxWaitMilliseconds'
    /// for the FIRST load. Never throws.
    /// </summary>
    public void EnsureFresh(int maxWaitMilliseconds) {

      if (!_IsEnabled) {
        return;
      }

      Task task = null;
      bool isFirstLoad;

      lock (_Sync) {

        isFirstLoad = (_Statuses == null);

        if (DateTime.UtcNow < _PausedUntil) {
          return;
        }

        if (_RefreshTask == null && DateTime.UtcNow - _StatusesLoadedAt > _RefreshInterval) {
          // dedicated thread: synchronous HTTP calls must not block thread pool threads
          _RefreshTask = Task.Factory.StartNew(() => this.Refresh(), System.Threading.CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
        }

        task = _RefreshTask;
      }

      if (isFirstLoad && task != null && maxWaitMilliseconds > 0) {
        try {
          task.Wait(maxWaitMilliseconds);
        }
        catch (Exception) {
          // failures are handled within Refresh
        }
      }

    }

    /// <summary>
    /// The state of the given issue according to its project status; null if unknown (no project / not in the project /
    /// unknown option / statuses not loaded).
    /// </summary>
    public string TryGetState(int issueNumber) {

      lock (_Sync) {

        ItemStatus status;

        if (_Statuses == null || !_Statuses.TryGetValue(issueNumber, out status)) {
          return null;
        }

        return MapOptionToState(status.OptionName);
      }

    }

    private void Refresh() {

      try {

        ProjectInfo project = this.ResolveProject();
        Dictionary<int, ItemStatus> statuses = new Dictionary<int, ItemStatus>();

        if (project != null) {
          statuses = this.LoadStatuses(project);
        }

        lock (_Sync) {
          _Statuses = statuses;
          _StatusesLoadedAt = DateTime.UtcNow;
        }

      }
      catch (Exception ex) {
        this.Pause("loading the project statuses", ex);
      }
      finally {
        lock (_Sync) {
          _RefreshTask = null;
        }
      }

    }

    private ProjectInfo ResolveProject() {

      lock (_Sync) {
        if (_ProjectResolved) {
          return _Project;
        }
      }

      JObject variables = new JObject();
      variables["owner"] = _Owner;
      variables["name"] = _RepositoryName;

      JObject data = _Client.PostGraphQL(
        "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){projectsV2(first:10){nodes{id title closed " +
        "field(name:\"Status\"){... on ProjectV2SingleSelectField{id options{id name}}}}}}}",
        variables
      );

      JObject[] projects = SelectObjects(data.SelectToken("repository.projectsV2.nodes"))
        .Where((project) => project.Value<bool?>("closed") != true)
        .Where((project) => project.SelectToken("field.id") != null)
        .ToArray();

      ProjectInfo result = null;

      if (projects.Length == 1) {

        result = new ProjectInfo();
        result.ProjectId = projects[0].Value<string>("id");
        result.FieldId = projects[0].SelectToken("field.id").ToString();
        result.Options = SelectObjects(projects[0].SelectToken("field.options")).Select((option) => new ProjectOption {
          OptionId = option.Value<string>("id"),
          Name = option.Value<string>("name"),
          State = MapOptionToState(option.Value<string>("name"))
        }).Where((option) => option.State != null).ToArray();

      }
      else if (projects.Length > 1) {
        System.Diagnostics.Trace.TraceInformation(
          "GitHub project status sync of '" + _Owner + "/" + _RepositoryName + "' is inactive: more than one project is linked."
        );
      }

      lock (_Sync) {
        _Project = result;
        _ProjectResolved = true;
      }

      return result;
    }

    private Dictionary<int, ItemStatus> LoadStatuses(ProjectInfo project) {

      Dictionary<int, ItemStatus> result = new Dictionary<int, ItemStatus>();
      string cursor = null;
      string repositoryName = _Owner + "/" + _RepositoryName;

      for (int page = 0; page < _MaxItemPages; page++) {

        JObject variables = new JObject();
        variables["id"] = project.ProjectId;
        variables["cursor"] = cursor;

        JObject data = _Client.PostGraphQL(
          "query($id:ID!,$cursor:String){node(id:$id){... on ProjectV2{items(first:100,after:$cursor){pageInfo{hasNextPage endCursor} " +
          "nodes{id content{... on Issue{number repository{nameWithOwner}}} fieldValueByName(name:\"Status\"){" +
          "... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}",
          variables
        );

        foreach (JObject item in SelectObjects(data.SelectToken("node.items.nodes"))) {

          JToken number = item.SelectToken("content.number");
          string itemRepository = (string)item.SelectToken("content.repository.nameWithOwner");

          if (number == null || !string.Equals(itemRepository, repositoryName, StringComparison.OrdinalIgnoreCase)) {
            continue;
          }

          result[number.Value<int>()] = new ItemStatus {
            ItemId = item.Value<string>("id"),
            OptionName = (string)item.SelectToken("fieldValueByName.name")
          };
        }

        if (data.SelectToken("node.items.pageInfo.hasNextPage")?.Value<bool>() != true) {
          break;
        }

        cursor = (string)data.SelectToken("node.items.pageInfo.endCursor");
      }

      return result;
    }

    #endregion

    #region " Write "

    /// <summary>
    /// Sets the project status of the given issue in the background (the issue is added to the project if needed).
    /// 'onExactlySet' is called after a successful write whose option represents exactly the given state (the state
    /// label is redundant then). Never throws.
    /// </summary>
    public void SetStateInBackground(int issueNumber, string issueNodeId, string state, Action onExactlySet) {

      if (!_IsEnabled || string.IsNullOrWhiteSpace(issueNodeId) || string.IsNullOrWhiteSpace(state)) {
        return;
      }

      lock (_Sync) {
        if (DateTime.UtcNow < _PausedUntil) {
          return;
        }
      }

      Task.Factory.StartNew(() => {

        try {

          ProjectInfo project = this.ResolveProject();

          if (project == null) {
            return;
          }

          bool isExact;
          ProjectOption option = FindOption(project, state, out isExact);

          if (option == null) {
            return;
          }

          string itemId = this.EnsureItem(project, issueNumber, issueNodeId);

          JObject variables = new JObject();
          variables["project"] = project.ProjectId;
          variables["item"] = itemId;
          variables["field"] = project.FieldId;
          variables["option"] = option.OptionId;

          _Client.PostGraphQL(
            "mutation($project:ID!,$item:ID!,$field:ID!,$option:String!){updateProjectV2ItemFieldValue(input:{projectId:$project," +
            "itemId:$item,fieldId:$field,value:{singleSelectOptionId:$option}}){projectV2Item{id}}}",
            variables
          );

          lock (_Sync) {
            if (_Statuses != null) {
              _Statuses[issueNumber] = new ItemStatus { ItemId = itemId, OptionName = option.Name };
            }
          }

          if (isExact && onExactlySet != null) {
            onExactlySet();
          }

        }
        catch (Exception ex) {
          this.Pause("setting the project status of #" + issueNumber, ex);
        }

      }, System.Threading.CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);

    }

    private string EnsureItem(ProjectInfo project, int issueNumber, string issueNodeId) {

      lock (_Sync) {

        ItemStatus status;

        if (_Statuses != null && _Statuses.TryGetValue(issueNumber, out status) && !string.IsNullOrEmpty(status.ItemId)) {
          return status.ItemId;
        }

      }

      // adds the issue to the project (returns the existing item if it is already part of it)
      JObject variables = new JObject();
      variables["project"] = project.ProjectId;
      variables["content"] = issueNodeId;

      JObject data = _Client.PostGraphQL(
        "mutation($project:ID!,$content:ID!){addProjectV2ItemById(input:{projectId:$project,contentId:$content}){item{id}}}",
        variables
      );

      return data.SelectToken("addProjectV2ItemById.item.id").ToString();
    }

    #endregion

    private void Pause(string action, Exception ex) {

      lock (_Sync) {
        _PausedUntil = DateTime.UtcNow + _FailurePause;
      }

      System.Diagnostics.Trace.TraceWarning(
        "GitHub project status sync of '" + _Owner + "/" + _RepositoryName + "' failed while " + action +
        " (paused for 10 minutes, the labels are used meanwhile): " + ex.Message
      );
    }

    private static JObject[] SelectObjects(JToken token) {

      JArray array = token as JArray;

      if (array == null) {
        return new JObject[0];
      }

      return array.OfType<JObject>().ToArray();
    }

    private sealed class ProjectInfo {
      public string ProjectId;
      public string FieldId;
      public ProjectOption[] Options = new ProjectOption[0];
    }

    private sealed class ProjectOption {
      public string OptionId;
      public string Name;
      public string State;
    }

    private sealed class ItemStatus {
      public string ItemId;
      public string OptionName;
    }

  }

}
