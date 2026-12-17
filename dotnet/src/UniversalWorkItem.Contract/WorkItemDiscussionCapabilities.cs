using System;

namespace Collaboration.WorkTracking {

  /// <summary>
  /// Describes the support of a repository for the discussion API (see doc/epics/epic-work-item-discussion.md).
  /// </summary>
  public class WorkItemDiscussionCapabilities {

    private bool _CanReadComments = false;
    private bool _CanAddComments = false;
    private string _PreferredTextMimetype = WorkItemDiscussion.MimetypePlainText;
    private string[] _AcceptedTextMimetypes = new string[] { WorkItemDiscussion.MimetypePlainText };
    private int _MaxCommentLength = 0;

    /// <summary>
    /// True, if the comments of work items can be read.
    /// </summary>
    public bool CanReadComments {
      get {
        return _CanReadComments;
      }
      set {
        _CanReadComments = value;
      }
    }

    /// <summary>
    /// True, if comments can be added to work items.
    /// </summary>
    public bool CanAddComments {
      get {
        return _CanAddComments;
      }
      set {
        _CanAddComments = value;
      }
    }

    /// <summary>
    /// The native format of the source ("text/html" | "text/markdown" | "text/plain"),
    /// which should be used by editors for new comments.
    /// </summary>
    public string PreferredTextMimetype {
      get {
        return _PreferredTextMimetype;
      }
      set {
        _PreferredTextMimetype = value;
      }
    }

    /// <summary>
    /// The formats accepted by AddComment (always contains "text/plain").
    /// </summary>
    public string[] AcceptedTextMimetypes {
      get {
        return _AcceptedTextMimetypes;
      }
      set {
        _AcceptedTextMimetypes = value;
      }
    }

    /// <summary>
    /// The maximum length of the text of a new comment (0 = unknown).
    /// </summary>
    public int MaxCommentLength {
      get {
        return _MaxCommentLength;
      }
      set {
        _MaxCommentLength = value;
      }
    }

  }

}
