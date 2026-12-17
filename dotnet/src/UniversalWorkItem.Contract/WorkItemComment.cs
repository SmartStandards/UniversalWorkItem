using System;
using System.Diagnostics;

namespace Collaboration.WorkTracking {

  /// <summary>
  /// A comment of the discussion of a work item (see doc/epics/epic-work-item-discussion.md).
  /// Comments are NEVER part of a <see cref="WorkItem"/> - they are read and appended exclusively via the
  /// discussion API of <see cref="IWorkItemRepository"/>, so an entity write can never change or drop them.
  /// </summary>
  [DebuggerDisplay("{CommentId}: {CreatedBy}")]
  public class WorkItemComment {

    private string _CommentId = string.Empty;
    private string _Text = string.Empty;
    private string _TextMimetype = WorkItemDiscussion.MimetypePlainText;
    private string _CreatedBy = string.Empty;
    private DateTime? _CreatedTimestamp = null;
    private DateTime? _ModifiedTimestamp = null;

    /// <summary>
    /// The origin-related (opaque) id of the comment.
    /// </summary>
    public string CommentId {
      get {
        return _CommentId;
      }
      set {
        _CommentId = value;
      }
    }

    /// <summary>
    /// The content of the comment in the native format of the source (see <see cref="TextMimetype"/>).
    /// </summary>
    public string Text {
      get {
        return _Text;
      }
      set {
        _Text = value;
      }
    }

    /// <summary>
    /// The format of <see cref="Text"/>: "text/html" | "text/markdown" | "text/plain".
    /// </summary>
    public string TextMimetype {
      get {
        return _TextMimetype;
      }
      set {
        _TextMimetype = value;
      }
    }

    /// <summary>
    /// The author. This can be just a label 'John Doe' or an origin-related identifier using this syntax:
    /// 'John Does User-Label &lt;JOHN_DOES_USER_ID&gt;'.
    /// </summary>
    public string CreatedBy {
      get {
        return _CreatedBy;
      }
      set {
        _CreatedBy = value;
      }
    }

    /// <summary>
    /// The Date/Time when the comment was created.
    /// </summary>
    public DateTime? CreatedTimestamp {
      get {
        return _CreatedTimestamp;
      }
      set {
        _CreatedTimestamp = value;
      }
    }

    /// <summary>
    /// The Date/Time of the last modification of the comment (read-only information, null = never edited).
    /// </summary>
    public DateTime? ModifiedTimestamp {
      get {
        return _ModifiedTimestamp;
      }
      set {
        _ModifiedTimestamp = value;
      }
    }

  }

}
