using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Globalization;
using System.Linq;

namespace Collaboration.WorkTracking.Connectors.Trello {

  /// <summary>
  /// WorkItem repository for the (open) cards of ONE Trello board.
  /// </summary>
  /// <remarks>
  ///   Mapping:
  ///   * Origin = 'trello:{board id or short link}', OriginRelatedId = card id, Class = 'Trello.Card'
  ///   * ProgressState: derived from the name of the list containing the card. A list may be named like a state
  ///     ('Working.Implementation'); otherwise well-known names are recognized ('To Do' -> New, 'Doing' -> Working,
  ///     'Blocked' -> Suspended, 'Done' -> Done, ...). Changing the state moves the card into the best matching list
  ///     (a list named like the state is created, if there is none).
  ///   * ConcernArea: label 'area:...' (default '/'), Tags: all other labels, AssignedTo: username of the first member
  ///   * ManualReorderedPriority: derived from the Trello position (the top card has the highest priority)
  ///   * cards are cached for a short time and filtered/sorted/paged in memory
  /// </remarks>
  public class TrelloWorkItemRepository : IWorkItemRepository, IDisposable {

    public const string CardClass = "Trello.Card";

    private const string _AreaLabelPrefix = "area:";
    private const double _PriorityOffset = 1000000000000d;
    private const string _CardFields = "name,desc,idList,idLabels,idMembers,pos,dateLastActivity,closed,shortLink";

    private readonly string _BoardId;
    private readonly string _Origin;
    private readonly TimeSpan _CacheDuration;
    private readonly TrelloClient _Client;

    private readonly object _CacheSync = new object();
    private BoardSnapshot _Snapshot = null;
    private DateTime _CacheTimestamp = DateTime.MinValue;

    /// <summary>
    /// Creates a repository for the cards of the given Trello board.
    /// </summary>
    /// <param name="apiKey">The API key of the Trello Power-Up (https://trello.com/power-ups/admin).</param>
    /// <param name="token">A user token authorized for the API key (read or read/write).</param>
    /// <param name="boardId">The board id, its short link or the board URL ('https://trello.com/b/{shortLink}/...').</param>
    /// <param name="cacheSeconds">How long loaded cards are reused before Trello is asked again.</param>
    public TrelloWorkItemRepository(string apiKey, string token, string boardId, int cacheSeconds = 30) {

      _BoardId = NormalizeBoardId(boardId);

      if (_BoardId.Length == 0) {
        throw new ArgumentException("The Trello board (id, short link or URL) must be specified.", nameof(boardId));
      }

      _Client = new TrelloClient(apiKey, token);
      _Origin = BuildOrigin(_BoardId);
      _CacheDuration = TimeSpan.FromSeconds(Math.Max(0, cacheSeconds));

    }

    /// <summary>
    /// Extracts the board id / short link from the given text (accepts board URLs).
    /// </summary>
    public static string NormalizeBoardId(string boardId) {

      if (string.IsNullOrWhiteSpace(boardId)) {
        return string.Empty;
      }

      string text = boardId.Trim();
      int markerIndex = text.IndexOf("/b/", StringComparison.OrdinalIgnoreCase);

      if (markerIndex >= 0) {

        text = text.Substring(markerIndex + 3);

        int endIndex = text.IndexOfAny(new char[] { '/', '?', '#' });

        if (endIndex >= 0) {
          text = text.Substring(0, endIndex);
        }

      }

      return text.Trim();
    }

    /// <summary>
    /// Returns the origin used for the cards of the given board ('trello:{board}').
    /// </summary>
    public static string BuildOrigin(string boardId) {
      return "trello:" + NormalizeBoardId(boardId);
    }

    public string BoardId {
      get {
        return _BoardId;
      }
    }

