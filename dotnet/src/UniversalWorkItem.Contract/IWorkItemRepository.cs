using System;
using System.Data.Fuse;

namespace Collaboration.WorkTracking {

  public interface IWorkItemRepository : IRepository<WorkItem, WorkItemIdentity> {

    /// <summary>
    /// Validates the given work item AS IF it were saved: the complete write path is executed as a dry run
    /// (decorators check and modify the item, then forward the validation to the provider), but nothing is written.
    /// </summary>
    /// <param name="item">The work item (as it would be passed to the write operation).</param>
    /// <param name="isNew">True = the item would be created, false = an existing item would be updated.</param>
    WorkItemValidationResult Validate(WorkItem item, bool isNew);

    #region " Discussion "

    /// <summary>
    /// Returns the support of this repository for the discussion API (reading / adding comments).
    /// </summary>
    WorkItemDiscussionCapabilities GetDiscussionCapabilities();

    /// <summary>
    /// Returns all (non-deleted) comments of the given work item, ascending by their creation date
    /// (safety cap: the newest 1000). Throws if the comments cannot be loaded - an error is NEVER
    /// reported as an empty discussion. Throws a NotSupportedException if the source has no discussion.
    /// </summary>
    /// <param name="key">The key of an existing work item.</param>
    WorkItemComment[] GetComments(WorkItemIdentity key);

    /// <summary>
    /// Appends exactly ONE new comment to the discussion of an existing work item and returns it.
    /// Existing comments are never changed. The request is never retried automatically (no duplicates);
    /// after an uncertain outcome the caller has to reload the comments before trying again.
    /// </summary>
    /// <param name="key">The key of an existing work item.</param>
    /// <param name="text">The content (must not be empty, see 'MaxCommentLength' of the capabilities).</param>
    /// <param name="textMimetype">"text/plain" (always accepted) or one of the 'AcceptedTextMimetypes'.</param>
    WorkItemComment AddComment(WorkItemIdentity key, string text, string textMimetype);

    #endregion

  }

  public static class WorkItemRepositoryExtensions {

    //public static bool TryGetEntityByXXXXXX(
    //  this IRepository<WorkItem, long> repository, out string environment
    //) {

    //}

  }

}
