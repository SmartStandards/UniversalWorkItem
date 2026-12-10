# Epic: Origin Routing via a Routing Field

## 1. Abstract and Motivation

As soon as a board aggregates more than one writable source, every write operation has to answer one question: **in which physical source does this card live, and where does it go when it changes?** The MVP answers this with a hard-coded rule (D14 of [epic-universal-board.md](epic-universal-board.md): the root segment of `ConcernArea` is the source repository). That rule is invasive (it forces a meaning onto the area), it cannot express "only some lists of a Trello board", and it does not allow moving cards between sources.

This epic replaces D14 and answers Q14 with a dedicated, configurable mechanism: the **routing field**. A board defines one virtual field (e.g. `Area`) together with a **routing table**. Each row maps a **routing key** to a **source connection**, an optional **binding filter** and an optional **display override**. With this table every card can be assigned to exactly one source, every new card has exactly one target, and every change of the routing key can be translated into a write - or a move between sources.

The routing field automatically acts as a **global filter** of the board and can, but does not have to, be used as a column or swimlane level. Combined with a wildcard row and a board-side assignment store, the same mechanism also delivers a non-invasive "easy start" board with freely creatable columns.

Related epics: [epic-multi-source-personal-boards.md](epic-multi-source-personal-boards.md) (use case), [epic-board-ui-enhancements.md](epic-board-ui-enhancements.md) (UI additions).

## 2. Positive Differentiation

| Aspect | Hard-coded area routing (D14) | Typical sync / integration tools | Routing field |
| --- | --- | --- | --- |
| Meaning of the routing value | Forced onto `ConcernArea` | Fixed per integration | Own virtual field, freely named |
| Partial sources (e.g. some Trello lists) | Not possible | Usually whole projects | Binding filter per row |
| Several rows per connection | No | Rarely | Yes, validated for disjointness |
| Moving cards between sources | Rejected | Often via copy | Validated move (create + delete) |
| Hiding technical binding values | No | No | Display override, never written back |
| Columns without touching the source | No | No | Wildcard row + board-side assignment store |

## 3. Getting Started (top-down)

### 3.1 Easy start (default for new boards)

A new board starts in **simple mode** with one source and an automatically maintained, hidden routing configuration:

- routing field with an internal name (e.g. `BoardColumn`, deliberately not `Area` or a UI label);
- the wildcard row is active, without binding filter, so all routing keys live in the board-side assignment store (section 6.6);
- the store is initialized with three placeholder entries for the keys `Column A`, `Column B`, `Column C` (UI labels may be localized);
- the routing field is the column level of the default view.

Cards can immediately be moved between columns. Because the wildcard row has no binding, the column of every card is stored **in the board** (assignment store, section 6.6), not in the source. The source stays untouched.

In this mode the UI offers Trello-like column management:

- an "Add column" button right of the last column adds a placeholder entry for the new key;
- the context menu of an **empty** column removes its placeholder entry and thereby the column.

### 3.2 Explicit routing table (advanced mode)

After activating the advanced mode the routing table is edited explicitly:

```
Routing field: "Area"

| Routing key       | Source         | Binding filter                         | Display override                       |
|-------------------|----------------|----------------------------------------|----------------------------------------|
| UJMW (GitHub)     | GitHub1        |                                        | TAGs+GitHub;                           |
| AFS               | AzureDevOps1   | TAG=Public;WorkItemType=Bug            | TAGs-Public+GitHub;WorkItemType=;      |
| Ideas (Trello)    | Trello1        | TAG=IT topics;AssignedTo=Tobias        | AssignedTo=;                           |
| [x] * (any)       | Trello1        | (empty) or TAG=* or TAG=Concern:*      |                                        |
```

- Row 1 maps a whole repository connection to one key.
- Row 2 maps only public bugs of a team tracker to a key and hides the technical binding values in the display.
- Row 3 maps a subset of a Trello board.
- The last row is the always present wildcard row, activated by a checkbox.

## 4. Requirements

