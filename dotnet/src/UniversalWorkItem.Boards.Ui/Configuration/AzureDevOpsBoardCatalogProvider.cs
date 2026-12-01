using Collaboration.WorkTracking.Connectors.AzureDevOps;
using System;
using System.Linq;

namespace Collaboration.WorkTracking.Boards {

  /// <summary>
  /// Publishes the catalogs of an Azure DevOps project (areas, team members, tags, work item types incl. colors)
  /// as connector-neutral <see cref="BoardCatalog"/>.
  /// </summary>
  internal sealed class AzureDevOpsBoardCatalogProvider : IBoardCatalogProvider {

    private readonly AzureDevOpsWorkItemRepository _Repository;

    public AzureDevOpsBoardCatalogProvider(AzureDevOpsWorkItemRepository repository) {

      if (repository == null) {
        throw new ArgumentNullException(nameof(repository));
      }

      _Repository = repository;
    }

    /// <summary>
    /// Loads the catalogs of the Azure DevOps project.
    /// </summary>
    public BoardCatalog GetCatalog() {

      AzureDevOpsCatalog source = _Repository.GetCatalog();
      BoardCatalog result = new BoardCatalog();

      result.Areas = Convert(source.Areas);
      result.Persons = Convert(source.Persons);
      result.Tags = Convert(source.Tags);
      result.WorkItemClasses = Convert(source.WorkItemTypes);

      return result;
    }

    private static BoardCatalogEntry[] Convert(AzureDevOpsCatalogEntry[] entries) {

      return entries.Select((entry) => {

        BoardCatalogEntry converted = new BoardCatalogEntry(entry.Value, entry.Label, entry.Color);
        converted.Description = entry.Description;

        return converted;
      }).ToArray();
    }

  }

}
