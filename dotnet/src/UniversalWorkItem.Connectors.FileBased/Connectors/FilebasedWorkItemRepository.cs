using Newtonsoft.Json;
using System;
using System.Collections.Generic;
using System.Data.Fuse;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;

namespace Collaboration.WorkTracking.Connectors.FileBased {

  /// <summary>
  /// WorkItem repository which stores every card as JSON file within ONE directory of the file system.
  /// </summary>
  /// <remarks>
  ///   * Origin = 'file:{directory name}', OriginRelatedId = sequential number (assigned on creation)
  ///   * file name = '{OriginRelatedId}.json' (the content is a serialized WorkItem incl. AdditionalFields)
  ///   * all items are loaded into memory and filtered/sorted/paged there (suitable for small/medium boards)
  ///   * writes are atomic (temp file + replace), concurrent writers within the process are serialized
  /// </remarks>
  public class FilebasedWorkItemRepository : IWorkItemRepository {

    private const string _FileExtension = ".json";

    private readonly string _DirectoryPath;
    private readonly string _Origin;
    private readonly object _Sync = new object();

    /// <summary>
    /// Creates a repository on top of the given directory (it is created, if it does not exist).
    /// </summary>
    /// <param name="directoryPath">The directory which contains the card files.</param>
    /// <param name="origin">Optional origin of the cards; default: 'file:{directory name}'.</param>
    public FilebasedWorkItemRepository(string directoryPath, string origin = null) {

      if (string.IsNullOrWhiteSpace(directoryPath)) {
        throw new ArgumentException("The directory path must not be empty.", nameof(directoryPath));
      }

      _DirectoryPath = Path.GetFullPath(Environment.ExpandEnvironmentVariables(directoryPath.Trim()));

      if (string.IsNullOrWhiteSpace(origin)) {
        _Origin = BuildOrigin(_DirectoryPath);
      }
      else {
        _Origin = origin.Trim();
      }

    }

    /// <summary>
    /// Returns the default origin for the given directory ('file:{directory name}').
    /// </summary>
    public static string BuildOrigin(string directoryPath) {

      string fullPath = Path.GetFullPath(Environment.ExpandEnvironmentVariables(directoryPath.Trim()));
      string name = Path.GetFileName(fullPath.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));

      if (string.IsNullOrEmpty(name)) {
        name = fullPath;
      }

      return "file:" + name;
    }

    public string DirectoryPath {
      get {
        return _DirectoryPath;
      }
    }

    /// <summary>
    /// Verifies that the directory exists (or can be created) and is writable.
    /// Throws an exception describing the problem otherwise.
    /// </summary>
    public void TestConnection() {

      Directory.CreateDirectory(_DirectoryPath);

      string probeFile = Path.Combine(_DirectoryPath, ".uwi-probe-" + Guid.NewGuid().ToString("N") + ".tmp");

      File.WriteAllText(probeFile, "probe");
      File.Delete(probeFile);

    }

    #region " File Access "

    private WorkItem[] LoadAll() {

      lock (_Sync) {

        if (!Directory.Exists(_DirectoryPath)) {
          return new WorkItem[0];
        }

        List<WorkItem> result = new List<WorkItem>();

        foreach (string filePath in Directory.GetFiles(_DirectoryPath, "*" + _FileExtension)) {

          // sidecar files (e.g. '{id}.comments.json') are no cards
          if (!IsSafeId(Path.GetFileNameWithoutExtension(filePath))) {
            continue;
          }

          WorkItem item = this.TryReadFile(filePath);

          if (item != null) {
            result.Add(item);
          }

        }

        return result.ToArray();
      }

    }

    private WorkItem TryReadFile(string filePath) {

      if (!File.Exists(filePath)) {
        return null;
      }

      string json = File.ReadAllText(filePath, Encoding.UTF8);
      WorkItem item;

      try {
        item = JsonConvert.DeserializeObject<WorkItem>(json);
      }
      catch (JsonException) {
        // foreign or corrupt files within the directory are ignored
        return null;
      }

      if (item == null) {
        return null;
      }

      // the identity is always derived from the location of the file
      item.Origin = _Origin;
      item.OriginRelatedId = Path.GetFileNameWithoutExtension(filePath);

      return item;
    }