| # | Requirement |
| --- | --- |
| R1 | A board has at most one routing field. Its name is free and does not have to match a source field. |
| R2 | Each routing table row has a routing key (unique within the board), a source connection (mandatory), an optional binding filter and an optional display override. |
| R3 | Every source connection used by the board has at least one row (every source must be able to answer the routing field). |
| R4 | The routing field is a global filter of the board: cards that resolve to no row are not part of the board. |
| R5 | The routing field may, but does not have to, be used as a column or swimlane level. |
| R6 | Rows of the same connection must be distinguishable (disjointness rule, section 6.2). The wildcard row is exempt. |
| R7 | The wildcard row exists exactly once, is disabled by default in advanced mode, and is evaluated last for its connection. |
| R8 | Binding filter values are mandatory values when a card is created in or moved into that row. |
| R9 | Display override values are exposed to consumers only. They are never written back into a source. |
| R10 | `IWorkItemRepository` offers a mandatory validation operation that performs the complete write path as a dry run (section 6.4, DR1). |
| R11 | The man-in-the-middle validates routing first, then modifies the work item (move detection, mandatory values, override removal), then forwards the validation to the resolved target provider. |
| R12 | Changing the routing key of an existing card may move it to another source (create in target + delete in origin), but only if both operations are supported. |
| R13 | All of the above also applies during drag and drop when the routing field is a column level. |
| R14 | For the wildcard row without placeholder, the board persists the routing key per card identity (assignment store). |
| R15 | In simple mode the routing configuration is maintained automatically; columns can be added and removed (empty only) directly in the UI. |
| R16 | The set of routing keys of a wildcard row without placeholder is derived dynamically from the assignment store (real entries plus placeholder entries). |

## 5. Terminology

| Term | Meaning |
| --- | --- |
| Routing field | Virtual field of the board whose value is the routing key of a card. |
| Routing key | One allowed value of the routing field; unique per board. Shown as dropdown value in editors. |
| Source connection | A configured connector instance (e.g. one GitHub repository, one Trello board, a loopback board). |
| Binding filter | Conjunction of `Field=Value` conditions that selects the cards of a connection belonging to a row. Empty means "all cards of the connection". |
| Display override | Instructions that change field values in the outbound representation of matched cards. |
| Wildcard row | Fallback row (`* (any)`) of one connection; catches all cards of that connection that no explicit row matched. |
| Placeholder | `*` inside a binding filter value of the wildcard row (e.g. `TAG=Concern:*`); captures the routing key from, and writes it to, the source field. |
| Assignment store | Board-side persistence of routing keys per card identity, used by the wildcard row without placeholder. |
| Placeholder entry | Assignment store entry with the empty (never existing) card identity `""`; keeps a routing key (column) alive while no card is assigned to it. |

## 6. Concept

### 6.1 Binding filter syntax

- Conditions are separated by `;` and combined with AND (consistent with section 3.1 of the universal board epic).
- `Field=Value` means equality for scalar fields and **contains** for multi-valued fields. For tags the singular form `TAG=x` is used: "the tag set contains x".
- An empty filter matches all cards of the connection.
- Field names are universal `WorkItem` field names (or `AdditionalFields` keys); the connector translates them. Untranslatable conditions throw `NotSupportedException`.

### 6.2 Validation of the routing table

1. **Unique keys:** a routing key may occur only once (compared case-insensitively, DR7).
2. **Source mandatory:** every row has a source connection.
3. **Disjointness per connection:** for all explicit rows with the same connection:
	- determine the **discriminating fields**: the fields that occur in the binding filter of **all** these rows;
	- the projections of the bindings onto the discriminating fields must be **pairwise different**;
	- the remaining (non-discriminating) conditions still act as filters and as mandatory values, but are not used to decide between rows;
	- if a connection has more than one explicit row and no discriminating field, the table is invalid.
4. **Multi-valued fields:** two rows `TAG=A` and `TAG=B` have different projections, but a card can carry both tags. Such a card is **ambiguous** at runtime. The table validation emits a warning for discriminating multi-valued fields; the card validation (6.4) reports a concrete ambiguity as an error.
5. **Wildcard row:** exempt from rule 3. It may overlap with explicit rows of its connection; priority decides (6.3).

### 6.3 Resolution of the routing key (read)

For every card of a connection:

1. evaluate all explicit rows of that connection;
2. exactly one match: that row's key;
3. more than one match: the card is ambiguous - it is shown with an ambiguity marker and cannot be saved until resolved;
4. no match and wildcard row active for this connection:
	- with placeholder: the key is extracted from the source field (e.g. tag `Concern:Infra` -> key `Infra`);
	- without placeholder: the key is taken from the assignment store, default `""`;
5. otherwise the card is not part of the board (global filter, R4).

Values that arise in the wildcard row can later be declared as explicit rows (e.g. mapped to a dedicated tag or a Trello list). Declaring them requires a **migration** of the affected cards (write the new binding into the source, remove the assignment store entries).

### 6.4 Validate and the write pipeline

