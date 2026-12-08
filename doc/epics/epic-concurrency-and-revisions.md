# Epic: Concurrency and Revisions (Collision Behavior)

## 1. Abstract and Motivation

All connectors of this repository perform **full-entity updates** (a rule of the connector guidelines: no change tracking, no data loss). Full-entity updates have one inherent risk: a client that saves a **stale** copy of a work item silently overwrites every change that was made in between - a **lost update**.

Stale copies arise in many situations:

- several users edit the same card (in the Universal Board or directly in the source system);
- the same physical item is shown twice on one board (directly and via a loopback, see DM1 of [epic-multi-source-personal-boards.md](epic-multi-source-personal-boards.md));
- a long-open card editor, a cached board or a slow remote instance.

This is therefore not a board feature but the **general collision behavior** of the contract. This epic adds a clean revision query to the contract and defines how decorators, connectors and the UI react to collisions.

## 2. Positive Differentiation

| Aspect | Typical integrations | Universal Work Item |
| --- | --- | --- |
| Concurrency | Last writer wins, silently | Stale writes are detected and rejected |
| Mechanism | System-specific (ETag, rev, version) | One uniform revision concept in the contract |
| Chains (loopback, decorators) | Token often lost on the way | Revision is passed through every layer unchanged |

## 3. Concept

### 3.1 Revision

- The revision of a work item is its existing **`ModifiedTimestamp`** (DC1). No new field is introduced for the first version.
- Connectors must deliver `ModifiedTimestamp` with the precision of the source system and must never compute it locally.
- Decorators (routing, scope, override, loopback) pass the value through unchanged.

### 3.2 Revision query in the contract

The contract gets a cheap, explicit revision query, so that staleness can be checked without loading full entities. Working title on `IWorkItemRepository`:

`GetRevisions(WorkItemIdentity[] keys) : DateTime?[]`

- Returns the current `ModifiedTimestamp` per key (`null` for unknown / deleted items).
- Connectors may implement it via a lightweight query (e.g. only the changed-date field), falling back to loading the entities.

### 3.3 Collision check on write

1. The client sends the work item with the `ModifiedTimestamp` it was loaded with.
2. `Validate` (DR1 of [epic-origin-routing.md](epic-origin-routing.md)) and the update compare it with the current revision of the source.
3. Different revision:
	- `Validate` reports the collision as an entry in its `ValidationResult` (return value);
	- the update throws an exception (DC3). The exception type is irrelevant, because exception types are lost over UJMW; instead the message ends with a fixed **hashtag code** as suffix (e.g. `... has been modified in the meantime #409`), which every layer and the UI can detect in the plain message text.
4. The UI reloads the card, shows the conflict and lets the user re-apply the change.

Where the source system offers native optimistic concurrency (e.g. Azure DevOps `rev` with a test operation in the JSON patch), the connector uses it, so the check and the write are atomic. Otherwise the check-then-write window is accepted and documented per connector.

### 3.4 Convergence of duplicates

After a successful write, the board reloads (or invalidates) all cards of the affected connections, so duplicates of the same physical item converge quickly. With the revision query, the board can also poll cheaply for changed revisions.

## 4. Requirements

| # | Requirement |
| --- | --- |
| C-1 | Every connector delivers `ModifiedTimestamp` from the source system. |
| C-2 | Every layer passes `ModifiedTimestamp` through unchanged (including loopbacks). |
| C-3 | `IWorkItemRepository` offers `GetRevisions` for a set of keys. |
| C-4 | `Validate` and update reject stale writes with a dedicated collision result. |
| C-5 | Connectors use native optimistic concurrency where available. |
| C-6 | The UI handles collisions by reloading the card and showing the conflict. |

## 5. Decisions

| # | Decision |
| --- | --- |
| DC1 | The existing `ModifiedTimestamp` is the revision; no separate revision field for now. |
| DC2 | The contract gets an explicit revision query (`GetRevisions`). |
| DC3 | `Validate` reports collisions in its return value; the update throws an exception whose message ends with a fixed hashtag code (exception types are not transported by UJMW) (Q-C2). |

## 6. Open Questions

| # | Question |
| --- | --- |
| Q-C1 | Sources with coarse timestamps (e.g. second precision) can miss quick successive changes. Is a dedicated, opaque `Revision` string needed later for such connectors? |
| Q-C2 | Which concrete hashtag code is used for collisions (proposal: `#409`, analogous to HTTP 409 Conflict), and is there a central code list for other well-known errors (e.g. blocked move, ambiguous routing)? |
| Q-C3 | Should the UI offer a field-level merge for collisions, or only "reload and re-apply"? |
