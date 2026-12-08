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
| U11 | The dialog calls `Validate` before "Save" is enabled. |

## 4. Further Candidates

| Candidate | Notes |
| --- | --- |
| Tag colors maintained in the board UI | Already in the backlog ("Configurable card color rules ... and tag colors"). |

## 5. Decisions

| # | Decision |
| --- | --- |
| DU1 | Column colors exist only on board level; views cannot override them (Q-U1). |