    /// <summary>
    /// Verifies the connection (board exists and is accessible with the given credentials).
    /// Returns the name of the board; throws an exception with the Trello error message otherwise.
    /// </summary>
    public string TestConnection() {

      JObject board = _Client.Get("boards/" + Uri.EscapeDataString(_BoardId) + "?fields=name,url") as JObject;

      return GetString(board, "name");
    }

    /// <summary>
    /// Discards the cached cards, so that the next read loads them from Trello again.
    /// </summary>
    public void InvalidateCache() {

      lock (_CacheSync) {
        _Snapshot = null;
      }

    }

    #region " Loading & Mapping "

    /// <summary>
    /// Lists, labels, members and cards of the board (loaded together).
    /// </summary>
    private class BoardSnapshot {

      private readonly JObject[] _Lists;
      private readonly JObject[] _Labels;
      private readonly JObject[] _Members;
      private readonly WorkItem[] _Items;

      public BoardSnapshot(JObject[] lists, JObject[] labels, JObject[] members, WorkItem[] items) {
        _Lists = lists;
        _Labels = labels;
        _Members = members;
        _Items = items;
      }

      public JObject[] Lists {
        get {
          return _Lists;
        }
      }

      public JObject[] Labels {
        get {
          return _Labels;
        }
      }

      public JObject[] Members {
        get {
          return _Members;
        }
      }

      public WorkItem[] Items {
        get {
          return _Items;
        }
      }

    }

    private BoardSnapshot GetSnapshot() {

      lock (_CacheSync) {

        bool isCacheValid = (_Snapshot != null && DateTime.UtcNow - _CacheTimestamp < _CacheDuration);

        if (!isCacheValid) {
          _Snapshot = this.LoadSnapshot();
          _CacheTimestamp = DateTime.UtcNow;
        }

        return _Snapshot;
      }

    }

    private WorkItem[] GetAllItems() {
      return this.GetSnapshot().Items;
    }

    private BoardSnapshot LoadSnapshot() {

      string boardPath = "boards/" + Uri.EscapeDataString(_BoardId);

      JObject[] lists = ToObjects(_Client.Get(boardPath + "/lists?filter=open&fields=name,pos"));
      JObject[] labels = ToObjects(_Client.Get(boardPath + "/labels?fields=name,color&limit=1000"));
      JObject[] members = ToObjects(_Client.Get(boardPath + "/members?fields=username,fullName"));
      JObject[] cards = ToObjects(_Client.Get(boardPath + "/cards/open?fields=" + _CardFields));

      BoardSnapshot context = new BoardSnapshot(lists, labels, members, new WorkItem[0]);
      WorkItem[] items = cards.Select((card) => this.MapCard(card, context)).ToArray();

      return new BoardSnapshot(lists, labels, members, items);
    }

    private WorkItem MapCard(JObject card, BoardSnapshot context) {

      WorkItem item = new WorkItem();
      string cardId = GetString(card, "id");

      item.Origin = _Origin;
      item.OriginRelatedId = cardId;
      item.Class = CardClass;
      item.StorageArea = "/";
      item.Title = GetString(card, "name");
      item.BodyContent = GetString(card, "desc");
      item.BodyContentMimetype = "text/markdown";

      JObject list = FindById(context.Lists, GetString(card, "idList"));
      string listName = string.Empty;

      if (list != null) {
        listName = GetString(list, "name");
      }

      item.ProgressState = MapListNameToState(listName);

      if (GetBoolean(card, "closed")) {
        item.ProgressState = "Discontinued";
      }

      string[] labelNames = GetIds(card, "idLabels")
        .Select((labelId) => FindById(context.Labels, labelId))
        .Where((label) => label != null)
        .Select((label) => GetString(label, "name"))
        .Where((name) => name.Length > 0)
        .ToArray();

      string areaLabel = labelNames.FirstOrDefault((name) => name.StartsWith(_AreaLabelPrefix, StringComparison.OrdinalIgnoreCase));

      if (areaLabel == null) {
        item.ConcernArea = "/";
      }
      else {
        item.ConcernArea = WorkItemQueryHelper.NormalizeArea(areaLabel.Substring(_AreaLabelPrefix.Length));
      }

      item.Tags = labelNames.Where((name) => !name.StartsWith(_AreaLabelPrefix, StringComparison.OrdinalIgnoreCase)).ToArray();

      string[] memberIds = GetIds(card, "idMembers");
      item.AssignedTo = string.Empty;

      if (memberIds.Length > 0) {

        JObject member = FindById(context.Members, memberIds[0]);

        if (member != null) {
          item.AssignedTo = GetString(member, "username");
        }

      }

      item.CreatedTimestamp = GetCreationTimestamp(cardId);
      item.ModifiedTimestamp = GetTimestamp(card, "dateLastActivity");
      item.CreatedBy = string.Empty;
      item.ModifiedBy = string.Empty;
      item.ManualReorderedPriority = PositionToPriority(GetDouble(card, "pos"));

      return item;
    }

