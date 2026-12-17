using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Linq;
using System.Threading;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// The single <see cref="IWorkItemRepository"/> instance published via UJMW. Every call is forwarded to the
  /// repository of the board which is addressed by the last route segment of the current request
  /// (provided by the UJMW contextualization hook, see <see cref="BoardUiSetupExtensions"/>).
  /// </summary>
  public class BoardWorkItemRepositoryFacade : IWorkItemRepository {

    private static readonly AsyncLocal<string> _CurrentBoardId = new AsyncLocal<string>();

    private readonly BoardRegistry _Registry;
    private readonly BoardMetadataStore _MetadataStore;

    public BoardWorkItemRepositoryFacade(BoardRegistry registry, BoardMetadataStore metadataStore) {

      if (registry == null) {
        throw new ArgumentNullException(nameof(registry));
      }

      if (metadataStore == null) {
        throw new ArgumentNullException(nameof(metadataStore));
      }

      _Registry = registry;
      _MetadataStore = metadataStore;
    }

    /// <summary>
    /// Executes the given action with the given board as current board.
    /// </summary>
    public static void RunForBoard(string boardId, Action action) {

      string previousBoardId = _CurrentBoardId.Value;
      _CurrentBoardId.Value = boardId;

      try {
        action.Invoke();
      }
      finally {
        _CurrentBoardId.Value = previousBoardId;
      }

    }

    private IWorkItemRepository CurrentRepository {
      get {
        return this.CurrentBoard.Repository;
      }
    }

    private BoardRegistration CurrentBoard {
      get {

        string boardId = _CurrentBoardId.Value;
        BoardRegistration board;

        if (!_Registry.TryGetBoard(boardId, out board)) {
          throw new InvalidOperationException($"Unknown board '{boardId}'.");
        }

        return board;
      }
    }

    public WorkItem AddOrUpdateEntity(WorkItem entity) {

      bool hasRoutingKey;
      string routingKey;
      WorkItem providerEntity = ExtractRoutingKey(entity, out hasRoutingKey, out routingKey);

      WorkItem result = this.CurrentRepository.AddOrUpdateEntity(providerEntity);

      if (hasRoutingKey && result != null) {
        this.StoreRoutingKey(WorkItemIdentity.FromModel(result), routingKey);
      }

      return this.EnrichEntity(result);
    }

    public Dictionary<string, object> AddOrUpdateEntityFields(Dictionary<string, object> fields) {

      string routingKey;
      Dictionary<string, object> providerFields = ExtractRoutingKey(fields, out routingKey);

      if (providerFields == null) {
        return this.CurrentRepository.AddOrUpdateEntityFields(fields);
      }

      Dictionary<string, object> result = this.CurrentRepository.AddOrUpdateEntityFields(providerFields);

      if (result == null) {
        return null;
      }

      // a newly created card reports its (new) key within the result, an updated card has the given key
      WorkItemIdentity key = GetKey(result);

      if (key == null) {
        key = GetKey(providerFields);
      }

      return this.ApplyRoutingKey(result, key, routingKey);
    }

    public bool ContainsKey(WorkItemIdentity key) {
      return this.CurrentRepository.ContainsKey(key);
    }

    public int Count(ExpressionTree filter) {
      return this.CurrentRepository.Count(NormalizeFilter(EnsureNoRoutingFieldFilter(filter)));
    }

    public int CountAll() {
      return this.CurrentRepository.CountAll();
    }

    public int CountBySearchExpression(string searchExpression) {
      return this.CurrentRepository.CountBySearchExpression(searchExpression);
    }

    public RepositoryCapabilities GetCapabilities() {
      return this.CurrentRepository.GetCapabilities();
    }

    public WorkItemValidationResult Validate(WorkItem item, bool isNew) {

      bool hasRoutingKey;
      string routingKey;
      WorkItem providerEntity = ExtractRoutingKey(item, out hasRoutingKey, out routingKey);

      return this.CurrentRepository.Validate(providerEntity, isNew);
    }

    #region " Discussion "

    /// <summary>
    /// Returns the discussion capabilities of the board ('CanAddComments' is false on read-only boards).
    /// </summary>
    public WorkItemDiscussionCapabilities GetDiscussionCapabilities() {

      BoardRegistration board = this.CurrentBoard;
      WorkItemDiscussionCapabilities capabilities = board.Repository.GetDiscussionCapabilities();

      if (capabilities == null) {
        return WorkItemDiscussion.CreateUnsupportedCapabilities();
      }

      if (board.IsReadOnly) {
        capabilities.CanAddComments = false;
      }

      return capabilities;
    }

    public WorkItemComment[] GetComments(WorkItemIdentity key) {
      return this.CurrentRepository.GetComments(key);
    }

    public WorkItemComment AddComment(WorkItemIdentity key, string text, string textMimetype) {

      BoardRegistration board = this.CurrentBoard;

      if (board.IsReadOnly) {
        throw new InvalidOperationException($"The board '{board.BoardId}' is read-only - comments cannot be added.");
      }

      return board.Repository.AddComment(key, text, textMimetype);
    }

    #endregion

    public WorkItem[] GetEntities(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {
      return this.EnrichEntities(this.CurrentRepository.GetEntities(NormalizeFilter(EnsureNoRoutingFieldFilter(filter)), sortedBy, limit, skip));
    }

    public WorkItem[] GetEntitiesByKey(WorkItemIdentity[] keysToLoad) {
      return this.EnrichEntities(this.CurrentRepository.GetEntitiesByKey(keysToLoad));
    }

    public WorkItem[] GetEntitiesBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {
      return this.EnrichEntities(this.CurrentRepository.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip));
    }

    public Dictionary<string, object>[] GetEntityFields(ExpressionTree filter, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {

      bool includeRoutingKey;
      string[] providerFieldNames = ExtractRoutingFieldName(includedFieldNames, out includeRoutingKey);

      Dictionary<string, object>[] result = this.CurrentRepository.GetEntityFields(
        NormalizeFilter(EnsureNoRoutingFieldFilter(filter)), providerFieldNames, sortedBy, limit, skip
      );

      return this.EnrichFields(result, includeRoutingKey);
    }

    public Dictionary<string, object>[] GetEntityFieldsByKey(WorkItemIdentity[] keysToLoad, string[] includedFieldNames) {

      bool includeRoutingKey;
      string[] providerFieldNames = ExtractRoutingFieldName(includedFieldNames, out includeRoutingKey);

      return this.EnrichFields(this.CurrentRepository.GetEntityFieldsByKey(keysToLoad, providerFieldNames), includeRoutingKey);
    }

    public Dictionary<string, object>[] GetEntityFieldsBySearchExpression(string searchExpression, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {

      bool includeRoutingKey;
      string[] providerFieldNames = ExtractRoutingFieldName(includedFieldNames, out includeRoutingKey);

      Dictionary<string, object>[] result = this.CurrentRepository.GetEntityFieldsBySearchExpression(
        searchExpression, providerFieldNames, sortedBy, limit, skip
      );

      return this.EnrichFields(result, includeRoutingKey);
    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefs(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {
      return this.CurrentRepository.GetEntityRefs(NormalizeFilter(EnsureNoRoutingFieldFilter(filter)), sortedBy, limit, skip);
    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefsByKey(WorkItemIdentity[] keysToLoad) {
      return this.CurrentRepository.GetEntityRefsByKey(keysToLoad);
    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefsBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {
      return this.CurrentRepository.GetEntityRefsBySearchExpression(searchExpression, sortedBy, limit, skip);
    }

    public string GetOriginIdentity() {
      return this.CurrentRepository.GetOriginIdentity();
    }

    public WorkItemIdentity[] Massupdate(ExpressionTree filter, Dictionary<string, object> fields) {
      EnsureNoRoutingFieldUpdate(fields);
      return this.CurrentRepository.Massupdate(NormalizeFilter(EnsureNoRoutingFieldFilter(filter)), fields);
    }

    #region " Filter Normalization "

    /// <summary>
    /// Brings the predicate values of a filter which was deserialized from the wire (JToken / JsonElement, or only
    /// 'ValueSerialized' set) into a canonical JSON serialization of plain CLR values (string, long, double, bool,
    /// string[]). So every connector receives the same shape, independent of the serializer.
    /// </summary>
    internal static ExpressionTree NormalizeFilter(ExpressionTree filter) {

      if (filter == null) {
        return null;
      }

      if (filter.Predicates != null) {

        foreach (FieldPredicate predicate in filter.Predicates) {

          if (predicate != null) {
            NormalizePredicate(predicate);
          }

        }

      }

      if (filter.SubTree != null) {

        foreach (ExpressionTree subTree in filter.SubTree) {
          NormalizeFilter(subTree);
        }

      }

      return filter;
    }

    private static void NormalizePredicate(FieldPredicate predicate) {

      object rawValue = null;

      if (!string.IsNullOrEmpty(predicate.ValueSerialized)) {

        try {
          rawValue = JToken.Parse(predicate.ValueSerialized);
        }
        catch (JsonReaderException) {
          // not valid JSON - the serialized text is the value itself
          rawValue = predicate.ValueSerialized;
        }

      }

      object clrValue = ToClrValue(rawValue);

      predicate.ValueSerialized = JsonConvert.SerializeObject(clrValue);
    }

    private static object ToClrValue(object value) {

      if (value == null) {
        return null;
      }

      if (value is System.Text.Json.JsonElement) {
        return ToClrValue(JToken.Parse(((System.Text.Json.JsonElement)value).GetRawText()));
      }

      JArray array = value as JArray;

      if (array != null) {
        return array.Select((element) => ToText(ToClrValue(element))).ToArray();
      }

      JValue jsonValue = value as JValue;

      if (jsonValue != null) {
        return jsonValue.Value;
      }

      JToken token = value as JToken;

      if (token != null) {
        return token.ToString(Formatting.None);
      }

      return value;
    }

    private static string ToText(object value) {

      if (value == null) {
        return string.Empty;
      }

      return Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture);
    }

    #endregion

    public WorkItemIdentity[] MassupdateByKeys(WorkItemIdentity[] keysToUpdate, Dictionary<string, object> fields) {
      EnsureNoRoutingFieldUpdate(fields);
      return this.CurrentRepository.MassupdateByKeys(keysToUpdate, fields);
    }

    public WorkItemIdentity[] MassupdateBySearchExpression(string searchExpression, Dictionary<string, object> fields) {
      EnsureNoRoutingFieldUpdate(fields);
      return this.CurrentRepository.MassupdateBySearchExpression(searchExpression, fields);
    }

    /// <summary>
    /// Prefix of the error message of writes which failed because the target system was not reachable: the UI keeps
    /// such writes in its outbox and retries them (see js/board-ui/src/pendingCards.ts).
    /// </summary>
    public const string TemporaryFailureMarker = "[temporarily unavailable] ";

    public WorkItemIdentity TryAddEntity(WorkItem entity) {

      bool hasRoutingKey;
      string routingKey;
      WorkItem providerEntity = ExtractRoutingKey(entity, out hasRoutingKey, out routingKey);

      WorkItemIdentity result;

      try {
        result = this.CurrentRepository.TryAddEntity(providerEntity);
      }
      catch (Exception ex) when (IsTemporaryFailure(ex)) {
        throw new InvalidOperationException(TemporaryFailureMarker + "The target system is not reachable: " + ex.Message, ex);
      }

      if (hasRoutingKey && result != null) {
        this.StoreRoutingKey(result, routingKey);
      }

      return result;
    }

    public WorkItemIdentity[] TryDeleteEntities(WorkItemIdentity[] keysToDelete) {

      WorkItemIdentity[] deletedKeys = this.CurrentRepository.TryDeleteEntities(keysToDelete);

      if (deletedKeys != null) {

        string boardId = this.CurrentBoard.BoardId;

        foreach (WorkItemIdentity deletedKey in deletedKeys) {
          _MetadataStore.RemoveAssignment(boardId, deletedKey);
        }

      }

      return deletedKeys;
    }

    public WorkItem TryUpdateEntity(WorkItem entity) {

      bool hasRoutingKey;
      string routingKey;
      WorkItem providerEntity = ExtractRoutingKey(entity, out hasRoutingKey, out routingKey);

      WorkItem result = this.CurrentRepository.TryUpdateEntity(providerEntity);

      if (hasRoutingKey && result != null) {
        this.StoreRoutingKey(WorkItemIdentity.FromModel(result), routingKey);
      }

      return this.EnrichEntity(result);
    }

    public Dictionary<string, object> TryUpdateEntityFields(Dictionary<string, object> fields) {

      try {
        return this.TryUpdateEntityFieldsCore(fields);
      }
      catch (Exception ex) when (IsTemporaryFailure(ex)) {
        throw new InvalidOperationException(TemporaryFailureMarker + "The target system is not reachable: " + ex.Message, ex);
      }

    }

    private Dictionary<string, object> TryUpdateEntityFieldsCore(Dictionary<string, object> fields) {

      string routingKey;
      Dictionary<string, object> providerFields = ExtractRoutingKey(fields, out routingKey);

      if (providerFields == null) {
        return this.CurrentRepository.TryUpdateEntityFields(fields);
      }

      WorkItemIdentity key = GetKey(providerFields);

      if (key == null) {
        throw new ArgumentException("The given fields must contain the key fields 'Origin' and 'OriginRelatedId'.", nameof(fields));
      }

      Dictionary<string, object> result;

      if (HasNonKeyFields(providerFields)) {
        result = this.CurrentRepository.TryUpdateEntityFields(providerFields);
      }
      else {

        // only the virtual field was changed - the connected system is not touched at all
        if (!this.CurrentRepository.ContainsKey(key)) {
          return null;
        }

        result = new Dictionary<string, object>();
      }

      if (result == null) {
        return null;
      }

      // the result only contains the DEVIATING fields - the routing key itself was applied as given
      this.StoreRoutingKey(key, routingKey);

      return result;
    }

    public bool TryUpdateKey(WorkItemIdentity currentKey, WorkItemIdentity newKey) {

      bool updated = this.CurrentRepository.TryUpdateKey(currentKey, newKey);

      if (updated) {
        _MetadataStore.MoveCardIdentity(this.CurrentBoard.BoardId, currentKey, newKey);
      }

      return updated;
    }

    #region " Virtual Routing Field (BoardMetadataStore) "

    /// <summary>
    /// Adds the routing keys of the board metadata store to the given cards. Cards with an assignment are copied
    /// before, so the instances of the connected repository are never modified.
    /// </summary>
    private WorkItem[] EnrichEntities(WorkItem[] entities) {

      if (entities == null || entities.Length == 0) {
        return entities;
      }

      Dictionary<WorkItemIdentity, string> routingKeys = this.LoadRoutingKeys();

      if (routingKeys.Count == 0) {
        return entities;
      }

      WorkItem[] result = new WorkItem[entities.Length];

      for (int index = 0; index < entities.Length; index++) {
        result[index] = EnrichEntity(entities[index], routingKeys);
      }

      return result;
    }

    private WorkItem EnrichEntity(WorkItem entity) {

      if (entity == null) {
        return null;
      }

      return EnrichEntity(entity, this.LoadRoutingKeys());
    }

    private static WorkItem EnrichEntity(WorkItem entity, Dictionary<WorkItemIdentity, string> routingKeys) {

      if (entity == null) {
        return null;
      }

      string routingKey;

      if (!routingKeys.TryGetValue(WorkItemIdentity.FromModel(entity), out routingKey)) {
        return entity;
      }

      WorkItem copy = (WorkItem)JsonConvert.DeserializeObject(JsonConvert.SerializeObject(entity), entity.GetType());
      copy.SetField(BoardRoutingField.FieldName, routingKey);

      return copy;
    }

    private Dictionary<string, object>[] EnrichFields(Dictionary<string, object>[] fieldSets, bool includeRoutingKey) {

      if (!includeRoutingKey || fieldSets == null || fieldSets.Length == 0) {
        return fieldSets;
      }

      Dictionary<WorkItemIdentity, string> routingKeys = this.LoadRoutingKeys();

      foreach (Dictionary<string, object> fields in fieldSets) {

        WorkItemIdentity key = GetKey(fields);
        string routingKey = null;

        if (key != null) {
          routingKeys.TryGetValue(key, out routingKey);
        }

        fields[BoardRoutingField.FieldName] = routingKey;
      }

      return fieldSets;
    }

    private Dictionary<WorkItemIdentity, string> LoadRoutingKeys() {

      Dictionary<WorkItemIdentity, string> routingKeys = new Dictionary<WorkItemIdentity, string>();

      // boards with a configured routing table maintain their routing field themselves (same metadata store)
      if (BoardManagementService.FindRoutingRepository(this.CurrentRepository) != null) {
        return routingKeys;
      }

      foreach (BoardRoutingAssignment assignment in _MetadataStore.GetAssignments(this.CurrentBoard.BoardId)) {
        routingKeys[new WorkItemIdentity(assignment.Origin, assignment.OriginRelatedId)] = assignment.RoutingKey;
      }

      return routingKeys;
    }

    /// <summary>
    /// Writes the routing key of the card into the board metadata store and reports it within the result.
    /// </summary>
    private Dictionary<string, object> ApplyRoutingKey(Dictionary<string, object> result, WorkItemIdentity key, string routingKey) {

      if (key == null) {
        throw new InvalidOperationException("The key of the card could not be determined.");
      }

      this.StoreRoutingKey(key, routingKey);

      return result;
    }

    private void StoreRoutingKey(WorkItemIdentity key, string routingKey) {
      _MetadataStore.SetRoutingKey(this.CurrentBoard.BoardId, key, routingKey);
    }

    /// <summary>
    /// Returns a copy of the fields without the virtual routing field (null, if the fields do not contain it).
    /// </summary>
    private static Dictionary<string, object> ExtractRoutingKey(Dictionary<string, object> fields, out string routingKey) {

      routingKey = null;

      if (fields == null) {
        return null;
      }

      string fieldKey = BoardRoutingField.FindFieldKey(fields.Keys);

      if (fieldKey == null) {
        return null;
      }

      routingKey = ToRoutingKey(fields[fieldKey]);

      Dictionary<string, object> providerFields = new Dictionary<string, object>(fields);
      providerFields.Remove(fieldKey);

      return providerFields;
    }

    /// <summary>
    /// Returns a copy of the entity without the virtual routing field (it must never reach the connected system).
    /// If the entity does not contain the field, the entity itself is returned.
    /// </summary>
    /// <summary>
    /// True for connection problems (no network, DNS, timeouts, refused connections) - the write can be repeated later.
    /// </summary>
    private static bool IsTemporaryFailure(Exception ex) {

      for (Exception current = ex; current != null; current = current.InnerException) {

        if (
          current is System.Net.Http.HttpRequestException || current is System.Net.Sockets.SocketException ||
          current is TimeoutException || current is System.Threading.Tasks.TaskCanceledException
        ) {
          return true;
        }

      }

      return false;
    }

    private static WorkItem ExtractRoutingKey(WorkItem entity, out bool hasRoutingKey, out string routingKey) {

      hasRoutingKey = false;
      routingKey = null;

      if (entity == null || entity.AdditionalFields == null) {
        return entity;
      }

      string fieldKey = BoardRoutingField.FindFieldKey(entity.AdditionalFields.Keys);

      if (fieldKey == null) {
        return entity;
      }

      hasRoutingKey = true;
      routingKey = ToRoutingKey(entity.AdditionalFields[fieldKey]);

      WorkItem copy = (WorkItem)JsonConvert.DeserializeObject(JsonConvert.SerializeObject(entity), entity.GetType());
      copy.AdditionalFields.Remove(fieldKey);

      return copy;
    }

    private static string ToRoutingKey(object value) {

      object clrValue = ToClrValue(value);

      if (clrValue == null) {
        return null;
      }

      string routingKey = ToText(clrValue).Trim();

      if (routingKey.Length == 0) {
        return null;
      }

      return routingKey;
    }

    private static string[] ExtractRoutingFieldName(string[] includedFieldNames, out bool includeRoutingKey) {

      if (includedFieldNames == null) {
        includeRoutingKey = true;
        return null;
      }

      includeRoutingKey = BoardRoutingField.FindFieldKey(includedFieldNames) != null;

      if (!includeRoutingKey) {
        return includedFieldNames;
      }

      return includedFieldNames.Where((fieldName) => !BoardRoutingField.IsRoutingField(fieldName)).ToArray();
    }

    private static bool HasNonKeyFields(Dictionary<string, object> fields) {

      foreach (string fieldName in fields.Keys) {

        bool isKeyField = (
          string.Equals(fieldName, nameof(WorkItem.Origin), StringComparison.OrdinalIgnoreCase) ||
          string.Equals(fieldName, nameof(WorkItem.OriginRelatedId), StringComparison.OrdinalIgnoreCase)
        );

        if (!isKeyField) {
          return true;
        }

      }

      return false;
    }

    private static WorkItemIdentity GetKey(Dictionary<string, object> fields) {

      string origin = null;
      string originRelatedId = null;

      foreach (KeyValuePair<string, object> field in fields) {

        if (string.Equals(field.Key, nameof(WorkItem.Origin), StringComparison.OrdinalIgnoreCase)) {
          origin = ToText(ToClrValue(field.Value));
        }
        else if (string.Equals(field.Key, nameof(WorkItem.OriginRelatedId), StringComparison.OrdinalIgnoreCase)) {
          originRelatedId = ToText(ToClrValue(field.Value));
        }

      }

      if (string.IsNullOrEmpty(origin) || string.IsNullOrEmpty(originRelatedId)) {
        return null;
      }

      return new WorkItemIdentity(origin, originRelatedId);
    }

    /// <summary>
    /// The virtual field cannot be evaluated by the connected system - such filters are rejected (never silently dropped).
    /// </summary>
    private static ExpressionTree EnsureNoRoutingFieldFilter(ExpressionTree filter) {

      if (filter == null) {
        return null;
      }

      if (filter.Predicates != null) {

        foreach (FieldPredicate predicate in filter.Predicates) {

          if (predicate != null && BoardRoutingField.IsRoutingField(predicate.FieldName)) {
            throw new NotSupportedException($"Filtering by the board field '{BoardRoutingField.FieldName}' is not supported.");
          }

        }

      }

      if (filter.SubTree != null) {

        foreach (ExpressionTree subTree in filter.SubTree) {
          EnsureNoRoutingFieldFilter(subTree);
        }

      }

      return filter;
    }

    private static void EnsureNoRoutingFieldUpdate(Dictionary<string, object> fields) {

      if (fields != null && BoardRoutingField.FindFieldKey(fields.Keys) != null) {
        throw new NotSupportedException($"Mass updates of the board field '{BoardRoutingField.FieldName}' are not supported.");
      }

    }

    #endregion

  }

}
