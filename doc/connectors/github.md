# GitHub Issues Connector - Work Item Types from Labels

## Abstract

GitHub only knows one work item type: the issue. The connector maps every issue onto the class `GitHub.Issue`, unless
a **class label mapping** of the connector configuration matches one of its labels:

| Work item type | Derived from labels |
|---|---|
| `GitHub.Issue` | default - all issues without a type label |
| `GitHub.Bug` | `bug` (out of the box) |
| `GitHub.FeatureRequest` | `enhancement` (out of the box) |
| `GitHub.Epic` | `EPIC` (example of a custom mapping) |

The out-of-the-box mappings cover the standard labels of GitHub which represent types. They apply as long as the
board has no saved mappings (`ClassLabelMappings = null`); the configuration dialog shows them prefilled, once saved
the mappings are stored explicitly and can be changed or removed (clearing the labels of a type removes its mapping).

**Choose the type names from the controlled vocabulary** (see `doc/epics/epic-universal-board.md`, section 8.3):
`GitHub.Bug`, not `GitHub.Defect` - otherwise cards moved from / to other connectors (e.g. `AzureDevOps.Bug`) cannot
keep their type.

* The first matching mapping (configuration order) wins; labels are compared case-insensitively.
* The type labels are **maintained by the connector**: they are removed from `WorkItem.Tags` (like `area:` and
  `state:` labels) and written when the type of a card is set (new cards, `Class` updates). An issue keeps an
  already present type label of its type; otherwise the **first** label of the mapping is written. Changing the type
  to `GitHub.Issue` removes all type labels.
* Configured types are always part of the known work item types of the board (`KnownWorkItemClasses`), even before an
  issue carries the label, so they can be shown/hidden and colored.

## Reliability of writes

* The labels of a new issue are verified after the creation and added explicitly if GitHub dropped them (this happens
  e.g. without push access); if they still cannot be assigned, a clear error names the missing labels.
* The issue list endpoint of GitHub lags behind for a while after writes. Issues written by the connector (create /
  update responses) are therefore laid over the loaded list until GitHub delivers the same or a newer version
  (at most 2 minutes).

## Configuration

**Connectors > GitHub board > General > Shown work item types**: enter the type (e.g. `GitHub.Epic`) and click
**Add type**, then enter the label(s) in the column **Derived from labels** (comma separated). A newly added type
without labels cannot be saved. Stored as `ConnectorConfiguration.ClassLabelMappings` (`GitHubClassLabelMapping`), applied via
`GitHubIssuesWorkItemRepository.ClassLabelMappings`.
