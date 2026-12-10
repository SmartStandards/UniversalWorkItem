using System;
using System.Collections.Generic;
using System.Linq;

namespace Collaboration.WorkTracking {

  /// <summary>
  /// The severities of a <see cref="WorkItemValidationMessage"/>.
  /// </summary>
  public static class WorkItemValidationSeverities {

    /// <summary>The write would fail or is not allowed.</summary>
    public const string Error = "Error";

    /// <summary>The write is possible, but has noteworthy side effects.</summary>
    public const string Warning = "Warning";

    /// <summary>Additional information (e.g. the resolved target source).</summary>
    public const string Info = "Info";

  }

  /// <summary>
  /// One message of a <see cref="WorkItemValidationResult"/>.
  /// </summary>
  public class WorkItemValidationMessage {

    private string _Severity = WorkItemValidationSeverities.Error;
    private string _FieldName = string.Empty;
    private string _Message = string.Empty;

    /// <summary>
    /// One of the <see cref="WorkItemValidationSeverities"/>.
    /// </summary>
    public string Severity {
      get {
        return _Severity;
      }
      set {

        if (value == null) {
          value = WorkItemValidationSeverities.Error;
        }

        _Severity = value;
      }
    }

    /// <summary>
    /// The field the message refers to (empty = the card as a whole).
    /// </summary>
    public string FieldName {
      get {
        return _FieldName;
      }
      set {

        if (value == null) {
          value = string.Empty;
        }

        _FieldName = value;
      }
    }

    /// <summary>
    /// The user-readable text.
    /// </summary>
    public string Message {
      get {
        return _Message;
      }
      set {

        if (value == null) {
          value = string.Empty;
        }

        _Message = value;
      }
    }

    public WorkItemValidationMessage() {
    }

    public WorkItemValidationMessage(string severity, string fieldName, string message) {

      this.Severity = severity;
      this.FieldName = fieldName;
      this.Message = message;

    }

    public override string ToString() {

      if (_FieldName.Length == 0) {
        return _Severity + ": " + _Message;
      }

      return _Severity + " (" + _FieldName + "): " + _Message;
    }

  }

  /// <summary>
  /// The result of <see cref="IWorkItemRepository.Validate"/>: a dry run of the complete write path.
  /// </summary>
  public class WorkItemValidationResult {

    private WorkItemValidationMessage[] _Messages = new WorkItemValidationMessage[0];
    private string _TargetOrigin = string.Empty;

    /// <summary>
    /// All messages (errors, warnings, infos).
    /// </summary>
    public WorkItemValidationMessage[] Messages {
      get {
        return _Messages;
      }
      set {

        if (value == null) {
          _Messages = new WorkItemValidationMessage[0];
        }
        else {
          _Messages = value.Where((message) => message != null).ToArray();
        }

      }
    }

    /// <summary>
    /// The 'Origin' of the source which would receive the write (if resolved, empty otherwise).
    /// </summary>
    public string TargetOrigin {
      get {
        return _TargetOrigin;
      }
      set {

        if (value == null) {
          value = string.Empty;
        }

        _TargetOrigin = value;
      }
    }

    /// <summary>
    /// True, if there is no error message (the write would be executed).
    /// </summary>
    public bool IsValid {
      get {
        return !_Messages.Any((message) => string.Equals(message.Severity, WorkItemValidationSeverities.Error, StringComparison.OrdinalIgnoreCase));
      }
      set {
        // calculated - the setter only exists for serializers
      }
    }

    /// <summary>
    /// Adds an error message.
    /// </summary>
    public WorkItemValidationResult AddError(string fieldName, string message) {

      this.Add(new WorkItemValidationMessage(WorkItemValidationSeverities.Error, fieldName, message));

      return this;
    }

    /// <summary>
    /// Adds a warning message.
    /// </summary>
    public WorkItemValidationResult AddWarning(string fieldName, string message) {

      this.Add(new WorkItemValidationMessage(WorkItemValidationSeverities.Warning, fieldName, message));

      return this;
    }

    /// <summary>
    /// Adds an info message.
    /// </summary>
    public WorkItemValidationResult AddInfo(string fieldName, string message) {

      this.Add(new WorkItemValidationMessage(WorkItemValidationSeverities.Info, fieldName, message));

      return this;
    }

    /// <summary>
    /// Adds the given message.
    /// </summary>
    public void Add(WorkItemValidationMessage message) {

      if (message == null) {
        return;
      }

      List<WorkItemValidationMessage> messages = new List<WorkItemValidationMessage>(_Messages);
      messages.Add(message);
      _Messages = messages.ToArray();

    }

    /// <summary>
    /// Adds all messages of the given result (the target origin is taken over, if not yet set).
    /// </summary>
    public void Merge(WorkItemValidationResult other) {

      if (other == null) {
        return;
      }

      foreach (WorkItemValidationMessage message in other.Messages) {
        this.Add(message);
      }

      if (_TargetOrigin.Length == 0) {
        _TargetOrigin = other.TargetOrigin;
      }

    }

    /// <summary>
    /// Returns the error texts joined into one line (empty if valid).
    /// </summary>
    public string GetErrorText() {

      return string.Join(" ", _Messages.Where(
        (message) => string.Equals(message.Severity, WorkItemValidationSeverities.Error, StringComparison.OrdinalIgnoreCase)
      ).Select((message) => message.ToString()));

    }

    /// <summary>
    /// Throws an InvalidOperationException with all errors, if the result is not valid.
    /// </summary>
    public void ThrowIfInvalid() {

      if (!this.IsValid) {
        throw new InvalidOperationException(this.GetErrorText());
      }

    }

  }

  /// <summary>
  /// Basic validation shared by all connectors (capabilities, existence, key fields).
  /// </summary>
  public static class WorkItemValidation {

    /// <summary>
    /// Validates the generic preconditions of a write: the item exists, the repository supports the operation,
    /// an existing item is addressed by its key and a new item has a title.
    /// </summary>
    public static WorkItemValidationResult ValidateBasics(IWorkItemRepository repository, WorkItem item, bool isNew) {

      WorkItemValidationResult result = new WorkItemValidationResult();

      if (repository == null) {
        throw new ArgumentNullException(nameof(repository));
      }

      if (item == null) {
        return result.AddError(string.Empty, "There is no work item to validate.");
      }

      result.TargetOrigin = repository.GetOriginIdentity();

      System.Data.Fuse.RepositoryCapabilities capabilities = repository.GetCapabilities();

      if (isNew) {

        if (!capabilities.CanAddNewEntities) {
          result.AddError(string.Empty, "The source does not support creating cards.");
        }

        if (string.IsNullOrWhiteSpace(item.Title)) {
          result.AddError(nameof(WorkItem.Title), "A title is required.");
        }

        return result;
      }

      if (!capabilities.CanUpdateContent) {
        result.AddError(string.Empty, "The source does not support updating cards.");
      }

      if (string.IsNullOrWhiteSpace(item.OriginRelatedId)) {
        result.AddError(nameof(WorkItem.OriginRelatedId), "An existing card must be addressed by its key.");
      }
      else if (!repository.ContainsKey(item)) {
        result.AddError(nameof(WorkItem.OriginRelatedId), "The card '" + item.OriginRelatedId + "' does not exist (anymore).");
      }

      return result;
    }

  }

}