    /// <summary>
    /// Maps a list name onto a progress state: names which ARE states are used as they are,
    /// otherwise well-known names are recognized ('New' is the fallback).
    /// </summary>
    private static string MapListNameToState(string listName) {

      string name = listName.Trim();
      string rootState = WorkItemQueryHelper.GetRootState(name);

      foreach (string knownRootState in new string[] { "New", "Working", "Suspended", "Done", "Discontinued" }) {
        if (string.Equals(rootState, knownRootState, StringComparison.OrdinalIgnoreCase) && name.IndexOf(' ') < 0) {
          return knownRootState + name.Substring(rootState.Length);
        }
      }

      string lower = name.ToLowerInvariant();

      if (ContainsAny(lower, "won't", "wont", "cancel", "discard", "rejected", "obsolete", "verworfen")) {
        return "Discontinued";
      }

      if (ContainsAny(lower, "done", "complete", "closed", "finished", "released", "erledigt", "fertig")) {
        return "Done";
      }

      if (ContainsAny(lower, "block", "wait", "hold", "paused", "suspend", "wartet")) {
        return "Suspended";
      }

      if (ContainsAny(lower, "doing", "progress", "working", "review", "test", "active", "arbeit")) {
        return "Working";
      }

      return "New";
    }

    private static bool ContainsAny(string text, params string[] candidates) {
      return candidates.Any((candidate) => text.IndexOf(candidate, StringComparison.Ordinal) >= 0);
    }

    /// <summary>
    /// Finds the list for the given state: exact state name, then a list mapped to the same state, then a list mapped
    /// to the same root state. Returns null if there is none.
    /// </summary>
    private static JObject FindListForState(BoardSnapshot snapshot, string state) {

      JObject[] orderedLists = snapshot.Lists.OrderBy((list) => GetDouble(list, "pos")).ToArray();

      foreach (JObject list in orderedLists) {
        if (string.Equals(GetString(list, "name").Trim(), state, StringComparison.OrdinalIgnoreCase)) {
          return list;
        }
      }

      foreach (JObject list in orderedLists) {
        if (string.Equals(MapListNameToState(GetString(list, "name")), state, StringComparison.OrdinalIgnoreCase)) {
          return list;
        }
      }

      string rootState = WorkItemQueryHelper.GetRootState(state);

      foreach (JObject list in orderedLists) {
        if (string.Equals(WorkItemQueryHelper.GetRootState(MapListNameToState(GetString(list, "name"))), rootState, StringComparison.OrdinalIgnoreCase)) {
          return list;
        }
      }

      return null;
    }

    private static long PositionToPriority(double position) {
      return (long)Math.Round(_PriorityOffset - position);
    }

    private static double PriorityToPosition(long priority) {

      double position = _PriorityOffset - priority;

      if (position < 1) {
        position = 1;
      }

      return position;
    }

