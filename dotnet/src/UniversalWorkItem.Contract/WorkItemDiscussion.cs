using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace Collaboration.WorkTracking {

  /// <summary>
  /// Constants and shared helpers for the discussion API of <see cref="IWorkItemRepository"/>
  /// (see doc/epics/epic-work-item-discussion.md), so that all connectors behave identically.
  /// </summary>
  public static class WorkItemDiscussion {

    public const string MimetypePlainText = "text/plain";
    public const string MimetypeMarkdown = "text/markdown";
    public const string MimetypeHtml = "text/html";

    /// <summary>
    /// Safety cap: GetComments returns at most this number of comments (the newest ones).
    /// </summary>
    public const int MaxReturnedComments = 1000;

    /// <summary>
    /// Returns capabilities for repositories without discussion support.
    /// </summary>
    public static WorkItemDiscussionCapabilities CreateUnsupportedCapabilities() {

      WorkItemDiscussionCapabilities capabilities = new WorkItemDiscussionCapabilities();
      capabilities.CanReadComments = false;
      capabilities.CanAddComments = false;
      capabilities.PreferredTextMimetype = MimetypePlainText;
      capabilities.AcceptedTextMimetypes = new string[] { MimetypePlainText };
      capabilities.MaxCommentLength = 0;

      return capabilities;
    }

    /// <summary>
    /// Creates capabilities for a source which can read and add comments.
    /// </summary>
    public static WorkItemDiscussionCapabilities CreateCapabilities(
      bool canAddComments, string preferredTextMimetype, string[] acceptedTextMimetypes, int maxCommentLength
    ) {

      List<string> accepted = new List<string>();
      accepted.Add(MimetypePlainText);

      if (acceptedTextMimetypes != null) {
        foreach (string mimetype in acceptedTextMimetypes) {
          string normalized = NormalizeMimetype(mimetype);
          if (!accepted.Contains(normalized)) {
            accepted.Add(normalized);
          }
        }
      }

      WorkItemDiscussionCapabilities capabilities = new WorkItemDiscussionCapabilities();
      capabilities.CanReadComments = true;
      capabilities.CanAddComments = canAddComments;
      capabilities.PreferredTextMimetype = NormalizeMimetype(preferredTextMimetype);
      capabilities.AcceptedTextMimetypes = accepted.ToArray();
      capabilities.MaxCommentLength = maxCommentLength;

      return capabilities;
    }

    /// <summary>
    /// Combines the capabilities of several sources (for routing repositories): reading / adding is possible if
    /// at least ONE source supports it (calls for cards of other sources fail per card), the accepted formats are
    /// the intersection and the maximum length is the smallest known one of the supporting sources.
    /// </summary>
    public static WorkItemDiscussionCapabilities Combine(IEnumerable<WorkItemDiscussionCapabilities> sourceCapabilities) {

      WorkItemDiscussionCapabilities result = CreateUnsupportedCapabilities();

      if (sourceCapabilities == null) {
        return result;
      }

      WorkItemDiscussionCapabilities[] supporting = sourceCapabilities.Where(
        (capabilities) => capabilities != null && capabilities.CanReadComments
      ).ToArray();

      if (supporting.Length == 0) {
        return result;
      }

      result.CanReadComments = true;
      result.CanAddComments = supporting.Any((capabilities) => capabilities.CanAddComments);

      List<string> accepted = null;

      foreach (WorkItemDiscussionCapabilities capabilities in supporting) {

        string[] sourceAccepted = (capabilities.AcceptedTextMimetypes ?? new string[0]).Select(
          (mimetype) => NormalizeMimetype(mimetype)
        ).ToArray();

        if (accepted == null) {
          accepted = sourceAccepted.Distinct().ToList();
        }
        else {
          accepted = accepted.Where((mimetype) => sourceAccepted.Contains(mimetype)).ToList();
        }

        if (capabilities.MaxCommentLength > 0 && (result.MaxCommentLength == 0 || capabilities.MaxCommentLength < result.MaxCommentLength)) {
          result.MaxCommentLength = capabilities.MaxCommentLength;
        }

      }

      if (!accepted.Contains(MimetypePlainText)) {
        accepted.Insert(0, MimetypePlainText);
      }

      result.AcceptedTextMimetypes = accepted.ToArray();

      string preferred = NormalizeMimetype(supporting[0].PreferredTextMimetype);
      bool isCommonPreference = supporting.All(
        (capabilities) => string.Equals(NormalizeMimetype(capabilities.PreferredTextMimetype), preferred, StringComparison.Ordinal)
      );

      if (isCommonPreference && accepted.Contains(preferred)) {
        result.PreferredTextMimetype = preferred;
      }
      else {
        result.PreferredTextMimetype = MimetypePlainText;
      }

      return result;
    }

    /// <summary>
    /// Lower-cases the mimetype and removes parameters like '; charset=utf-8'. Empty = "text/plain".
    /// </summary>
    public static string NormalizeMimetype(string mimetype) {

      if (string.IsNullOrWhiteSpace(mimetype)) {
        return MimetypePlainText;
      }

      string result = mimetype.Trim().ToLowerInvariant();
      int parameterIndex = result.IndexOf(';');

      if (parameterIndex >= 0) {
        result = result.Substring(0, parameterIndex).Trim();
      }

      return result;
    }

    /// <summary>
    /// Validates a new comment against the capabilities of the source and returns the normalized mimetype.
    /// Throws a <see cref="NotSupportedException"/> if adding comments or the mimetype is not supported and an
    /// <see cref="ArgumentException"/> if the text is empty or too long. NOTHING is written if this throws.
    /// </summary>
    public static string ValidateNewComment(string text, string textMimetype, WorkItemDiscussionCapabilities capabilities) {

      if (capabilities == null || !capabilities.CanAddComments) {
        throw new NotSupportedException("Adding comments is not supported by this source.");
      }

      if (string.IsNullOrWhiteSpace(text)) {
        throw new ArgumentException("The comment must not be empty.", nameof(text));
      }

      string mimetype = NormalizeMimetype(textMimetype);
      bool isAccepted = false;

      if (capabilities.AcceptedTextMimetypes != null) {
        foreach (string accepted in capabilities.AcceptedTextMimetypes) {
          if (string.Equals(NormalizeMimetype(accepted), mimetype, StringComparison.Ordinal)) {
            isAccepted = true;
          }
        }
      }

      if (!isAccepted) {
        throw new NotSupportedException("Comments of the format '" + mimetype + "' are not supported by this source.");
      }

      if (capabilities.MaxCommentLength > 0 && text.Length > capabilities.MaxCommentLength) {
        throw new ArgumentException(
          "The comment is too long (" + text.Length.ToString() + " characters, the maximum is " +
          capabilities.MaxCommentLength.ToString() + ").", nameof(text)
        );
      }

      return mimetype;
    }

    /// <summary>
    /// Converts plain text into HTML (encoded, line breaks become '&lt;br&gt;') - for sources storing HTML.
    /// </summary>
    public static string PlainTextToHtml(string text) {

      if (text == null) {
        return string.Empty;
      }

      StringBuilder result = new StringBuilder(text.Length + 16);
      string normalized = text.Replace("\r\n", "\n").Replace("\r", "\n");

      foreach (char character in normalized) {
        switch (character) {
          case '&':
            result.Append("&amp;");
            break;
          case '<':
            result.Append("&lt;");
            break;
          case '>':
            result.Append("&gt;");
            break;
          case '"':
            result.Append("&quot;");
            break;
          case '\'':
            result.Append("&#39;");
            break;
          case '\n':
            result.Append("<br>");
            break;
          default:
            result.Append(character);
            break;
        }
      }

      return result.ToString();
    }

    /// <summary>
    /// Sorts the comments ascending by creation date (stable) and keeps only the newest
    /// <see cref="MaxReturnedComments"/> ones.
    /// </summary>
    public static WorkItemComment[] SortAndLimit(IEnumerable<WorkItemComment> comments) {

      if (comments == null) {
        return new WorkItemComment[0];
      }

      WorkItemComment[] sorted = comments.Where((comment) => comment != null).Select(
        (comment, index) => new KeyValuePair<int, WorkItemComment>(index, comment)
      ).OrderBy(
        (entry) => entry.Value.CreatedTimestamp ?? DateTime.MinValue
      ).ThenBy(
        (entry) => entry.Key
      ).Select(
        (entry) => entry.Value
      ).ToArray();

      if (sorted.Length <= MaxReturnedComments) {
        return sorted;
      }

      return sorted.Skip(sorted.Length - MaxReturnedComments).ToArray();
    }

    /// <summary>
    /// Creates a deep copy of a comment (so callers cannot modify stored instances).
    /// </summary>
    public static WorkItemComment Copy(WorkItemComment comment) {

      if (comment == null) {
        return null;
      }

      WorkItemComment copy = new WorkItemComment();
      copy.CommentId = comment.CommentId;
      copy.Text = comment.Text;
      copy.TextMimetype = comment.TextMimetype;
      copy.CreatedBy = comment.CreatedBy;
      copy.CreatedTimestamp = comment.CreatedTimestamp;
      copy.ModifiedTimestamp = comment.ModifiedTimestamp;

      return copy;
    }

  }

}
