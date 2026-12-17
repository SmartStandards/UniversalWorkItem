using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Data.Fuse.LinqSupport;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// A source connection of a <see cref="RoutingWorkItemRepository"/>: the id of the (single-source) connector board
  /// and its repository.
  /// </summary>
  public class RoutingSource {

    private readonly string _SourceBoardId;
    private readonly IWorkItemRepository _Repository;
    private readonly string _Origin;
    private WorkItemClassTarget _ClassTarget = null;

    public RoutingSource(string sourceBoardId, IWorkItemRepository repository) {

      if (string.IsNullOrWhiteSpace(sourceBoardId)) {
        throw new ArgumentException("The source board id must not be empty.", nameof(sourceBoardId));
      }

      if (repository == null) {
        throw new ArgumentNullException(nameof(repository));
      }

      _SourceBoardId = sourceBoardId.Trim();
      _Repository = repository;
      _Origin = repository.GetOriginIdentity();
    }

    /// <summary>
    /// The id of the source connection (the connector board).
    /// </summary>
    public string SourceBoardId {
      get {
        return _SourceBoardId;
      }
    }

    /// <summary>
    /// The repository of the source connection.
    /// </summary>
    public IWorkItemRepository Repository {
      get {
        return _Repository;
      }
    }

    /// <summary>
    /// The 'Origin' of the cards provided by this source.
    /// </summary>
    public string Origin {
      get {
        return _Origin;
      }
    }

    /// <summary>
    /// Optional: the work item types of this source - cards which are moved / created into this source get the
    /// matching type of the vocabulary (e.g. 'AzureDevOps.Bug' -> 'GitHub.Bug'). Null = the type is kept.
    /// </summary>
    public WorkItemClassTarget ClassTarget {
      get {
        return _ClassTarget;
      }
      set {
        _ClassTarget = value;
      }
    }

  }

  /// <summary>
  /// Generic routing decorator (composite over N source connections) implementing doc/epics/epic-origin-routing.md:
  /// a virtual routing field (see <see cref="RoutingFieldDefinition"/>) is resolved per card from the routing table
  /// (explicit rows with binding filters, wildcard row with placeholder or assignment store).
  /// </summary>
  /// <remarks>
  ///   * The routing field is a GLOBAL board filter (R4): cards that do not resolve to a row are not part of the board.
  ///   * Ambiguous cards (more than one explicit row matches) are shown with the key "" and the field
  ///     <see cref="AmbiguityFieldName"/>; they cannot be saved until a routing key is chosen.
  ///   * Writes execute the pipeline of section 6.4: resolve the target row, revert display overrides against the
  ///     ORIGINAL source values (P1/P2), reject changes of read-only overlay fields (P3), apply the mandatory binding
  ///     values (P4), forward to the target provider. Validate runs the same pipeline without the write.
  ///   * Moving a card to another connection creates it in the target and deletes it in the origin; this is rejected
  ///     if the origin cannot delete (DR2) or the card has linked items (comments, attachments, links - DR6).
  ///   * Entities returned by the sources are copied before they are modified, so the sources are never mutated.
  /// </remarks>
  public class RoutingWorkItemRepository : IWorkItemRepository, IBoardSourceInfo, IDisposable {

    /// <summary>
    /// Virtual field which lists the routing keys of an ambiguous card (comma separated).
    /// </summary>
    public const string AmbiguityFieldName = "RoutingAmbiguity";

    private const int _MaxPageSize = 500;

    private readonly string _BoardId;
    private readonly RoutingFieldDefinition _Definition;
    private readonly BoardMetadataStore _MetadataStore;
    private readonly RoutingSource[] _Sources;

    /// <summary>
    /// Creates the routing decorator. The routing table is validated against the given sources.
    /// </summary>
    /// <param name="boardId">The id of the composed board (origin identity and metadata store scope).</param>
    /// <param name="definition">The routing field definition.</param>
    /// <param name="metadataStore">The store for routing assignments and override snapshots.</param>
    /// <param name="sources">The source connections (each referenced by the routing table).</param>
    public RoutingWorkItemRepository(string boardId, RoutingFieldDefinition definition, BoardMetadataStore metadataStore, RoutingSource[] sources) {

      if (string.IsNullOrWhiteSpace(boardId)) {
        throw new ArgumentException("The board id must not be empty.", nameof(boardId));
      }

      if (definition == null) {
        throw new ArgumentNullException(nameof(definition));
      }

      if (metadataStore == null) {
        throw new ArgumentNullException(nameof(metadataStore));
      }

      if (sources == null || sources.Length == 0) {
        throw new ArgumentException("At least one source connection is required.", nameof(sources));
      }

      _BoardId = boardId.Trim();
      _Definition = definition.Clone();
      _MetadataStore = metadataStore;
      _Sources = sources.Where((source) => source != null).ToArray();

      string[] sourceIds = _Sources.Select((source) => source.SourceBoardId).ToArray();

      if (sourceIds.Distinct(StringComparer.OrdinalIgnoreCase).Count() != sourceIds.Length) {
        throw new ArgumentException("Every source connection must be registered only once.", nameof(sources));
      }

      RoutingTableValidator.Validate(_Definition, sourceIds).ThrowIfInvalid();

    }

    #region " Configuration "

    /// <summary>
    /// A copy of the routing field definition.
    /// </summary>
    public RoutingFieldDefinition Definition {
      get {
        return _Definition.Clone();
      }
    }

    /// <summary>
    /// The name of the virtual routing field.
    /// </summary>
    public string RoutingFieldName {
      get {
        return _Definition.FieldName;
      }
    }

    /// <summary>
    /// The registered source connections.
    /// </summary>
    public RoutingSource[] Sources {
      get {
        return _Sources.ToArray();
      }
    }

    /// <summary>
    /// Returns the repositories of all source connections (in registration order).
    /// </summary>
    public IWorkItemRepository[] GetSourceRepositories() {

      return _Sources.Select((source) => source.Repository).ToArray();

    }

    /// <summary>
    /// Returns the routing keys known without reading the cards: the keys of the explicit rows and the keys of the
    /// assignment store (incl. placeholder entries) of an active wildcard row.
    /// Keys captured by a placeholder wildcard from source fields are found on the cards themselves.
    /// </summary>
    public string[] GetRoutingKeys() {

      List<string> result = new List<string>();
      HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      foreach (RoutingRow row in _Definition.Rows) {

        if (seen.Add(row.RoutingKey)) {
          result.Add(row.RoutingKey);
        }

      }

      if (_Definition.WildcardRow.IsEnabled) {

        foreach (string routingKey in _MetadataStore.GetRoutingKeys(_BoardId)) {

          if (seen.Add(routingKey)) {
            result.Add(routingKey);
          }

        }

      }

      return result.ToArray();
    }

    #endregion

    #region " Resolution (read, section 6.3) "

    /// <summary>
    /// The result of resolving the routing key of one card.
    /// </summary>
    private sealed class RoutingResolution {

      public RoutingSource Source;
      public RoutingRow Row;
      public bool IsWildcard;
      public string RoutingKey = string.Empty;
      public RoutingRow[] AmbiguousRows = new RoutingRow[0];

      public bool IsAmbiguous {
        get {
          return this.AmbiguousRows.Length > 1;
        }
      }

    }

    private RoutingSource FindSourceById(string sourceBoardId) {

      foreach (RoutingSource source in _Sources) {

        if (string.Equals(source.SourceBoardId, sourceBoardId, StringComparison.OrdinalIgnoreCase)) {
          return source;
        }

      }

      return null;
    }

    private RoutingSource TryResolveSourceByKey(WorkItemIdentity key) {

      if (key == null || string.IsNullOrEmpty(key.OriginRelatedId)) {
        return null;
      }

      foreach (RoutingSource source in _Sources) {

        if (source.Origin != null && string.Equals(source.Origin, key.Origin, StringComparison.OrdinalIgnoreCase)) {
          return source;
        }

      }

      foreach (RoutingSource source in _Sources) {

        if (source.Repository.ContainsKey(key)) {
          return source;
        }

      }

      return null;
    }

    /// <summary>
    /// Resolves the routing key of the given (source) card. Returns null, if the card is not part of the board.
    /// </summary>
    private RoutingResolution Resolve(RoutingSource source, WorkItem sourceItem) {

      RoutingRow[] matchingRows = _Definition.GetRowsOfSource(source.SourceBoardId).Where(
        (row) => RoutingBindingFilter.Parse(row.BindingFilter).Matches(sourceItem)
      ).ToArray();

      RoutingResolution resolution = new RoutingResolution();
      resolution.Source = source;

      if (matchingRows.Length == 1) {
        resolution.Row = matchingRows[0];
        resolution.RoutingKey = matchingRows[0].RoutingKey;
        return resolution;
      }

      if (matchingRows.Length > 1) {
        resolution.AmbiguousRows = matchingRows;
        return resolution;
      }

      if (!_Definition.IsWildcardActiveFor(source.SourceBoardId)) {
        return null;
      }

      RoutingBindingFilter wildcardFilter = RoutingBindingFilter.Parse(_Definition.WildcardRow.BindingFilter);

      if (wildcardFilter.HasPlaceholder) {

        string[] capturedKeys = wildcardFilter.CaptureRoutingKeys(sourceItem);
        bool othersMatch = wildcardFilter.Conditions.Where((condition) => !condition.IsPlaceholder).All(
          (condition) => RoutingBindingFilter.ReadValues(sourceItem, condition.FieldName).Any(
            (value) => string.Equals(value, condition.Value, StringComparison.OrdinalIgnoreCase)
          )
        );

        if (!othersMatch) {
          return null;
        }

        resolution.IsWildcard = true;

        if (capturedKeys.Length > 0) {
          resolution.RoutingKey = capturedKeys[0];
        }

        return resolution;
      }

      if (!wildcardFilter.Matches(sourceItem)) {
        return null;
      }

      resolution.IsWildcard = true;

      string storedKey = _MetadataStore.GetRoutingKey(_BoardId, WorkItemIdentity.FromModel(sourceItem));

      if (storedKey != null) {
        resolution.RoutingKey = storedKey;
      }

      return resolution;
    }

    /// <summary>
    /// Converts a source card into the board card: display override, routing field and ambiguity marker.
    /// Returns null, if the card is not part of the board.
    /// </summary>
    private WorkItem ToBoardEntity(RoutingSource source, WorkItem sourceItem) {

      if (sourceItem == null) {
        return null;
      }

      RoutingResolution resolution = this.Resolve(source, sourceItem);

      if (resolution == null) {
        return null;
      }

      WorkItem boardItem = CopyEntity(sourceItem);
      DisplayOverride displayOverride = this.GetDisplayOverride(resolution);

      if (!displayOverride.IsEmpty) {
        this.EnsureOverrideSnapshot(sourceItem, displayOverride);
        displayOverride.Apply(boardItem);
      }

      boardItem.SetField(_Definition.FieldName, resolution.RoutingKey);

      if (resolution.IsAmbiguous) {
        boardItem.SetField(AmbiguityFieldName, string.Join(",", resolution.AmbiguousRows.Select((row) => row.RoutingKey)));
      }

      return boardItem;
    }

    /// <summary>
    /// Returns the display override of the row (or the wildcard row) which resolved the card.
    /// </summary>
    private DisplayOverride GetDisplayOverride(RoutingResolution resolution) {

      if (resolution.Row != null) {
        return DisplayOverride.Parse(resolution.Row.DisplayOverride);
      }

      if (resolution.IsWildcard) {
        return DisplayOverride.Parse(_Definition.WildcardRow.DisplayOverride);
      }

      return DisplayOverride.Parse(string.Empty);
    }

    /// <summary>
    /// Keeps the original values of the overridden fields for the current revision (section 6.5.1).
    /// </summary>
    private void EnsureOverrideSnapshot(WorkItem sourceItem, DisplayOverride displayOverride) {

      if (!sourceItem.ModifiedTimestamp.HasValue) {
        return;
      }

      WorkItemIdentity identity = WorkItemIdentity.FromModel(sourceItem);
      DateTime revision = sourceItem.ModifiedTimestamp.Value;

      if (_MetadataStore.GetOverrideSnapshot(_BoardId, identity, revision) == null) {
        _MetadataStore.SetOverrideSnapshot(_BoardId, identity, revision, displayOverride.CaptureOriginalValues(sourceItem));
      }

    }

    #endregion

    #region " Read (fan out) "

    /// <summary>
    /// True, if the filter can only be evaluated by the decorator (it references a virtual field).
    /// </summary>
    private bool RequiresInMemoryFilter(ExpressionTree filter) {

      return (
        WorkItemFilterEvaluator.ReferencesField(filter, _Definition.FieldName) ||
        WorkItemFilterEvaluator.ReferencesField(filter, AmbiguityFieldName)
      );

    }

    /// <summary>
    /// Loads board cards from every source (pages through a source until enough cards are part of the board),
    /// merges and sorts them and applies paging afterwards.
    /// </summary>
    private WorkItem[] FanOutAndPage(Func<IWorkItemRepository, int, int, WorkItem[]> loadPage, ExpressionTree inMemoryFilter, string[] sortedBy, int limit, int skip) {

      int needed = int.MaxValue;

      if (limit < int.MaxValue - skip) {
        needed = limit + skip;
      }

      int pageSize = Math.Max(1, Math.Min(needed, _MaxPageSize));
      List<WorkItem> merged = new List<WorkItem>();

      foreach (RoutingSource source in _Sources) {

        int collected = 0;
        int sourceSkip = 0;

        while (collected < needed) {

          WorkItem[] page = loadPage.Invoke(source.Repository, pageSize, sourceSkip);

          foreach (WorkItem sourceItem in page) {

            WorkItem boardItem = this.ToBoardEntity(source, sourceItem);

            if (boardItem != null && WorkItemFilterEvaluator.Matches(boardItem, inMemoryFilter)) {
              merged.Add(boardItem);
              collected++;
            }

          }

          if (page.Length < pageSize) {
            break;
          }

          sourceSkip += pageSize;
        }

      }

      IEnumerable<WorkItem> sorted = merged;

      if (sortedBy != null && sortedBy.Length > 0) {
        sorted = merged.ApplySorting(sortedBy);
      }

      return sorted.Skip(skip).Take(limit).ToArray();
    }

    public WorkItem[] GetEntities(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {

      ExpressionTree sourceFilter = filter;
      ExpressionTree inMemoryFilter = null;

      if (this.RequiresInMemoryFilter(filter)) {
        sourceFilter = null;
        inMemoryFilter = filter;
      }

      return this.FanOutAndPage(
        (repository, pageSize, pageSkip) => repository.GetEntities(sourceFilter, sortedBy, pageSize, pageSkip),
        inMemoryFilter, sortedBy, limit, skip
      );
    }

    public WorkItem[] GetEntitiesBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {

      return this.FanOutAndPage(
        (repository, pageSize, pageSkip) => repository.GetEntitiesBySearchExpression(searchExpression, sortedBy, pageSize, pageSkip),
        null, sortedBy, limit, skip
      );

    }

    public WorkItem[] GetEntitiesByKey(WorkItemIdentity[] keysToLoad) {

      WorkItem[] result = new WorkItem[keysToLoad.Length];

      for (int index = 0; index < keysToLoad.Length; index++) {

        RoutingSource source = this.TryResolveSourceByKey(keysToLoad[index]);

        if (source == null) {
          continue;
        }

        WorkItem sourceItem = LoadSingle(source, keysToLoad[index]);
        result[index] = this.ToBoardEntity(source, sourceItem);
      }

      return result;
    }

    public Dictionary<string, object>[] GetEntityFields(ExpressionTree filter, string[] includedFieldNames, string[] sortedBy, int limit = 100, int skip = 0) {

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

      return this.GetEntitiesByKey(keysToLoad).Select(
        (entity) => ToFieldDictionary(entity, includedFieldNames)
      ).ToArray();

    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefs(ExpressionTree filter, string[] sortedBy, int limit = 100, int skip = 0) {

      return this.GetEntities(filter, sortedBy, limit, skip).Select((entity) => ToEntityRef(entity)).ToArray();

    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefsBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {

      return this.GetEntitiesBySearchExpression(searchExpression, sortedBy, limit, skip).Select((entity) => ToEntityRef(entity)).ToArray();

    }

    public EntityRef<WorkItemIdentity>[] GetEntityRefsByKey(WorkItemIdentity[] keysToLoad) {

      return this.GetEntitiesByKey(keysToLoad).Select((entity) => ToEntityRef(entity)).ToArray();

    }

    public bool ContainsKey(WorkItemIdentity key) {

      return this.GetEntitiesByKey(new WorkItemIdentity[] { key })[0] != null;

    }

    public int Count(ExpressionTree filter) {

      return this.GetEntities(filter, null, int.MaxValue, 0).Length;

    }

    public int CountAll() {

      return this.GetEntities(null, null, int.MaxValue, 0).Length;

    }

    public int CountBySearchExpression(string searchExpression) {

      return this.GetEntitiesBySearchExpression(searchExpression, null, int.MaxValue, 0).Length;

    }

    #endregion

    #region " Write Pipeline (section 6.4) "

    /// <summary>
    /// The prepared write of one card (the result of the pipeline before the provider write).
    /// </summary>
    private sealed class RoutingWritePlan {

      public bool IsNotFound;
      public RoutingSource OriginSource;
      public RoutingSource TargetSource;
      public WorkItem OriginalItem;
      public WorkItem ProviderItem;
      public string RoutingKey = string.Empty;
      public bool UsesAssignmentStore;

      public bool IsMove {
        get {
          return this.OriginSource != null && !ReferenceEquals(this.OriginSource, this.TargetSource);
        }
      }

    }

    /// <summary>
    /// Runs the write pipeline WITHOUT writing: resolves the target row, reverts the display overrides, applies the
    /// mandatory values. Problems are reported into the given result (the plan is null in that case).
    /// </summary>
    private RoutingWritePlan PrepareWrite(WorkItem incoming, bool isNew, WorkItemValidationResult result) {

      if (incoming == null) {
        result.AddError(string.Empty, "There is no work item to validate.");
        return null;
      }

      RoutingWritePlan plan = new RoutingWritePlan();
      RoutingResolution current = null;

      if (!isNew) {

        plan.OriginSource = this.TryResolveSourceByKey(incoming);

        if (plan.OriginSource != null) {
          plan.OriginalItem = LoadSingle(plan.OriginSource, incoming);
        }

        if (plan.OriginalItem == null) {
          plan.IsNotFound = true;
          result.AddError(nameof(WorkItem.OriginRelatedId), "The card does not exist in any source of the board.");
          return plan;
        }

        current = this.Resolve(plan.OriginSource, plan.OriginalItem);

        if (current == null) {
          plan.IsNotFound = true;
          result.AddError(nameof(WorkItem.OriginRelatedId), "The card is not part of this board.");
          return plan;
        }

      }

      // 1. check routing
      bool hasRoutingField;
      string targetKey = ReadVirtualField(incoming, _Definition.FieldName, out hasRoutingField);

      if (!hasRoutingField && current != null) {
        targetKey = current.RoutingKey;
      }

      if (current != null && current.IsAmbiguous && !hasRoutingField) {
        result.AddError(_Definition.FieldName, "The card matches several rows (" + string.Join(", ", current.AmbiguousRows.Select((row) => row.RoutingKey)) + ") - choose a routing key.");
        return null;
      }

      RoutingRow targetRow = _Definition.FindRow(targetKey);
      RoutingSource targetSource;

      if (targetRow != null) {
        targetSource = this.FindSourceById(targetRow.SourceBoardId);
        targetKey = targetRow.RoutingKey;
      }
      else if (_Definition.WildcardRow.IsEnabled) {
        targetSource = this.FindSourceById(_Definition.WildcardRow.SourceBoardId);
      }
      else {
        result.AddError(_Definition.FieldName, "Unknown routing key '" + targetKey + "' (known: " + string.Join(", ", _Definition.Rows.Select((row) => row.RoutingKey)) + ").");
        return null;
      }

      if (targetSource == null) {
        result.AddError(_Definition.FieldName, "The source connection of the routing key '" + targetKey + "' is not available.");
        return null;
      }

      plan.TargetSource = targetSource;
      plan.RoutingKey = targetKey;
      result.TargetOrigin = targetSource.Origin;

      // 2. modify the work item
      WorkItem providerItem = CopyEntity(incoming);
      RemoveVirtualField(providerItem, _Definition.FieldName);
      RemoveVirtualField(providerItem, AmbiguityFieldName);

      if (current != null && (current.Row != null || current.IsWildcard)) {

        DisplayOverride currentOverride = this.GetDisplayOverride(current);

        if (!currentOverride.IsEmpty) {

          foreach (string fieldName in currentOverride.GetReadOnlyViolations(incoming)) {
            result.AddError(fieldName, "The field '" + fieldName + "' is shown with a display override and cannot be changed on this board.");
          }

          // P1/P5: revert against the ORIGINAL source values (snapshot of the same revision or the reloaded card)
          JObject originalValues = this.GetOriginalValues(plan.OriginalItem, incoming, currentOverride);
          currentOverride.Revert(providerItem, originalValues);
        }

      }
      else if (isNew) {

        DisplayOverride targetOverride;

        if (targetRow != null) {
          targetOverride = DisplayOverride.Parse(targetRow.DisplayOverride);
        }
        else {
          targetOverride = DisplayOverride.Parse(_Definition.WildcardRow.DisplayOverride);
        }

        if (!targetOverride.IsEmpty) {
          targetOverride.Revert(providerItem, new JObject());
        }

      }

      if (plan.IsMove) {

        // DR2 / DR6: a move deletes the card in the origin - only possible without data loss
        if (!plan.OriginSource.Repository.GetCapabilities().CanDeleteEntities) {
          result.AddError(_Definition.FieldName, "Cards cannot be moved away from '" + plan.OriginSource.SourceBoardId + "', because that source cannot delete cards.");
        }

        if (plan.OriginalItem.LinkedItems != null && plan.OriginalItem.LinkedItems.Length > 0) {
          result.AddError(_Definition.FieldName, "The card has comments, attachments or links which would be lost by moving it to '" + targetSource.SourceBoardId + "'.");
        }

        // DS-4: the discussion would be lost as well (fail-safe: an unreadable discussion also blocks the move)
        string discussionError = GetDiscussionMoveBlocker(plan.OriginSource, plan.OriginalItem, targetSource);

        if (discussionError != null) {
          result.AddError(_Definition.FieldName, discussionError);
        }

        // the bindings of the previous rows are meaningless within the target connection
        foreach (RoutingRow previousRow in GetCurrentRows(current)) {
          RoutingBindingFilter.RemoveValues(providerItem, RoutingBindingFilter.Parse(previousRow.BindingFilter).Conditions);
        }

        if (current.IsWildcard) {
          RoutingBindingFilter.RemoveValues(providerItem, RoutingBindingFilter.Parse(_Definition.WildcardRow.BindingFilter).Conditions);
        }

        providerItem.Origin = targetSource.Origin;
      }
      else if (current != null) {
        this.RemoveDiscriminatingValues(providerItem, current, targetRow);
      }

      // P4: mandatory values are applied after the reverse step
      if (targetRow != null) {
        RoutingBindingFilter.Parse(targetRow.BindingFilter).ApplyMandatoryValues(providerItem, null);
      }
      else {

        RoutingBindingFilter wildcardFilter = RoutingBindingFilter.Parse(_Definition.WildcardRow.BindingFilter);

        if (wildcardFilter.HasPlaceholder) {

          if (targetKey.Length == 0) {
            result.AddError(_Definition.FieldName, "A routing key is required (it is stored within the source field '" + wildcardFilter.PlaceholderCondition.FieldName + "').");
          }

          wildcardFilter.ApplyMandatoryValues(providerItem, targetKey);
        }
        else {
          wildcardFilter.ApplyMandatoryValues(providerItem, null);
          plan.UsesAssignmentStore = true;
        }

      }

      // a card which enters a connection (new / moved) gets the matching type of that connection
      if ((isNew || plan.IsMove) && targetSource.ClassTarget != null && !string.IsNullOrWhiteSpace(providerItem.Class)) {
        providerItem.Class = targetSource.ClassTarget.Resolve(providerItem.Class);
      }

      plan.ProviderItem = providerItem;

      if (!result.IsValid) {
        return null;
      }

      return plan;
    }

    private static RoutingRow[] GetCurrentRows(RoutingResolution current) {

      if (current == null) {
        return new RoutingRow[0];
      }

      if (current.IsAmbiguous) {
        return current.AmbiguousRows;
      }

      if (current.Row != null) {
        return new RoutingRow[] { current.Row };
      }

      return new RoutingRow[0];
    }

    /// <summary>
    /// Removes the DISCRIMINATING binding values of the rows the card leaves on the same connection.
    /// </summary>
    private void RemoveDiscriminatingValues(WorkItem providerItem, RoutingResolution current, RoutingRow targetRow) {

      RoutingRow[] rowsOfSource = _Definition.GetRowsOfSource(current.Source.SourceBoardId);
      RoutingBindingFilter[] filters = rowsOfSource.Select((row) => RoutingBindingFilter.Parse(row.BindingFilter)).ToArray();
      string[] discriminatingFields = RoutingTableValidator.GetDiscriminatingFields(filters);

      foreach (RoutingRow previousRow in GetCurrentRows(current)) {

        if (ReferenceEquals(previousRow, targetRow)) {
          continue;
        }

        RoutingCondition[] conditions = RoutingBindingFilter.Parse(previousRow.BindingFilter).Conditions.Where(
          (condition) => discriminatingFields.Contains(condition.NormalizedFieldName, StringComparer.OrdinalIgnoreCase)
        ).ToArray();

        RoutingBindingFilter.RemoveValues(providerItem, conditions);
      }

      if (current.IsWildcard && targetRow != null) {

        RoutingBindingFilter wildcardFilter = RoutingBindingFilter.Parse(_Definition.WildcardRow.BindingFilter);

        if (wildcardFilter.HasPlaceholder) {
          RoutingBindingFilter.RemoveValues(providerItem, new RoutingCondition[] { wildcardFilter.PlaceholderCondition });
        }

      }

    }

    /// <summary>
    /// Returns the original values of the overridden fields: from the snapshot of the incoming revision, otherwise
    /// from the freshly loaded source card (section 6.5.1).
    /// </summary>
    private JObject GetOriginalValues(WorkItem originalItem, WorkItem incoming, DisplayOverride displayOverride) {

      if (incoming.ModifiedTimestamp.HasValue) {

        JObject snapshot = _MetadataStore.GetOverrideSnapshot(_BoardId, WorkItemIdentity.FromModel(originalItem), incoming.ModifiedTimestamp.Value);

        if (snapshot != null) {
          return snapshot;
        }

      }

      return displayOverride.CaptureOriginalValues(originalItem);
    }

    /// <summary>
    /// Executes a prepared write (update within the same connection or move to another connection) and maintains
    /// the metadata store. Returns the board card.
    /// </summary>
    private WorkItem ExecuteUpdate(RoutingWritePlan plan) {

      WorkItemIdentity originalKey = WorkItemIdentity.FromModel(plan.OriginalItem);

      if (!plan.IsMove) {

        WorkItem updated = plan.TargetSource.Repository.TryUpdateEntity(plan.ProviderItem);

        if (updated == null) {
          return null;
        }

        this.UpdateAssignment(plan, originalKey);

        return this.ToBoardEntity(plan.TargetSource, updated);
      }

      WorkItem movedItem = plan.ProviderItem;

      if (plan.TargetSource.Repository.ContainsKey(WorkItemIdentity.FromModel(movedItem))) {
        movedItem.OriginRelatedId = originalKey.OriginRelatedId + "-from-" + plan.OriginSource.SourceBoardId;
      }

      WorkItemIdentity newKey = plan.TargetSource.Repository.TryAddEntity(movedItem);

      if (newKey == null || string.IsNullOrEmpty(newKey.OriginRelatedId)) {
        throw new InvalidOperationException("The card could not be created within '" + plan.TargetSource.SourceBoardId + "'.");
      }

      WorkItemIdentity[] deletedKeys = plan.OriginSource.Repository.TryDeleteEntities(new WorkItemIdentity[] { originalKey });

      if (deletedKeys == null || deletedKeys.Length == 0) {

        // rollback - otherwise the card would exist twice
        plan.TargetSource.Repository.TryDeleteEntities(new WorkItemIdentity[] { newKey });

        throw new InvalidOperationException("The card could not be removed from '" + plan.OriginSource.SourceBoardId + "' - the move was rolled back.");
      }

      _MetadataStore.MoveCardIdentity(_BoardId, originalKey, newKey);
      this.UpdateAssignment(plan, newKey);

      return this.ToBoardEntity(plan.TargetSource, LoadSingle(plan.TargetSource, newKey));
    }

    /// <summary>
    /// Stores the routing key in the assignment store (wildcard row without placeholder) or removes a stale entry
    /// (all other rows, DR4).
    /// </summary>
    private void UpdateAssignment(RoutingWritePlan plan, WorkItemIdentity key) {

      if (plan.UsesAssignmentStore && plan.RoutingKey.Length > 0) {
        _MetadataStore.SetRoutingKey(_BoardId, key, plan.RoutingKey);
      }
      else {
        _MetadataStore.RemoveAssignment(_BoardId, key);
      }

    }

    #endregion

    #region " Write "

    public WorkItemValidationResult Validate(WorkItem item, bool isNew) {

      WorkItemValidationResult result = new WorkItemValidationResult();
      RoutingWritePlan plan = this.PrepareWrite(item, isNew, result);

      if (plan == null || plan.IsNotFound) {
        return result;
      }

      // 3. forward the validation to the target provider (a move creates the card there)
      WorkItemValidationResult providerResult = plan.TargetSource.Repository.Validate(plan.ProviderItem, isNew || plan.IsMove);
      result.Merge(providerResult);

      if (plan.IsMove) {
        result.AddInfo(_Definition.FieldName, "The card will be moved from '" + plan.OriginSource.SourceBoardId + "' to '" + plan.TargetSource.SourceBoardId + "'.");
      }

      return result;
    }

    public WorkItemIdentity TryAddEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      WorkItemValidationResult result = new WorkItemValidationResult();
      RoutingWritePlan plan = this.PrepareWrite(entity, true, result);
      result.ThrowIfInvalid();

      WorkItemIdentity newKey = plan.TargetSource.Repository.TryAddEntity(plan.ProviderItem);

      if (newKey != null && !string.IsNullOrEmpty(newKey.OriginRelatedId)) {
        this.UpdateAssignment(plan, newKey);
      }

      return newKey;
    }

    public WorkItem TryUpdateEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      WorkItemValidationResult result = new WorkItemValidationResult();
      RoutingWritePlan plan = this.PrepareWrite(entity, false, result);

      if (plan != null && plan.IsNotFound) {
        return null;
      }

      result.ThrowIfInvalid();

      return this.ExecuteUpdate(plan);
    }

    public WorkItem AddOrUpdateEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      if (!string.IsNullOrEmpty(entity.OriginRelatedId) && this.ContainsKey(entity)) {
        return this.TryUpdateEntity(entity);
      }

      WorkItemIdentity newKey = this.TryAddEntity(entity);

      if (newKey == null) {
        return null;
      }

      return this.GetEntitiesByKey(new WorkItemIdentity[] { newKey })[0];
    }

    public Dictionary<string, object> TryUpdateEntityFields(Dictionary<string, object> fields) {

      if (fields == null) {
        throw new ArgumentNullException(nameof(fields));
      }

      WorkItemIdentity key = GetKeyFromFields(fields);

      if (key == null) {
        throw new ArgumentException("The given fields must contain the key fields 'Origin' and 'OriginRelatedId'.", nameof(fields));
      }

      WorkItem current = this.GetEntitiesByKey(new WorkItemIdentity[] { key })[0];

      if (current == null) {
        return null;
      }

      // full-entity update based on the current board card: the pipeline sees all fields (no data loss)
      ApplyFields(current, fields);

      WorkItem updated = this.TryUpdateEntity(current);

      if (updated == null) {
        return null;
      }

      return ToResultFields(updated, fields.Keys.ToArray());
    }

    public Dictionary<string, object> AddOrUpdateEntityFields(Dictionary<string, object> fields) {

      if (fields == null) {
        throw new ArgumentNullException(nameof(fields));
      }

      WorkItemIdentity key = GetKeyFromFields(fields);

      if (key != null && this.ContainsKey(key)) {
        return this.TryUpdateEntityFields(fields);
      }

      WorkItem newItem = new WorkItem();
      ApplyFields(newItem, fields);

      WorkItemIdentity newKey = this.TryAddEntity(newItem);

      if (newKey == null) {
        return null;
      }

      WorkItem created = this.GetEntitiesByKey(new WorkItemIdentity[] { newKey })[0];

      if (created == null) {
        return null;
      }

      return ToResultFields(created, fields.Keys.ToArray());
    }

    public WorkItemIdentity[] MassupdateByKeys(WorkItemIdentity[] keysToUpdate, Dictionary<string, object> fields) {

      List<WorkItemIdentity> updatedKeys = new List<WorkItemIdentity>();

      // every card runs through the complete write pipeline (routing, overrides, mandatory values)
      foreach (WorkItem current in this.GetEntitiesByKey(keysToUpdate)) {

        if (current == null) {
          continue;
        }

        ApplyFields(current, fields);

        WorkItem updated = this.TryUpdateEntity(current);

        if (updated != null) {
          updatedKeys.Add(WorkItemIdentity.FromModel(updated));
        }

      }

      return updatedKeys.ToArray();
    }

    public WorkItemIdentity[] Massupdate(ExpressionTree filter, Dictionary<string, object> fields) {

      WorkItemIdentity[] keys = this.GetEntities(filter, null, int.MaxValue, 0).Select(
        (entity) => WorkItemIdentity.FromModel(entity)
      ).ToArray();

      return this.MassupdateByKeys(keys, fields);
    }

    public WorkItemIdentity[] MassupdateBySearchExpression(string searchExpression, Dictionary<string, object> fields) {

      WorkItemIdentity[] keys = this.GetEntitiesBySearchExpression(searchExpression, null, int.MaxValue, 0).Select(
        (entity) => WorkItemIdentity.FromModel(entity)
      ).ToArray();

      return this.MassupdateByKeys(keys, fields);
    }

    public WorkItemIdentity[] TryDeleteEntities(WorkItemIdentity[] keysToDelete) {

      List<WorkItemIdentity> deletedKeys = new List<WorkItemIdentity>();

      foreach (WorkItemIdentity key in keysToDelete) {

        RoutingSource source = this.TryResolveSourceByKey(key);

        if (source == null) {
          continue;
        }

        WorkItemIdentity[] deleted = source.Repository.TryDeleteEntities(new WorkItemIdentity[] { key });

        if (deleted == null) {
          continue;
        }

        foreach (WorkItemIdentity deletedKey in deleted) {
          _MetadataStore.RemoveAssignment(_BoardId, deletedKey);
          _MetadataStore.RemoveOverrideSnapshot(_BoardId, deletedKey);
          deletedKeys.Add(deletedKey);
        }

      }

      return deletedKeys.ToArray();
    }

    public bool TryUpdateKey(WorkItemIdentity currentKey, WorkItemIdentity newKey) {

      RoutingSource source = this.TryResolveSourceByKey(currentKey);

      if (source == null) {
        return false;
      }

      if (source.Origin != null && newKey != null && !string.Equals(source.Origin, newKey.Origin, StringComparison.OrdinalIgnoreCase)) {
        throw new InvalidOperationException("Changing the 'Origin' of a card is not supported (move it by changing the routing field instead).");
      }

      bool updated = source.Repository.TryUpdateKey(currentKey, newKey);

      if (updated) {
        _MetadataStore.MoveCardIdentity(_BoardId, currentKey, newKey);
      }

      return updated;
    }

    #endregion

    #region " Meta "

    /// <summary>
    /// DS-4 (epic-work-item-discussion): returns an error message if moving the card away from its origin source
    /// would lose its discussion - also if the discussion cannot be read (fail-safe); null if the move is safe.
    /// </summary>
    private static string GetDiscussionMoveBlocker(RoutingSource originSource, WorkItem originalItem, RoutingSource targetSource) {

      WorkItemDiscussionCapabilities capabilities;

      try {
        capabilities = originSource.Repository.GetDiscussionCapabilities();
      }
      catch (Exception ex) {
        return "The comments of the card could not be checked (" + ex.Message + ") - the card is not moved to '" + targetSource.SourceBoardId + "'.";
      }

      if (capabilities == null || !capabilities.CanReadComments) {
        return "The comments of the card cannot be checked for '" + originSource.SourceBoardId + "' - the card is not moved to '" + targetSource.SourceBoardId + "'.";
      }

      WorkItemComment[] comments;

      try {
        comments = originSource.Repository.GetComments(WorkItemIdentity.FromModel(originalItem));
      }
      catch (Exception ex) {
        return "The comments of the card could not be checked (" + ex.Message + ") - the card is not moved to '" + targetSource.SourceBoardId + "'.";
      }

      if (comments == null) {
        return "The comments of the card could not be checked - the card is not moved to '" + targetSource.SourceBoardId + "'.";
      }

      if (comments.Length > 0) {
        return "The card has comments which would be lost by moving it to '" + targetSource.SourceBoardId + "'.";
      }

      return null;
    }

    /// <summary>
    /// Returns the discussion capabilities of all sources combined (see <see cref="WorkItemDiscussion.Combine"/>).
    /// </summary>
    public WorkItemDiscussionCapabilities GetDiscussionCapabilities() {

      return WorkItemDiscussion.Combine(_Sources.Select((source) => source.Repository.GetDiscussionCapabilities()));

    }

    public WorkItemComment[] GetComments(WorkItemIdentity key) {

      return this.ResolveSourceForDiscussion(key).Repository.GetComments(key);

    }

    public WorkItemComment AddComment(WorkItemIdentity key, string text, string textMimetype) {

      return this.ResolveSourceForDiscussion(key).Repository.AddComment(key, text, textMimetype);

    }

    private RoutingSource ResolveSourceForDiscussion(WorkItemIdentity key) {

      if (key == null) {
        throw new ArgumentNullException(nameof(key));
      }

      RoutingSource source = this.TryResolveSourceByKey(key);

      if (source == null) {
        throw new InvalidOperationException("The card '" + key.OriginRelatedId + "' does not exist in any source.");
      }

      return source;
    }

    /// <summary>
    /// Returns the capabilities shared by ALL sources (AND), except 'RequiresExternalKeys' (OR).
    /// </summary>
    public RepositoryCapabilities GetCapabilities() {

      RepositoryCapabilities result = new RepositoryCapabilities();

      result.CanReadContent = true;
      result.CanUpdateContent = true;
      result.CanAddNewEntities = true;
      result.CanDeleteEntities = true;
      result.SupportsMassupdate = true;
      result.SupportsKeyUpdate = true;
      result.SupportsStringBasedSearchExpressions = true;
      result.RequiresExternalKeys = false;

      foreach (RoutingSource source in _Sources) {

        RepositoryCapabilities sourceCapabilities = source.Repository.GetCapabilities();

        result.CanReadContent = result.CanReadContent && sourceCapabilities.CanReadContent;
        result.CanUpdateContent = result.CanUpdateContent && sourceCapabilities.CanUpdateContent;
        result.CanAddNewEntities = result.CanAddNewEntities && sourceCapabilities.CanAddNewEntities;
        result.CanDeleteEntities = result.CanDeleteEntities && sourceCapabilities.CanDeleteEntities;
        result.SupportsMassupdate = result.SupportsMassupdate && sourceCapabilities.SupportsMassupdate;
        result.SupportsKeyUpdate = result.SupportsKeyUpdate && sourceCapabilities.SupportsKeyUpdate;
        result.SupportsStringBasedSearchExpressions = result.SupportsStringBasedSearchExpressions && sourceCapabilities.SupportsStringBasedSearchExpressions;
        result.RequiresExternalKeys = result.RequiresExternalKeys || sourceCapabilities.RequiresExternalKeys;

      }

      return result;
    }

    public string GetOriginIdentity() {

      return _BoardId;

    }

    /// <summary>
    /// Returns the source connections ('/sourceBoardId' as area root) and their origins.
    /// </summary>
    public BoardSource[] GetBoardSources() {

      return _Sources.Select((source) => new BoardSource("/" + source.SourceBoardId, source.Origin)).ToArray();

    }

    /// <summary>
    /// Moves between connections are allowed from every source which can delete cards (DR2).
    /// </summary>
    public OriginTransition[] GetAllowedOriginTransitions() {

      List<OriginTransition> result = new List<OriginTransition>();

      foreach (RoutingSource origin in _Sources) {

        if (!origin.Repository.GetCapabilities().CanDeleteEntities) {
          continue;
        }

        foreach (RoutingSource target in _Sources) {

          if (!ReferenceEquals(origin, target)) {
            result.Add(new OriginTransition(origin.Origin, target.Origin));
          }

        }

      }

      return result.ToArray();
    }

    /// <summary>
    /// Disposes all (disposable) source repositories - the routing repository owns its sources.
    /// </summary>
    public void Dispose() {

      foreach (RoutingSource source in _Sources) {

        IDisposable disposable = source.Repository as IDisposable;

        if (disposable != null) {
          disposable.Dispose();
        }

      }

    }

    #endregion

    #region " Helpers "

    private static WorkItem CopyEntity(WorkItem entity) {

      return (WorkItem)JsonConvert.DeserializeObject(JsonConvert.SerializeObject(entity), entity.GetType());

    }

    private static WorkItem LoadSingle(RoutingSource source, WorkItemIdentity key) {

      WorkItemIdentity copy = new WorkItemIdentity(key.Origin, key.OriginRelatedId);
      WorkItem[] loaded = source.Repository.GetEntitiesByKey(new WorkItemIdentity[] { copy });

      if (loaded == null || loaded.Length == 0) {
        return null;
      }

      return loaded[0];
    }

    private static string FindAdditionalFieldKey(WorkItem item, string fieldName) {

      if (item.AdditionalFields == null) {
        return null;
      }

      foreach (string key in item.AdditionalFields.Keys) {

        if (string.Equals(key, fieldName, StringComparison.OrdinalIgnoreCase)) {
          return key;
        }

      }

      return null;
    }

    private static string ReadVirtualField(WorkItem item, string fieldName, out bool exists) {

      string key = FindAdditionalFieldKey(item, fieldName);
      exists = key != null;

      if (!exists) {
        return string.Empty;
      }

      return WorkItemFilterEvaluator.FormatValue(item.AdditionalFields[key]).Trim();
    }

    private static void RemoveVirtualField(WorkItem item, string fieldName) {

      string key = FindAdditionalFieldKey(item, fieldName);

      if (key != null) {
        item.AdditionalFields.Remove(key);
      }

    }

    private static void ApplyFields(WorkItem item, Dictionary<string, object> fields) {

      if (fields == null) {
        return;
      }

      foreach (KeyValuePair<string, object> field in fields) {
        item[field.Key] = ToClrValue(field.Value);
      }

    }

    private static object ToClrValue(object value) {

      JToken token = value as JToken;

      if (token == null) {
        return value;
      }

      if (token.Type == JTokenType.Null) {
        return null;
      }

      JValue jsonValue = token as JValue;

      if (jsonValue != null) {
        return jsonValue.Value;
      }

      JArray array = token as JArray;

      if (array != null) {
        return array.Select((element) => element.ToString()).ToArray();
      }

      return token.ToObject<Dictionary<string, object>>();
    }

    private static WorkItemIdentity GetKeyFromFields(Dictionary<string, object> fields) {

      string origin = null;
      string originRelatedId = null;

      foreach (KeyValuePair<string, object> field in fields) {

        if (string.Equals(field.Key, nameof(WorkItem.Origin), StringComparison.OrdinalIgnoreCase)) {
          origin = WorkItemFilterEvaluator.FormatValue(ToClrValue(field.Value));
        }
        else if (string.Equals(field.Key, nameof(WorkItem.OriginRelatedId), StringComparison.OrdinalIgnoreCase)) {
          originRelatedId = WorkItemFilterEvaluator.FormatValue(ToClrValue(field.Value));
        }

      }

      if (string.IsNullOrEmpty(originRelatedId)) {
        return null;
      }

      return new WorkItemIdentity(origin, originRelatedId);
    }

    /// <summary>
    /// The fields of the result: the key (it may have changed by a move) and the requested fields.
    /// </summary>
    private static Dictionary<string, object> ToResultFields(WorkItem entity, string[] fieldNames) {

      Dictionary<string, object> result = new Dictionary<string, object>();
      result[nameof(WorkItem.Origin)] = entity.Origin;
      result[nameof(WorkItem.OriginRelatedId)] = entity.OriginRelatedId;

      foreach (string fieldName in fieldNames) {

        if (!result.ContainsKey(fieldName)) {
          result[fieldName] = entity[fieldName];
        }

      }

      return result;
    }

    private static Dictionary<string, object> ToFieldDictionary(WorkItem entity, string[] includedFieldNames) {

      if (entity == null) {
        return null;
      }

      if (includedFieldNames == null || includedFieldNames.Length == 0) {
        return JObject.FromObject(entity).ToObject<Dictionary<string, object>>();
      }

      Dictionary<string, object> fields = new Dictionary<string, object>();

      foreach (string fieldName in includedFieldNames) {
        fields[fieldName] = entity[fieldName];
      }

      return fields;
    }

    private static EntityRef<WorkItemIdentity> ToEntityRef(WorkItem entity) {

      if (entity == null) {
        return null;
      }

      return new EntityRef<WorkItemIdentity>(new WorkItemIdentity(entity.Origin, entity.OriginRelatedId), entity.Title);
    }

    #endregion

  }

}
