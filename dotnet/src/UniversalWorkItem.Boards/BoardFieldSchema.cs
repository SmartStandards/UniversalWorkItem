using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// The user-defined field schema of a board (JSON overlay stored within the connector configuration).
  /// It is applied ON TOP of the fields discovered from the connected system:
  ///
  ///   {
  ///     "includeDiscoveredFields": true,
  ///     "fields": [
  ///       { "fieldName": "Custom.Severity", "label": "Severity", "allowedValues": [ "1 - Critical", "2 - High" ] },
  ///       { "fieldName": "System.Reason", "hidden": true },
  ///       { "fieldName": "Custom.Team", "type": "string", "writable": false }
  ///     ]
  ///   }
  ///
  /// A plain array of field entries is accepted as well (= 'fields' with 'includeDiscoveredFields' true).
  /// </summary>
  public class BoardFieldSchema {

    private bool _IncludeDiscoveredFields = true;
    private BoardFieldSchemaEntry[] _Fields = new BoardFieldSchemaEntry[0];

    /// <summary>
    /// False = only the fields listed in the overlay are offered (the discovered ones are just used for defaults).
    /// </summary>
    public bool IncludeDiscoveredFields {
      get {
        return _IncludeDiscoveredFields;
      }
      set {
        _IncludeDiscoveredFields = value;
      }
    }

    public BoardFieldSchemaEntry[] Fields {
      get {
        return _Fields;
      }
      set {

        if (value == null) {
          _Fields = new BoardFieldSchemaEntry[0];
        }
        else {
          _Fields = value;
        }

      }
    }

    /// <summary>
    /// Parses the JSON overlay. An empty string results in the default schema (all discovered fields).
    /// Throws an ArgumentException (with a user-readable message) if the JSON is invalid.
    /// </summary>
    public static BoardFieldSchema Parse(string json) {

      BoardFieldSchema schema = new BoardFieldSchema();

      if (string.IsNullOrWhiteSpace(json)) {
        return schema;
      }

      JToken root;

      try {
        root = JToken.Parse(json);
      }
      catch (JsonReaderException ex) {
        throw new ArgumentException("The field schema is no valid JSON: " + ex.Message);
      }

      JArray fieldArray;

      if (root.Type == JTokenType.Array) {
        fieldArray = (JArray)root;
      }
      else if (root.Type == JTokenType.Object) {

        JObject rootObject = (JObject)root;
        JToken includeToken = GetProperty(rootObject, "includeDiscoveredFields");

        if (includeToken != null) {

          if (includeToken.Type != JTokenType.Boolean) {
            throw new ArgumentException("The field schema property 'includeDiscoveredFields' must be true or false.");
          }

          schema.IncludeDiscoveredFields = includeToken.Value<bool>();
        }

        JToken fieldsToken = GetProperty(rootObject, "fields");

        if (fieldsToken == null || fieldsToken.Type == JTokenType.Null) {
          fieldArray = new JArray();
        }
        else if (fieldsToken.Type == JTokenType.Array) {
          fieldArray = (JArray)fieldsToken;
        }
        else {
          throw new ArgumentException("The field schema property 'fields' must be an array.");
        }

      }
      else {
        throw new ArgumentException("The field schema must be a JSON object (or an array of field entries).");
      }

      List<BoardFieldSchemaEntry> entries = new List<BoardFieldSchemaEntry>();
      HashSet<string> seenNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      int position = 0;

      foreach (JToken fieldToken in fieldArray) {

        position++;

        if (fieldToken.Type != JTokenType.Object) {
          throw new ArgumentException("Field schema entry #" + position + " must be an object.");
        }

        BoardFieldSchemaEntry entry = ParseEntry((JObject)fieldToken, position);

        if (!seenNames.Add(entry.FieldName)) {
          throw new ArgumentException("The field '" + entry.FieldName + "' is listed more than once in the field schema.");
        }

        entries.Add(entry);
      }

      schema.Fields = entries.ToArray();

      return schema;
    }

    /// <summary>
    /// Parses one field entry of the overlay.
    /// </summary>
    private static BoardFieldSchemaEntry ParseEntry(JObject fieldObject, int position) {

      BoardFieldSchemaEntry entry = new BoardFieldSchemaEntry();

      string fieldName = ReadString(fieldObject, "fieldName", position);

      if (fieldName == null || fieldName.Trim().Length == 0) {
        throw new ArgumentException("Field schema entry #" + position + " has no 'fieldName'.");
      }

      entry.FieldName = fieldName.Trim();
      entry.Label = ReadString(fieldObject, "label", position);

      string fieldType = ReadString(fieldObject, "type", position);

      if (fieldType != null) {
        entry.FieldType = NormalizeFieldType(fieldType, entry.FieldName);
      }

      entry.IsWritable = ReadBoolean(fieldObject, "writable", position);
      entry.IsGroupable = ReadBoolean(fieldObject, "groupable", position);

      bool? hidden = ReadBoolean(fieldObject, "hidden", position);

      if (hidden.HasValue) {
        entry.IsHidden = hidden.Value;
      }

      JToken allowedValuesToken = GetProperty(fieldObject, "allowedValues");

      if (allowedValuesToken != null && allowedValuesToken.Type != JTokenType.Null) {

        if (allowedValuesToken.Type != JTokenType.Array) {
          throw new ArgumentException("'allowedValues' of the field '" + entry.FieldName + "' must be an array.");
        }

        List<string> allowedValues = new List<string>();

        foreach (JToken valueToken in (JArray)allowedValuesToken) {

          if (valueToken.Type == JTokenType.Object || valueToken.Type == JTokenType.Array || valueToken.Type == JTokenType.Null) {
            throw new ArgumentException("'allowedValues' of the field '" + entry.FieldName + "' must only contain simple values.");
          }

          allowedValues.Add(Convert.ToString(((JValue)valueToken).Value, System.Globalization.CultureInfo.InvariantCulture));
        }

        entry.AllowedValues = allowedValues.ToArray();
      }

      return entry;
    }

    /// <summary>
    /// Validates and normalizes a type name of the overlay (case-insensitive) to one of the <see cref="BoardFieldTypes"/>.
    /// </summary>
    private static string NormalizeFieldType(string fieldType, string fieldName) {

      string[] knownTypes = new string[] {
        BoardFieldTypes.String, BoardFieldTypes.Integer, BoardFieldTypes.Double, BoardFieldTypes.Boolean,
        BoardFieldTypes.DateTime, BoardFieldTypes.TreePath, BoardFieldTypes.Identity, BoardFieldTypes.Html,
        BoardFieldTypes.PlainText, BoardFieldTypes.Other
      };

      foreach (string knownType in knownTypes) {

        if (string.Equals(knownType, fieldType.Trim(), StringComparison.OrdinalIgnoreCase)) {
          return knownType;
        }

      }

      throw new ArgumentException(
        "The type '" + fieldType + "' of the field '" + fieldName + "' is unknown (allowed: " + string.Join(", ", knownTypes) + ")."
      );
    }

    /// <summary>
    /// Returns the property with the given name (case-insensitive) or null.
    /// </summary>
    private static JToken GetProperty(JObject owner, string propertyName) {

      JProperty property = owner.Properties().FirstOrDefault(
        (candidate) => string.Equals(candidate.Name, propertyName, StringComparison.OrdinalIgnoreCase)
      );

      if (property == null) {
        return null;
      }

      return property.Value;
    }

    private static string ReadString(JObject owner, string propertyName, int position) {

      JToken token = GetProperty(owner, propertyName);

      if (token == null || token.Type == JTokenType.Null) {
        return null;
      }

      if (token.Type != JTokenType.String) {
        throw new ArgumentException("'" + propertyName + "' of field schema entry #" + position + " must be a string.");
      }

      return token.Value<string>();
    }

    private static bool? ReadBoolean(JObject owner, string propertyName, int position) {

      JToken token = GetProperty(owner, propertyName);

      if (token == null || token.Type == JTokenType.Null) {
        return null;
      }

      if (token.Type != JTokenType.Boolean) {
        throw new ArgumentException("'" + propertyName + "' of field schema entry #" + position + " must be true or false.");
      }

      return token.Value<bool>();
    }

    /// <summary>
    /// Applies this overlay to the discovered fields. Rules:
    ///   * discovered fields are kept (if 'includeDiscoveredFields'), overlay entries override label/type/values/groupable,
    ///   * 'hidden' removes a field,
    ///   * 'writable' can only RESTRICT discovered fields (a read-only field of the connected system stays read-only),
    ///   * fields which are only known by the overlay are added (not writable unless 'writable' is true).
    /// </summary>
    public BoardFieldDefinition[] Apply(BoardFieldDefinition[] discoveredFields) {

      Dictionary<string, BoardFieldDefinition> discovered = new Dictionary<string, BoardFieldDefinition>(StringComparer.OrdinalIgnoreCase);

      if (discoveredFields != null) {

        foreach (BoardFieldDefinition discoveredField in discoveredFields) {

          if (discoveredField != null && !string.IsNullOrWhiteSpace(discoveredField.FieldName)) {
            discovered[discoveredField.FieldName] = discoveredField;
          }

        }

      }

      List<BoardFieldDefinition> result = new List<BoardFieldDefinition>();
      HashSet<string> handledNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

      // overlay entries first: their order is the order within the UI
      foreach (BoardFieldSchemaEntry entry in _Fields) {

        handledNames.Add(entry.FieldName);

        if (entry.IsHidden) {
          continue;
        }

        BoardFieldDefinition baseDefinition;
        BoardFieldDefinition effective;

        if (discovered.TryGetValue(entry.FieldName, out baseDefinition)) {

          effective = baseDefinition.Clone();

          if (entry.IsWritable.HasValue && !entry.IsWritable.Value) {
            effective.IsWritable = false;
          }

        }
        else {

          effective = new BoardFieldDefinition();
          effective.FieldName = entry.FieldName;
          effective.Label = entry.FieldName;
          effective.IsWritable = entry.IsWritable.HasValue && entry.IsWritable.Value;
        }

        if (!string.IsNullOrWhiteSpace(entry.Label)) {
          effective.Label = entry.Label.Trim();
        }

        if (entry.FieldType != null) {
          effective.FieldType = entry.FieldType;
        }

        if (entry.AllowedValues != null) {
          effective.AllowedValues = (string[])entry.AllowedValues.Clone();
        }

        if (entry.IsGroupable.HasValue) {
          effective.IsGroupable = entry.IsGroupable.Value;
        }

        if (!BoardFieldTypes.IsAssignableFromColumnValue(effective.FieldType)) {
          effective.IsWritable = false;
        }

        result.Add(effective);
      }

      if (_IncludeDiscoveredFields && discoveredFields != null) {

        foreach (BoardFieldDefinition discoveredField in discoveredFields) {

          if (discoveredField == null || string.IsNullOrWhiteSpace(discoveredField.FieldName)) {
            continue;
          }

          if (handledNames.Add(discoveredField.FieldName)) {
            result.Add(discoveredField.Clone());
          }

        }

      }

      return result.ToArray();
    }

    /// <summary>
    /// Creates an overlay JSON which lists the given (discovered) fields explicitly. It can be used as
    /// starting point for an own schema (rename, hide, restrict or add allowed values).
    /// </summary>
    public static string CreateTemplateJson(BoardFieldDefinition[] fields) {

      JArray fieldArray = new JArray();

      if (fields != null) {

        foreach (BoardFieldDefinition field in fields) {

          JObject fieldObject = new JObject();
          fieldObject["fieldName"] = field.FieldName;
          fieldObject["label"] = field.Label;
          fieldObject["type"] = field.FieldType;
          fieldObject["writable"] = field.IsWritable;
          fieldObject["groupable"] = field.IsGroupable;

          if (field.AllowedValues.Length > 0) {
            fieldObject["allowedValues"] = new JArray(field.AllowedValues);
          }

          fieldArray.Add(fieldObject);
        }

      }

      JObject root = new JObject();
      root["includeDiscoveredFields"] = true;
      root["fields"] = fieldArray;

      return root.ToString(Formatting.Indented);
    }

  }

  /// <summary>
  /// One entry of the <see cref="BoardFieldSchema"/> overlay (null = not specified, keep the discovered value).
  /// </summary>
  public class BoardFieldSchemaEntry {

    private string _FieldName = string.Empty;
    private string _Label = null;
    private string _FieldType = null;
    private bool? _IsWritable = null;
    private bool? _IsGroupable = null;
    private bool _IsHidden = false;
    private string[] _AllowedValues = null;

    public string FieldName {
      get {
        return _FieldName;
      }
      set {
        _FieldName = value;
      }
    }

    public string Label {
      get {
        return _Label;
      }
      set {
        _Label = value;
      }
    }

    public string FieldType {
      get {
        return _FieldType;
      }
      set {
        _FieldType = value;
      }
    }

    public bool? IsWritable {
      get {
        return _IsWritable;
      }
      set {
        _IsWritable = value;
      }
    }

    public bool? IsGroupable {
      get {
        return _IsGroupable;
      }
      set {
        _IsGroupable = value;
      }
    }

    public bool IsHidden {
      get {
        return _IsHidden;
      }
      set {
        _IsHidden = value;
      }
    }

    public string[] AllowedValues {
      get {
        return _AllowedValues;
      }
      set {
        _AllowedValues = value;
      }
    }

  }

  /// <summary>
  /// Default <see cref="IBoardFieldSchemaProvider"/>: discovers the fields of the connected system once (lazily)
  /// and applies the user-defined <see cref="BoardFieldSchema"/> overlay.
  /// </summary>
  public class BoardFieldSchemaProvider : IBoardFieldSchemaProvider {

    /// <summary>
    /// The universal fields which are searched by the full-text search of every board.
    /// </summary>
    public static readonly string[] DefaultFullTextFieldNames = new string[] { "Title", "Tags" };

    private readonly Func<BoardFieldDefinition[]> _DiscoverFields;
    private readonly BoardFieldSchema _Overlay;
    private readonly HashSet<string> _PromotedFieldNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private readonly string[] _BaseFullTextFieldNames;
    private readonly bool _SearchLongTextFields;
    private readonly BoardFieldLayoutEntry[] _Layout;
    private readonly object _Sync = new object();
    private BoardFieldDefinition[] _Discovered = null;
    private System.Threading.Tasks.Task _DiscoveryTask = null;
    private DateTime _LastFailureUtc = DateTime.MinValue;

    /// <summary>
    /// How long <see cref="GetFieldDefinitions()"/> waits for the FIRST discovery (afterwards the discovery continues in
    /// the background and the overlay / promoted fields are returned meanwhile).
    /// </summary>
    public const int DefaultDiscoveryWaitMilliseconds = 2000;

    private static readonly TimeSpan _RetryAfterFailure = TimeSpan.FromSeconds(60);

    /// <param name="discoverFields">Loads the fields of the connected system (may be null = overlay only).</param>
    /// <param name="overlay">The user-defined overlay (may be null = discovered fields only).</param>
    public BoardFieldSchemaProvider(Func<BoardFieldDefinition[]> discoverFields, BoardFieldSchema overlay)
      : this(discoverFields, overlay, null, null, false) {
    }

    /// <param name="discoverFields">Loads the fields of the connected system (may be null = overlay only).</param>
    /// <param name="overlay">The user-defined overlay (may be null = discovered fields only).</param>
    /// <param name="promotedFieldNames">The fields which are promoted to 'real' board fields (may be null = none).</param>
    /// <param name="baseFullTextFieldNames">
    /// The universal fields which are searched by the full-text search (null = <see cref="DefaultFullTextFieldNames"/>).
    /// </param>
    /// <param name="searchLongTextFields">
    /// True, if promoted long text fields (html / plainText) are included into the full-text search
    /// (only if the connector can filter them, e.g. Azure DevOps with 'AllowFullTextApproximation').
    /// </param>
    public BoardFieldSchemaProvider(
      Func<BoardFieldDefinition[]> discoverFields, BoardFieldSchema overlay, string[] promotedFieldNames,
      string[] baseFullTextFieldNames, bool searchLongTextFields
    ) : this(discoverFields, overlay, promotedFieldNames, baseFullTextFieldNames, searchLongTextFields, null) {
    }

    /// <param name="discoverFields">Loads the fields of the connected system (may be null = overlay only).</param>
    /// <param name="overlay">The user-defined overlay (may be null = discovered fields only).</param>
    /// <param name="promotedFieldNames">The fields which are promoted to 'real' board fields (may be null = none).</param>
    /// <param name="baseFullTextFieldNames">
    /// The universal fields which are searched by the full-text search (null = <see cref="DefaultFullTextFieldNames"/>).
    /// </param>
    /// <param name="searchLongTextFields">True, if promoted long text fields are included into the full-text search.</param>
    /// <param name="layout">
    /// The ordered field layout (may be null). Fields of the layout are promoted as well; promoted fields without
    /// layout entry are shown in the details, but not on the card.
    /// </param>
    public BoardFieldSchemaProvider(
      Func<BoardFieldDefinition[]> discoverFields, BoardFieldSchema overlay, string[] promotedFieldNames,
      string[] baseFullTextFieldNames, bool searchLongTextFields, BoardFieldLayoutEntry[] layout
    ) {

      _DiscoverFields = discoverFields;

      // the standard fields (reserved names) are part of the layout, but no additional fields
      _Layout = BoardFieldLayoutEntry.Normalize(layout).Where(
        (entry) => !BoardStandardFields.IsStandardFieldName(entry.FieldName)
      ).ToArray();

      foreach (BoardFieldLayoutEntry entry in _Layout) {
        _PromotedFieldNames.Add(entry.FieldName);
      }

      if (overlay == null) {
        _Overlay = new BoardFieldSchema();
      }
      else {
        _Overlay = overlay;
      }

      if (promotedFieldNames != null) {

        foreach (string promotedFieldName in promotedFieldNames) {

          if (!string.IsNullOrWhiteSpace(promotedFieldName)) {
            _PromotedFieldNames.Add(promotedFieldName.Trim());
          }

        }

      }

      if (baseFullTextFieldNames == null) {
        _BaseFullTextFieldNames = (string[])DefaultFullTextFieldNames.Clone();
      }
      else {
        _BaseFullTextFieldNames = baseFullTextFieldNames.Where((name) => !string.IsNullOrWhiteSpace(name)).Select((name) => name.Trim()).ToArray();
      }

      _SearchLongTextFields = searchLongTextFields;
    }

    /// <summary>
    /// Returns the effective field definitions. If the discovery fails (e.g. the system is not reachable), only the
    /// overlay fields are returned and the discovery is retried on the next call.
    /// </summary>
    public BoardFieldDefinition[] GetFieldDefinitions() {
      return this.GetFieldDefinitions(DefaultDiscoveryWaitMilliseconds);
    }

    /// <summary>
    /// True while the discovery of the fields of the connected system is not completed (the returned definitions only
    /// contain the overlay / promoted fields meanwhile).
    /// </summary>
    public bool IsDiscoveryPending {
      get {
        lock (_Sync) {
          return _DiscoverFields != null && _Discovered == null;
        }
      }
    }

    /// <summary>
    /// Starts the discovery in the background (if not done / running) without waiting.
    /// </summary>
    public void BeginDiscovery() {
      this.GetDiscoveryTask();
    }

    /// <summary>
    /// Returns the effective field definitions, waiting at most the given time for a running discovery. Promoted fields
    /// which are not known yet are returned as (read-only) placeholders, so the board keeps its columns / filters.
    /// </summary>
    public BoardFieldDefinition[] GetFieldDefinitions(int maxWaitMilliseconds) {

      BoardFieldDefinition[] discovered = this.GetDiscoveredFields(maxWaitMilliseconds);
      BoardFieldDefinition[] effective = _Overlay.Apply(discovered);

      if (discovered.Length == 0 && this.IsDiscoveryPending) {

        List<BoardFieldDefinition> withPlaceholders = new List<BoardFieldDefinition>(effective);

        foreach (string promotedFieldName in _PromotedFieldNames) {

          if (!withPlaceholders.Any((field) => string.Equals(field.FieldName, promotedFieldName, StringComparison.OrdinalIgnoreCase))) {

            BoardFieldDefinition placeholder = new BoardFieldDefinition();
            placeholder.FieldName = promotedFieldName;
            placeholder.Label = promotedFieldName;
            placeholder.FieldType = BoardFieldTypes.String;
            placeholder.IsGroupable = true;
            placeholder.IsWritable = false;
            withPlaceholders.Add(placeholder);
          }

        }

        effective = withPlaceholders.ToArray();
      }

      foreach (BoardFieldDefinition field in effective) {
        field.IsPromoted = _PromotedFieldNames.Contains(field.FieldName);
        this.ApplyLayout(field);
      }

      return effective;
    }

    /// <summary>
    /// Applies the layout entry of the field; fields without entry are shown in the details, but not on the card
    /// (and are ordered behind the configured fields).
    /// </summary>
    private void ApplyLayout(BoardFieldDefinition field) {

      for (int index = 0; index < _Layout.Length; index++) {

        BoardFieldLayoutEntry entry = _Layout[index];

        if (string.Equals(entry.FieldName, field.FieldName, StringComparison.OrdinalIgnoreCase)) {
          field.ShowInColumns = entry.ShowInColumns;
          field.ShowInDetails = entry.ShowInDetails;
          field.ShowOnCard = entry.ShowOnCard;
          field.AutoHide = entry.AutoHide;
          field.DisplayOrder = index;
          return;
        }

      }

      field.ShowInColumns = true;
      field.ShowInDetails = true;
      field.ShowOnCard = false;
      field.AutoHide = false;
      field.DisplayOrder = _Layout.Length;
    }

    /// <summary>
    /// Returns the universal full-text fields plus the promoted text fields (string, and - if enabled - long texts).
    /// </summary>
    public string[] GetFullTextFieldNames() {

      List<string> result = new List<string>(_BaseFullTextFieldNames);
      HashSet<string> usedNames = new HashSet<string>(_BaseFullTextFieldNames, StringComparer.OrdinalIgnoreCase);

      // never waits for a running discovery (the field definitions were requested before)
      foreach (BoardFieldDefinition field in this.GetFieldDefinitions(0)) {

        if (!field.IsPromoted || !this.IsSearchable(field.FieldType)) {
          continue;
        }

        if (usedNames.Add(field.FieldName)) {
          result.Add(field.FieldName);
        }

      }

      return result.ToArray();
    }

    private bool IsSearchable(string fieldType) {

      if (string.Equals(fieldType, BoardFieldTypes.String, StringComparison.OrdinalIgnoreCase)) {
        return true;
      }

      bool isLongText = (
        string.Equals(fieldType, BoardFieldTypes.Html, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(fieldType, BoardFieldTypes.PlainText, StringComparison.OrdinalIgnoreCase)
      );

      return isLongText && _SearchLongTextFields;
    }

    /// <summary>
    /// The discovered fields; the discovery runs on a dedicated thread (it may take long, e.g. many repositories), the
    /// caller waits at most 'maxWaitMilliseconds'. A failed discovery is retried after 60 seconds at the earliest.
    /// </summary>
    private BoardFieldDefinition[] GetDiscoveredFields(int maxWaitMilliseconds) {

      if (_DiscoverFields == null) {
        return new BoardFieldDefinition[0];
      }

      System.Threading.Tasks.Task task = this.GetDiscoveryTask();

      if (task != null && maxWaitMilliseconds > 0) {
        try {
          task.Wait(maxWaitMilliseconds);
        }
        catch (Exception) {
          // handled within the task
        }
      }

      lock (_Sync) {
        return _Discovered ?? new BoardFieldDefinition[0];
      }

    }

    private System.Threading.Tasks.Task GetDiscoveryTask() {

      if (_DiscoverFields == null) {
        return null;
      }

      lock (_Sync) {

        if (_Discovered != null) {
          return null;
        }

        if (_DiscoveryTask == null && DateTime.UtcNow - _LastFailureUtc >= _RetryAfterFailure) {
          _DiscoveryTask = System.Threading.Tasks.Task.Factory.StartNew(
            () => this.Discover(), System.Threading.CancellationToken.None,
            System.Threading.Tasks.TaskCreationOptions.LongRunning, System.Threading.Tasks.TaskScheduler.Default
          );
        }

        return _DiscoveryTask;
      }

    }

    private void Discover() {

      try {

        BoardFieldDefinition[] discovered = _DiscoverFields.Invoke();

        lock (_Sync) {
          _Discovered = discovered ?? new BoardFieldDefinition[0];
        }

      }
      catch (Exception ex) {

        // the board must stay usable without the (optional) field metadata
        System.Diagnostics.Trace.TraceWarning("Field discovery failed: " + ex.Message);

        lock (_Sync) {
          _LastFailureUtc = DateTime.UtcNow;
        }

      }
      finally {
        lock (_Sync) {
          _DiscoveryTask = null;
        }
      }

    }

  }

}
