using System;
using System.Collections.Generic;

#if NET5_0_OR_GREATER

namespace Collaboration.WorkTracking.Connectors.AzureDevOps {

  /// <summary>
  /// Pure (side-effect free) conversions between the universal WorkItem model values and the Azure DevOps field values.
  /// Shared by the WIQL translation and the read/write mapping, so that queries and data always use identical semantics.
  /// </summary>
  internal static class AzureDevOpsValueMapping {

    /// <summary>
    /// Prefix of the universal 'Class' values representing Azure DevOps work item types (e.g. 'AzureDevOps.Bug').
    /// </summary>
    public const string ClassPrefix = "AzureDevOps.";

    /// <summary>
    /// Maps universal root states to the default Azure DevOps state used when writing a bare root state.
    /// </summary>
    private static readonly Dictionary<string, string> _RootStateToAdoStateMap = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
      { "New", "New" },
      { "Working", "Active" },
      { "Suspended", "Removed" },
      { "Done", "Closed" },
      { "Discontinued", "Removed" }
    };

    /// <summary>
    /// Maps the well-known Azure DevOps process states (Agile, Scrum, CMMI, Basic) to the universal root states.
    /// Unknown (custom) states are treated as 'Working'.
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

    /// <summary>
    /// Root state which is assumed for all Azure DevOps states that are not contained in the well-known state map.
    /// </summary>
    private const string _DefaultRootState = "Working";

