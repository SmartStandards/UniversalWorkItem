using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Linq;

#if NET5_0_OR_GREATER

namespace Collaboration.WorkTracking.Connectors.AzureDevOps {

  /// <summary>
  /// A known value of an Azure DevOps catalog (area, person, tag or work item type).
  /// </summary>
  public sealed class AzureDevOpsCatalogEntry {

    private readonly string _Value;
    private readonly string _Label;
    private readonly string _Color;
    private readonly string _Description;

    public AzureDevOpsCatalogEntry(string value, string label, string color, string description) {
      _Value = Normalize(value);
      _Label = Normalize(label);
      _Color = Normalize(color);
      _Description = Normalize(description);
    }

    /// <summary>
    /// The value as used within the universal work item (e.g. '/Team A/', 'Jane Doe', 'AzureDevOps.Bug').
    /// </summary>
    public string Value {
      get {
        return _Value;
      }
    }

    /// <summary>
    /// The display text (empty = the value).
    /// </summary>
    public string Label {
      get {
        return _Label;
      }
    }

    /// <summary>
    /// The color as delivered by Azure DevOps (e.g. 'CC293D', empty = none).
    /// </summary>
    public string Color {
      get {
        return _Color;
      }
    }

    /// <summary>
    /// Additional information (e.g. the unique name of a person).
    /// </summary>
    public string Description {
      get {
        return _Description;
      }
    }

    private static string Normalize(string value) {

      if (value == null) {
        return string.Empty;
      }

      return value.Trim();
    }

  }

  /// <summary>
  /// The catalogs of an Azure DevOps project (see AzureDevOpsWorkItemRepository.GetCatalog).
  /// </summary>
  public sealed class AzureDevOpsCatalog {

    private AzureDevOpsCatalogEntry[] _Areas = new AzureDevOpsCatalogEntry[0];
    private AzureDevOpsCatalogEntry[] _Persons = new AzureDevOpsCatalogEntry[0];
    private AzureDevOpsCatalogEntry[] _Tags = new AzureDevOpsCatalogEntry[0];
    private AzureDevOpsCatalogEntry[] _WorkItemTypes = new AzureDevOpsCatalogEntry[0];

    /// <summary>
    /// The area paths (universal shape '/Team A/Sub/').
    /// </summary>
    public AzureDevOpsCatalogEntry[] Areas {
      get {
        return _Areas;
      }
      set {
        _Areas = EnsureArray(value);
      }
    }

    /// <summary>
    /// The members of the teams of the project (value = display name, description = unique name).
    /// </summary>
    public AzureDevOpsCatalogEntry[] Persons {
      get {
        return _Persons;
      }
      set {
        _Persons = EnsureArray(value);
      }
    }

    /// <summary>
    /// The tags of the project.
    /// </summary>
    public AzureDevOpsCatalogEntry[] Tags {
      get {
        return _Tags;
      }
      set {
        _Tags = EnsureArray(value);
      }
    }

    /// <summary>
    /// The (enabled) work item types as universal class ('AzureDevOps.Bug') including their colors.
    /// </summary>
    public AzureDevOpsCatalogEntry[] WorkItemTypes {
      get {
        return _WorkItemTypes;
      }
      set {
        _WorkItemTypes = EnsureArray(value);
      }
    }

    private static AzureDevOpsCatalogEntry[] EnsureArray(AzureDevOpsCatalogEntry[] value) {

      if (value == null) {
        return new AzureDevOpsCatalogEntry[0];
      }

      return value;
    }

  }

  /// <summary>
  /// Parses the REST responses of Azure DevOps into catalog entries (no I/O, offline testable).
  /// </summary>
  internal static class AzureDevOpsCatalogParser {

    /// <summary>
    /// Parses the classification node tree ('wit/classificationnodes/areas?$depth=..') into universal area paths.
    /// The root node (= the project) is the universal root '/' and is not returned.
    /// </summary>
    /// <param name="rootNode">The root node of the response.</param>
    /// <param name="scopePath">
    /// Optional relative scope ('Team A/Sub', '/' separated, without the project) - only this area and its children are returned.
    /// </param>
    public static AzureDevOpsCatalogEntry[] ParseAreas(JObject rootNode, string scopePath) {

      List<AzureDevOpsCatalogEntry> result = new List<AzureDevOpsCatalogEntry>();

      if (rootNode == null) {
        return result.ToArray();
      }

      string scope = string.Empty;

      if (!string.IsNullOrWhiteSpace(scopePath)) {

        string relativeScope = scopePath.Replace('\\', '/').Trim().Trim('/');

        // '/' (= the whole project) means: no restriction
        if (relativeScope.Length > 0) {
          scope = "/" + relativeScope + "/";
        }

      }

      CollectAreas(rootNode["children"] as JArray, "/", scope, result);

      return result.ToArray();
    }

