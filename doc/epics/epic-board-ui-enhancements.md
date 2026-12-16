# Epic: Board UI Enhancements

## 1. Abstract and Motivation

This epic collects small, independent UI features of the Universal Board that are not part of the core use case ([epic-multi-source-personal-boards.md](epic-multi-source-personal-boards.md)) or the routing mechanism ([epic-origin-routing.md](epic-origin-routing.md)). Each feature can be delivered on its own.

## 2. Column Colors

### 2.1 Idea

Columns can be colored. The color helps to recognize columns quickly, especially when column levels are combined or columns are collapsed to thin strips.

### 2.2 Requirements

| # | Requirement |
| --- | --- |
| U1 | A color can be assigned to every value of every field that can serve as a column level (e.g. `ProgressState`, area node, origin, assignee, routing field keys). |
| U2 | The board stores the colors **per field**, so the same value in different fields can have different colors. |
| U3 | Colors are part of the board setup (tenant-scoped, D8), not of a single view; all views of the board use the same colors. |
| U4 | Values without an assigned color use the stable, generated color that already exists for catalog entries. |
| U5 | The color is set via the column header context menu. |
| U6 | Collapsed columns show their color as the strip color. |

### 2.3 Relation to existing artifacts

- `BoardColorRule` and `BoardCatalogEntry.Color` already exist for **card** colors. Column colors are a separate setting per field and value; the catalog colors are only used as default (U4).
- The backlog item "Configurable card color rules" stays separate.

## 3. Creating Cards in the Context of a Column

### 3.1 Idea

There is no global "new card" button. Every column shows a `+` icon at its **top** and at its **bottom** edge, so a card is always created in the context of a column (Trello-like).

### 3.2 Requirements

| # | Requirement |
| --- | --- |
| U7 | Every column shows a `+` icon at the top and at the bottom edge. |
| U8 | The field values that define the column (all combined column levels, e.g. state and area) are preset in the create dialog. |
| U9 | The `+` at the top places the new card above the first card of the column (highest `ManualReorderedPriority`), the `+` at the bottom below the last card. |
| U10 | If the column level is not the routing field, the create dialog requires a routing key, preset with the first available key or `""` (DR3 of [epic-origin-routing.md](epic-origin-routing.md)). |
| U11 | The dialog calls `Validate` on submit; validation errors keep the dialog and all entered values open, and errors with `FieldName` highlight that field. |

## 4. Card Colors (implemented)

### 4.1 Idea

The left border color of a card is configurable in the board configuration, so cards can be recognized by their work item type - or, on multi-source boards, by their source board.

### 4.2 Requirements

| # | Requirement |
| --- | --- |
| U12 | The work item type table of the configuration shows a color picker per type ("Card color"). Only explicitly chosen colors are persisted (`ConnectorConfiguration.WorkItemClassColors`); a reset button (↺) returns to the stable generated default color. |
| U13 | Multi-source (`Composite`) boards offer the switch **"Source-based card colors"** (`SourceBasedCardColors`)
| U14 | While the switch is active, every routing card of a source board shows a color picker (`SourceColors`, keyed by source board id); without a chosen color the board color of the source is used. The per-type color column is hidden, because the type colors do not apply. |
| U15 | The colors are turned into `BoardColorRule`s on registration (`ConnectorConfigurationService.CreateCardColorRules`): source based colors as `Origin` equality rules (fallback: `ConcernArea` prefix rules if the source origins are unknown), otherwise per work item type. |

## 5. Field Layout: Promotion and Display Levels (implemented)

### 5.1 Idea

Cards no longer show a fixed set of standard fields (state, tags, ...) unconditionally - that was intrusive and not always wanted. Instead, field promotion and display levels are combined in one field table ("Schema" section of the configuration). Every field - standard or promoted custom field - decides where it appears.

### 5.2 Requirements