A new contract operation validates a work item **as if** it were saved. Working title: `Validate(WorkItem item, bool isNew) : ValidationResult` (messages with severity, field reference and, if resolved, the target source). It is a **mandatory method of the main interface `IWorkItemRepository`** (DR1): every connector and every decorator implements it. The same pipeline is executed for `Validate`, create and update; `Validate` stops before the provider write.

Pipeline of the routing man-in-the-middle:

1. **Check routing:** resolve the target row from the routing field value of the incoming item; report unknown keys and ambiguities.
2. **Modify the work item:**
	- **remove display overrides** (section 6.5), restoring the original source values;
	If the origin cannot delete (e.g. GitHub Issues), the move is **rejected** (DR2). For the time being a move is also **hard-blocked** if the card has comments, attachments or links, because they would be lost (DR6);
	- **apply mandatory values:** set all binding conditions of the target row (and remove the binding values of the previous row on the same connection where they are discriminating);
	- for the wildcard row with placeholder: write the key into the placeholder field.
3. **Forward the validation** to the resolved target provider (and, for moves, to the origin for the delete), so the provider can apply its own rules (required fields, allowed states, permissions).

UI create and edit dialogs call `Validate` before enabling "Save". Drag and drop on a routing-field column calls `Validate` at drop time (successor of `IsTransitionPossible`).

Cards are always created **in the context of a column** (see [epic-board-ui-enhancements.md](epic-board-ui-enhancements.md), section 3):

- if the column level is the routing field, the routing key of the column is preset and fixed;
- otherwise the create dialog shows the routing field as a mandatory selection, preset with the first available routing key, or `""` if no key exists (DR3).

### 6.5 Display override

Display overrides only affect what the board exposes to consumers (UI, loopback consumers).

Syntax:

| Instruction | Meaning |
| --- | --- |
| `Field=Value;` | Show `Value` instead of the source value. |
| `Field=;` | Hide the field value (empty). |
| `TAGs+X` | Add tag `X` to the displayed tag set. |
| `TAGs-X` | Remove tag `X` from the displayed tag set. |
| `TAGs=X,Y` | Replace the displayed tag set completely. |

Instructions can be chained without separator for the same collection field (`TAGs-Public+GitHub;`). There is no `TAG` in overrides, only the collection form `TAGs`.

The main use case is hiding the technical binding values (e.g. the tag `Public` that only exists to route the card).

**Protection against writing override values back** - the override must never overwrite a regular source value. Measures (all required, defense in depth):

| # | Measure |
| --- | --- |
| P1 | **Reverse step before every write:** overrides are reverted against the **original source values** of the card (from the override snapshot or a fresh reload, see 6.5.1), never against the client payload. |
| P2 | **Collection fields are merged by delta:** the difference between the displayed set (with override) and the incoming set is applied to the original set. A tag hidden by `TAGs-Public` therefore stays in the source. |
| P3 | **Scalar fields with an override are read-only** on the board. The field schema marks them as overlay fields; the UI does not offer editing, and `Validate` rejects changes. |
| P4 | **Mandatory values are applied after the reverse step,** so binding values are guaranteed even if an override hid them. |
| P5 | **Hard gate, independent of revisions and board linking:** if the original values of an overridden card cannot be determined (neither snapshot nor reload possible), the write is **blocked**. There is no overlay signature in the card (DR9). |
| P6 | **Full-entity updates without data loss:** connectors receive the merged original, never a partially overridden item (consistent with the connector rules of this repository). |
| P7 | **Invariant tests:** for every row, "read -> save unchanged" must not change the source (MSTest). |

#### 6.5.1 Performant reverse step (proposal)

A naive reverse step reloads the original of every card before every full-entity write (and merges tags). To avoid that round trip in the common case:

1. **Override snapshot on read:** when the routing decorator applies overrides to a card, it keeps the **original values of the overridden fields only** (small), keyed by card identity **and** `ModifiedTimestamp`, in the **`BoardMetadataStore`** (6.9).
2. **Write with matching revision:** if the incoming card carries the same `ModifiedTimestamp` as the snapshot, the hidden values are restored from the snapshot and collection fields are merged by delta (P2) - no reload. The collision check of [epic-concurrency-and-revisions.md](epic-concurrency-and-revisions.md) guarantees that the source has not changed in between (with the same check-then-write window as documented there).
3. **No snapshot / different revision:** the original is reloaded once (single `GetEntityByKey`); the write proceeds against the reloaded values or fails with a collision.
4. **Neither possible:** hard gate (P5).

Synergy: the revision check is required anyway; the snapshot only adds the overridden values to it.

### 6.6 Assignment store (wildcard row without placeholder)

