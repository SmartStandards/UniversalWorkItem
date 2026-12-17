# Azure DevOps Connector and Board Field Schema

## Abstract / Motivation

The Azure DevOps connector (`AzureDevOpsWorkItemRepository`) maps Azure DevOps work items onto the universal
`WorkItem` contract, so that they can be shown and edited on the UWI board side by side with GitHub issues,
Trello cards or file-based cards.

Azure DevOps processes (Agile, Scrum, CMMI, Basic and inherited custom processes) usually carry many more fields than the
universal contract knows - e.g. `Microsoft.VSTS.Common.Priority`, `Microsoft.VSTS.Common.Severity` or custom fields like
`Custom.Team`. These fields are loaded into `WorkItem.AdditionalFields` (keyed by their Azure DevOps reference name) and
can be used on the board as **Columns**, **Sub-columns** and **Group by** dimensions.

Which fields are offered is determined by the **board field schema**:

1. the fields are **discovered automatically** from Azure DevOps (no manual export/import needed), and
2. an optional **JSON overlay** in the connector configuration renames, hides, restricts or adds fields.

## Why no process export import?

Azure DevOps does offer process exports, but none of them is a good primary source for the board:

| Option | Assessment |
|---|---|
| Inherited process: *Export* (UI) | Not available for inherited processes (only for the legacy Hosted XML model). |
| Hosted XML / On-Premises XML process template (ZIP with `WorkItemTracking/TypeDefinitions/*.xml`) | Only available for legacy process models; XML format, large and type-oriented, quickly outdated after process changes. |
| REST `_apis/work/processes/...` | Describes the process but requires an additional scope and does not contain the effective picklist values of the project's work item type in one call. |
| REST `_apis/wit/workitemtypes/{type}/fields?$expand=allowedValues` (**used**) | Returns exactly the fields of the configured work item type in the project, including allowed values, with the PAT scope `Work Items: Read`. Always up to date. |

So the connector reads the metadata **live** via REST (`wit/fields` for types/read-only flags plus
`wit/workitemtypes/{type}/fields` for the fields and picklists of the configured work item type). The JSON overlay
covers everything that cannot (or should not) be derived automatically.

## Positive differentiation

* **Zero configuration**: custom fields are available on the board immediately after adding an Azure DevOps board.
* **Safe by default**: read-only fields of Azure DevOps stay read-only, the overlay can only restrict writing.
	Long texts, HTML, dates and identities are never written via drag and drop.
* **Stable identifiers**: fields are addressed by their Azure DevOps reference name (`Custom.Team`), never by display
	name - renaming a field in Azure DevOps does not break saved views.
* **Connector neutral**: the schema (`BoardFieldDefinition`, `BoardFieldSchema`) lives in `UniversalWorkItem.Boards` and
	can be used by every connector; connectors without discovery can use the JSON overlay only.
* **Robust**: if Azure DevOps cannot be reached while loading the metadata, the board still works (only the overlay
	fields are offered) and the discovery is retried on the next request.

## Getting started

1. Open the board UI, click **Connectors** and add an **Azure DevOps** board:
	 * Organization url: `https://dev.azure.com/MyOrg`
	 * Project: `MyProject` (optionally restricted to an area: `MyProject/Team A`)
	 * Type of new work items: e.g. `Bug` - **its fields are the ones discovered for the board**
	 * Personal access token with scope `Work Items: Read` (or `Read & write` for editing and for adding comments)
2. Save. The board is listed in the board selector.
3. In the section **Promoted fields** click **Load fields** and tick the fields you need (e.g. *Priority*, *Severity*),
	 then save again. Only **promoted** fields are offered on the board - this keeps the selectors short, even if the
	 process has hundreds of fields.
4. Open the **Columns**, **Sub-columns** or **Group by** combo: below the built-in dimensions there is a group
	 **Fields** with the promoted fields. Read-only fields are marked with *(read-only)*: they can be used for the
	 layout, but cards cannot be moved between their values. The promoted fields are also shown (and editable, if
	 writable) in the card details and can be used in the filter bar.
5. Dragging a card into a column of a writable field writes the value of the column into that field.
	 For fields with a picklist all allowed values are shown as columns, even if no card has the value yet.

## Discussion (comments)

The card editor shows the discussion of the work item and can append comments (no edit, no delete) - see
`doc/epics/epic-work-item-discussion.md`.

* REST `wit/workItems/{id}/comments` (api-version `7.1-preview.4`), newest first, at most 1000 comments are loaded.
* Token scope: `Work Items: Read` for reading, `Work Items: Read & write` (`vso.work_write`) for adding comments.
  Comments are created in the name of the token owner.
* Comments are HTML (`text/html`); plain text is HTML-encoded by the connector (line breaks become `<br>`).
  Markdown comments of Azure DevOps (`format = markdown`) are delivered as `text/markdown`.
