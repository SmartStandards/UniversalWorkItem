# Epic: Work Item Discussion (Read and Add Comments)

Status: **implemented (v0.4.0) - live check of the connectors pending** (questions answered 2026-12-17, see section 10).
Focus: **stability and data safety (no data loss)**, not completeness.

## 1. Abstract and Motivation

The work item API (`IWorkItemRepository`, exposed per board via UJMW at `boardApi/workItems/{boardId}`) has no access to
the **discussion** (comments) of a work item. Users of the Universal Board have to switch to the source system to read
or answer a discussion.

This epic adds a small, append-only discussion API to the contract:

* **read** the comments of a work item,
* **add** a new comment,
* explicitly **NOT** in scope: editing / deleting comments, reactions, mentions, uploading images / attachments, paging,
  comment count badges, the change history (`System.History`, audit trail - a separate channel, later).

The epic also defines ONE rich text policy (markdown + simple HTML, section 4.2) which applies to comments AND to all
multiline work item fields (`BodyContent`).

Primary target is the **Azure DevOps** connector; the API is implemented for **all connectors and decorators** in the same
iteration (connectors without a discussion concept report this explicitly).

Related: [epic-concurrency-and-revisions.md](epic-concurrency-and-revisions.md) (revision / stale writes),
[epic-origin-routing.md](epic-origin-routing.md) (moves between sources, DR6),
[epic-github-multi-repository.md](epic-github-multi-repository.md) (issue transfer keeps comments).

## 2. Positive Differentiation

| Aspect | Typical integrations | Universal Work Item |
| --- | --- | --- |
| Comments in a sync model | part of the entity, overwritten by stale full updates | separate append-only API, never part of an entity write |
| Moving items between systems | comments silently lost | moves are rejected as long as the card has a discussion |
| Failure handling | empty list on error ("comments gone?") | errors are visible, never shown as "no comments" |
| Unsupported sources | feature silently missing | explicit `NotSupportedException` / capability |

## 3. Feasibility Analysis

### 3.1 Current state of the code

* `WorkItem.LinkedItems` documents a `SystemData` container `"UserComments"` (JSON dictionary). **No connector uses it.**
	Azure DevOps maps only relations to `LinkedItems`; GitHub and Trello do not read comments at all.
* All connectors perform **full-entity updates** (connector guidelines). If comments were part of the entity
	(e.g. in `LinkedItems`), every stale copy saved by a client could overwrite or drop comments. The Azure DevOps
	connector only *adds* missing relations and never removes any - but this protection would not exist for a JSON
	container like `UserComments`.