If the wildcard row has neither a binding nor a placeholder, the routing key cannot be persisted in the source. Only in this case the board stores the key **per card identity** in its own persistence (board-scoped, tenant-scoped, see D7 / D8).

- Default key is `""` (no entry). Cards with this key are shown in a dedicated column **"(unassigned)"**, placed at the **right** by default and reorderable like any other column; it only exists while it contains cards (DR5).
- On a move between connections the card identity changes; the entry is moved to the new identity or removed.
- Entries of cards that no longer exist are cleaned up lazily.
- Declaring explicit rows later migrates entries (6.3).

**Dynamic key set:** the distinct key values found in the store form the set of available routing keys of that wildcard row. There is no separate key list to maintain.

**Placeholder entries:** without further measures a key would disappear as soon as its last card leaves it. To keep an explicitly created column alive, the board writes a **placeholder entry**: an assignment of the key to the empty card identity `""`, which never exists in any source.

- Creating a column (or initializing a board) writes a placeholder entry for the key.
- Placeholder entries are excluded from lazy cleanup and are never resolved against a source.
- Removing a column deletes its placeholder entry; this is only allowed when no real card entry with that key exists.
- Keys that only arise from real entries (e.g. free text typed into the editor) have no placeholder entry and disappear with their last card, unless the user pins them (which writes a placeholder entry).

This store is the base of the easy-start mode: columns exist without being written into the cards.

**Placeholder-based wildcard row** (e.g. `TAG=*`, `TAG=Concern:*`): as soon as the wildcard row persists the actual value in the source field, the **source is leading** (DR4):

- all assignment store entries of real cards of that connection are discarded and never written again;
- placeholder entries (identity `""`) remain allowed, so that columns can still be created in advance and kept alive while empty;
- the dynamic key set is the union of the values found in the source field and the keys of the placeholder entries.

### 6.7 Simple mode and column management

- As long as the advanced mode is off, the board has exactly one source and a hidden, automatically maintained routing field (section 3.1).
- The columns of simple mode are **not** explicit routing table rows. They are the dynamic key set of the wildcard row (6.6), so the disjointness rule does not apply to them.
- When the routing field is a column level **and** a wildcard row is active:
	- "Add column" writes a placeholder entry for a new key (also for a placeholder-based wildcard row, DR4);
	- removing a column is only possible when it is empty (only its placeholder entry remains) and deletes the placeholder entry;
	- the routing field editor shows a dropdown that additionally accepts free text (only because the wildcard row is active).
- **Renaming columns / routing keys** (DR8) requires the permission to edit the board; without it, renaming is never possible:
	- explicit row: the key in the routing table is updated (the binding stays unchanged);
	- wildcard row without placeholder: all assignment store entries and the placeholder entry of the key are rewritten;
	- placeholder-based wildcard row (value stored in the source, e.g. `TAG=Concern:*`): renaming is blocked unless the column is empty (then only the placeholder entry is rewritten).

### 6.8 Relation to existing building blocks

| Building block | Relation |
| --- | --- |
| `AreaRoutingWorkItemRepository` (D14) | Becomes a special case: routing field = root segment of `ConcernArea`, one row per connection without binding. To be replaced by the generic routing decorator. |
| Mandatory scope (`BoardScopeWorkItemRepository`) | Binding filters are the per-row scope; the board scope remains for board-wide restrictions. |
| Transition interceptor | Uses `Validate`; "leave board" columns correspond to routing keys of other boards or to cards that no longer match any row. |
| Loopback (D12) | A loopback connection is a normal source connection. Its internal routing stays a black box. |

### 6.9 BoardMetadataStore (separate from the FUSE cache)

Two storage layers must be kept strictly apart (DR10):

| Layer | Location | Purpose | Content |
| --- | --- | --- | --- |
| **Generic FUSE caching wrapper** (D1) | FUSE-fx, on the consumer side; applicable over any source | Performance, later offline capability | Copies of source data only; can be dropped at any time without losing information |
| **`BoardMetadataStore`** (`UniversalWorkItem.Boards`) | Tightly integrated

Consequences:

