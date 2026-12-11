# Epic: Which Cards Are Kept When the Board Limit Is Reached

Status: **concept; a first part is implemented in the GitHub connector (section 6).**

## 1. Abstract and Motivation

Every board loads at most `cardLimit` cards (view setting, e.g. 200). Today the limit simply cuts a list sorted by
creation date ("newest" / "oldest shown"). With low limits, large sources or many sources this drops exactly the cards
that matter: an old issue which is *in progress* disappears behind many fresh, unimportant ones, and on a multi-source
board one busy source can push all others out.

The selection must answer **which cards are dropped** - consistently per provider and fair across the sources of a
multi-source board:

1. what is loaded at all (per provider: open before closed, closed only within a time window),
2. which cards survive a limit (importance tiers, newest first within a tier),
3. how several sources share the limit (round-robin in chunks, tier by tier).

## 2. Importance Tiers

| Tier | Cards | Rationale |
| --- | --- | --- |
| 0 | in progress: root state `Working`, `Suspended` | what people work on / are blocked by - never dropped first |
| 1 | open / new: root state `New` | the backlog, newest first |
| 2 | closed: `Done`, `Discontinued` | history - only recent ones, dropped first |

Within a tier the most recently **changed** cards come first (`ModifiedTimestamp`, fallback `CreatedTimestamp`).
Possible later refinements: pinned cards / cards with high `ManualReorderedPriority` as tier "-1", configurable tiers
per board (e.g. "assigned to me" first).

## 3. Per Provider: Loading Order and Time Window

Loading itself should already follow the tiers, so that a provider limit (`MaxIssues`, page budgets) never wastes
requests on unimportant cards:

| Provider | Approach |
| --- | --- |
| GitHub (implemented) | open issues first (most recently updated first), then closed issues updated within the last *N* days (`GitHubClosedIssueDays`, default 90, 0 = none) fill the rest of `MaxIssues` |
| Azure DevOps | WIQL with an `ORDER BY` on the state category (in progress, proposed, completed) and `[System.ChangedDate] DESC`; completed items only within *N* days (`[System.ChangedDate] >= @Today - N`) |
| Trello | cards are loaded per board anyway; archived cards are not loaded; "Done" lists could be limited by `dateLastActivity` |
| File system | everything is local - selection only (section 4) |

## 4. Selection Within One Source

If more cards match than the limit allows: take tier 0 (newest first), then tier 1, then tier 2 until the limit is
reached. Afterwards the selected cards are ordered as requested by the view (`sortedBy`) - the order of the board
does not change, only *which* cards are on it.

## 5. Fair Selection Across Sources (multi-source boards, multi-repository connectors)

All sources are treated equally - one busy source must not push the others out:

```
for tier in [in progress, open, closed]:
    while limit not reached and a source still has cards of this tier:
        for each source (round-robin):
            take the next chunk (e.g. 10 cards, newest first) of this tier
```

So with a limit of 100 and five sources, each source contributes its most important cards before any source
contributes less important ones; a source with few cards leaves its share to the others.

Where it applies:

* **GitHub multi-repository connector** (implemented): sources = repositories.
* **Multi-source boards** (`RoutingWorkItemRepository`, `AreaRoutingWorkItemRepository`): sources = source boards -
  to be implemented on top of the same helper. The sources must deliver their candidates (more than the limit or at
  least tier-ordered), otherwise the fairness only works on what each source returned.

## 6. Current Implementation (GitHub)

* `GitHubIssuesWorkItemRepository`: loading order open -> closed within `ClosedIssueDays`; `GetEntities` applies the
  tier selection when `limit` is lower than the number of matching cards.
* `GitHubMultiRepositoryWorkItemRepository.GetEntities`: fair selection across the repositories (groups = origins).
* Helper `WorkItemImportance` (connector internal for now): tiers, recency, round-robin chunks (size 10).

## 7. Next Steps

1. Move `WorkItemImportance` into a shared place (contract or board layer) and use it in all connectors and both
   routing decorators.
2. Provider loading order for Azure DevOps (WIQL) and a closed-items window for every connector (board setting).
3. UI: the status text "limit reached - newest shown" becomes "limit reached - most important shown"; the view option
   newest / oldest then only affects the order, not the selection (to be decided, Q-L1).
4. Paging (`skip`) together with a tier selection is not stable across reloads - the board does not page today; if it
   ever does, the selection has to be cached per query.

## 8. Open Questions

| # | Question |
| --- | --- |
| Q-L1 | Should the view option "newest / oldest" keep influencing the selection (e.g. oldest first within each tier), or only the order? |
| Q-L2 | Chunk size of the round-robin (10?) - fixed or derived from the limit and the number of sources? |
| Q-L3 | Should `Suspended` really share tier 0 with `Working`, or be a tier of its own between in progress and open? |
| Q-L4 | Time window for closed items: one board-wide setting, or per source (today: per GitHub board)? |