    /// <summary>
    /// Trello ids start with the creation time (unix seconds, 8 hex digits).
    /// </summary>
    private static DateTime? GetCreationTimestamp(string cardId) {

      int seconds;

      if (cardId == null || cardId.Length < 8 || !int.TryParse(cardId.Substring(0, 8), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out seconds)) {
        return null;
      }

      return new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddSeconds(seconds);
    }

    private static JObject[] ToObjects(JToken token) {

      JArray array = token as JArray;

      if (array == null) {
        return new JObject[0];
      }

      return array.OfType<JObject>().ToArray();
    }

    private static JObject FindById(JObject[] candidates, string id) {

      if (string.IsNullOrEmpty(id)) {
        return null;
      }

      return candidates.FirstOrDefault((candidate) => string.Equals(GetString(candidate, "id"), id, StringComparison.Ordinal));
    }

    private static string[] GetIds(JObject source, string propertyName) {

      JArray array = source[propertyName] as JArray;

      if (array == null) {
        return new string[0];
      }

      return array.Select((element) => element.ToString()).ToArray();
    }

    private static string GetString(JObject source, string propertyName) {

      if (source == null) {
        return string.Empty;
      }

      JToken token = source[propertyName];

      if (token == null || token.Type == JTokenType.Null) {
        return string.Empty;
      }

      return token.ToString();
    }

    private static bool GetBoolean(JObject source, string propertyName) {

      JToken token = source[propertyName];

      if (token == null || token.Type != JTokenType.Boolean) {
        return false;
      }

      return token.Value<bool>();
    }

    private static double GetDouble(JObject source, string propertyName) {

      JToken token = source[propertyName];

      if (token == null || (token.Type != JTokenType.Float && token.Type != JTokenType.Integer)) {
        return 0;
      }

      return token.Value<double>();
    }

    private static DateTime? GetTimestamp(JObject source, string propertyName) {

      JToken token = source[propertyName];

      if (token == null || token.Type == JTokenType.Null) {
        return null;
      }

      if (token.Type == JTokenType.Date) {
        return token.Value<DateTime>().ToUniversalTime();
      }

      DateTime parsed;

      if (DateTime.TryParse(token.ToString(), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out parsed)) {
        return parsed;
      }

      return null;
    }

    private bool IsOwnKey(WorkItemIdentity key) {

      if (key == null || string.IsNullOrWhiteSpace(key.OriginRelatedId)) {
        return false;
      }

      if (!string.Equals(key.Origin, _Origin, StringComparison.OrdinalIgnoreCase)) {
        return false;
      }

      return key.OriginRelatedId.All((character) => char.IsLetterOrDigit(character));
    }

    private WorkItem TryLoadCard(WorkItemIdentity key) {

      if (!this.IsOwnKey(key)) {
        return null;
      }

      JObject card = _Client.TryGet("cards/" + key.OriginRelatedId + "?fields=" + _CardFields + ",idBoard") as JObject;

      if (card == null) {
        return null;
      }

      BoardSnapshot snapshot = this.GetSnapshot();
      string cardBoardId = GetString(card, "idBoard");
      bool belongsToBoard = (
        snapshot.Lists.Any((list) => string.Equals(GetString(list, "id"), GetString(card, "idList"), StringComparison.Ordinal)) ||
        snapshot.Items.Any((item) => string.Equals(item.OriginRelatedId, key.OriginRelatedId, StringComparison.Ordinal))
      );

      if (!belongsToBoard && cardBoardId.Length > 0) {
        return null;
      }

      return this.MapCard(card, snapshot);
    }

    #endregion

    #region " Read "

    public string GetOriginIdentity() {
      return _Origin;
    }

    /// <summary>
    /// Validates the generic preconditions of a write (nothing is written).
    /// </summary>
    public WorkItemValidationResult Validate(WorkItem item, bool isNew) {
      return WorkItemValidation.ValidateBasics(this, item, isNew);
    }