- The metadata store is **not** a cache: losing it loses information (e.g. column assignments of the easy-start mode). It must be persisted reliably.
- It is only used by the aggregator; connectors and the FUSE cache know nothing about it.
- The FUSE caching wrapper may sit below the aggregator (in front of the sources); it never stores aggregator metadata.
- Storage is exchangeable via the strategy `IBoardMetadataStorage`: `InMemoryBoardMetadataStorage` and `FileSystemBoardMetadataStorage` (one JSON file per board, atomic replace) exist; EF Core / the FUSE board DataStore of D7 follows in the next iteration (DR11).
- The metadata is **board-scoped only**; there is no user scope (DR11).
- Implemented so far: routing assignments, placeholder entries, dynamic key set, rename (incl. casing-only and merge), identity transfer on moves between sources (`MoveCardIdentity`, drops the snapshot of the old identity) and override snapshots keyed by card identity + `ModifiedTimestamp` (`GetOverrideSnapshot` returns null for any other revision -> reload or hard gate P5).
(defaults: `<app dir>\BoardMetadata` for the ASP.NET Core host, `%LOCALAPPDATA%\UWIboard\BoardMetadata` for the desktop host). Consumed by `RoutingWorkItemRepository` (assignment store, override snapshots, identity transfer on moves).

## 7. Bottom-Up Artifacts (implemented)

Integration status:

- A Composite connector configuration with a `RoutingDefinition` is served by `RoutingWorkItemRepository`; the source boards are derived from the routing table. Without `RoutingDefinition` the legacy `AreaRoutingWorkItemRepository` (ConcernArea root routing) stays active - there is no automatic migration; the configuration dialog creates the equivalent of `CreateFromSources` when the routing table is switched on.
- `ConnectorConfiguration.IsHiddenInNavigation` hides a board in the navigation (rail / mobile picker) while it stays addressable by id (e.g. as source board).
- `BoardDescriptor.RoutingFieldName` publishes the configured routing field; its allowed values are the routing keys (explicit rows + dynamic key set). The legacy `Board.RoutingKey` bridge of the facade is bypassed for these boards.
- Tests: `RoutingWorkItemRepositoryTests` (explicit rows, wildcard with assignment store, mandatory binding values, validation, table validator, `CreateFromSources`).

| Artifact | Purpose |
| --- | --- |
| `RoutingFieldDefinition` | Name of the routing field, rows, wildcard row, mode (simple / advanced), configuration version. |
| `RoutingRow` | Routing key, connection id, binding filter, display override. |
| `RoutingTableValidator` | Rules of section 6.2; used by the configuration UI. |
| `RoutingWorkItemRepository` | Decorator (composite over connections): resolution (6.3), write pipeline (6.4), overrides (6.5). |
| `DisplayOverride` | Parser and applier / reverter of override instructions. |
| `BoardMetadataStore` | Implemented (6.9): keys per card identity incl. placeholder entries; delivers the dynamic key set (6.6); storage via `IBoardMetadataStorage`. |
| `Validate` on `IWorkItemRepository` | Mandatory dry run of the write path, implemented by all connectors and decorators (DR1). |

## 8. Decisions

| # | Decision |
| --- | --- |
| DR1 | `Validate` is a mandatory method of the main interface `IWorkItemRepository` (Q-R1). All connectors and decorators implement it; this is an accepted breaking change of the contract. |
| DR2 | A move between sources is rejected if the origin cannot delete the card (e.g. GitHub Issues). No "close instead" replacement (Q-R3). |
| DR3 | Cards are always created in the context of a column. If the column level is not the routing field, the create dialog requires a routing key, preset with the first available key or `""` if none exists. |
| DR4 | For a placeholder-based wildcard row the source is leading: assignment store entries of real cards are discarded; placeholder entries remain allowed to extend the key set (Q-R7). |
| DR5 | Cards with the routing key `""` (e.g. created directly in the source) are shown in a dedicated column "(unassigned)" (default position: right, reorderable); no assignment is written automatically. |
| DR6 | Interim rule: a move between sources is hard-blocked if the card has comments, attachments or links (Q-R4). Copying or linking is a later refinement. |
| DR7 | Routing keys are case-insensitive; the first spelling is displayed (Q-R2). |
| DR8 | Renaming routing keys requires board edit permission; explicit rows and store-based wildcard keys are renamable, placeholder-based wildcard keys only while empty (Q-R6, section 6.7). |
| DR9 | No overlay signature: the override protection is a hard gate independent of revisions; original values come from an override snapshot or a reload (Q-R5, section 6.5.1). |
lives in a dedicated `BoardMetadataStore` at the mount point (section 6.9). |
| DR11 | The `BoardMetadataStore` lives in `UniversalWorkItem.Boards` and is board-scoped only (no user relation). First storage strategies: in-memory and file system; EF Core in the next iteration (Q-R8). |

## 9. Open Questions

| # | Question |
| --- | --- |
| Q-R4 | (Interim answer: DR6) Later: copy comments / attachments / links on a move, or link the new card to the old one? |
