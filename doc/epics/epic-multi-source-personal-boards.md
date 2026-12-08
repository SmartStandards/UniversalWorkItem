# Epic: Multi-Source Personal Boards (MVP Use Case)

## 1. Abstract and Motivation

A single person usually works in several work-tracking systems at the same time: a team tracker of the employer, issue trackers of many (open-source) code repositories, personal Kanban boards and boards shared with other people. Each of these systems only shows its own slice. What is missing is a small set of **personal boards**, each of which shows exactly the cards that matter for one context of life or work - regardless of where these cards are physically stored.

This epic describes the concrete MVP use case of the Universal Board in an abstracted form. It names the required board shapes, the source compositions and - most importantly - the complex problems that arise when the same sources, filters and boards are combined and even chained. The core mechanism that decides which source a card belongs to (and where a new or moved card is written) is described separately in [epic-origin-routing.md](epic-origin-routing.md). Small UI additions are collected in [epic-board-ui-enhancements.md](epic-board-ui-enhancements.md). The overall architecture is described in [epic-universal-board.md](epic-universal-board.md).

## 2. Positive Differentiation

| Aspect | Native boards of the source systems | Multi-source personal boards |
| --- | --- | --- |
| Scope | One system, one project / repository / board | Any number of sources of different systems on one board |
| Personal slice | Saved queries per system, different syntax everywhere | One uniform scope definition per source, including "assigned to me" |
| Reuse | A board cannot be the input of another board | A board can be mounted as a source of another board (loopback), filtered again |
| Same source in several contexts | Copying or manual duplication | The same connection is reused by several boards with different scopes |
| Creating cards | Always in the system you are looking at | The board decides the target source (default target or routing) |

## 3. Abstract Scenarios

The following board shapes form the MVP. They are deliberately described without concrete board names.

### 3.1 Shape A - Personal slice of a team tracker plus a forwarded subset

- Source 1: a team tracker (e.g. Azure DevOps), restricted to **selected work item types** (e.g. backlog items and bugs) **and** to items **assigned to the current user**.
- Source 2: a **loopback** to an aggregation board (shape B), restricted to cards carrying a **marker tag** (e.g. "relevant for my employer").
- Purpose: one place for everything that matters in the employer context, even if part of it is tracked in private or open-source systems.

### 3.2 Shape B - Aggregation board over many sources