| # | Requirement |
| --- | --- |
| U16 | The field table always contains the standard fields (`$State`, `$WorkItemType`, `$Area`, `$AssignedTo`, `$Origin`, `$Tags` - reserved layout names, see `BoardStandardFields`); they cannot be removed. |
| U17 | Custom fields are made known via an add row at the bottom: opening its dropdown loads the connector fields internally (no extra button) and lists only fields not yet in the table; selecting one adds it. |
| U18 | Promoted custom fields have a remove button in their row. |
| U19 | Every row has the switches **Columns / Groups** (offered in the column / sub-column / group selectors; fixed for standard fields), **In details** (visible in the card dialog), **On card** (visible on the card, inline editable if writable) and **Auto-hide**. |
| U20 | **Auto-hide** can only be enabled if *Columns / Groups* and *On card* are both active (otherwise unchecked and disabled). It hides the field on the card while it is currently selected as column, sub-column or group level - the value is then redundant. |
| U21 | Rows are reorderable via mouse drag & drop (handle ☰). The order applies to the cards and to the column / group selectors - except the routing field, which is always first. |
| U22 | Empty on-card fields are hidden. Like Azure DevOps, a small **`…`** at the bottom edge of a card reveals them temporarily (e.g. to fill them via inline edit); `▴` hides them again. Affected are promoted custom fields defined as *On card* and the standard field `$AssignedTo` (the other standard fields always show a value). The toggle is only shown if such a field is empty. The expansion is a temporary UI state per card (not persisted). |
| U23 | The raw JSON field schema overlay stays available as collapsible "Advanced" section below the table. |
| U24 | Inline editing on the card works by clicking the value (no permanently embedded form controls): fields with allowed values, booleans and `$AssignedTo` open a compact value menu (current value checked, `—` clears the value; for the assignee "Other..." allows a free entry); free text / number fields switch into a small input (Enter / leaving commits, Escape cancels; the card is not draggable while editing). Only writable fields of writable boards are editable; state and area are changed by moving the card or in the card dialog. |

### 5.3 Relation to existing artifacts