    public RepositoryCapabilities GetCapabilities() {
      return new RepositoryCapabilities {
        CanReadContent = true,
        CanUpdateContent = true,
        CanAddNewEntities = true,
        CanDeleteEntities = true,
        SupportsMassupdate = true,
        SupportsKeyUpdate = false,
        SupportsStringBasedSearchExpressions = true,
        RequiresExternalKeys = false
      };
    }

    public WorkItem[] GetEntities(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {

      return WorkItemQueryHelper.SortAndPage(this.GetAllItems().Where((item) => WorkItemQueryHelper.Matches(item, filter)), sortedBy, limit, skip);

    }

    public WorkItem[] GetEntitiesBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {

      string[] terms = WorkItemQueryHelper.ParseSearchTerms(searchExpression);

      return WorkItemQueryHelper.SortAndPage(this.GetAllItems().Where((item) => WorkItemQueryHelper.MatchesSearch(item, terms)), sortedBy, limit, skip);
    }

    public WorkItem[] GetEntitiesByKey(WorkItemIdentity[] keysToLoad) {

      if (keysToLoad == null) {
        return new WorkItem[0];
      }

      List<WorkItem> result = new List<WorkItem>();

      foreach (WorkItemIdentity key in keysToLoad) {

        WorkItem item = this.TryLoadCard(key);

        if (item != null) {
          result.Add(item);
        }

      }

      return result.ToArray();
    }

    public Dictionary<string, object>[] GetEntityFields(ExpressionTree filter, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {

      return this.GetEntities(filter, sortedBy, limit, skip).Select((item) => WorkItemQueryHelper.ToFieldDictionary(item, includedFieldNames)).ToArray();

    }

    public Dictionary<string, object>[] GetEntityFieldsBySearchExpression(string searchExpression, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {

      return this.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip).Select((item) => WorkItemQueryHelper.ToFieldDictionary(item, includedFieldNames)).ToArray();

    }

    public Dictionary<string, object>[] GetEntityFieldsByKey(WorkItemIdentity[] keysToLoad, string[] includedFieldNames) {

      return this.GetEntitiesByKey(keysToLoad).Select((item) => WorkItemQueryHelper.ToFieldDictionary(item, includedFieldNames)).ToArray();

    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefs(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {

      return this.GetEntities(filter, sortedBy, limit, skip).Select((item) => WorkItemQueryHelper.ToEntityRef(item)).ToArray();

    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefsBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {

      return this.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip).Select((item) => WorkItemQueryHelper.ToEntityRef(item)).ToArray();

    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefsByKey(WorkItemIdentity[] keysToLoad) {

      return this.GetEntitiesByKey(keysToLoad).Select((item) => WorkItemQueryHelper.ToEntityRef(item)).ToArray();

    }

    public bool ContainsKey(WorkItemIdentity key) {

      if (!this.IsOwnKey(key)) {
        return false;
      }

      if (this.GetAllItems().Any((item) => string.Equals(item.OriginRelatedId, key.OriginRelatedId, StringComparison.Ordinal))) {
        return true;
      }

      return (this.TryLoadCard(key) != null);
    }

    public int Count(ExpressionTree filter) {

      return this.GetAllItems().Count((item) => WorkItemQueryHelper.Matches(item, filter));

    }

    public int CountAll() {

      return this.GetAllItems().Length;

    }

    public int CountBySearchExpression(string searchExpression) {

      string[] terms = WorkItemQueryHelper.ParseSearchTerms(searchExpression);

      return this.GetAllItems().Count((item) => WorkItemQueryHelper.MatchesSearch(item, terms));
    }

    #endregion

    #region " Write "

    /// <summary>
    /// Updates the given fields of an existing card. Supported fields: Title, BodyContent, ProgressState (moves the card),
    /// ConcernArea, Tags, AssignedTo and ManualReorderedPriority. Returns the fields which were updated,
    /// or null if the card does not exist.
    /// </summary>
    public Dictionary<string, object> TryUpdateEntityFields(Dictionary<string, object> fields) {

      if (fields == null) {
        throw new ArgumentNullException(nameof(fields));
      }

      WorkItemIdentity key = WorkItemQueryHelper.GetKeyFromFields(fields);
      WorkItem current = this.TryLoadCard(key);

      if (current == null) {
        return null;
      }

      Dictionary<string, object> updatedFields = new Dictionary<string, object>();
      JObject update = this.BuildUpdate(current, fields, updatedFields);

      if (update.Count > 0) {
        _Client.Put("cards/" + current.OriginRelatedId, update);
      }

      this.InvalidateCache();

      return updatedFields;
    }

    private JObject BuildUpdate(WorkItem current, Dictionary<string, object> fields, Dictionary<string, object> updatedFields) {

      JObject update = new JObject();
      string area = current.ConcernArea;
      string[] tags = current.Tags;
      bool labelsChanged = false;

      foreach (KeyValuePair<string, object> field in fields) {

        string fieldName = field.Key;

        if (WorkItemQueryHelper.IsField(fieldName, nameof(WorkItem.Origin)) || WorkItemQueryHelper.IsField(fieldName, nameof(WorkItem.OriginRelatedId))) {
          continue;
        }

        if (WorkItemQueryHelper.IsField(fieldName, nameof(WorkItem.Title))) {
          update["name"] = WorkItemQueryHelper.ToText(field.Value);
        }
        else if (WorkItemQueryHelper.IsField(fieldName, nameof(WorkItem.BodyContent))) {
          update["desc"] = WorkItemQueryHelper.ToText(field.Value);
        }
        else if (WorkItemQueryHelper.IsField(fieldName, nameof(WorkItem.AssignedTo))) {
          update["idMembers"] = this.ResolveMemberIds(WorkItemQueryHelper.ToText(field.Value));
        }
        else if (WorkItemQueryHelper.IsField(fieldName, nameof(WorkItem.ProgressState))) {
          update["idList"] = this.GetOrCreateListForState(WorkItemQueryHelper.ToText(field.Value).Trim());
        }
        else if (WorkItemQueryHelper.IsField(fieldName, nameof(WorkItem.ConcernArea))) {
          area = WorkItemQueryHelper.NormalizeArea(WorkItemQueryHelper.ToText(field.Value));
          labelsChanged = true;
        }
        else if (WorkItemQueryHelper.IsField(fieldName, nameof(WorkItem.Tags))) {
          tags = WorkItemQueryHelper.ToStringArray(field.Value);
          labelsChanged = true;
        }
        else if (WorkItemQueryHelper.IsField(fieldName, nameof(WorkItem.ManualReorderedPriority))) {
          update["pos"] = PriorityToPosition(Convert.ToInt64(field.Value, CultureInfo.InvariantCulture));
        }
        else {
          throw new NotSupportedException("The field '" + fieldName + "' cannot be updated by the Trello connector.");
        }

        updatedFields[fieldName] = field.Value;
      }

      if (labelsChanged) {
        update["idLabels"] = this.ResolveLabelIds(area, tags);
      }

      return update;
    }

    private JArray ResolveMemberIds(string userName) {

      JArray result = new JArray();
      string trimmed = userName.Trim().TrimStart('@');

      if (trimmed.Length == 0) {
        return result;
      }

      JObject member = this.GetSnapshot().Members.FirstOrDefault(
        (candidate) => string.Equals(GetString(candidate, "username"), trimmed, StringComparison.OrdinalIgnoreCase)
      );

      if (member == null) {
        throw new InvalidOperationException("'" + trimmed + "' is not a member of the Trello board.");
      }

      result.Add(GetString(member, "id"));

      return result;
    }

    /// <summary>
    /// Returns the ids of the labels for the given area and tags (missing labels are created on the board).
    /// </summary>
    private JArray ResolveLabelIds(string area, string[] tags) {

      List<string> labelNames = new List<string>();

      if (tags != null) {
        foreach (string tag in tags) {
          if (!string.IsNullOrWhiteSpace(tag) && !tag.Trim().StartsWith(_AreaLabelPrefix, StringComparison.OrdinalIgnoreCase)) {
            labelNames.Add(tag.Trim());
          }
        }
      }

      string normalizedArea = WorkItemQueryHelper.NormalizeArea(area);

      if (normalizedArea != "/") {
        labelNames.Add(_AreaLabelPrefix + normalizedArea.Substring(1));
      }

      JObject[] labels = this.GetSnapshot().Labels;
      JArray result = new JArray();

      foreach (string labelName in labelNames.Distinct(StringComparer.OrdinalIgnoreCase)) {

        JObject label = labels.FirstOrDefault((candidate) => string.Equals(GetString(candidate, "name"), labelName, StringComparison.OrdinalIgnoreCase));
        string labelId;

        if (label != null) {
          labelId = GetString(label, "id");
        }
        else {

          JObject body = new JObject();
          body["name"] = labelName;
          body["color"] = null;
          body["idBoard"] = _BoardId;

          JObject created = _Client.Post("labels", body) as JObject;
          labelId = GetString(created, "id");
          this.InvalidateCache();
        }

        result.Add(labelId);
      }

      return result;
    }

    private string GetOrCreateListForState(string state) {

      string effectiveState = state;

      if (effectiveState.Length == 0) {
        effectiveState = "New";
      }

      JObject list = FindListForState(this.GetSnapshot(), effectiveState);

      if (list != null) {
        return GetString(list, "id");
      }

      JObject body = new JObject();
      body["name"] = effectiveState;
      body["idBoard"] = _BoardId;
      body["pos"] = "bottom";

      JObject created = _Client.Post("lists", body) as JObject;

      this.InvalidateCache();

      return GetString(created, "id");
    }

    public WorkItem TryUpdateEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      Dictionary<string, object> fields = new Dictionary<string, object>();
      fields[nameof(WorkItem.Origin)] = entity.Origin;
      fields[nameof(WorkItem.OriginRelatedId)] = entity.OriginRelatedId;
      fields[nameof(WorkItem.Title)] = entity.Title;
      fields[nameof(WorkItem.BodyContent)] = entity.BodyContent;
      fields[nameof(WorkItem.ProgressState)] = entity.ProgressState;
      fields[nameof(WorkItem.ConcernArea)] = entity.ConcernArea;
      fields[nameof(WorkItem.Tags)] = entity.Tags;
      fields[nameof(WorkItem.AssignedTo)] = entity.AssignedTo;
      fields[nameof(WorkItem.ManualReorderedPriority)] = entity.ManualReorderedPriority;

      if (this.TryUpdateEntityFields(fields) == null) {
        return null;
      }

      return this.TryLoadCard(entity);
    }

    /// <summary>
    /// Creates a new card (the key of the given entity is ignored - Trello assigns the card id).
    /// </summary>
    public WorkItemIdentity TryAddEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      JObject body = new JObject();
      body["idList"] = this.GetOrCreateListForState(WorkItemQueryHelper.ToText(entity.ProgressState).Trim());
      body["name"] = entity.Title;
      body["desc"] = entity.BodyContent;
      body["idLabels"] = this.ResolveLabelIds(entity.ConcernArea, entity.Tags);

      if (entity.ManualReorderedPriority != 0) {
        body["pos"] = PriorityToPosition(entity.ManualReorderedPriority);
      }
      else {
        body["pos"] = "top";
      }

      if (!string.IsNullOrWhiteSpace(entity.AssignedTo)) {
        body["idMembers"] = this.ResolveMemberIds(entity.AssignedTo);
      }

      JObject created = _Client.Post("cards", body) as JObject;

      this.InvalidateCache();

      return new WorkItemIdentity(_Origin, GetString(created, "id"));
    }

    public WorkItem AddOrUpdateEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      if (this.IsOwnKey(entity)) {

        WorkItem updated = this.TryUpdateEntity(entity);

        if (updated != null) {
          return updated;
        }

      }

      WorkItemIdentity newKey = this.TryAddEntity(entity);

      return this.TryLoadCard(newKey);
    }

    public Dictionary<string, object> AddOrUpdateEntityFields(Dictionary<string, object> fields) {

      if (fields == null) {
        throw new ArgumentNullException(nameof(fields));
      }

      Dictionary<string, object> updated = this.TryUpdateEntityFields(fields);

      if (updated != null) {
        return updated;
      }

      WorkItem item = new WorkItem();

      foreach (KeyValuePair<string, object> field in fields) {
        if (!WorkItemQueryHelper.IsField(field.Key, nameof(WorkItem.Origin)) && !WorkItemQueryHelper.IsField(field.Key, nameof(WorkItem.OriginRelatedId))) {
          item[field.Key] = field.Value;
        }
      }

      WorkItemIdentity newKey = this.TryAddEntity(item);

      Dictionary<string, object> deviating = new Dictionary<string, object>();
      deviating[nameof(WorkItem.Origin)] = newKey.Origin;
      deviating[nameof(WorkItem.OriginRelatedId)] = newKey.OriginRelatedId;

      return deviating;
    }

    public WorkItemIdentity[] TryDeleteEntities(WorkItemIdentity[] keysToDelete) {

      if (keysToDelete == null) {
        return new WorkItemIdentity[0];
      }

      List<WorkItemIdentity> deleted = new List<WorkItemIdentity>();

      foreach (WorkItemIdentity key in keysToDelete) {

        if (this.TryLoadCard(key) == null) {
          continue;
        }

        if (_Client.TryDelete("cards/" + key.OriginRelatedId)) {
          deleted.Add(key);
        }

      }

      this.InvalidateCache();

      return deleted.ToArray();
    }

    public WorkItemIdentity[] Massupdate(ExpressionTree filter, Dictionary<string, object> fields) {

      WorkItemIdentity[] keys = this.GetEntities(filter, null, 0, 0).Select((item) => WorkItemIdentity.FromModel(item)).ToArray();

      return this.MassupdateByKeys(keys, fields);
    }

    public WorkItemIdentity[] MassupdateBySearchExpression(string searchExpression, Dictionary<string, object> fields) {

      WorkItemIdentity[] keys = this.GetEntitiesBySearchExpression(searchExpression, null, 0, 0).Select((item) => WorkItemIdentity.FromModel(item)).ToArray();

      return this.MassupdateByKeys(keys, fields);
    }

    public WorkItemIdentity[] MassupdateByKeys(WorkItemIdentity[] keysToUpdate, Dictionary<string, object> fields) {

      if (keysToUpdate == null) {
        return new WorkItemIdentity[0];
      }

      if (fields == null) {
        throw new ArgumentNullException(nameof(fields));
      }

      List<WorkItemIdentity> updated = new List<WorkItemIdentity>();

      foreach (WorkItemIdentity key in keysToUpdate) {

        if (key == null) {
          continue;
        }

        Dictionary<string, object> keyedFields = new Dictionary<string, object>(fields);
        keyedFields[nameof(WorkItem.Origin)] = key.Origin;
        keyedFields[nameof(WorkItem.OriginRelatedId)] = key.OriginRelatedId;

        if (this.TryUpdateEntityFields(keyedFields) != null) {
          updated.Add(key);
        }

      }

      return updated.ToArray();
    }

    public bool TryUpdateKey(WorkItemIdentity currentKey, WorkItemIdentity newKey) {
      throw new NotSupportedException("Trello assigns the card ids - key updates are not supported.");
    }

    #endregion

    public void Dispose() {

      _Client.Dispose();

    }

  }

}
