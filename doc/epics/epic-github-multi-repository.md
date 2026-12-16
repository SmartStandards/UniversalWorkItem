# Epic: GitHub Connector for Several Repositories

Status: **implemented (first version, section 11).**

## 1. Abstract and Motivation

Today a GitHub board is bound to exactly ONE repository (`Owner` + `RepositoryName`). Someone who works on ten
repositories has to configure ten connector boards and combine them in a multi-source board with a routing table -
a lot of configuration for the most common GitHub situation ("my repositories").

The GitHub connector gets a **repository selection**: after entering the personal access token (PAT), the board UI
lists all repositories the token can see (including private ones), several of them can be ticked, and new
repositories can be included automatically. On the board every card shows in which repository it lives - as field,
as area root or as an emulated tag - and this value decides where new cards are created. Moving issues between
repositories is an explicit opt-in.

Related: [epic-origin-routing.md](epic-origin-routing.md) (routing field, moves between sources),
[epic-multi-source-personal-boards.md](epic-multi-source-personal-boards.md), `doc/connectors/github.md`.

## 2. Positive Differentiation

| Aspect | Today (1 board per repo + multi-source board) | GitHub multi-repository connector |
| --- | --- | --- |
| Setup | one connector board per repository + routing table | PAT, tick the repositories, done |
| Private repositories | repository name must be typed | listed automatically |
| New repositories | must be configured manually | optional automatic inclusion |
| Repository on the card | via routing key | field / area root / emulated tag (choice) |
| Creating cards | default source of the routing table | **no default**: the repository must be given explicitly |
| Moving between repositories | copy + delete (GitHub cannot delete issues - not possible) | GitHub **issue transfer** (keeps comments, history and reactions), opt-in |

## 3. Configuration UI (tab "Connection" of a GitHub board)

```
Personal access token   [**********************]   [Load repositories]

Repositories            filter: [__________]
  [x] SmartStandards/UniversalWorkItem.Contract      private
  [x] SmartStandards/UnifiedJsonMessageWrapper       public
  [ ] KornSW/AI-Skills                               private
  [ ] KornSW/old-stuff                               archived
  ...
  [x] include new repositories automatically   (scope: see Q1)

Repository on the board as   ( ) field 'Repo'   ( ) area root   ( ) emulated tag 'repo:<name>'
[ ] allow moving issues between repositories (GitHub issue transfer)
```

* **Load repositories** calls `GET /user/repos?affiliation=owner,collaborator,organization_member&per_page=100`
  (paged). The list shows owner/name, visibility and archived state; it is filterable. Ticked repositories which are no
  longer visible (deleted, access removed) stay in the list marked as unavailable until they are unticked.
* **Include new repositories automatically**: on every (cached, see section 6) refresh the visible repositories within
  the configured scope that are neither ticked nor explicitly excluded are added. Unticking a repository while the
  option is active records it as **excluded**, so it is not re-added.
* The existing single-repository fields (`Owner`, `RepositoryName`) are migrated into the list (section 8).

## 4. Repository Representation on the Board

Every card belongs to exactly one repository. The configured representation decides how the UI sees it:

| Mode | Value on the card | Columns / groups | Create / move |
| --- | --- | --- | --- |
| **Field `Repo`** | additional field `GitHub.Repo` (picklist of the selected repositories), mandatory promoted like `Trello.List` | yes, as field dimension | the field value selects the repository |
| **Area root** | `ConcernArea = /<owner>/<repo>/<area label>` by default | via the area dimension (tree) | the configured (or overridden) root selects the repository; the rest of the area is stored as `area:` label |
| **Emulated tag** | a virtual tag `repo:<repo>` in `Tags` (never written to GitHub as label) | via tag filters / tag semantics | the tag selects the repository; exactly one `repo:` tag is allowed |

The repository identifier in Field and Tag mode is **`<repo> (<owner>)`**, e.g. `UnifiedJsonMessageWrapper (SmartStandards)`
(D-GR2); `<owner>/<repo>` is accepted as input as well. In Area mode, the root defaults to `<owner>/<repo>` and can be overridden
per selected repository; existing roots in the earlier `<repo> (<owner>)` format remain readable.

