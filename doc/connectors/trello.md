# Trello Connector - Authorization and Setup

## Abstract

The Trello connector (`TrelloWorkItemRepository`) needs **two** values for every REST call:

| Value | Where it comes from | Secret? |
|---|---|---|
| **API key** (32 hex characters) | A Power-Up of the user: https://trello.com/power-ups/admin > Power-Up > tab *API key* (f618b23d8baca2498bc6a44035a32390) | no (public by design) |
| **Token** (usually `ATTA...`) | The user authorizes the key on `https://trello.com/1/authorize?key=<API key>&...` | yes |

A token is **bound to the key it was authorized for**. Using a token with another key results in
`401 invalid app token`. Typical mistakes (all produce this error):

* the **Secret** of the Power-Up was entered as token - it is only used to sign OAuth 1.0 requests and is not needed,
* an **Atlassian account API token** (`ATATT...`, id.atlassian.com) was entered - it does not work for the Trello REST API,
* the token was created for another Power-Up / key.

*Allowed origins* of the key are only relevant for redirect / popup flows (`return_url`); the server-side REST calls of
the connector do not need them. Reference: https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/

## Setup within the board UI

**Connectors > Add board > Trello**, tab *Connection*. The tab contains a step-by-step guide:

1. Create a Power-Up (once, reusable for all boards): name, workspace, required contact fields; the *Iframe connector URL* stays empty.
2. The board pre-fills the documented public UWI Power-Up API key; replace it if using your own Power-Up. Never enter the *Secret*.
3. Click **Authorize at Trello**: the authorization page opens (desktop app: in the default browser), the user clicks
   *Allow* and pastes the shown token into **Token**. The token is requested without expiration, scope `read,write`
   (`read` for read-only boards), application name `UWI Board` (shown in Trello > Settings > Applications).
4. Click **Check credentials**: shows the account and loads the open boards of the account into a selection; choosing
   a board fills **Trello board**. If the check fails, concrete hints are shown (Secret entered, Atlassian token,
   token of another key, wrong key, revoked token).
5. Save.

### Automatic token transfer (web host only)

On an http(s) origin (`UWIboard.AspNetCore`) the button **Authorize + transfer** is offered. It passes
`return_url=<mount path>/trelloAuthCallback.html` and `callback_method=fragment`; Trello redirects to this page with
`#token=...`, the page hands the token to the configuration dialog (`BroadcastChannel` `uwi-trello-auth`, fallback
`window.opener.postMessage`) and closes itself. Trello only redirects if the origin of the board UI is listed in the
*Allowed origins* of the key - the guide shows the origin with a copy button.

The desktop app (`app://local`) cannot receive redirects; there the token is always copied manually. The desktop shell
opens all http(s) navigations (authorization page, links in cards) in the default browser.

## Discussion (comments)

The card editor shows the comments of the card (`commentCard` actions) and can append comments (no edit, no
delete) - see `doc/epics/epic-work-item-discussion.md`.

* Reading needs a token with scope `read`, adding comments scope `read,write` (as requested by the setup above).
  Comments are created in the name of the token owner.
* Comments are markdown, max. 16,384 characters; at most 1000 comments are loaded; adding is never retried
  automatically (no duplicates).

## Server side

* `IConnectorConfigurationService.GetTrelloAuthorizeUrl(configuration, returnUrl)` - builds the authorization url
  (uses the entered or the stored API key).
* `IConnectorConfigurationService.CheckTrelloCredentials(configuration)` - checks key + token without a board
  (`members/me`, `members/me/organizations`, `members/me/boards`) and returns member, boards and hints.
* Both are implemented by `TrelloAuthorization` in the connector; `TrelloApiException` keeps the http status and the
  plain Trello message, and appends a short hint for `invalid app token`, `invalid key` and `invalid token` to its
  message (also shown when a board fails to load).

## Lists and custom fields

### Additional fields

| Field | Content | Writable |
|---|---|---|
| `Trello.List` (label *Trello list*) | Name of the list containing the card; the allowed values are the open lists in board order | yes - moves the card (a missing list is created) |
| `Trello.Custom.<name>` | One field per custom field of the board: `text` = string, `number` = double, `date` = DateTime, `checkbox` = bool, `list` = option text (allowed values = options) | yes - empty values clear the field |

The fields are discovered automatically (`TrelloWorkItemRepository.GetFieldDefinitions`) and have to be **promoted**
(tab *Fields*) to be shown on the cards and offered as *Columns* / *Sub-columns* / *Group by*. Cards in archived lists
are not loaded (Trello does not show them either).

### List mapping (`TrelloListMapping`, tab *Connection* > *Trello lists as*)

| Mode | Trello list becomes | ProgressState | ConcernArea |
|---|---|---|---|
| `State` (default) | the state (well-known names: *Doing* = Working, *Done* = Done, ...; lists named like a state are used as they are) | from the list; changing it moves the card | label `area:...` |
| `Area` | the root of the area: `/<list>/<area label>` | *Done* if the card is marked complete (`dueComplete`), otherwise *New*; changing it sets the flag | changing the root moves the card, the rest is stored as `area:` label |
| `TrelloList` | only the field `Trello.List` | like `Area` | label `area:...` |

In all modes `Trello.List` is available, so the lists can always be used as columns. In the mode `TrelloList` the
field is **mandatory**: it is always promoted, offered as column / group and shown in the details (it cannot be
removed from the field layout; `ConnectorConfigurationService.GetMandatoryFieldNames`).
