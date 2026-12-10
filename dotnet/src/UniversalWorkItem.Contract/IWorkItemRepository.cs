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

  }

  public static class WorkItemRepositoryExtensions {

    //public static bool TryGetEntityByXXXXXX(
    //  this IRepository<WorkItem, long> repository, out string environment
    //) {

    //}

  }

}