    /// <summary>
    /// Maps compact (blank-free) work item type aliases to the real Azure DevOps work item type names.
    /// </summary>
    private static readonly Dictionary<string, string> _WorkItemTypeAliases = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
      { "UserStory", "User Story" },
      { "ProductBacklogItem", "Product Backlog Item" },
      { "ChangeRequest", "Change Request" },
      { "TestCase", "Test Case" },
      { "TestPlan", "Test Plan" },
      { "TestSuite", "Test Suite" },
      { "SharedSteps", "Shared Steps" },
      { "SharedParameter", "Shared Parameter" },
      { "CodeReviewRequest", "Code Review Request" },
      { "CodeReviewResponse", "Code Review Response" },
      { "FeedbackRequest", "Feedback Request" },
      { "FeedbackResponse", "Feedback Response" }
    };

    #region " States "

    /// <summary>
    /// Maps an Azure DevOps process state to the universal shape '{RootState}.{AdoState}' (e.g. 'Working.Committed').
    /// If the ADO state equals the root state (e.g. 'New', 'Done') only the root state is returned.
    /// Unknown (custom) states are treated as 'Working'.
    /// </summary>
    public static string ConvertAdoStateToModel(string adoState) {

      if (string.IsNullOrWhiteSpace(adoState)) {
        return "New";
      }

      string trimmed = adoState.Trim();
      string rootState = GetRootStateOfAdoState(trimmed);

      if (string.Equals(rootState, trimmed, StringComparison.OrdinalIgnoreCase)) {
        return rootState;
      }

      return rootState + "." + trimmed;
    }

    /// <summary>
    /// Maps a universal state to the Azure DevOps state which has to be written.
    /// 'Working.Committed' -> 'Committed' (the sub state is the native ADO state), 'Working' -> 'Active'.
    /// </summary>
    public static string ConvertModelStateToAdo(string state) {

      if (string.IsNullOrWhiteSpace(state)) {
        return "New";
      }

      string trimmed = state.Trim();
      int separatorIndex = trimmed.IndexOf('.');

      if (separatorIndex >= 0) {

        string subState = trimmed.Substring(separatorIndex + 1).Trim();

        if (subState.Length > 0) {
          return subState;
        }

        trimmed = trimmed.Substring(0, separatorIndex);
      }

      string mapped;

      if (_RootStateToAdoStateMap.TryGetValue(trimmed, out mapped)) {
        return mapped;
      }

      return trimmed;
    }

    /// <summary>
    /// Returns the universal root state of the given native Azure DevOps state.
    /// </summary>
    public static string GetRootStateOfAdoState(string adoState) {

      string rootState;

      if (adoState != null && _AdoStateToRootStateMap.TryGetValue(adoState.Trim(), out rootState)) {
        return rootState;
      }

      return _DefaultRootState;
    }

    /// <summary>
    /// Returns the native Azure DevOps state which is represented EXACTLY by the given universal state value
    /// (inverse of 'ConvertAdoStateToModel'), or null if no Azure DevOps state can produce this universal value.
    /// </summary>
    public static string TryGetExactAdoStateForModelState(string modelState) {

      if (string.IsNullOrWhiteSpace(modelState)) {
        return null;
      }

      string trimmed = modelState.Trim();
      string candidate = trimmed;
      int separatorIndex = trimmed.IndexOf('.');

      if (separatorIndex >= 0) {
        candidate = trimmed.Substring(separatorIndex + 1).Trim();
      }

      if (candidate.Length == 0) {
        return null;
      }

      string roundTripped = ConvertAdoStateToModel(candidate);

      if (string.Equals(roundTripped, trimmed, StringComparison.OrdinalIgnoreCase)) {
        return candidate;
      }

      return null;
    }

    /// <summary>
    /// Returns true, if the given text is one of the universal root states.
    /// </summary>
    public static bool IsRootState(string state) {

      if (string.IsNullOrWhiteSpace(state)) {
        return false;
      }

      return _RootStateToAdoStateMap.ContainsKey(state.Trim());
    }

    /// <summary>
    /// Returns all well-known Azure DevOps states which belong to the given root state.
    /// </summary>
    public static string[] GetKnownAdoStatesOfRootState(string rootState) {

      List<string> states = new List<string>();

      foreach (KeyValuePair<string, string> entry in _AdoStateToRootStateMap) {
        if (string.Equals(entry.Value, rootState, StringComparison.OrdinalIgnoreCase)) {
          states.Add(entry.Key);
        }
      }

      return states.ToArray();
    }

    /// <summary>
    /// Returns all well-known Azure DevOps states which do NOT belong to the given root state.
    /// </summary>
    public static string[] GetKnownAdoStatesNotOfRootState(string rootState) {

      List<string> states = new List<string>();

      foreach (KeyValuePair<string, string> entry in _AdoStateToRootStateMap) {
        if (!string.Equals(entry.Value, rootState, StringComparison.OrdinalIgnoreCase)) {
          states.Add(entry.Key);
        }
      }

      return states.ToArray();
    }

    /// <summary>
    /// Returns true, if all unknown (custom) Azure DevOps states are mapped to the given root state.
    /// </summary>
    public static bool IsDefaultRootState(string rootState) {
      return string.Equals(rootState, _DefaultRootState, StringComparison.OrdinalIgnoreCase);
    }

    #endregion

    #region " Work Item Types "

    /// <summary>
    /// Converts a native Azure DevOps work item type (e.g. 'User Story') to the universal 'Class' (e.g. 'AzureDevOps.User Story').
    /// </summary>
    public static string ConvertAdoWorkItemTypeToClass(string adoWorkItemType) {
      return ClassPrefix + adoWorkItemType.Trim();
    }

    /// <summary>
    /// Converts a universal 'Class' (e.g. 'AzureDevOps.UserStory' or 'AzureDevOps.User Story') to the native
    /// Azure DevOps work item type name (e.g. 'User Story'). Returns null if the class does not address an Azure DevOps type.
    /// </summary>
    public static string TryConvertClassToAdoWorkItemType(string workItemClass) {

      if (string.IsNullOrWhiteSpace(workItemClass)) {
        return null;
      }

      string trimmed = workItemClass.Trim();

      if (!trimmed.StartsWith(ClassPrefix, StringComparison.OrdinalIgnoreCase)) {
        return null;
      }

      string typeName = trimmed.Substring(ClassPrefix.Length).Trim();

      if (typeName.Length == 0) {
        return null;
      }

      return NormalizeAdoWorkItemTypeName(typeName);
    }

    /// <summary>
    /// Normalizes a work item type which may be given as plain type name ('Task'), as compact alias ('UserStory')
    /// or as universal class ('AzureDevOps.User Story') to the native Azure DevOps work item type name.
    /// </summary>
    public static string NormalizeAdoWorkItemTypeName(string typeNameOrClass) {

      if (string.IsNullOrWhiteSpace(typeNameOrClass)) {
        return "Task";
      }

      string typeName = typeNameOrClass.Trim();

      if (typeName.StartsWith(ClassPrefix, StringComparison.OrdinalIgnoreCase)) {
        typeName = typeName.Substring(ClassPrefix.Length).Trim();
      }

      string alias;

      if (_WorkItemTypeAliases.TryGetValue(typeName, out alias)) {
        return alias;
      }

      return typeName;
    }

    #endregion

    #region " Paths "

    /// <summary>
    /// Converts an Azure DevOps path ('Project\Area\Sub') to the slash-based universal path shape ('/Area/Sub/'),
    /// relative to the given project.
    /// </summary>
    public static string ConvertAdoPathToUniversalPath(string adoPath, string projectName) {

      if (string.IsNullOrWhiteSpace(adoPath)) {
        return "/";
      }

      string normalized = adoPath.Trim().Replace('\\', '/');
      string project = string.Empty;

      if (!string.IsNullOrWhiteSpace(projectName)) {
        project = projectName.Trim().Replace('\\', '/');
      }

      if (project.Length > 0) {

        if (string.Equals(normalized, project, StringComparison.OrdinalIgnoreCase)) {
          normalized = string.Empty;
        }
        else if (normalized.StartsWith(project + "/", StringComparison.OrdinalIgnoreCase)) {
          normalized = normalized.Substring(project.Length + 1);
        }

      }

      normalized = normalized.Trim('/');

      if (normalized.Length == 0) {
        return "/";
      }

      return "/" + normalized + "/";
    }

    /// <summary>
    /// Converts a slash-based universal path ('/Area/Sub/') to an Azure DevOps path ('Project\Area\Sub').
    /// </summary>
    public static string ConvertUniversalPathToAdoPath(string universalPath, string projectName) {

      string project = string.Empty;
      string path = string.Empty;

      if (!string.IsNullOrWhiteSpace(projectName)) {
        project = projectName.Trim().Trim('/').Replace('/', '\\');
      }

      if (!string.IsNullOrWhiteSpace(universalPath)) {
        path = universalPath.Trim().Replace('\\', '/').Trim('/').Replace('/', '\\');
      }

      if (project.Length == 0) {
        return path;
      }

      if (path.Length == 0) {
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

    #endregion

    #region " Tags "

    /// <summary>
    /// Parses the Azure DevOps 'System.Tags' value ('a; b; c'). Tags are separated by semicolons only
    /// (commas are valid characters inside of a tag name).
    /// </summary>
    public static string[] ParseAdoTags(string tags) {

      if (string.IsNullOrWhiteSpace(tags)) {
        return new string[0];
      }

      List<string> result = new List<string>();
      HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      foreach (string part in tags.Split(new char[] { ';' }, StringSplitOptions.RemoveEmptyEntries)) {

        string tag = part.Trim();

        if (tag.Length > 0 && seen.Add(tag)) {
          result.Add(tag);
        }

      }

      return result.ToArray();
    }

    /// <summary>
    /// Formats tags for the Azure DevOps 'System.Tags' field ('a; b; c').
    /// Throws an ArgumentException if a tag contains a semicolon (which cannot be represented in Azure DevOps).
    /// </summary>
    public static string FormatAdoTags(IEnumerable<string> tags) {

      if (tags == null) {
        return string.Empty;
      }

      List<string> result = new List<string>();
      HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      foreach (string rawTag in tags) {

        if (rawTag == null) {
          continue;
        }

        string tag = rawTag.Trim();

        if (tag.Length == 0) {
          continue;
        }

        if (tag.IndexOf(';') >= 0) {
          throw new ArgumentException("The tag '" + tag + "' contains a semicolon, which is not supported by Azure DevOps.");
        }

        if (seen.Add(tag)) {
          result.Add(tag);
        }

      }

      return string.Join("; ", result);
    }

    /// <summary>
    /// Compares two tag sets (order and case insensitive).
    /// </summary>
    public static bool AreTagSetsEqual(IEnumerable<string> left, IEnumerable<string> right) {

      HashSet<string> leftSet = new HashSet<string>(ParseAdoTags(FormatAdoTags(left)), StringComparer.OrdinalIgnoreCase);
      HashSet<string> rightSet = new HashSet<string>(ParseAdoTags(FormatAdoTags(right)), StringComparer.OrdinalIgnoreCase);

      return leftSet.SetEquals(rightSet);
    }

    #endregion

  }

}

#endif