    private static void CollectAreas(JArray children, string parentPath, string scope, List<AzureDevOpsCatalogEntry> result) {

      if (children == null) {
        return;
      }

      foreach (JObject child in children.OfType<JObject>()) {

        string name = (string)child["name"];

        if (string.IsNullOrWhiteSpace(name)) {
          continue;
        }

        string path = parentPath + name.Trim() + "/";
        bool isInScope = (scope.Length == 0 || path.StartsWith(scope, StringComparison.OrdinalIgnoreCase));

        if (isInScope) {
          result.Add(new AzureDevOpsCatalogEntry(path, name, string.Empty, string.Empty));
        }

        // descend if the node is in scope or lies on the way to the scope
        if (isInScope || scope.StartsWith(path, StringComparison.OrdinalIgnoreCase)) {
          CollectAreas(child["children"] as JArray, path, scope, result);
        }

      }

    }

    /// <summary>
    /// Parses the tags ('wit/tags').
    /// </summary>
    public static AzureDevOpsCatalogEntry[] ParseTags(JObject response) {

      List<AzureDevOpsCatalogEntry> result = new List<AzureDevOpsCatalogEntry>();

      foreach (JObject tag in GetValues(response)) {

        string name = (string)tag["name"];

        if (!string.IsNullOrWhiteSpace(name)) {
          result.Add(new AzureDevOpsCatalogEntry(name, string.Empty, string.Empty, string.Empty));
        }

      }

      return result.ToArray();
    }

    /// <summary>
    /// Parses the work item types ('wit/workitemtypes') into universal classes ('AzureDevOps.Bug') with their colors.
    /// Disabled types are skipped.
    /// </summary>
    public static AzureDevOpsCatalogEntry[] ParseWorkItemTypes(JObject response) {

      List<AzureDevOpsCatalogEntry> result = new List<AzureDevOpsCatalogEntry>();

      foreach (JObject workItemType in GetValues(response)) {

        string name = (string)workItemType["name"];
        JToken isDisabled = workItemType["isDisabled"];

        if (string.IsNullOrWhiteSpace(name)) {
          continue;
        }

        if (isDisabled != null && isDisabled.Type == JTokenType.Boolean && (bool)isDisabled) {
          continue;
        }

        string description = (string)workItemType["description"];

        result.Add(new AzureDevOpsCatalogEntry(
          AzureDevOpsValueMapping.ConvertAdoWorkItemTypeToClass(name), name, (string)workItemType["color"], description
        ));
      }

      return result.ToArray();
    }

    /// <summary>
    /// Parses the members of a team ('projects/{project}/teams/{team}/members') and adds the unknown ones to the result.
    /// </summary>
    public static void AddTeamMembers(JObject response, Dictionary<string, AzureDevOpsCatalogEntry> result) {

      foreach (JObject member in GetValues(response)) {

        JObject identity = member["identity"] as JObject;

        if (identity == null) {
          identity = member;
        }

        string displayName = (string)identity["displayName"];
        string uniqueName = (string)identity["uniqueName"];

        if (string.IsNullOrWhiteSpace(displayName) || result.ContainsKey(displayName.Trim())) {
          continue;
        }

        result[displayName.Trim()] = new AzureDevOpsCatalogEntry(displayName, string.Empty, string.Empty, uniqueName);
      }

    }

    /// <summary>
    /// Returns the ids of the teams ('projects/{project}/teams').
    /// </summary>
    public static string[] ParseTeamIds(JObject response) {

      return GetValues(response)
        .Select((team) => (string)team["id"])
        .Where((id) => !string.IsNullOrWhiteSpace(id))
        .ToArray();
    }

    private static IEnumerable<JObject> GetValues(JObject response) {

      if (response == null) {
        return new JObject[0];
      }

      JArray values = response["value"] as JArray;

      if (values == null) {
        return new JObject[0];
      }

      return values.OfType<JObject>();
    }

  }

}

#endif