* Adding is never retried automatically (no duplicates). The work item must belong to the configured project.

## Filter bar and full-text search

Below the toolbar the board shows a **filter bar**:

* Type a term into the search box and press **Enter**: a yellow **full-text bubble** is added. It matches cards where
	 the term is contained in *Title*, *Tags* or one of the **promoted text fields** (long text fields like the description
	 only if the connector can search them - for Azure DevOps only with `AllowFullTextApproximation`).
* Click **+** to add a **field bubble** (built-in fields plus promoted fields, operators `contains`, `=`, `≠`, `>`,
	 `<`, `is one of`). Picklist values are offered as suggestions.
* Bubbles are linked with **AND** / **OR** (click the small link label to switch). `AND` binds stronger than `OR`:
	 `A AND B OR C` means `(A AND B) OR C`.
* Click a bubble to disable it temporarily, `×` removes it, **Clear** removes all. Backspace in the empty search box
	 removes the last bubble. The bubbles are kept per board while switching boards.

The bubbles are **not** evaluated in the browser. They are translated into a FUSE `ExpressionTree` which is passed to
`IWorkItemRepository.GetEntities` - the board facade normalizes the predicate values and the connector evaluates it:

| Connector | Evaluation |
|---|---|
| Azure DevOps | Translated into WIQL (`CONTAINS`, `CONTAINS WORDS`, `IN`, `=`, ...). Unsupported combinations are rejected with a readable error instead of being ignored. |
| GitHub Issues, Trello, File system | Evaluated in memory on the loaded items (`contains` = case-insensitive substring, on tag lists = any tag contains the term). |

Example of the tree sent for the bubbles `"login"` AND `Severity is one of 1 - Critical, 2 - High`:

```json
{
	"matchAll": true, "negate": false, "predicates": [],
	"subTree": [
		{ "matchAll": false, "negate": false, "subTree": [], "predicates": [
			{ "fieldName": "Title", "operator": ">=", "value": "login" },
			{ "fieldName": "Tags", "operator": ">=", "value": "login" },
			{ "fieldName": "Custom.Severity", "operator": ">=", "value": "login" }
		] },
		{ "matchAll": true, "negate": false, "subTree": [], "predicates": [
			{ "fieldName": "Custom.Severity", "operator": "in", "value": [ "1 - Critical", "2 - High" ] }
		] }
	]
}
```

(`>=` is the FUSE operator constant of `Contains` for text fields.) For Azure DevOps this becomes
`([System.Title] CONTAINS 'login' OR [System.Tags] CONTAINS 'login' OR [Custom.Severity] CONTAINS 'login') AND [Custom.Severity] IN ('1 - Critical', '2 - High')`.
The fields searched by the full-text bubbles are published per board in `BoardDescriptor.FullTextFieldNames`.

## Settings of the connector configuration

| Setting (UI) | Property | Default | Meaning |
|---|---|---|---|
| Organization url | `ServerUrl` | - | `https://dev.azure.com/{organization}` (or the collection url of Azure DevOps Server). |
| Project | `ProjectName` | - | Team project, optionally followed by an area path (`Project/Area/Sub`) restricting all queries. |
| Type of new work items | `WorkItemType` | `Task` | Type of created cards and source of the discovered fields. |
| Personal access token | `AccessToken` | - | Stored encrypted, never sent back to the browser. |
| Read-only board | `IsReadOnly` | `false` | No changes are written. |
| Full-text approximation | `AllowFullTextApproximation` | `false` | OPT-IN: `Contains` filters on long text fields (e.g. `BodyContent`) are translated to the WIQL operator `CONTAINS WORDS` (word/prefix match instead of substring match). Without it such filters are rejected. |
| Clearable fields | `ClearableFieldNames` | empty | OPT-IN: comma separated list of fields (universal names like `Tags`, `AssignedTo` or reference names like `Custom.Team`) which may be **cleared** by full-entity updates if the given value is empty. Without it, empty values of full-entity updates keep the current value (no data loss). Field-based updates (`TryUpdateEntityFields`, used by the board) may always clear the explicitly given fields. |
| Field schema (JSON) | `FieldSchemaJson` | empty | Optional overlay, see below. Validated on save. |
| Promoted fields | `PromotedFieldNames` | empty | Fields (reference names) which become "real" board fields: offered in Columns / Sub-columns / Group by, in the filter bar, in the full-text search (text fields) and in the card details. Chosen via checkboxes after **Load fields**. Available for every connector type. |

The button **Load fields from Azure DevOps** fills the JSON editor with a template listing all discovered fields - a
convenient starting point for an own overlay.

## The JSON field schema overlay