* **Existing data-loss gap:** the move guard of `RoutingWorkItemRepository` (DR6, "the card has comments, attachments or
	links which would be lost") only inspects `LinkedItems`. Because comments are not part of `LinkedItems`, a card WITH
	a discussion can be moved to another source today - the origin item is deleted and the discussion is lost.
	This epic closes the gap (requirement DS-4).
* `FilebasedWorkItemRepository` stores the whole item as `{OriginRelatedId}.json` and rewrites it on every update -
	comments must therefore NOT be stored inside that file.
* `ExchangeOnlineTasksWorkItemRepository` is a stub (all members throw `NotImplementedException`).
* Every decorator (`BoardWorkItemRepositoryFacade`, `BoardScopeWorkItemRepository`, `AreaRoutingWorkItemRepository`,
	`RoutingWorkItemRepository`, `GitHubMultiRepositoryWorkItemRepository`) implements `IWorkItemRepository`. Extending
	the interface makes the compiler enforce that every layer forwards the new calls (no silent gaps).
* UJMW exposes `IWorkItemRepository` dynamically - new interface methods are available to the UI without new
	controllers, including the board contextualization (`RunForBoard`).

### 3.2 Source systems

| Connector | Read | Add | Native format | Ids / paging | Notes |
| --- | --- | --- | --- | --- | --- |
| **Azure DevOps** | `GET {org}/{project}/_apis/wit/workItems/{id}/comments?api-version=7.1-preview.4` | `POST` same url, body `{ "text": ... }` | HTML (markdown format optional, to verify S-1) | numeric comment id, `version`; paging via `continuationToken` (`$top` max 200) | project segment required (use `System.TeamProject` of the item); deleted comments excluded by default; `System.CommentCount` is a read-only field; adding a comment probably creates a new revision (`System.Rev`, `ChangedDate`) - to verify S-2. PAT scope `vso.work` / `vso.work_write`. |
| **GitHub** | `GET /repos/{o}/{r}/issues/{n}/comments?per_page=100&page=N` | `POST` same url, body `{ "body": ... }` | markdown | numeric comment id; page based | changes `updated_at` of the issue; body max 65,536 characters; rate limit 5000 req/h; planned priority marker comment (backlog I4 / Q13) must be filtered out. Multi-repository: route by `Origin`. Issue transfer keeps comments. |
| **Trello** | `GET /1/cards/{id}/actions?filter=commentCard&limit=1000` | `POST /1/cards/{id}/actions/comments?text=...` | markdown | action id; paging via `before` | text max 16,384 characters; `badges.comments` gives the count. |
| **FileBased** | sidecar file `{OriginRelatedId}.comments.json` | append to sidecar (write temp file + atomic replace, under the existing lock) | markdown | GUID | the entity file is never touched by comment operations and vice versa; the sidecar is deleted together with the card (DD7). |
| **InMemory** (`Boards`) | in-memory list per key | append | markdown | GUID | demo / tests. |
| **Exchange Online Tasks** | - | - | - | - | stub; capability `false`, calls throw `NotSupportedException`. |

**Result: feasible for all connectors with low risk.** Azure DevOps, GitHub and Trello offer dedicated, append-style
comment endpoints which are independent of the entity update path. The main risks are not technical but concern
data safety in the surrounding flows (moves, duplicates on retry, staleness after adding, error display) - they are
addressed by the requirements of section 5.

## 4. Concept

### 4.1 Contract

New types (contract project, one type per file):

```csharp
public class WorkItemComment {
	public string CommentId { get; set; }            // origin-related, opaque
	public string Text { get; set; }
	public string TextMimetype { get; set; }         // "text/html" | "text/markdown" | "text/plain"
	public string CreatedBy { get; set; }            // 'Label <id>' syntax as in WorkItem
	public DateTime? CreatedTimestamp { get; set; }
	public DateTime? ModifiedTimestamp { get; set; } // null = never edited (read-only information)
}

public class WorkItemDiscussionCapabilities {
	public bool CanReadComments { get; set; }
	public bool CanAddComments { get; set; }
	public string PreferredTextMimetype { get; set; } // native format of the source: "text/html" | "text/markdown"
	public string[] AcceptedTextMimetypes { get; set; } // always contains "text/plain"
	public int MaxCommentLength { get; set; }        // 0 = unknown
}
```

New members of `IWorkItemRepository` (DD1):

```csharp
WorkItemDiscussionCapabilities GetDiscussionCapabilities();

// all (non-deleted) comments, ascending by CreatedTimestamp; throws on any error - never returns an empty array on error
WorkItemComment[] GetComments(WorkItemIdentity key);

// appends exactly one comment and returns it (incl. CommentId); never retried automatically
WorkItemComment AddComment(WorkItemIdentity key, string text, string textMimetype);
```

* No edit / delete members (DD2) - the API cannot destroy discussion content by design.
* Comments are **never** part of `WorkItem` (DD3). The `SystemData` / `"UserComments"` container of `LinkedItem` is
	not used for comments; its documentation in `WorkItem.cs` is updated accordingly.
* Decorators forward by the `Origin` of the key (routing / multi-repository) or 1:1 (facade, scope). Capabilities of
	composite decorators: `true` if at least one source supports it; calls for a source without support throw
	`NotSupportedException` with a clear message.

### 4.2 Rich text policy (comments AND multiline fields)

One policy, one implementation (`js/board-ui/src/richTextEditor.ts`) for comments and for multiline work item fields
(`BodyContent`) - DD4 / DD5:

* **Formats:** markdown and **simple HTML with the same feature set as markdown** (headings, paragraphs, line breaks,
	bold / italic / strike, inline code / code blocks, quotes, ordered / unordered lists, links, images, horizontal
	rules, simple tables).
* **Active content is removed immediately** on display and before writing: `script`, `style`, `iframe`, `object`,
	`embed`, event handler attributes (`on*`), `javascript:` / `vbscript:` / `data:text` urls.
* **Content before formatting:** unsupported HTML may be simplified without regard to its formatting (styles,
	classes, unknown wrappers, ADO mention markup), but its **content must survive**: text, links (url + label) and
	images are never dropped. Elements which cannot be represented are converted to their content or to a link
	(e.g. `video` / `audio` / `source` -> link to the url), never removed with their content. Harmless form elements
	(`textarea`, `select`, `button`, `input` values) keep their text.
* **Embedded images (attention!):**
	* existing images are always preserved on save: `img` with `src` (http(s) urls, Azure DevOps attachment urls,
		GitHub user-content urls, `data:image/*` urls) and markdown `![alt](url)` - incl. `alt` / `title`;
	* images that cannot be displayed (e.g. Azure DevOps attachment urls requiring authentication) are shown as a
		placeholder / link - their source is kept untouched;
	* v1 offers no image upload: pasting / dropping binary images into an editor is blocked with a hint (no huge
		`data:` urls are created silently, nothing is dropped silently);
	* the markdown preview renders `![alt](url)` as image.
* **Untouched content is never rewritten** (already implemented for bodies): opening, previewing and saving a card
	without editing a multiline field does not send a normalized version of it.
* **Comments - input:** the comment editor uses the native format of the source (`PreferredTextMimetype`):
	Azure DevOps = simple HTML (WYSIWYG), GitHub / Trello / FileBased / InMemory = markdown. `text/plain` is always
	accepted (connector converts: HTML-encode + `<br>` for HTML sources). A mimetype outside `AcceptedTextMimetypes`
	is rejected with `NotSupportedException` (no lossy conversion in the connector).
* **Comments - output:** native format with the matching `TextMimetype`, rendered by the same sanitizer / markdown
	renderer as bodies.

### 4.3 Board UI

* Card editor gets a section **Discussion** (loaded lazily when the editor opens / the section is expanded):
	list (author, timestamp, rendered text per 4.2, "edited" marker), a comment editor (native format of the source, 4.2)
	and a button **Add comment**.
* Error while loading: an error state with retry - never an empty list.
* Adding: the button is disabled while the request runs (no double submit); on success the list is reloaded from the
	source; on failure (incl. timeouts) the **draft is kept** and the list is reloaded before the user may retry, so a
	comment that was created despite the error becomes visible (no duplicate).
* Closing the editor with a non-empty draft asks for confirmation (like unsaved field changes).
* Pending cards (outbox, not yet created in the source) have no discussion; the section is disabled.
* Read-only boards show the discussion but cannot add comments.

## 5. Requirements

### 5.1 Data safety (mandatory, fast-forward scope)

| # | Requirement |
| --- | --- |
| DS-1 | Comments are never part of an entity write: no full-entity update, field update or mass update can create, change or delete a comment. |
| DS-2 | The discussion API is append-only (no edit, no delete). |
| DS-3 | Read errors are propagated as exceptions; an empty array always means "no comments". |
| DS-4 | Moves between sources (`RoutingWorkItemRepository`, DR6) are rejected if the card has comments. The check is fail-safe: if the discussion cannot be read (error, not supported), the move is rejected as well. |
| DS-5 | `AddComment` is never retried automatically (neither connector, decorator nor UI); the UI reloads the discussion after an uncertain outcome before a retry is possible. |
| DS-6 | FileBased: comments are stored in a separate sidecar file, written atomically (temp + replace) under the repository lock; entity writes never touch it. |
| DS-7 | Writes to the discussion respect the board: read-only boards reject `AddComment`; scope decorators reject keys outside their scope. |
| DS-8 | After `AddComment` the card is reloaded (its revision may have changed, see S-2), so a subsequent save of the card editor does not work on a stale copy (interplay with [epic-concurrency-and-revisions.md](epic-concurrency-and-revisions.md)). |
| DS-9 | The user's draft is never lost by the UI (kept on error, confirmation on close). |
| DS-10 | Comment text is validated before sending: not empty / whitespace, not longer than `MaxCommentLength`. |
| DS-11 | Rich text (4.2): content is never dropped by sanitizing / converting - text, links and images survive every display and save of comments and multiline fields; only active content (scripts etc.) and pure formatting may be removed. |
| DS-12 | No silent image handling: pasted binary images are blocked with a hint; existing image sources are preserved byte-identically. |

### 5.2 Functional

| # | Requirement |
| --- | --- |
| DF-1 | `IWorkItemRepository` offers `GetDiscussionCapabilities`, `GetComments`, `AddComment` (section 4.1). |
| DF-2 | Azure DevOps (primary), GitHub (single + multi repository), Trello, FileBased and InMemory implement read + add. |
| DF-3 | Exchange Online Tasks reports no support (capabilities `false`, `NotSupportedException`). |
| DF-4 | All decorators forward the calls correctly (routing by `Origin`). |
| DF-5 | GitHub: internal marker comments of the connector (priority, Q13) are never returned and can never be created via `AddComment`. |
| DF-6 | Card editor section "Discussion" as described in 4.3. |
| DF-7 | Connector docs (`doc/connectors/*.md`) list the required token scopes for comments. |
| DF-8 | Rich text policy 4.2 implemented once in `richTextEditor.ts` and used for comments and `BodyContent`. Known gaps of the current implementation: markdown images are not rendered in the preview; `droppedHtmlTags` removes `textarea` / `select` / `button` / `input` / `form` incl. their content; media elements (`video`, `audio`, `source`, `picture`, inline `svg`) lose their source. |

### 5.3 Tests

* Contract / decorator tests with the InMemory repository: forwarding, routing by origin, scope rejection, read-only.
* Move guard: move rejected with comments, rejected when the discussion cannot be read, allowed without comments.
* FileBased: entity update does not touch the sidecar; concurrent add; corrupt sidecar -> exception (not empty list).
* Azure DevOps / GitHub / Trello: mapping tests on recorded JSON (no live calls in unit tests); one manual live check
	per connector on an uncritical item.
* Rich text: round-trip tests of the sanitizer with real samples (Azure DevOps body with attachment images, mentions,
	styled tables; GitHub body with user-content images; `data:image` urls; unknown / media / form elements): no text,
	link or image source may be lost; scripts and event handlers must be gone.

## 6. Spikes (to verify before / during implementation)

| # | Spike |
| --- | --- |
| S-1 | Azure DevOps: does `POST .../comments` support `format=markdown` in `7.1-preview.4` reliably, and what is the maximum comment length? |
| S-2 | Azure DevOps: does adding a comment increase `System.Rev` / `System.ChangedDate` (relevant for DS-8 and the concurrency epic)? Same question for GitHub `updated_at` and Trello `dateLastActivity`. |
| S-3 | Azure DevOps: behavior for items of another project than the configured `ProjectName` (project segment from `System.TeamProject`). |
| S-4 | Images in the body editor today: what happens on paste / drop in the WYSIWYG editor, and do Azure DevOps attachment images and GitHub user-content images survive an edit + save unchanged? |

## 7. Decisions

Q-D1..Q-D8 refer to the questions of the first draft, answered on 2026-12-17.

| # | Decision |
| --- | --- |
| DD1 | Q-D1: the discussion API is added to `IWorkItemRepository` itself (not an optional side interface), so the compiler enforces forwarding in every decorator and UJMW exposes it on the existing board route. Breaking change of the contract package -> breaking version step (pre-1.0: **0.4.0**). |
| DD2 | Append-only in v1: read + add, no edit / delete. |
| DD3 | Comments are never part of `WorkItem`; `LinkedItem` `SystemData` / `"UserComments"` is not used for them. |
| DD4 | Q-D5: one rich text policy (4.2) for comments and multiline fields: markdown + simple HTML with the same feature set; scripts are removed immediately; unsupported HTML may lose its formatting but never its content; embedded images are preserved. |
| DD5 | Comments are written in the native format of the source (`PreferredTextMimetype`); `text/plain` is always accepted; no lossy conversion in connectors. |
| DD6 | Q-D3: no paging in v1. `GetComments` returns all comments (connectors page internally) up to a documented safety cap of the 1000 newest comments per item. |
| DD7 | Q-D6: FileBased keeps comments in the sidecar file and deletes it together with the card. Not inside the card file: unknown JSON members of the card file would be picked up by `AdditionalFields` (`SmartExtensionBag`) and could be written back stale by a full-entity update. |
| DD8 | Q-D7: comments only for persisted cards (not for new / pending outbox cards). |
| DD9 | Q-D2: comments are written with the identity of the connector token for now (also on shared hosts) - see section 8. |
| DD10 | Q-D4: no comment count badge in this epic - see section 8. |
| DD11 | Q-D8: only the comments API; the change history (`System.History`, audit trail) is a different topic and architecturally a separate channel - see section 8. |

## 8. Later (noted, not part of this epic)

| # | Topic |
| --- | --- |
| L-1 | Authorship on shared hosts: once authentication exists, mark comments with the real board user (e.g. prefix "via Universal Board, user X" or per-user tokens). |
| L-2 | Paging of comments in the contract (replaces the safety cap of DD6). |
| L-3 | Comment count badge on cards (ADO `System.CommentCount`, GitHub `comments`, Trello `badges.comments`). |
| L-4 | Change history / audit trail as its own channel (not via the discussion API). |
| L-5 | Editing / deleting own comments, mentions, image upload (comments and bodies). |

## 9. Iteration Plan (fast-forward)

1. Contract (types, interface members, `WorkItem.cs` documentation, major version), InMemory + FileBased, all
	 decorators, move guard DS-4, tests.
2. Azure DevOps connector incl. spikes S-1..S-3 (primary target), live check.
3. GitHub (single + multi repository), Trello, Exchange stub (`NotSupportedException`).
4. Rich text policy (4.2) in `richTextEditor.ts` incl. spike S-4 and round-trip tests (also fixes the body editor).
5. Board UI: Discussion section in the card editor (4.3), DS-8 reload, draft protection.
6. Connector docs (token scopes), backlog update.

## 10. Implementation Status (2026-12-17)

All steps of section 9 are implemented; the live checks per connector (S-1..S-3 incl. `order=desc` / `format` of the
Azure DevOps comments API, JSON body of the Trello comment POST) are done manually by the product owner.

* **Contract:** `WorkItemComment`, `WorkItemDiscussionCapabilities`, helper `WorkItemDiscussion` (validation,
	`Combine` of the capabilities of several sources, sorting + safety cap, plain text -> HTML), interface members in
	`IWorkItemRepository` (region *Discussion*); note in `WorkItem.LinkedItems` (DD3).
* **Connectors:** Azure DevOps (HTML preferred; project check via `System.TeamProject`; no retry of the POST),
	GitHub single + multi repository (markdown, max. 65,536), Trello (markdown, max. 16,384), FileBased (sidecar
	`{id}.comments.json`, atomic write, corrupt sidecar -> exception, never overwritten; deleted with the card),
	InMemory (comments deleted / moved with the card), Exchange Online Tasks (not supported).
* **Decorators:** board facade (read-only boards cannot add), board scope (hidden types rejected), area routing and
	origin routing (routing by `Origin`, capabilities combined: a mixed board only accepts `text/plain`).
* **DS-4 move guard** in `RoutingWorkItemRepository`: a move is rejected if the card has comments or if its
	discussion cannot be read (fail-safe).
* **DF-5:** the GitHub priority marker comment (Q13) does not exist yet; the filter has to be added together with it.
* **Board UI:** section *Discussion* in the card editor (newest comments on top, the comment editor above the list -
	the API itself delivers oldest first; lazy load, error state with retry, comment editor in the
	preferred format of the source, button disabled while sending, draft kept on errors, list reloaded after every
	attempt, confirmation when closing with a draft, board reloaded after a comment was added - DS-8). New / pending
	cards have no discussion.
* **Rich text (DF-8):** `richTextEditor.ts` keeps the content of form elements, converts media / frames into links
	to their source, inline `svg` into an image, renders markdown images, offers `renderRichText` for comments and
	blocks pasting / dropping binary images with an inline hint. Images which cannot be loaded are shown as link in
	the (read-only) comment list.
* **Tests:** `WorkItemDiscussionTests` (contract helpers, InMemory, decorators, move guard, FileBased sidecar,
	Azure DevOps mapping); the sanitizer round trip was verified once with a DOM test (no JS test project exists yet).
