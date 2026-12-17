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

## States and the GitHub project status (optional)

An issue itself only knows `open` / `closed`. The columns *Backlog*, *Todo*, *In Progress*, *In Review*, *Done* are the
single select field **Status** of a GitHub project (Projects v2) which is linked to the repository.

| Project status | State |
|---|---|
| Backlog | `New` |
| Todo / Ready | `New.Todo` / `New.Ready` |
| In Progress | `Working` |
| In Review | `Working.InReview` |
| Blocked / On hold | `Suspended` |
| Done | `Done` |
| options named like a state (e.g. `Working.Test`) | as they are |

* **Read** (open issues): the `state:` label wins; without label the project status is used; otherwise `New`. Closed
  issues: `Done` / `Discontinued` from the close reason.
* **Write**: a state change is ALWAYS written as label (robust base) and additionally, in the background, as project
  status (the issue is added to the project if necessary). Only if the chosen option represents the state exactly, the
  then redundant `state:` label is removed afterwards - from then on moves within the GitHub project are reflected.
* **Robustness** (`GitHubProjectStatusSync`, GraphQL): active only with a token and exactly ONE open project with a
  `Status` field linked to the repository. Nothing is ever thrown to the board: failures (missing token scope, no
  project, rate limit, ...) are traced and pause the sync for 10 minutes, the labels keep representing the state.
  The statuses are refreshed in the background at most every 60 seconds; only the very first load waits up to 5 seconds.
* Token: classic PAT with scope `project` (or `read:project` for reading), fine-grained PAT with *Projects* permission
  of the owning organization. Without it the connector simply works with labels.

## Reliability of writes

* The labels of a new issue are verified after the creation and added explicitly if GitHub dropped them (this happens
  e.g. without push access); if they still cannot be assigned, a clear error names the missing labels.
* The issue list endpoint of GitHub lags behind for a while after writes. Issues written by the connector (create /
  update responses) are therefore laid over the loaded list until GitHub delivers the same or a newer version
  (at most 2 minutes).

## Discussion (comments)

The card editor shows the issue comments and can append comments (no edit, no delete) - see
`doc/epics/epic-work-item-discussion.md`.

* REST `issues/{number}/comments` (100 per page, at most 1000 comments are loaded); comments are markdown.
* Token: classic PAT with scope `repo` (private) / `public_repo`, fine-grained PAT with *Issues: Read and write*
  (read-only tokens can only read the discussion). Comments are created in the name of the token owner.
* Max. 65,536 characters per comment; adding is never retried automatically (no duplicates).

## Several repositories

A GitHub board can combine several repositories (repository list of the token incl. private ones, automatic inclusion
of new repositories, repository shown as field / area root / emulated tag, opt-in moves via issue transfer) - see
`doc/epics/epic-github-multi-repository.md`.

## Configuration

**Connectors > GitHub board > General > Shown work item types**: enter the type (e.g. `GitHub.Epic`) and click
**Add type**, then enter the label(s) in the column **Derived from labels** (comma separated). A newly added type
without labels cannot be saved. Stored as `ConnectorConfiguration.ClassLabelMappings` (`GitHubClassLabelMapping`), applied via
`GitHubIssuesWorkItemRepository.ClassLabelMappings`.