**No default repository** (deliberately, unlike other connectors): a new card without a valid repository value
(field / area root / tag) is **rejected** with a validation error that lists the valid values - creating an issue in
the wrong repository (e.g. a public one) would be dangerous and cannot be undone (issues cannot be deleted).
The UI prefills the value from the column / group the card is created in and shows the validation error inline.

## 5. Moving Issues Between Repositories (opt-in)

* Disabled by default: changing the repository value of an existing card is rejected ("moving between repositories is
  not enabled for this board").
* Enabled: the connector uses ONLY the GitHub **issue transfer** (GraphQL `transferIssue`), never copy + delete
  (GitHub cannot delete issues). Moves which GitHub does not allow (other owner, private -> public) are rejected with
  the reason (D-GR3). Facts to respect:
	* the issue gets a **new number** in the target (the key of the card changes: `Origin` + `OriginRelatedId`),
	* comments, history and reactions move along; labels and milestones only if they exist in the target (labels are
	  re-applied by the connector afterwards: type, area, state labels are created if needed),
	* assignees are kept only if they have access to the target,
	* both repositories must belong to the same owner (user / organization), the token needs write access to both,
	  transfers from a private to a public repository are not allowed by GitHub,
	* the project status (Projects v2) is kept for organization projects.
* Like all writes, a move is validated first (`Validate`), so the UI can show the reason before anything happens.

## 6. Loading, Caching and Limits

* One `GitHubIssuesWorkItemRepository` per selected repository internally (keeps everything that exists: label
  mapping of types, state labels, project status sync, write overlay); the multi-repository connector combines them
  and adds the repository representation. Origin per card stays `github:<owner>/<repo>` (existing keys, assignments
  and priorities stay valid).
* Loading N repositories costs N REST list requests (paged); they are executed in parallel with a small degree of
  parallelism (e.g. 4) and cached like today. A repository which fails to load (access removed, rate limit) does not
  fail the board: its cards are missing and the board shows a warning (Q6).
* `MaxIssues` applies per repository (Q5).
* The repository list (section 3) is cached (e.g. 10 minutes) and only reloaded on demand or for the automatic
  inclusion.
* Rate limit: authenticated REST = 5000 requests/hour; with many repositories the refresh interval must be respected
  (no reload storms from several open boards - shared cache per token + repository).

## 7. Interplay with Existing Features

* **Work item types from labels** (`ClassLabelMappings`) and the **project status sync** apply to all repositories of
  the board. Organization projects often span several repositories - the project sync then has to accept items of all
  selected repositories (today: exactly one project linked to the repository).
* **Multi-source boards** keep working: a multi-repository GitHub board can be a source of a multi-source board like
  any other connector board.
* **Pending cards** (outbox): the repository value is part of the queued card; a rejected card (no repository) stays
  `failed` and can be corrected - which requires editing more than the title of a pending card (Q8).

## 8. Migration

Existing GitHub boards (`Owner` + `RepositoryName`) become boards with exactly one selected repository, no automatic
inclusion, representation "field `Repo`" hidden (one repository = the default is unambiguous and safe here) - so their
behavior does not change (Q7).

## 9. Open Questions

| # | Question |
| --- | --- |
| Q1 | Scope of "include new repositories automatically": all repositories visible to the token, or only those of the owners (users / organizations) of the already ticked repositories? Exclude forks and archived repositories? |
| Q2 | Repository identifier on the board: always `owner/repo`, or the short `repo` if unique? |
| Q3 | Emulated tag: format `repo:<name>`? Should the tag mode also hide repository-like real labels? |
| Q4 | Area mode: the existing `area:` labels become the sub-area below the repository root - ok? |
| Q5 | `MaxIssues` per repository or in total? |
| Q6 | A repository that cannot be loaded: show the board with a warning (proposal) or fail the board? |
| Q7 | Single-repository boards: keep the safe default (the only repository) or also require the repository value? |
| Q8 | Pending (offline) new cards without valid repository: reject immediately in the UI before queuing (proposal), so the outbox never contains them? |
| Q9 | Moves: GitHub issue transfer (new number, same owner only) as proposed - or alternatively "copy + close as not planned with a link" for cross-owner moves? |
| Q10 | Should the repository representation also be selectable for multi-source boards in general (repository = source), or stay GitHub specific? |

## 10. Decisions

| # | Decision |
| --- | --- |
| D-GR1 | Q1: "include new repositories automatically" only includes repositories of the owners of the ticked repositories; forks and archived repositories are excluded. Unticked repositories of these owners are recorded as excluded. |
| D-GR2 | Q2: the repository is always shown as `<repo> (<owner>)`. |
| D-GR3 | Q9: moves only via GitHub issue transfer; moves GitHub does not allow are rejected with the reason (no copy fallback). |
| D-GR4 | Q7: a board with exactly ONE selected repository and without automatic inclusion keeps the safe default (cards can be created without repository value); every other board requires the repository value. |
| D-GR5 | Q3: emulated tag format `repo:<repo> (<owner>)`; exactly one such tag per card, never written to GitHub. |
| D-GR6 | Q4: Area mode defaults to `/<owner>/<repo>/<area label>`; the area root can be overridden per selected repository. Earlier roots `/<repo> (<owner>)` remain accepted for existing cards. |
| D-GR7 | Q5: `MaxIssues` applies per repository. |
| D-GR8 | Q6: a repository which cannot be loaded does not fail the board (its cards are missing, the problem is traced). |
| D-GR9 | Q8: new cards are validated before they are queued (outbox); a card without valid repository is not queued. |
| D-GR10 | Q10: GitHub specific for now. A board with more than one repository (or automatic inclusion) cannot be the source of a multi-source board yet (single-repository boards can). |

## 11. Implementation Notes

* `GitHubMultiRepositoryWorkItemRepository` (connector project) combines one `GitHubIssuesWorkItemRepository` per
  repository; it is used for boards with more than one repository or automatic inclusion - boards with exactly one
  repository keep using `GitHubIssuesWorkItemRepository` directly (unchanged behavior, no representation).
* Configuration: `GitHubRepositories`, `GitHubExcludedRepositories`, `GitHubAutoIncludeRepositories`,
  `GitHubRepositoryMapping` (`Field` / `Area` / `Tag`), optional `GitHubRepositoryAreaMappings`, `GitHubAllowRepositoryMoves`;
  Area roots default to `owner/repo`. Legacy `Owner` / `RepositoryName` = first repository. `IConnectorConfigurationService.GetGitHubRepositories` lists the repositories
  of the token (`GET /user/repos`, also used for the automatic inclusion - cached 10 minutes, failures ignored).
* Mode `Field`: `GitHub.Repo` is a mandatory promoted field (picklist = repositories of the board, also the empty ones).
* New cards are validated (`Validate`) before they are queued in the outbox; the multi-repository connector reports a
  missing / unknown repository there.
* Moves: `transferIssue` (GraphQL), then the type / area / state labels and tags are re-applied in the target; the key
  of the card changes (board-side data keyed by the old key, e.g. the manual priority overlay, is not carried over).
* Performance:
	* stale-while-revalidate per repository: cached issues (also outdated ones) are delivered immediately and refreshed
	  in the background; only repositories without cached issues (first load, after own writes) are loaded
	  synchronously, in parallel (12 at a time),
	* the statuses of the GitHub project are loaded in the background only (no 5 s wait per repository),
	* the repository list (automatic inclusion) is loaded synchronously only once, later in the background,
	* decorated cards are reused as long as a repository delivers the same cached issues.
	* The cold start is still bounded by the slowest repository (its pages are loaded sequentially, `MaxIssues` per
	  repository incl. closed issues).
* Limitations: in the modes `Area` / `Tag` repositories without issues have no column / tag suggestion yet (the value
  has to be typed for the first card); a multi-repository board cannot be a source of a multi-source board (D-GR10,
  rejected with a clear message).
