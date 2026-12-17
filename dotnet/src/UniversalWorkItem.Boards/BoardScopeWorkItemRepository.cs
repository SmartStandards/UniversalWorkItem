using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Board-level decorator which applies the basic settings of a board on top of a provider repository:
  ///   * hidden work item types ('Class') are excluded from every query (a mandatory default filter),
  ///   * provider tags with a configured meaning (see <see cref="BoardTagSemantics"/>) are translated into the
  ///     universal fields while reading and back into tags while writing.
  /// </summary>
  /// <remarks>
  ///   * Tags mapped to 'ConcernArea' / 'State' / 'SubState' are removed from the visible tags; priority indicator
  ///     tags stay visible and additionally set the field 'PriorityIndicator' ('High' | 'Low').
  ///   * Writing a mapped value (e.g. moving a card into the sub-state column 'Working.Review') sets the tag and
  ///     writes only the root state / keeps the native area within the provider.
  ///   * Filters on mapped values are NOT translated (the board UI groups the loaded cards in memory).
  ///   * Entities returned by the provider are copied before they are translated, so the provider is never mutated.
  /// </remarks>
  public class BoardScopeWorkItemRepository : IWorkItemRepository, IDisposable {

    private const string _ClassFieldName = "Class";
    private const string _TagsFieldName = "Tags";
    private const string _ConcernAreaFieldName = "ConcernArea";
    private const string _ProgressStateFieldName = "ProgressState";
    private const string _OriginFieldName = "Origin";
    private const string _OriginRelatedIdFieldName = "OriginRelatedId";
    private const string _HighPriority = "High";
    private const string _LowPriority = "Low";

    private readonly IWorkItemRepository _Inner;
    private readonly string[] _HiddenWorkItemClasses;
    private readonly BoardTagSemantic[] _TagSemantics;

    /// <summary>
    /// Creates the decorator.
    /// </summary>
    /// <param name="inner">The provider repository.</param>
    /// <param name="hiddenWorkItemClasses">Work item types which are never shown (null = none).</param>
    /// <param name="tagSemantics">The meanings of the provider tags (null = all tags are plain tags).</param>
    public BoardScopeWorkItemRepository(IWorkItemRepository inner, string[] hiddenWorkItemClasses, BoardTagSemantic[] tagSemantics) {

      if (inner == null) {
        throw new ArgumentNullException(nameof(inner));
      }

      _Inner = inner;
      _HiddenWorkItemClasses = (hiddenWorkItemClasses ?? new string[0])
        .Where((value) => !string.IsNullOrWhiteSpace(value))
        .Select((value) => value.Trim())
        .Distinct(StringComparer.OrdinalIgnoreCase)
        .ToArray();
      _TagSemantics = BoardTagSemantics.Normalize(tagSemantics);
    }

    /// <summary>
    /// True, if the given settings require the decorator (otherwise the provider can be used directly).
    /// </summary>
    public static bool IsRequired(string[] hiddenWorkItemClasses, BoardTagSemantic[] tagSemantics) {

      bool hasHiddenClasses = hiddenWorkItemClasses != null && hiddenWorkItemClasses.Any((value) => !string.IsNullOrWhiteSpace(value));
      bool hasSemantics = BoardTagSemantics.Normalize(tagSemantics).Length > 0;

      return hasHiddenClasses || hasSemantics;
    }

    /// <summary>
    /// The decorated provider repository.
    /// </summary>
    public IWorkItemRepository Inner {
      get {
        return _Inner;
      }
    }

    public string[] HiddenWorkItemClasses {
      get {
        return _HiddenWorkItemClasses.ToArray();
      }
    }

    public BoardTagSemantic[] TagSemantics {
      get {
        return _TagSemantics.ToArray();
      }
    }

    #region " Hidden Work Item Types "

    /// <summary>
    /// Combines the given filter with the mandatory exclusion of the hidden work item types.
    /// </summary>
    internal ExpressionTree ApplyScope(ExpressionTree filter) {

      if (_HiddenWorkItemClasses.Length == 0) {
        return filter;
      }

      ExpressionTree exclusion = new ExpressionTree();
      exclusion.MatchAll = true;
      exclusion.Predicates = _HiddenWorkItemClasses.Select(
        (workItemClass) => CreatePredicate(_ClassFieldName, FieldOperators.NotEqual, workItemClass)
      ).ToList();
      exclusion.SubTree = new List<ExpressionTree>();

      bool filterIsEmpty = (
        filter == null ||
        ((filter.Predicates == null || filter.Predicates.Count == 0) && (filter.SubTree == null || filter.SubTree.Count == 0))
      );

      if (filterIsEmpty) {
        return exclusion;
      }

      ExpressionTree combined = new ExpressionTree();
      combined.MatchAll = true;
      combined.Predicates = new List<FieldPredicate>();
      combined.SubTree = new List<ExpressionTree> { filter, exclusion };

      return combined;
    }

    private static FieldPredicate CreatePredicate(string fieldName, string fuseOperator, object value) {

      FieldPredicate predicate = new FieldPredicate();
      predicate.FieldName = fieldName;
      predicate.Operator = fuseOperator;
      predicate.ValueSerialized = JsonConvert.SerializeObject(value);

      return predicate;
    }

    private bool IsHidden(WorkItem entity) {

      if (entity == null || _HiddenWorkItemClasses.Length == 0) {
        return false;
      }

      return _HiddenWorkItemClasses.Any(
        (workItemClass) => string.Equals(workItemClass, entity.Class, StringComparison.OrdinalIgnoreCase)
      );
    }

    /// <summary>
    /// True, if the card with the given key exists within the provider, but is of a hidden work item type.
    /// </summary>
    private bool IsHiddenKey(WorkItemIdentity key) {

      if (_HiddenWorkItemClasses.Length == 0 || key == null) {
        return false;
      }

      return this.IsHidden(this.LoadProviderEntity(key));
    }

    /// <summary>
    /// Removes the keys of cards with hidden work item types (cards of hidden types are not available via this
    /// board at all - neither by query nor by key).
    /// </summary>
    private WorkItemIdentity[] GetVisibleKeys(WorkItemIdentity[] keys) {

      if (keys == null) {
        return new WorkItemIdentity[0];
      }

      if (_HiddenWorkItemClasses.Length == 0 || keys.Length == 0) {
        return keys;
      }

      WorkItem[] loaded = _Inner.GetEntitiesByKey(keys.Select((key) => CopyKey(key)).ToArray());

      if (loaded == null) {
        return new WorkItemIdentity[0];
      }

      return keys.Where((key) => {

        WorkItem match = loaded.FirstOrDefault(
          (candidate) => candidate != null &&
            string.Equals(candidate.Origin, key.Origin, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(candidate.OriginRelatedId, key.OriginRelatedId, StringComparison.OrdinalIgnoreCase)
        );

        return match != null && !this.IsHidden(match);
      }).ToArray();
    }

    #endregion

    #region " Tag Semantics (read) "

    private BoardTagSemantic FindSemantic(string tag) {

      if (tag == null) {
        return null;
      }

      foreach (BoardTagSemantic semantic in _TagSemantics) {

        if (string.Equals(semantic.Tag, tag.Trim(), StringComparison.OrdinalIgnoreCase)) {
          return semantic;
        }

      }

      return null;
    }

    private static bool IsStructural(BoardTagSemantic semantic) {

      return (
        semantic.Semantic == BoardTagSemantics.ConcernArea ||
        semantic.Semantic == BoardTagSemantics.State ||
        semantic.Semantic == BoardTagSemantics.SubState
      );
    }

    /// <summary>
    /// Translates a provider entity into the board view (copy; null stays null).
    /// </summary>
    internal WorkItem ToBoardEntity(WorkItem providerEntity) {

      if (providerEntity == null) {
        return null;
      }

      if (_TagSemantics.Length == 0) {
        return providerEntity;
      }

      WorkItem boardEntity = CopyEntity(providerEntity);
      List<string> visibleTags = new List<string>();
      string state = null;
      string subState = null;
      string priority = null;

      foreach (string tag in providerEntity.Tags ?? new string[0]) {

        BoardTagSemantic semantic = this.FindSemantic(tag);

        if (semantic == null) {
          visibleTags.Add(tag);
          continue;
        }

        if (semantic.Semantic == BoardTagSemantics.ConcernArea) {
          boardEntity.ConcernArea = semantic.Value;
        }
        else if (semantic.Semantic == BoardTagSemantics.State) {
          state = semantic.Value;
        }
        else if (semantic.Semantic == BoardTagSemantics.SubState) {
          subState = semantic.Value;
        }
        else if (semantic.Semantic == BoardTagSemantics.HighPriorityIndicator) {
          priority = _HighPriority;
          visibleTags.Add(tag);
        }
        else if (semantic.Semantic == BoardTagSemantics.LowPriorityIndicator) {

          if (priority == null) {
            priority = _LowPriority;
          }

          visibleTags.Add(tag);
        }

      }

      // the most specific information wins: sub-state tag > state tag > provider state
      if (subState != null) {
        boardEntity.ProgressState = subState;
      }
      else if (state != null) {
        boardEntity.ProgressState = state;
      }

      if (priority != null) {
        boardEntity[BoardTagSemantics.PriorityIndicatorFieldName] = priority;
      }

      boardEntity.Tags = visibleTags.ToArray();

      return boardEntity;
    }

    private Dictionary<string, object> ToBoardFields(Dictionary<string, object> providerFields, string[] includedFieldNames) {

      if (providerFields == null || _TagSemantics.Length == 0) {
        return providerFields;
      }

      WorkItem providerEntity = JObject.FromObject(providerFields).ToObject<WorkItem>();

      if (FindFieldName(providerFields, _TagsFieldName) == null) {
        return providerFields;
      }

      WorkItem boardEntity = this.ToBoardEntity(providerEntity);
      Dictionary<string, object> result = new Dictionary<string, object>(providerFields);

      result[FindFieldName(providerFields, _TagsFieldName)] = boardEntity.Tags;
      SetIfPresentOrRequested(result, _ConcernAreaFieldName, boardEntity.ConcernArea, includedFieldNames);
      SetIfPresentOrRequested(result, _ProgressStateFieldName, boardEntity.ProgressState, includedFieldNames);

      object priority = boardEntity[BoardTagSemantics.PriorityIndicatorFieldName];

      if (priority != null) {
        result[BoardTagSemantics.PriorityIndicatorFieldName] = priority;
      }

      return result;
    }

    private static void SetIfPresentOrRequested(Dictionary<string, object> fields, string fieldName, object value, string[] includedFieldNames) {

      string existingKey = FindFieldName(fields, fieldName);

      if (existingKey != null) {
        fields[existingKey] = value;
        return;
      }

      bool isRequested = (
        includedFieldNames == null ||
        includedFieldNames.Length == 0 ||
        includedFieldNames.Any((name) => string.Equals(name, fieldName, StringComparison.OrdinalIgnoreCase))
      );

      if (isRequested) {
        fields[fieldName] = value;
      }

    }

    #endregion

    #region " Tag Semantics (write) "

    /// <summary>
    /// Translates the board values of a write operation into provider values.
    /// </summary>
    /// <param name="visibleTags">The tags as shown on the board (null = unchanged).</param>
    /// <param name="concernArea">The new area (null = unchanged).</param>
    /// <param name="progressState">The new state (null = unchanged).</param>
    /// <param name="priority">The new priority marker ('High' | 'Low' | '' = none, null = unchanged).</param>
    /// <param name="currentProviderTags">The current tags within the provider (empty for new cards).</param>
    /// <param name="providerConcernArea">The area to write into the provider (null = do not write).</param>
    /// <param name="providerProgressState">The state to write into the provider (null = do not write).</param>
    /// <returns>The tags to write into the provider.</returns>
    private string[] ToProviderValues(
      string[] visibleTags, string concernArea, string progressState, string priority, string[] currentProviderTags,
      out string providerConcernArea, out string providerProgressState
    ) {

      providerConcernArea = concernArea;
      providerProgressState = progressState;

      List<string> result = new List<string>();

      if (visibleTags != null) {

        // the visible tags replace the plain and priority tags - mapped structural tags are kept (decided below)
        result.AddRange(visibleTags.Where((tag) => {
          BoardTagSemantic semantic = this.FindSemantic(tag);
          return semantic == null || !IsStructural(semantic);
        }));
        result.AddRange((currentProviderTags ?? new string[0]).Where((tag) => {
          BoardTagSemantic semantic = this.FindSemantic(tag);
          return semantic != null && IsStructural(semantic);
        }));

      }
      else {
        result.AddRange(currentProviderTags ?? new string[0]);
      }

      if (concernArea != null) {

        result.RemoveAll((tag) => this.HasSemantic(tag, BoardTagSemantics.ConcernArea));

        BoardTagSemantic areaTag = _TagSemantics.FirstOrDefault(
          (semantic) => semantic.Semantic == BoardTagSemantics.ConcernArea && AreasEqual(semantic.Value, concernArea)
        );

        if (areaTag != null) {
          result.Add(areaTag.Tag);
          providerConcernArea = null;
        }

      }

      if (progressState != null) {

        result.RemoveAll((tag) => this.HasSemantic(tag, BoardTagSemantics.State) || this.HasSemantic(tag, BoardTagSemantics.SubState));

        BoardTagSemantic stateTag = _TagSemantics.FirstOrDefault(
          (semantic) => semantic.Semantic == BoardTagSemantics.SubState && string.Equals(semantic.Value, progressState, StringComparison.OrdinalIgnoreCase)
        );

        if (stateTag == null) {
          stateTag = _TagSemantics.FirstOrDefault(
            (semantic) => semantic.Semantic == BoardTagSemantics.State && string.Equals(semantic.Value, progressState, StringComparison.OrdinalIgnoreCase)
          );
        }

        if (stateTag != null) {
          result.Add(stateTag.Tag);
          providerProgressState = GetRootState(progressState);
        }

      }

      if (priority != null) {

        result.RemoveAll((tag) => this.HasSemantic(tag, BoardTagSemantics.HighPriorityIndicator) || this.HasSemantic(tag, BoardTagSemantics.LowPriorityIndicator));

        string wantedSemantic = null;

        if (string.Equals(priority, _HighPriority, StringComparison.OrdinalIgnoreCase)) {
          wantedSemantic = BoardTagSemantics.HighPriorityIndicator;
        }
        else if (string.Equals(priority, _LowPriority, StringComparison.OrdinalIgnoreCase)) {
          wantedSemantic = BoardTagSemantics.LowPriorityIndicator;
        }

        if (wantedSemantic != null) {

          BoardTagSemantic priorityTag = _TagSemantics.FirstOrDefault((semantic) => semantic.Semantic == wantedSemantic);

          if (priorityTag != null) {
            result.Add(priorityTag.Tag);
          }

        }

      }

      return result.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    private bool HasSemantic(string tag, string semanticName) {

      BoardTagSemantic semantic = this.FindSemantic(tag);

      return semantic != null && semantic.Semantic == semanticName;
    }

    private static bool AreasEqual(string left, string right) {

      string normalizedLeft = (left ?? string.Empty).Trim().Trim('/');
      string normalizedRight = (right ?? string.Empty).Trim().Trim('/');

      return string.Equals(normalizedLeft, normalizedRight, StringComparison.OrdinalIgnoreCase);
    }

    private static string GetRootState(string state) {

      int separatorIndex = state.IndexOf('.');

      if (separatorIndex < 0) {
        return state;
      }

      return state.Substring(0, separatorIndex);
    }

    private WorkItem LoadProviderEntity(WorkItemIdentity key) {

      if (key == null || string.IsNullOrEmpty(key.OriginRelatedId)) {
        return null;
      }

      WorkItem[] loaded = _Inner.GetEntitiesByKey(new WorkItemIdentity[] { CopyKey(key) });

      if (loaded == null || loaded.Length == 0) {
        return null;
      }

      return loaded[0];
    }

    /// <summary>
    /// Translates a full board entity into a provider entity (copy).
    /// </summary>
    private WorkItem ToProviderEntity(WorkItem boardEntity, WorkItem currentProviderEntity) {

      if (_TagSemantics.Length == 0) {
        return boardEntity;
      }

      WorkItem providerEntity = CopyEntity(boardEntity);
      string[] currentTags = new string[0];

      if (currentProviderEntity != null) {
        currentTags = currentProviderEntity.Tags ?? new string[0];
      }

      object priorityValue = boardEntity[BoardTagSemantics.PriorityIndicatorFieldName];
      string priority = null;

      if (priorityValue != null) {
        priority = Convert.ToString(priorityValue);
      }

      string providerArea;
      string providerState;
      providerEntity.Tags = this.ToProviderValues(
        boardEntity.Tags ?? new string[0], boardEntity.ConcernArea ?? "/", boardEntity.ProgressState ?? "New", priority, currentTags,
        out providerArea, out providerState
      );

      if (providerArea == null) {

        // the area is represented by a tag - the provider keeps its native area
        if (currentProviderEntity != null) {
          providerArea = currentProviderEntity.ConcernArea;
        }
        else {
          providerArea = "/";
        }

      }

      providerEntity.ConcernArea = providerArea;
      providerEntity.ProgressState = providerState;
      providerEntity.AdditionalFields.Remove(BoardTagSemantics.PriorityIndicatorFieldName);

      return providerEntity;
    }

    /// <summary>
    /// Translates the fields of a partial update into provider fields (null = nothing to translate).
    /// </summary>
    private Dictionary<string, object> ToProviderFields(Dictionary<string, object> boardFields) {

      if (_TagSemantics.Length == 0 || boardFields == null) {
        return boardFields;
      }

      string tagsKey = FindFieldName(boardFields, _TagsFieldName);
      string areaKey = FindFieldName(boardFields, _ConcernAreaFieldName);
      string stateKey = FindFieldName(boardFields, _ProgressStateFieldName);
      string priorityKey = FindFieldName(boardFields, BoardTagSemantics.PriorityIndicatorFieldName);

      if (tagsKey == null && areaKey == null && stateKey == null && priorityKey == null) {
        return boardFields;
      }

      WorkItemIdentity key = GetKeyFromFields(boardFields);
      WorkItem current = this.LoadProviderEntity(key);
      string[] currentTags = new string[0];

      if (current != null) {
        currentTags = current.Tags ?? new string[0];
      }

      string[] visibleTags = null;
      string area = null;
      string state = null;
      string priority = null;

      if (tagsKey != null) {
        visibleTags = ToStringArray(boardFields[tagsKey]);
      }

      if (areaKey != null) {
        area = Convert.ToString(boardFields[areaKey]) ?? "/";
      }

      if (stateKey != null) {
        state = Convert.ToString(boardFields[stateKey]) ?? "New";
      }

      if (priorityKey != null) {
        priority = Convert.ToString(boardFields[priorityKey]) ?? string.Empty;
      }

      string providerArea;
      string providerState;
      string[] providerTags = this.ToProviderValues(visibleTags, area, state, priority, currentTags, out providerArea, out providerState);

      Dictionary<string, object> result = new Dictionary<string, object>(boardFields);

      if (priorityKey != null) {
        result.Remove(priorityKey);
      }

      if (areaKey != null) {

        if (providerArea == null) {
          result.Remove(areaKey);
        }
        else {
          result[areaKey] = providerArea;
        }

      }

      if (stateKey != null) {
        result[stateKey] = providerState;
      }

      bool tagsChanged = !providerTags.SequenceEqual(currentTags, StringComparer.OrdinalIgnoreCase);

      if (tagsKey != null || tagsChanged) {
        result[tagsKey ?? _TagsFieldName] = providerTags;
      }

      return result;
    }

    /// <summary>
    /// Writes the requested board values back into the result of a partial update (the provider only knows its own values).
    /// </summary>
    private static Dictionary<string, object> RestoreBoardValues(Dictionary<string, object> providerResult, Dictionary<string, object> boardFields) {

      if (providerResult == null) {
        return null;
      }

      Dictionary<string, object> result = new Dictionary<string, object>(providerResult);

      foreach (string fieldName in new string[] { _TagsFieldName, _ConcernAreaFieldName, _ProgressStateFieldName, BoardTagSemantics.PriorityIndicatorFieldName }) {

        string boardKey = FindFieldName(boardFields, fieldName);

        if (boardKey == null) {
          continue;
        }

        string resultKey = FindFieldName(result, fieldName) ?? boardKey;
        result[resultKey] = boardFields[boardKey];
      }

      return result;
    }

    private static string[] ToStringArray(object value) {

      if (value == null) {
        return new string[0];
      }

      string text = value as string;

      if (text != null) {
        return text.Split(new char[] { ',', ';' }, StringSplitOptions.RemoveEmptyEntries).Select((tag) => tag.Trim()).Where((tag) => tag.Length > 0).ToArray();
      }

      System.Collections.IEnumerable enumerable = value as System.Collections.IEnumerable;

      if (enumerable != null) {

        List<string> result = new List<string>();

        foreach (object element in enumerable) {

          if (element != null) {
            result.Add(Convert.ToString(element));
          }

        }

        return result.ToArray();
      }

      return new string[] { Convert.ToString(value) };
    }

    private bool AffectsTagSemantics(Dictionary<string, object> fields) {

      if (_TagSemantics.Length == 0 || fields == null) {
        return false;
      }

      return (
        FindFieldName(fields, _TagsFieldName) != null ||
        FindFieldName(fields, _ConcernAreaFieldName) != null ||
        FindFieldName(fields, _ProgressStateFieldName) != null ||
        FindFieldName(fields, BoardTagSemantics.PriorityIndicatorFieldName) != null
      );
    }

    #endregion

    #region " Helpers "

    private static WorkItem CopyEntity(WorkItem entity) {

      string json = JsonConvert.SerializeObject(entity);

      return JsonConvert.DeserializeObject<WorkItem>(json);
    }

    private static WorkItemIdentity CopyKey(WorkItemIdentity key) {

      WorkItemIdentity copy = new WorkItemIdentity();
      copy.Origin = key.Origin;
      copy.OriginRelatedId = key.OriginRelatedId;

      return copy;
    }

    private static string FindFieldName(Dictionary<string, object> fields, string fieldName) {

      foreach (string key in fields.Keys) {

        if (string.Equals(key, fieldName, StringComparison.OrdinalIgnoreCase)) {
          return key;
        }

      }

      return null;
    }

    private static WorkItemIdentity GetKeyFromFields(Dictionary<string, object> fields) {

      string originKey = FindFieldName(fields, _OriginFieldName);
      string idKey = FindFieldName(fields, _OriginRelatedIdFieldName);

      if (originKey == null || idKey == null) {
        return null;
      }

      WorkItemIdentity key = new WorkItemIdentity();
      key.Origin = Convert.ToString(fields[originKey]);
      key.OriginRelatedId = Convert.ToString(fields[idKey]);

      return key;
    }

    private WorkItem[] ToVisibleBoardEntities(WorkItem[] providerEntities) {

      if (providerEntities == null) {
        return new WorkItem[0];
      }

      return providerEntities
        .Where((entity) => entity != null && !this.IsHidden(entity))
        .Select((entity) => this.ToBoardEntity(entity))
        .ToArray();
    }

    private static EntityRef<WorkItemIdentity> ToEntityRef(WorkItem entity) {

      return new EntityRef<WorkItemIdentity>(CopyKey(entity), entity.Title);
    }

    private static Dictionary<string, object> ToFieldDictionary(WorkItem entity, string[] includedFieldNames) {

      if (includedFieldNames == null || includedFieldNames.Length == 0) {
        return JObject.FromObject(entity).ToObject<Dictionary<string, object>>();
      }

      Dictionary<string, object> fields = new Dictionary<string, object>();

      foreach (string fieldName in includedFieldNames) {
        fields[fieldName] = entity[fieldName];
      }

      return fields;
    }

    #endregion

    #region " Read "

    public WorkItem[] GetEntities(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {

      return this.ToVisibleBoardEntities(_Inner.GetEntities(this.ApplyScope(filter), sortedBy, limit, skip));

    }

    public WorkItem[] GetEntitiesBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {

      return this.ToVisibleBoardEntities(_Inner.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip));

    }

    public WorkItem[] GetEntitiesByKey(WorkItemIdentity[] keysToLoad) {

      // cards of hidden types are not available via this board - also not by key (e.g. via UJMW from outside)
      return this.ToVisibleBoardEntities(_Inner.GetEntitiesByKey(keysToLoad));

    }

    public Dictionary<string, object>[] GetEntityFields(ExpressionTree filter, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {

      if (_TagSemantics.Length == 0) {
        return _Inner.GetEntityFields(this.ApplyScope(filter), includedFieldNames, sortedBy, limit, skip);
      }

      return this.GetEntities(filter, sortedBy, limit, skip).Select(
        (entity) => ToFieldDictionary(entity, includedFieldNames)
      ).ToArray();
    }

    public Dictionary<string, object>[] GetEntityFieldsBySearchExpression(string searchExpression, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {

      return this.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip).Select(
        (entity) => ToFieldDictionary(entity, includedFieldNames)
      ).ToArray();
    }

    public Dictionary<string, object>[] GetEntityFieldsByKey(WorkItemIdentity[] keysToLoad, string[] includedFieldNames) {

      WorkItemIdentity[] visibleKeys = this.GetVisibleKeys(keysToLoad);

      if (visibleKeys.Length == 0) {
        return new Dictionary<string, object>[0];
      }

      return _Inner.GetEntityFieldsByKey(visibleKeys, includedFieldNames).Select(
        (fields) => this.ToBoardFields(fields, includedFieldNames)
      ).ToArray();
    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefs(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {

      if (_HiddenWorkItemClasses.Length == 0) {
        return _Inner.GetEntityRefs(filter, sortedBy, limit, skip);
      }

      return this.GetEntities(filter, sortedBy, limit, skip).Select((entity) => ToEntityRef(entity)).ToArray();
    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefsBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {

      if (_HiddenWorkItemClasses.Length == 0) {
        return _Inner.GetEntityRefsBySearchExpression(searchExpression, sortedBy, limit, skip);
      }

      return this.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip).Select((entity) => ToEntityRef(entity)).ToArray();
    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefsByKey(WorkItemIdentity[] keysToLoad) {

      WorkItemIdentity[] visibleKeys = this.GetVisibleKeys(keysToLoad);

      if (visibleKeys.Length == 0) {
        return new EntityRef<WorkItemIdentity>[0];
      }

      return _Inner.GetEntityRefsByKey(visibleKeys);
    }

    public bool ContainsKey(WorkItemIdentity key) {

      if (_HiddenWorkItemClasses.Length == 0) {
        return _Inner.ContainsKey(key);
      }

      return this.GetVisibleKeys(new WorkItemIdentity[] { key }).Length > 0;
    }

    public int Count(ExpressionTree filter) {

      return _Inner.Count(this.ApplyScope(filter));

    }

    public int CountAll() {

      if (_HiddenWorkItemClasses.Length == 0) {
        return _Inner.CountAll();
      }

      return _Inner.Count(this.ApplyScope(null));
    }

    public int CountBySearchExpression(string searchExpression) {

      // NOTE: search expressions cannot be combined with the hidden types - the count may include hidden cards
      return _Inner.CountBySearchExpression(searchExpression);

    }

    #endregion

    #region " Write "

    public WorkItem AddOrUpdateEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      WorkItem current = this.LoadProviderEntity(entity);

      if (this.IsHidden(current)) {
        throw new InvalidOperationException("Cards of the type '" + current.Class + "' are hidden on this board.");
      }

      if (this.IsHidden(entity)) {
        throw new InvalidOperationException("Cards of the type '" + entity.Class + "' are hidden on this board.");
      }

      return this.ToBoardEntity(_Inner.AddOrUpdateEntity(this.ToProviderEntity(entity, current)));
    }

    public WorkItemIdentity TryAddEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      if (this.IsHidden(entity)) {
        return null;
      }

      return _Inner.TryAddEntity(this.ToProviderEntity(entity, null));
    }

    public WorkItem TryUpdateEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      WorkItem current = this.LoadProviderEntity(entity);

      if (this.IsHidden(current)) {
        return null;
      }

      if (this.IsHidden(entity)) {
        return null;
      }

      return this.ToBoardEntity(_Inner.TryUpdateEntity(this.ToProviderEntity(entity, current)));
    }

    public Dictionary<string, object> TryUpdateEntityFields(Dictionary<string, object> fields) {

      if (fields == null) {
        throw new ArgumentNullException(nameof(fields));
      }

      if (this.IsHiddenKey(GetKeyFromFields(fields))) {
        return null;
      }

      if (!this.AffectsTagSemantics(fields)) {
        return _Inner.TryUpdateEntityFields(fields);
      }

      return RestoreBoardValues(_Inner.TryUpdateEntityFields(this.ToProviderFields(fields)), fields);
    }

    public Dictionary<string, object> AddOrUpdateEntityFields(Dictionary<string, object> fields) {

      if (fields == null) {
        throw new ArgumentNullException(nameof(fields));
      }

      WorkItemIdentity fieldsKey = GetKeyFromFields(fields);

      if (this.IsHiddenKey(fieldsKey)) {
        throw new InvalidOperationException("The card '" + fieldsKey.OriginRelatedId + "' is of a type which is hidden on this board.");
      }

      if (!this.AffectsTagSemantics(fields)) {
        return _Inner.AddOrUpdateEntityFields(fields);
      }

      return RestoreBoardValues(_Inner.AddOrUpdateEntityFields(this.ToProviderFields(fields)), fields);
    }

    public WorkItemIdentity[] Massupdate(ExpressionTree filter, Dictionary<string, object> fields) {

      if (!this.AffectsTagSemantics(fields)) {
        return _Inner.Massupdate(this.ApplyScope(filter), fields);
      }

      WorkItemIdentity[] keys = _Inner.GetEntityRefs(this.ApplyScope(filter), new string[0], int.MaxValue, 0).Select(
        (entityRef) => entityRef.Key
      ).ToArray();

      return this.MassupdateByKeys(keys, fields);
    }

    public WorkItemIdentity[] MassupdateBySearchExpression(string searchExpression, Dictionary<string, object> fields) {

      if (!this.AffectsTagSemantics(fields) && _HiddenWorkItemClasses.Length == 0) {
        return _Inner.MassupdateBySearchExpression(searchExpression, fields);
      }

      WorkItemIdentity[] keys = this.GetEntitiesBySearchExpression(searchExpression, new string[0], int.MaxValue, 0).Select(
        (entity) => CopyKey(entity)
      ).ToArray();

      return this.MassupdateByKeys(keys, fields);
    }

    public WorkItemIdentity[] MassupdateByKeys(WorkItemIdentity[] keysToUpdate, Dictionary<string, object> fields) {

      keysToUpdate = this.GetVisibleKeys(keysToUpdate);

      if (keysToUpdate.Length == 0) {
        return new WorkItemIdentity[0];
      }

      if (!this.AffectsTagSemantics(fields)) {
        return _Inner.MassupdateByKeys(keysToUpdate, fields);
      }

      // the tags have to be merged per card (they depend on the current tags of each card)
      List<WorkItemIdentity> updatedKeys = new List<WorkItemIdentity>();

      foreach (WorkItemIdentity key in keysToUpdate) {

        Dictionary<string, object> cardFields = new Dictionary<string, object>(fields);
        cardFields[_OriginFieldName] = key.Origin;
        cardFields[_OriginRelatedIdFieldName] = key.OriginRelatedId;

        if (this.TryUpdateEntityFields(cardFields) != null) {
          updatedKeys.Add(key);
        }

      }

      return updatedKeys.ToArray();
    }

    public WorkItemIdentity[] TryDeleteEntities(WorkItemIdentity[] keysToDelete) {

      WorkItemIdentity[] visibleKeys = this.GetVisibleKeys(keysToDelete);

      if (visibleKeys.Length == 0) {
        return new WorkItemIdentity[0];
      }

      return _Inner.TryDeleteEntities(visibleKeys);
    }

    public bool TryUpdateKey(WorkItemIdentity currentKey, WorkItemIdentity newKey) {

      if (this.IsHiddenKey(currentKey)) {
        return false;
      }

      return _Inner.TryUpdateKey(currentKey, newKey);
    }

    #endregion

    #region " Meta "

    /// <summary>
    /// Validates the write as a dry run: the item is translated like on a real write (tag semantics) and the
    /// validation is forwarded to the provider. Cards of hidden work item types cannot be written via this board.
    /// </summary>
    public WorkItemValidationResult Validate(WorkItem item, bool isNew) {

      if (item == null) {
        return new WorkItemValidationResult().AddError(string.Empty, "There is no work item to validate.");
      }

      WorkItem current = null;

      if (!isNew) {
        current = this.LoadProviderEntity(item);
      }

      WorkItem providerEntity = this.ToProviderEntity(item, current);
      WorkItemValidationResult result = _Inner.Validate(providerEntity, isNew);

      if (this.IsHidden(providerEntity)) {
        result.AddError(nameof(WorkItem.Class), "Cards of the type '" + providerEntity.Class + "' are hidden on this board.");
      }

      return result;
    }

    public RepositoryCapabilities GetCapabilities() {

      return _Inner.GetCapabilities();

    }

    #region " Discussion "

    public WorkItemDiscussionCapabilities GetDiscussionCapabilities() {

      return _Inner.GetDiscussionCapabilities();

    }

    /// <summary>
    /// Returns the comments of a card which is visible on this board (hidden cards are not available).
    /// </summary>
    public WorkItemComment[] GetComments(WorkItemIdentity key) {

      this.EnsureVisibleForDiscussion(key);

      return _Inner.GetComments(key);
    }

    /// <summary>
    /// Adds a comment to a card which is visible on this board (hidden cards are not available).
    /// </summary>
    public WorkItemComment AddComment(WorkItemIdentity key, string text, string textMimetype) {

      this.EnsureVisibleForDiscussion(key);

      return _Inner.AddComment(key, text, textMimetype);
    }

    private void EnsureVisibleForDiscussion(WorkItemIdentity key) {

      if (key == null) {
        throw new ArgumentNullException(nameof(key));
      }

      if (this.GetVisibleKeys(new WorkItemIdentity[] { key }).Length == 0) {
        throw new InvalidOperationException("The card '" + key.OriginRelatedId + "' is not available on this board.");
      }

    }

    #endregion

    public string GetOriginIdentity() {

      return _Inner.GetOriginIdentity();

    }

    /// <summary>
    /// Releases the decorated provider repository (if it is disposable).
    /// </summary>
    public void Dispose() {

      IDisposable disposable = _Inner as IDisposable;

      if (disposable != null) {
        disposable.Dispose();
      }

    }

    #endregion

  }

}