    private WorkItem TryLoad(WorkItemIdentity key) {

      if (!this.IsOwnKey(key)) {
        return null;
      }

      lock (_Sync) {
        return this.TryReadFile(this.GetFilePath(key.OriginRelatedId));
      }

    }

    private void WriteFile(WorkItem item) {

      Directory.CreateDirectory(_DirectoryPath);

      string filePath = this.GetFilePath(item.OriginRelatedId);
      string tempFilePath = filePath + ".tmp";
      string json = JsonConvert.SerializeObject(item, Formatting.Indented);

      File.WriteAllText(tempFilePath, json, Encoding.UTF8);

      if (File.Exists(filePath)) {
        File.Replace(tempFilePath, filePath, null);
      }
      else {
        File.Move(tempFilePath, filePath);
      }

    }

    private string GetFilePath(string originRelatedId) {
      return Path.Combine(_DirectoryPath, originRelatedId + _FileExtension);
    }

    private string GetNextId() {

      long maxId = 0;

      if (Directory.Exists(_DirectoryPath)) {

        foreach (string filePath in Directory.GetFiles(_DirectoryPath, "*" + _FileExtension)) {

          long id;

          if (long.TryParse(Path.GetFileNameWithoutExtension(filePath), NumberStyles.Integer, CultureInfo.InvariantCulture, out id) && id > maxId) {
            maxId = id;
          }

        }

      }

      return Convert.ToString(maxId + 1, CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// Only keys of this origin with a file-name-safe id are accepted (prevents path traversal).
    /// </summary>
    private bool IsOwnKey(WorkItemIdentity key) {

      if (key == null || string.IsNullOrWhiteSpace(key.OriginRelatedId)) {
        return false;
      }

      if (!string.Equals(key.Origin, _Origin, StringComparison.OrdinalIgnoreCase)) {
        return false;
      }

      return IsSafeId(key.OriginRelatedId);
    }

    private static bool IsSafeId(string id) {

      foreach (char character in id) {

        if (!char.IsLetterOrDigit(character) && character != '-' && character != '_') {
          return false;
        }

      }

      return true;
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

    #region " Discussion "

    // The comments of a card are stored within the sidecar file '{OriginRelatedId}.comments.json' (DD7) - the card
    // file is never touched by comment operations and vice versa (except the deletion of the card).

    private const string _CommentsFileSuffix = ".comments";

    private string GetCommentsFilePath(string originRelatedId) {
      return Path.Combine(_DirectoryPath, originRelatedId + _CommentsFileSuffix + _FileExtension);
    }

    public WorkItemDiscussionCapabilities GetDiscussionCapabilities() {

      return WorkItemDiscussion.CreateCapabilities(
        true, WorkItemDiscussion.MimetypeMarkdown,
        new string[] { WorkItemDiscussion.MimetypeMarkdown, WorkItemDiscussion.MimetypeHtml }, 0
      );

    }

    public WorkItemComment[] GetComments(WorkItemIdentity key) {

      lock (_Sync) {

        this.EnsureCardFileExists(key);

        return WorkItemDiscussion.SortAndLimit(this.ReadCommentsFile(key.OriginRelatedId));
      }

    }

    public WorkItemComment AddComment(WorkItemIdentity key, string text, string textMimetype) {

      string mimetype = WorkItemDiscussion.ValidateNewComment(text, textMimetype, this.GetDiscussionCapabilities());

      lock (_Sync) {

        this.EnsureCardFileExists(key);

        // a corrupt sidecar throws here - it is never overwritten (no data loss)
        List<WorkItemComment> comments = this.ReadCommentsFile(key.OriginRelatedId);

        WorkItemComment comment = new WorkItemComment();
        comment.CommentId = Guid.NewGuid().ToString("D");
        comment.Text = text;
        comment.TextMimetype = mimetype;
        comment.CreatedBy = Environment.UserName;
        comment.CreatedTimestamp = DateTime.UtcNow;

        comments.Add(comment);

        this.WriteCommentsFile(key.OriginRelatedId, comments);

        return comment;
      }

    }

    private void EnsureCardFileExists(WorkItemIdentity key) {

      if (key == null) {
        throw new ArgumentNullException(nameof(key));
      }

      if (!this.IsOwnKey(key) || !File.Exists(this.GetFilePath(key.OriginRelatedId))) {
        throw new InvalidOperationException("The card '" + key.OriginRelatedId + "' does not exist.");
      }

    }

    /// <summary>
    /// Reads the comments of a card (empty if there is no sidecar file). Throws if the file is corrupt.
    /// </summary>
    private List<WorkItemComment> ReadCommentsFile(string originRelatedId) {

      string filePath = this.GetCommentsFilePath(originRelatedId);

      if (!File.Exists(filePath)) {
        return new List<WorkItemComment>();
      }

      string json = File.ReadAllText(filePath, Encoding.UTF8);
      CommentsFileContent content;

      try {
        content = JsonConvert.DeserializeObject<CommentsFileContent>(json);
      }
      catch (JsonException ex) {
        throw new InvalidOperationException("The comments file '" + Path.GetFileName(filePath) + "' is corrupt: " + ex.Message, ex);
      }

      if (content == null || content.Comments == null) {
        throw new InvalidOperationException("The comments file '" + Path.GetFileName(filePath) + "' is corrupt (no 'Comments').");
      }

      return content.Comments.Where((comment) => comment != null).ToList();
    }

    private void WriteCommentsFile(string originRelatedId, List<WorkItemComment> comments) {

      string filePath = this.GetCommentsFilePath(originRelatedId);
      string tempFilePath = filePath + ".tmp";

      CommentsFileContent content = new CommentsFileContent();
      content.Comments = comments.ToArray();

      File.WriteAllText(tempFilePath, JsonConvert.SerializeObject(content, Formatting.Indented), Encoding.UTF8);

      if (File.Exists(filePath)) {
        File.Replace(tempFilePath, filePath, null);
      }
      else {
        File.Move(tempFilePath, filePath);
      }

    }

    /// <summary>
    /// The content of a comments sidecar file.
    /// </summary>
    private sealed class CommentsFileContent {

      private WorkItemComment[] _Comments = new WorkItemComment[0];

      public WorkItemComment[] Comments {
        get {
          return _Comments;
        }
        set {
          _Comments = value;
        }
      }

    }

    #endregion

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

      return WorkItemQueryHelper.SortAndPage(this.LoadAll().Where((item) => WorkItemQueryHelper.Matches(item, filter)), sortedBy, limit, skip);

    }

    public WorkItem[] GetEntitiesBySearchExpression(string searchExpression, string[] sortedBy, int limit = 100, int skip = 0) {

      string[] terms = WorkItemQueryHelper.ParseSearchTerms(searchExpression);

      return WorkItemQueryHelper.SortAndPage(this.LoadAll().Where((item) => WorkItemQueryHelper.MatchesSearch(item, terms)), sortedBy, limit, skip);
    }

    public WorkItem[] GetEntitiesByKey(WorkItemIdentity[] keysToLoad) {

      if (keysToLoad == null) {
        return new WorkItem[0];
      }

      List<WorkItem> result = new List<WorkItem>();

      foreach (WorkItemIdentity key in keysToLoad) {

        WorkItem item = this.TryLoad(key);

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

      return File.Exists(this.GetFilePath(key.OriginRelatedId));
    }

    public int Count(ExpressionTree filter) {

      return this.LoadAll().Count((item) => WorkItemQueryHelper.Matches(item, filter));

    }

    public int CountAll() {

      return this.LoadAll().Length;

    }

    public int CountBySearchExpression(string searchExpression) {

      string[] terms = WorkItemQueryHelper.ParseSearchTerms(searchExpression);

      return this.LoadAll().Count((item) => WorkItemQueryHelper.MatchesSearch(item, terms));
    }

    #endregion

    #region " Write "

    /// <summary>
    /// Updates the given fields of an existing card. Returns the given fields whose stored value differs
    /// from the given value (empty = all applied), or null if the card does not exist.
    /// </summary>
    public Dictionary<string, object> TryUpdateEntityFields(Dictionary<string, object> fields) {

      if (fields == null) {
        throw new ArgumentNullException(nameof(fields));
      }

      WorkItemIdentity key = WorkItemQueryHelper.GetKeyFromFields(fields);

      lock (_Sync) {

        WorkItem item = this.TryLoad(key);

        if (item == null) {
          return null;
        }

        ApplyFields(item, fields);
        item.ModifiedTimestamp = DateTime.UtcNow;

        this.WriteFile(item);

        return new Dictionary<string, object>();
      }

    }

    public WorkItem TryUpdateEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      lock (_Sync) {

        WorkItem existing = this.TryLoad(entity);

        if (existing == null) {
          return null;
        }

        WorkItem copy = CreateCopy(entity);
        copy.Origin = _Origin;
        copy.OriginRelatedId = existing.OriginRelatedId;
        copy.CreatedTimestamp = existing.CreatedTimestamp;
        copy.CreatedBy = existing.CreatedBy;
        copy.ModifiedTimestamp = DateTime.UtcNow;

        this.WriteFile(copy);

        return this.TryLoad(copy);
      }

    }

    /// <summary>
    /// Adds a new card (a new id is assigned if the given key is empty or not owned by this repository).
    /// Returns null, if a card with the given key already exists.
    /// </summary>
    public WorkItemIdentity TryAddEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      lock (_Sync) {

        WorkItem copy = CreateCopy(entity);

        if (this.IsOwnKey(entity)) {

          if (this.ContainsKey(entity)) {
            return null;
          }

        }
        else {
          copy.OriginRelatedId = this.GetNextId();
        }

        copy.Origin = _Origin;

        if (string.IsNullOrWhiteSpace(copy.StorageArea)) {
          copy.StorageArea = "/";
        }

        if (!copy.CreatedTimestamp.HasValue) {
          copy.CreatedTimestamp = DateTime.UtcNow;
        }

        copy.ModifiedTimestamp = DateTime.UtcNow;

        this.WriteFile(copy);

        return new WorkItemIdentity(_Origin, copy.OriginRelatedId);
      }

    }

    public WorkItem AddOrUpdateEntity(WorkItem entity) {

      if (entity == null) {
        throw new ArgumentNullException(nameof(entity));
      }

      lock (_Sync) {

        WorkItem updated = this.TryUpdateEntity(entity);

        if (updated != null) {
          return updated;
        }

        WorkItemIdentity newKey = this.TryAddEntity(entity);

        return this.TryLoad(newKey);
      }

    }

    public Dictionary<string, object> AddOrUpdateEntityFields(Dictionary<string, object> fields) {

      if (fields == null) {
        throw new ArgumentNullException(nameof(fields));
      }

      lock (_Sync) {

        Dictionary<string, object> updated = this.TryUpdateEntityFields(fields);

        if (updated != null) {
          return updated;
        }

        WorkItem item = new WorkItem();
        ApplyFields(item, fields);

        WorkItemIdentity newKey = this.TryAddEntity(item);
        WorkItem stored = this.TryLoad(newKey);

        Dictionary<string, object> deviating = new Dictionary<string, object>();
        deviating[nameof(WorkItem.Origin)] = stored.Origin;
        deviating[nameof(WorkItem.OriginRelatedId)] = stored.OriginRelatedId;

        return deviating;
      }

    }

    public WorkItemIdentity[] TryDeleteEntities(WorkItemIdentity[] keysToDelete) {

      if (keysToDelete == null) {
        return new WorkItemIdentity[0];
      }

      List<WorkItemIdentity> deleted = new List<WorkItemIdentity>();

      lock (_Sync) {

        foreach (WorkItemIdentity key in keysToDelete) {

          if (!this.ContainsKey(key)) {
            continue;
          }

          File.Delete(this.GetFilePath(key.OriginRelatedId));

          // the discussion belongs to the card (DD7)
          string commentsFilePath = this.GetCommentsFilePath(key.OriginRelatedId);

          if (File.Exists(commentsFilePath)) {
            File.Delete(commentsFilePath);
          }

          deleted.Add(key);
        }

      }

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
      throw new NotSupportedException("Key updates are not supported by the file system connector.");
    }

    /// <summary>
    /// Writes the given fields via the unified field access of the contract (key fields are skipped).
    /// </summary>
    private static void ApplyFields(WorkItem item, Dictionary<string, object> fields) {

      foreach (KeyValuePair<string, object> field in fields) {

        if (WorkItemQueryHelper.IsField(field.Key, nameof(WorkItem.Origin)) || WorkItemQueryHelper.IsField(field.Key, nameof(WorkItem.OriginRelatedId))) {
          continue;
        }

        item[field.Key] = field.Value;
      }

    }

    private static WorkItem CreateCopy(WorkItem entity) {

      string json = JsonConvert.SerializeObject(entity);

      return JsonConvert.DeserializeObject<WorkItem>(json);
    }

    #endregion

  }

}
