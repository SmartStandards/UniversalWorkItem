# Change Log

(automatically maintained using the ['KornSW-VersioningUtil'](https://github.com/KornSW/VersioningUtil))



## Upcoming Changes

*(none)*



## v 0.5.0
released **2026-12-18**, including:
 - **new Feature**: Discussion comments in workitems
 - package updates
 - areas per git - repo
 - Perf-Optimierung GitHub Multi
 - GitHub multiconnect it1
 - GitHub status
 - Enhancements GIT and trello
 - loading indicator
 - diosplay customizing
 - next iteration
 - multiboard sauber
 - iteration 3
 - routing iteration 2
 - multiboard
 - fixes ui
 - MultiProvider-Boards Itaration 1



## v 0.4.0
released **2026-12-17**, including:
 - **Breaking Change:** `IWorkItemRepository` got the discussion API (`GetDiscussionCapabilities`, `GetComments`, `AddComment` - read and append comments, no edit / delete); all connectors and decorators implement it (Azure DevOps, GitHub, Trello, FileBased, InMemory; Exchange Online Tasks: not supported). Card editor section *Discussion*; rich text sanitizer keeps content (form / media elements, markdown images) and blocks pasting binary images.



## v 0.3.1
released **2026-12-02**, including:
 - Fix Abruflimit für AzrueDevOps



## v 0.3.0
released **2026-12-01**, including:
 - **new Feature**: board field schema - additional fields (e.g. Azure DevOps custom fields) can be used as Columns / Sub-columns / Group by (automatic discovery via REST plus optional JSON overlay `FieldSchemaJson`), see `doc/connectors/azure-devops.md`
 - **new Feature**: Azure DevOps settings `AllowFullTextApproximation` and `ClearableFieldNames` are configurable in the connector configuration UI
 - **new Feature**: board filter bar with full-text and field bubbles (AND / OR), evaluated by the connectors via FUSE `ExpressionTree` (Azure DevOps: WIQL)
 - **new Feature**: per connector, discovered / declared fields can be promoted (`PromotedFieldNames`) - only promoted fields are offered in the selectors, the filter bar and the card details
 - **new Feature**: UI contract `IBoardCatalogService.GetBoardCatalog` (route `boardApi/catalog`) delivers the known areas, persons, tags (incl. colors), work item types and the card color rules (default: color of the work item type instead of the state); Azure DevOps loads them via REST, other connectors fall back to the values of the cards
 - **new Feature**: card editor with dropdowns for state / area / assigned to / identity fields, tag chips with suggestions and a MIME aware description editor (HTML = WYSIWYG, Markdown = source + preview, untouched content is never rewritten)
 - **new Feature**: tags are colored and clickable on the cards (click = tag filter); filter button with funnel icon, narrower full-text box and value dropdowns depending on the selected field



## v 0.2.2
released **2026-10-14**, including:
 - Merge branch 'master' of https://github.com/SmartStandards/UniversalWorkItem.Contract
 - Umbau auf AdditionalFields



## v 0.2.1
released **2026-06-09**, including:
 - New revision without significant changes



## v 0.2.0
released **2026-05-29**, including:
 - **new Feature**: Moved targets from .net 6/8 to 8/10



## v 0.1.2
released **2025-05-12**, including:
 - Added empty body-projects for wanted connectors: AzureDevOps, ExchangeOnlineTasks, GitHubIssues, Trello



## v 0.1.1
released **2025-05-02**, including:
 - initial commit (moved from PoC-Repo)