- `BoardFieldLayoutEntry` (`ShowInColumns`, `ShowInDetails`, `ShowOnCard`, `AutoHide`, order) is persisted as `ConnectorConfiguration.FieldLayout` and delivered as `BoardDescriptor.FieldLayout`; `BoardStandardFields.Complete()` (C#) and `completeFieldLayout()` (TypeScript) insert missing standard entries and enforce the fixed switches.
- `PromotedFieldNames` contains only custom fields; standard names are never persisted there.

## 6. Tag Management (implemented)

| # | Requirement |
| --- | --- |
| U25 | The configuration tab **Tags** (former "Misc") lists all known tags of the board and of its source boards (loaded from the catalogs) plus manually added tags in one table. |
| U26 | Per tag: a color picker (default gray `#94A3B8`, reset ↺) and the column "Semantic Representation" (combobox) with a value input that appears once a representation other than plain tag is chosen. |
| U27 | Only tags with explicit settings are persisted: colors as `ConnectorConfiguration.TagColors` (board-scoped), meanings as `TagSemantics`. `BoardCatalogService` applies the board tag colors to the catalog. |
| U28 | "Shown work item types" lives on the General tab (below Appearance); the Delete button is a small button at the right edge of the board heading. |

## 6a. Optimistic Card Creation with Outbox (implemented)

New cards appear on the board **immediately**; the full roundtrip (create -> sync of the connector -> reload) runs in
the background. Motivation: (a) **transparency** instead of waiting (e.g. the issue list of GitHub lags behind for
seconds), (b) **robustness** and limited **offline capability** (retry while the backend / target system is not reachable).

* `js/board-ui/src/pendingCards.ts` (`PendingCardOutbox`) queues the card (`TryAddEntity` payload) and persists the
  queue in the local storage (`uwi-board-outbox-v1`) - pending cards survive a reload / restart of the app.
* The card is rendered as placeholder at its target position with **stripes running around its outer edge**:

| State | Meaning | Border |
| --- | --- | --- |
| `sending` | the request is running | blue, fast |
| `syncing` | created (key known), waiting until a reload delivers the card (reload every 3 s, at most 2 min) | green, calm |
| `offline` | backend or target system not reachable - retried automatically (2 s, 5 s, 10 s, 30 s, 60 s, and immediately on the browser's `online` event); click = try now | amber, slow |
| `failed` | rejected by the backend (validation, permissions, ...); click = try again or discard | red, static |

* Temporary failures: network errors of the browser (`fetch` throws), HTTP 408/429/502/503/504 and connection problems
  of the target system, which the backend reports with the prefix `[temporarily unavailable]`
  (`BoardWorkItemRepositoryFacade.TemporaryFailureMarker`).
* **No duplicates on retry**: a lost response may hide a successful create, so before a card is sent again the board is
  reloaded and a card with the same title / type created after the card was queued is adopted instead.
* **Main goal: transparency on creation** - the card is visible at once, so nobody creates it a second time because
  nothing appeared.
* **Strict rule for pending cards:** nothing that could change or move the card within the target provider is allowed
  until it is synchronized (no drag and drop, no field / state / area / type changes, no context menu, no editor).
  **Only the title** can be edited inline (use case: taking notes while offline): a card which was not sent yet gets
  the title within its payload, an already sent / created card gets it as separate update after the create (retried
  while the target is not reachable; the placeholder stays until the update is done).
* Background reloads do not interrupt an inline edit (rendering is deferred until the edit is finished).
* Limitation: only new cards use the outbox yet; updates (moves, edits) are still sent synchronously.

## 6b. Responsiveness: Slow Boards Must Not Block the UI (implemented)

* The board list (`GetBoards`) never waits for the network per board: the field discovery of all boards runs in the
  background in parallel, the list waits at most ~2 s in total. Promoted fields which are not discovered yet are
  delivered as read-only placeholders; `BoardDescriptor.IsLoadingInBackground` tells the UI to fetch the board
  (descriptor + cards) again every 3 s (at most 20 times).
* Slow sources (GitHub multi-repository boards) are loaded on dedicated threads; a read waits at most 6 s and
  delivers what is loaded, the rest follows with the next read.
* Blocking background work (synchronous HTTP of the connectors) runs on dedicated threads (`LongRunning`), and the
  thread pool gets a higher minimum (`AddBoardUi`): otherwise the pool starves and ALL requests of the UI stall.
* The work item type discovery of the configuration dialog waits at most 4 s (the persisted types are used meanwhile).
* Known limitation of the desktop host (`WebViewAspNetCoreAdapter`, copy of the SmartStandards template): requests are
  proxied on the UI thread with a nested `DoEvents` loop - a response of an earlier request is only delivered after
  a later, nested (slow) request has finished. To be fixed in the leading template (asynchronous proxy).

## 6c. Error Toasts and Board Tabs (implemented)

* Errors are shown as a stack of red toasts at the top right (`toasts.ts`), closed by a click; repeated messages
  increment a counter instead of stacking.
* The selected board in the board rail looks like a tab: a white line around the icon on the left, the top and bottom
  lines run up to the right edge of the rail, no line on the right.

## 7. Board Navigation, Empty Values and Creation Feedback

| Requirement | Behavior |
| --- | --- |
| U29 | Connector boards can be moved up/down in the connector configuration; the order is persisted and retained when an individual configuration is edited. |
| U30 | Column context menus can move a value directly to the first or last position. |
| U31 | Empty, unknown and unassigned column/group values can have a per-view display label; their titles remain italic so they are recognizable. |
| U32 | Known groups with no cards are hidden normally and shown as drop targets only while a card is being dragged. |
| U33 | New-card validation returns optional field names; field errors are displayed inline in red and the editor stays open with its values intact. Temporary validation outages retain the existing outbox behavior. |
| U34 | The fields that select the destination store (`BoardDescriptor.StorageFieldNames`: the routing field of a routing table and the repository field - `Repo`, `ConcernArea` or `Tags` by mapping - of every GitHub source spanning several repositories) are placed first and highlighted with a neutral (black) frame, bold caption and `!` marker; an available work-item type selector receives the same emphasis. |
| U35 | Areas configured by the connectors count as known areas even without any card: the board catalog adds the areas of tag semantics (`ConcernArea`), the root segments of area routing, the `ConcernArea=` binding filters of routing tables and the repository roots (`/owner/repo` or the override) of GitHub sources mapped to areas. Filter dropdowns and the new-card editor offer them; filter value lists are refreshed after the cards are loaded. |

## 8. Further Candidates

| Candidate | Notes |
| --- | --- |
| Card color rules per field values | Extension of section 4 (e.g. color by severity). |

## 9. Decisions

| # | Decision |
| --- | --- |
| DU1 | Column colors exist only on board level; views cannot override them (Q-U1). |