```json
{
	"includeDiscoveredFields": true,
	"fields": [
		{ "fieldName": "Microsoft.VSTS.Common.Priority", "label": "Prio" },
		{ "fieldName": "Custom.Severity", "allowedValues": [ "1 - Critical", "2 - High", "3 - Medium", "4 - Low" ] },
		{ "fieldName": "System.Reason", "hidden": true },
		{ "fieldName": "Custom.Team", "writable": false },
		{ "fieldName": "Custom.Customer", "type": "string", "groupable": true }
	]
}
```

A plain array of field entries is accepted as well (equivalent to `includeDiscoveredFields: true`).
Property names and type names are case-insensitive.

| Property | Type | Meaning |
|---|---|---|
| `includeDiscoveredFields` | bool (default `true`) | `false` = only the listed fields are offered (discovered metadata is still used as default for them). |
| `fields[].fieldName` | string (required) | Reference name of the field, e.g. `Custom.Team`. Must be unique. |
| `fields[].label` | string | Display name in the combos. |
| `fields[].type` | string | `string`, `integer`, `double`, `boolean`, `dateTime`, `treePath`, `identity`, `html`, `plainText`, `other`. |
| `fields[].writable` | bool | `false` makes a field read-only. `true` only has an effect for fields which are **not** discovered; a read-only field of Azure DevOps stays read-only. |
| `fields[].groupable` | bool | `false` removes the field from the combos. |
| `fields[].hidden` | bool | `true` removes the field completely. |
| `fields[].allowedValues` | array of simple values | Values (and their order) shown as columns; replaces the discovered picklist. |

Merge rules:

* Overlay entries come first (their order is the order in the combos), followed by the remaining discovered fields.
* Fields of type `dateTime`, `html`, `plainText`, `identity` and `other` are never writable via drag and drop.
* Fields with `html`, `plainText` or `dateTime` type are not groupable by default.

## Advanced example: triage board with severity columns and team rows

Use case: a support team wants to triage bugs by severity and see the load per team, while the team assignment must
only be changed in Azure DevOps (it drives the area-based permissions).

```json
{
	"includeDiscoveredFields": false,
	"fields": [
		{ "fieldName": "Microsoft.VSTS.Common.Severity", "label": "Severity" },
		{ "fieldName": "Custom.Team", "label": "Team", "writable": false },
		{ "fieldName": "Microsoft.VSTS.Common.Priority", "label": "Priority" }
	]
}
```

Board view: **Columns** = *Severity*, **Group by** = *Team*, cross-column rows. Moving a card to another severity column
writes `Microsoft.VSTS.Common.Severity`; moving it into another team row is rejected with a message, because the field is
read-only.

## Requirements

| # | Requirement | Realization |
|---|---|---|
| R1 | Custom fields can be used as Columns / Sub-columns / Group by. | `BoardDescriptor.Fields`, dynamic dimensions `field:<referenceName>` in the UI. |
| R2 | No manual process export necessary. | Live discovery via `GetFieldDefinitions()`. |
| R3 | Customizable per board. | `FieldSchemaJson` overlay in the connector configuration. |
| R4 | No accidental writes of read-only / unsuitable fields. | Overlay can only restrict writability; type-based write guard in backend and UI. |
| R5 | No data loss through empty values. | `ClearableFieldNames` is opt-in. |
| R6 | Board stays usable if metadata cannot be loaded. | `BoardFieldSchemaProvider` falls back to the overlay and retries. |
| R7 | Invalid JSON is rejected with a readable message. | `BoardFieldSchema.Parse` throws `ArgumentException` naming the entry/property. |
| R8 | Secrets never leave the server. | PAT/API key are write-only in the DTO. |

## Important artifacts (bottom-up)

* **`AzureDevOpsFieldInfo`** (connector): reference name, display name, ADO type, writability and allowed values of one field.
* **`AzureDevOpsWorkItemRepository.GetFieldDefinitions()`**: loads the fields of the configured work item type; fields
	mapped to universal properties (title, state, area, ...) are excluded.
* **`BoardFieldDefinition` / `BoardFieldTypes`** (`UniversalWorkItem.Boards`): connector-neutral field metadata.
* **`BoardFieldSchema`**: parser and merge logic of the JSON overlay; `CreateTemplateJson` creates the editor template.
* **`BoardFieldSchemaProvider`** (`IBoardFieldSchemaProvider`): lazy, cached discovery plus overlay; attached to the
	board via `BoardRegistry.Register(..., fieldSchemaProvider)`.
* **`IBoardManagementService.GetBoards()`**: returns `BoardDescriptor.Fields` to the browser.
* **`IConnectorConfigurationService.DiscoverFieldSchema(configuration)`**: returns the template JSON of the discovered
	fields for the configuration dialog.
* **UI (`js/board-ui`)**: `viewState.ts` (field dimensions, value reading/parsing), `main.ts` (combos, drag and drop
	writes), `configurationDialog.ts` (advanced settings and schema editor).