- Sources: **many issue-tracker connections** (e.g. one GitHub connection per repository) with a **fixed assignment** of each connection to a routing key (e.g. the repository's product name).
- Plus a **personal Kanban board** (e.g. Trello) that is the **default target** for new cards. Only **selected columns (lists)** of that board are part of the aggregation board; the selected columns act as a filter **and** as routing keys.
- Purpose: the central development / IT board. The routing of cards to their physical source is the main problem, see [epic-origin-routing.md](epic-origin-routing.md).

### 3.3 Shape C - Personal board combining shared, own and forwarded sources

- Source 1: a **shared board** (e.g. a family Trello board), restricted to cards carrying a **personal tag**.
- Source 2: the **personal Kanban board** (the same connection as in shape B), default target for new cards.
- Source 3: a **loopback** to the aggregation board (shape B), restricted to cards carrying another **marker tag** (e.g. "focus").
- Purpose: a private overview of everything the user personally cares about.

### 3.4 Shape D - Single-source board

- Exactly one source: the shared board of shape C, **unfiltered**.
- Purpose: work in the shared context with the same UI, without leaving the Universal Board.

## 4. Complex Problems

### 4.1 One connection, several boards

The personal Kanban board is used by shapes B and C, the shared board by shapes C and D - each time with a **different scope**.

- Credentials must be configured **once per connection**, not once per board.
- Connections and boards are separate configuration objects; a board references connections and adds its own scope.
- Caches (when introduced, see Q12 of the universal board epic) must be **shared per connection** and placed **below** the board-specific scope (C6), otherwise board scopes leak into each other.
- A write through board C must be visible on board B without a manual refresh (cache invalidation across boards).

### 4.2 Board as a source (loopback)

Shapes A and C mount the aggregation board B as a source.

- **Cycle detection:** a board must not (directly or transitively) contain itself. This must be checked when a configuration is saved (graph check) **and** at runtime (hop counter / visited-board list transported with the request), because remote instances are black boxes.
- **Identity:** following D12, a mounted board is a black box with its own connection origin. The consumer only knows the identity the remote board exposes. Consequence: if a board contains a source **directly and** indirectly via a loopback, the same physical item appears **twice** - once per connection. This is accepted and both cards are shown (DM1). It is **not** a routing conflict: each copy belongs to a different connection and is therefore routed by the rows of its own connection. Within one connection the explicit rows take precedence over the wildcard row, so a duplicate can never arise there. The remaining risk is a **lost update** (section 4.8).
- **Write path:** updates and creates on the loopback are forwarded to the remote board, which applies its own routing. The consumer cannot decide the physical target.
- **Latency:** chained boards multiply latency and rate-limit consumption; a cache in front of every loopback source is required before the loopback is used productively.

### 4.3 Filters that are also write obligations

Every scope restriction of a source (work item type, assignee, tag, column subset) has a second meaning when a card is **created or edited** on the board:

- **Create:** the new card must satisfy the scope of the target source, otherwise it disappears immediately after saving. Scope values therefore become **mandatory default values** (e.g. the marker tag is set automatically when creating a card through a tag-filtered loopback).
- **Edit:** a change that makes a card leave the scope (e.g. removing the marker tag, re-assigning to another person) is legal, but the card **leaves the board**. The UI must announce this before saving (transition interceptor, see section 3.1 of the universal board epic).
- **Multi-valued fields:** tag filters mean "contains", not "equals". Removing other tags must not remove the scope tag.

### 4.4 "Assigned to me" across systems

The user has a different identity in every system (e-mail address in the team tracker, login in GitHub, member id in Trello).

- Scope definitions need a **current-user macro** (e.g. `@Me`) that every connection resolves to its own identity.
- The resolution is part of the connection configuration (or is queried from the system once).
- Without authentication (D8), `@Me` is the configured default user of the connection.

### 4.5 Default creation target

Shapes B and C define the personal Kanban board as the **default target** for new cards.

- The default target is **not** a separate board setting; it is derived from the routing configuration (DM4, see [epic-origin-routing.md](epic-origin-routing.md)):
	- the source of the wildcard row is the default target;
	- when a card is created in a column that is not based on the routing field, the preset routing key of the create dialog (DR3 of the routing epic) determines the target.
- Read-only sources are never valid creation targets.

### 4.6 Filter push-down

Scopes must be pushed down to the source wherever possible (WIQL for Azure DevOps). Connectors that filter in memory (Trello, GitHub today) must at least restrict the transferred data set by board / repository and must never silently drop untranslatable filter parts (throw `NotSupportedException`).

### 4.7 Global priority across sources

The global order (`ManualReorderedPriority`) works across all sources of a board, including loopback sources. The priority is **global** (DM2): it is stored in the physical source, so reordering a loopback card on board A also changes its order on board B. This is intended.

The reordering algorithm (midpoint between the neighbors, see `WorkItem.ManualReorderedPriority`) is designed exactly for this situation: only the moved card is written, regardless of how many sources and boards share the order (Azure DevOps uses the same approach and has the same limitation when gaps run out).

Optimizations for a later iteration:

- query the value range / precision limits of every provider individually, so the midpoint calculation respects each source's limits;
- a **bulk-move instruction** to providers that redistributes the priorities of a range of cards to free up gaps, instead of redistributing card by card.

### 4.8 Lost updates between duplicates

When the same physical item is shown twice (4.2), saving a stale copy can overwrite a change made via the other copy (full-entity updates). This is not specific to duplicates - the same happens between several users. The general collision behavior is described in [epic-concurrency-and-revisions.md](epic-concurrency-and-revisions.md).

## 5. Requirements

| # | Requirement |
| --- | --- |
| M1 | Boards and connections are persisted separately; a board references one or more connections and defines a scope per referenced connection. |
| M2 | A scope supports AND across fields and IN lists per field (work item type, assignee incl. `@Me`, tag contains, column / list subset). |
| M3 | Every scope field also acts as a mandatory value when cards are created through that source. |
| M4 | A board can be mounted as a source of another board (loopback) through a UJMW client repository, including scope filters on top. |
| M5 | Cycles between boards are rejected at configuration time and detected at runtime. |
| M6 | The creation target of a new card is always determined by the routing configuration (wildcard row source or preset routing key); there is no separate default-target setting. |
| M7 | Read-only sources reject every write; the UI does not offer write actions for their cards. |
| M8 | A card that leaves the scope through an edit is announced before saving. |
| M9 | Credentials are stored once per connection, encrypted. |
| M10 | Connections reused by several boards share one cache (when caching is introduced) below the board scope. |
| M11 | Lost updates are prevented by the general collision behavior of [epic-concurrency-and-revisions.md](epic-concurrency-and-revisions.md); revisions are passed through loopbacks unchanged. |
| M12 | Boards, connections, scopes and the routing table are maintained in the configuration dialog of the board UI. |

## 6. Gap Analysis (state at the time of writing)

| Area | State |
| --- | --- |
| Azure DevOps connector incl. filters on assignee, tags, work item type | Available |
| GitHub Issues connector | Partial: priority only as in-memory overlay, no delete |
| Trello connector | Mostly available; filters are evaluated in memory |
| Loopback (UJMW client repository) | Missing; the server side (board facade per route) exists |
| General scope decorator (type, assignee, tag, column subset) | Missing; `BoardScopeWorkItemRepository` only hides classes and translates tag semantics |
| Read-only decorator | Missing; only an `IsReadOnly` flag without write blocking |
| Persisted board configuration | Missing; `BoardRegistry` / `DemoBoards` are in-memory |
| Default creation target per board | Missing |
| `@Me` resolution per connection | Missing |
| Cycle detection for chained boards | Missing |
| Routing beyond "root area = repository" (D14) | Missing, see [epic-origin-routing.md](epic-origin-routing.md) |
| Cache wrapper | Deferred (D11 / Q12), but required before productive loopback usage |

## 7. Decisions

| # | Decision |
| --- | --- |
| DM1 | A source contained directly and via a loopback is allowed; both cards are shown (Q-M3). Lost updates are handled by the general collision behavior ([epic-concurrency-and-revisions.md](epic-concurrency-and-revisions.md)). |
| DM2 | The priority is global; reordering a loopback card changes the order in the remote board as well (Q-M4). Provider limit queries and bulk-move instructions are a later iteration (section 4.7). |
| DM3 | The configuration (boards, connections, scopes, routing table) is edited in the configuration dialog of the board UI already in the MVP (Q-M1). |
| DM4 | The default creation target is derived from the routing configuration (source of the wildcard row, or the preset routing key); no separate board setting (Q-M5). |

## 8. Open Questions

| # | Question |
| --- | --- |
| Q-M2 | (Deferred) How does a connection resolve `@Me`: configured explicitly, or queried from the system (e.g. "current user" endpoints)? |
