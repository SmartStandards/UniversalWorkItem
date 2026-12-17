import { invokeUjmw } from "./ujmwClient";
import { BoardCatalog, BoardDescriptor, BoardFieldDefinition, FuseExpressionTree, WorkItem, WorkItemComment, WorkItemDiscussionCapabilities } from "./model";

const managementServiceUrl = "boardApi/management/";
const configurationServiceUrl = "boardApi/configuration/";
const catalogServiceUrl = "boardApi/catalog/";

/**
 * The connector types supported by the configuration UI (see ConnectorTypes on the server).
 */
export type ConnectorType = "GitHubIssues" | "AzureDevOps" | "Trello" | "FileSystem" | "Composite";

/**
 * Connector configuration as exchanged with IConnectorConfigurationService (access token and api key are write-only).
 */
export interface ConnectorConfiguration {
  boardId: string;
  title: string;
  connectorType: ConnectorType;
  owner: string;
  repositoryName: string;
  serverUrl: string;
  projectName: string;
  workItemType: string;
  externalBoardId: string;
  directoryPath: string;
  accessToken: string;
  hasAccessToken: boolean;
  removeAccessToken: boolean;
  apiKey: string;
  hasApiKey: boolean;
  isReadOnly: boolean;
  maxIssues: number;
  /** AzureDevOps: translate 'Contains' on long texts into 'CONTAINS WORDS'. */
  allowFullTextApproximation: boolean;
  /** AzureDevOps: fields which may be cleared by full-entity updates. */
  clearableFieldNames: string[] | null;
  /** Optional JSON overlay of the field schema (empty = discovered fields only). */
  fieldSchemaJson: string;
  /** Fields promoted to 'real' board fields (dropdowns, filters, card details). */
  promotedFieldNames: string[] | null;
  /** AzureDevOps: the team whose Kanban board columns are offered as field 'TeamBoard.Column' (empty = none). */
  teamName: string;
  /** Trello: how the lists are delivered - 'State' (default), 'Area' or 'TrelloList' (field 'Trello.List' only). */
  trelloListMapping: string;
  /** GitHub: work item types derived from issue labels (e.g. 'GitHub.Epic' <- label 'EPIC'); the labels are hidden from the tags. */
  classLabelMappings: GitHubClassLabelMapping[] | null;
  /** GitHub: the selected repositories ('owner/repo'); more than one (or automatic inclusion) = multi-repository board. */
  gitHubRepositories: string[] | null;
  /** GitHub: repositories which are never included automatically. */
  gitHubExcludedRepositories: string[] | null;
  /** GitHub: optional Area-root overrides per selected repository (default: owner/repo). */
  gitHubRepositoryAreaMappings: GitHubRepositoryAreaMapping[] | null;
  /** GitHub: include new repositories of the owners of the selected repositories automatically. */
  gitHubAutoIncludeRepositories: boolean;
  /** GitHub (multi-repository): 'Field' | 'Area' | 'Tag'. */
  gitHubRepositoryMapping: string;
  /** GitHub (multi-repository): issues may be moved between the repositories (GitHub issue transfer). */
  gitHubAllowRepositoryMoves: boolean;
  /** GitHub: closed issues are only loaded if updated within this number of days (0 = none, default 90). */
  gitHubClosedIssueDays: number;
  /** Work item classes (e.g. 'AzureDevOps.Epic') which are never shown on this board. */
  hiddenWorkItemClasses: string[] | null;
  /** The ever discovered work item classes of a single-source board (stable type selection; empty for multi-source boards). */
  knownWorkItemClasses: string[] | null;
  /** The meaning of tags on this board (tags without entry are plain tags). */
  tagSemantics: BoardTagSemantic[] | null;
  /** The icon of the board within the board navigation (empty = default icon). */
  iconName: string;
  /** The background color behind the white board icon (empty = derived from the board id). */
  color: string;
  /** Composite (multi-source board): the combined single-source boards. */
  sourceBoardIds: string[] | null;
  /** Composite: the source board which receives new cards (empty = the first source). */
  defaultSourceBoardId: string;
  /** Composite: cards may be moved between the sources (copy + delete). */
  allowCrossSourceMoves: boolean;
  /** Composite: the configurable origin routing (null = legacy area-root routing). */
  routingDefinition: RoutingDefinition | null;
  /** The board is not offered within the board navigation (but stays addressable, e.g. as source board). */
  isHiddenInNavigation: boolean;
  /** The ordered layout of the promoted fields (new fields: in the details, not on the card). */
  fieldLayout: BoardFieldLayoutEntry[] | null;
  /** Configured card colors per work item type (key = class). */
  workItemClassColors: BoardColorMapping[] | null;
  /** Composite: the cards are colored by their source board. */
  sourceBasedCardColors: boolean;
  /** Composite: configured card colors per source board (key = source board id). */
  sourceColors: BoardColorMapping[] | null;
  /** Board-scoped tag colors (key = tag; others: stable default color). */
  tagColors: BoardColorMapping[] | null;
}

/**
 * GitHub: a work item type which is derived from issue labels (the first label is written when the type is set).
 */
export interface GitHubClassLabelMapping {
  workItemClass: string;
  labels: string[];
}

export interface GitHubRepositoryAreaMapping {
  repository: string;
  areaRoot: string;
}

/**
 * Where a promoted field is shown (see BoardFieldLayoutEntry on the server).
 */
export interface BoardFieldLayoutEntry {
  fieldName: string;
  showInColumns: boolean;
  showInDetails: boolean;
  showOnCard: boolean;
  /** Only effective with showInColumns and showOnCard: hidden on the card while the field is a column / group dimension. */
  autoHide: boolean;
}

/**
 * Creates the layout entry of a newly promoted field: shown in the details, but not on the card.
 */
export function createFieldLayoutEntry(fieldName: string): BoardFieldLayoutEntry {
  return { fieldName: fieldName, showInColumns: true, showInDetails: true, showOnCard: false, autoHide: false };
}

export interface BoardColorMapping {
  key: string;
  color: string;
}

/**
 * One explicit row of a routing table (see doc/epics/epic-origin-routing.md).
 */
export interface RoutingRow {
  routingKey: string;
  sourceBoardId: string;
  bindingFilter: string;
  displayOverride: string;
}

/**
 * The wildcard row of a routing table (catches all otherwise unmatched cards of one source).
 */
export interface RoutingWildcardRow {
  isEnabled: boolean;
  sourceBoardId: string;
  bindingFilter: string;
  displayOverride: string;
}

/**
 * The result of a (live) routing table validation: errors block saving, warnings only hint at ambiguities.
 */
export interface RoutingValidationResult {
  errors: string[];
  warnings: string[];
}

/**
 * The routing field of a board together with its routing table.
 */
export interface RoutingDefinition {
  fieldName: string;
  mode: string;
  rows: RoutingRow[] | null;
  wildcardRow: RoutingWildcardRow | null;
  configurationVersion: number;
}

/** Well-known tag meanings (see BoardTagSemantics on the server). */
export const TagSemanticKinds = ["Tag", "ConcernArea", "State", "SubState", "HighPriorityIndicator", "LowPriorityIndicator"];

export interface BoardTagSemantic {
  tag: string;
  semantic: string;
  value: string;
}

/**
 * AzureDevOps: the teams of the project of the given (unsaved) settings.
 */
export async function getTeams(configuration: ConnectorConfiguration): Promise<string[]> {
  const teams = await invokeUjmw<string[] | null>(configurationServiceUrl, "GetTeams", { configuration: configuration });
  return teams || [];
}

/**
 * GitHub: a repository which is visible to the access token.
 */
export interface GitHubRepositoryInfo {
  fullName: string;
  owner: string;
  name: string;
  /** '{name} ({owner})' - the name of the repository on the board. */
  label: string;
  isPrivate: boolean;
  isArchived: boolean;
  isFork: boolean;
}

/**
 * GitHub: the repositories visible to the token of the given (unsaved) settings (incl. private ones).
 */
export async function getGitHubRepositories(configuration: ConnectorConfiguration): Promise<GitHubRepositoryInfo[]> {
  const repositories = await invokeUjmw<GitHubRepositoryInfo[] | null>(configurationServiceUrl, "GetGitHubRepositories", { configuration: configuration });
  return repositories || [];
}

/**
 * Trello: a board which is accessible with the checked credentials.
 */
export interface TrelloBoardInfo {
  id: string;
  shortLink: string;
  name: string;
  url: string;
  workspaceName: string;
}

/**
 * Trello: the result of the credential check (member + boards, or the diagnosis with hints).
 */
export interface TrelloCredentialCheckResult {
  success: boolean;
  message: string;
  hints: string[];
  memberUserName: string;
  memberFullName: string;
  boards: TrelloBoardInfo[];
}

/**
 * Trello: the url of the authorization page for the API key of the given (unsaved) settings. Without 'returnUrl'
 * Trello shows the token to be copied; with 'returnUrl' (needs an 'Allowed origin') it redirects to it with '#token=...'.
 */
export async function getTrelloAuthorizeUrl(configuration: ConnectorConfiguration, returnUrl: string): Promise<string> {
  return await invokeUjmw<string>(configurationServiceUrl, "GetTrelloAuthorizeUrl", { configuration: configuration, returnUrl: returnUrl });
}

/**
 * Trello: verifies API key and token of the given (unsaved) settings (no board required).
 */
export async function checkTrelloCredentials(configuration: ConnectorConfiguration): Promise<TrelloCredentialCheckResult> {
  const result = await invokeUjmw<TrelloCredentialCheckResult>(configurationServiceUrl, "CheckTrelloCredentials", { configuration: configuration });
  result.hints = result.hints || [];
  result.boards = result.boards || [];
  return result;
}

/**
 * The available work item classes of the given (unsaved) settings - stable per board; multi-source boards: the union
 * of the selected source boards without the classes hidden there.
 */
export async function getWorkItemClasses(configuration: ConnectorConfiguration): Promise<string[]> {
  const classes = await invokeUjmw<string[] | null>(configurationServiceUrl, "GetWorkItemClasses", { configuration: configuration });
  return classes || [];
}

export async function getConnectorConfigurations(): Promise<ConnectorConfiguration[]> {
  const configurations = await invokeUjmw<ConnectorConfiguration[] | null>(configurationServiceUrl, "GetConnectorConfigurations", {});
  return configurations || [];
}

/**
 * Validates an unsaved routing table on the server (nothing is saved).
 */
export async function validateRoutingDefinition(routingDefinition: RoutingDefinition, sourceBoardIds: string[]): Promise<RoutingValidationResult> {
  const result = await invokeUjmw<RoutingValidationResult | null>(
    configurationServiceUrl, "ValidateRoutingDefinition", { routingDefinition: routingDefinition, sourceBoardIds: sourceBoardIds }
  );
  if (!result) {
    return { errors: [], warnings: [] };
  }
  return { errors: result.errors || [], warnings: result.warnings || [] };
}

/**
 * Returns an empty string on success, otherwise the error message.
 */
export async function testConnectorConfiguration(configuration: ConnectorConfiguration): Promise<string> {
  const message = await invokeUjmw<string | null>(configurationServiceUrl, "TestConnectorConfiguration", { configuration: configuration });
  return message || "";
}

/**
 * Returns the board id of the saved configuration.
 */
export async function saveConnectorConfiguration(configuration: ConnectorConfiguration): Promise<string> {
  const boardId = await invokeUjmw<string | null>(configurationServiceUrl, "SaveConnectorConfiguration", { configuration: configuration });
  return boardId || "";
}

export async function deleteConnectorConfiguration(boardId: string): Promise<boolean> {
  const deleted = await invokeUjmw<boolean | null>(configurationServiceUrl, "DeleteConnectorConfiguration", { boardId: boardId });
  return deleted === true;
}

export async function moveConnectorConfiguration(boardId: string, direction: number): Promise<boolean> {
  const moved = await invokeUjmw<boolean | null>(configurationServiceUrl, "MoveConnectorConfiguration", { boardId: boardId, direction: direction });
  return moved === true;
}

/**
 * Discovers the fields of the connected system and returns them as field schema JSON (template for an own overlay).
 */
export async function discoverFieldSchema(configuration: ConnectorConfiguration): Promise<string> {
  const json = await invokeUjmw<string | null>(configurationServiceUrl, "DiscoverFieldSchema", { configuration: configuration });
  return json || "";
}

/**
 * Returns the effective fields (discovered + overlay, 'isPromoted' according to the given settings).
 */
export async function getFieldDefinitions(configuration: ConnectorConfiguration): Promise<BoardFieldDefinition[]> {
  const fields = await invokeUjmw<BoardFieldDefinition[] | null>(configurationServiceUrl, "GetFieldDefinitions", { configuration: configuration });
  return fields || [];
}

function getWorkItemServiceUrl(boardId: string): string {
  return "boardApi/workItems/" + encodeURIComponent(boardId) + "/";
}

/**
 * IBoardCatalogService.GetBoardCatalog(): the known areas / persons / tags / work item types and the color rules.
 */
export async function getBoardCatalog(boardId: string, refresh: boolean = false): Promise<BoardCatalog | null> {
  return await invokeUjmw<BoardCatalog | null>(catalogServiceUrl, "GetBoardCatalog", { boardId: boardId, refresh: refresh });
}

/**
 * IBoardManagementService.GetBoards()
 */
export async function getBoards(): Promise<BoardDescriptor[]> {
  const boards = await invokeUjmw<BoardDescriptor[] | null>(managementServiceUrl, "GetBoards", {});
  return boards || [];
}

/** The virtual board field whose values (board columns) are stored by the board itself (BoardMetadataStore). */
export const BoardRoutingFieldName = "Board.RoutingKey";

/**
 * IBoardManagementService.AddRoutingKey(): adds an (empty) board column. Returns false if it already exists.
 */
export async function addRoutingKey(boardId: string, routingKey: string): Promise<boolean> {
  const added = await invokeUjmw<boolean | null>(managementServiceUrl, "AddRoutingKey", { boardId: boardId, routingKey: routingKey });
  return added === true;
}

/**
 * IBoardManagementService.RemoveRoutingKey(): removes the placeholder of a board column (it disappears once it is empty).
 */
export async function removeRoutingKey(boardId: string, routingKey: string): Promise<boolean> {
  const removed = await invokeUjmw<boolean | null>(managementServiceUrl, "RemoveRoutingKey", { boardId: boardId, routingKey: routingKey });
  return removed === true;
}

/**
 * IBoardManagementService.RenameRoutingKey(): renames a board column (including the assignments of its cards).
 */
export async function renameRoutingKey(boardId: string, oldRoutingKey: string, newRoutingKey: string): Promise<number> {
  const count = await invokeUjmw<number | null>(managementServiceUrl, "RenameRoutingKey", {
    boardId: boardId,
    oldRoutingKey: oldRoutingKey,
    newRoutingKey: newRoutingKey
  });
  return count || 0;
}

/**
 * IWorkItemRepository.GetEntities() of the given board: the newest (or oldest) 'limit' cards by creation date.
 * The board itself orders the cards by the global priority. The filter is evaluated by the connector
 * (e.g. translated into WIQL for Azure DevOps); null = all cards.
 */
export async function getCards(
  boardId: string, filter: FuseExpressionTree | null = null, limit: number = 10000, newestFirst: boolean = true
): Promise<WorkItem[]> {
  let effectiveFilter: FuseExpressionTree = { matchAll: true, negate: false, predicates: [], subTree: [] };
  if (filter !== null) {
    effectiveFilter = filter;
  }
  let sortedBy = ["CreatedTimestamp"];
  if (newestFirst) {
    sortedBy = ["^CreatedTimestamp"];
  }
  const cards = await invokeUjmw<WorkItem[] | null>(getWorkItemServiceUrl(boardId), "GetEntities", {
    filter: effectiveFilter,
    sortedBy: sortedBy,
    limit: limit,
    skip: 0
  });
  return cards || [];
}

/**
 * IWorkItemRepository.TryAddEntity() of the given board. The connector assigns the key of the new card.
 * Returns the key of the new card (null, if the card could not be added).
 */
export async function addCard(boardId: string, card: Partial<WorkItem>): Promise<{ origin: string; originRelatedId: string } | null> {
  return await invokeUjmw<{ origin: string; originRelatedId: string } | null>(getWorkItemServiceUrl(boardId), "TryAddEntity", {
    entity: card
  });
}

/**
 * IWorkItemRepository.Validate() of the given board: the error messages (empty = valid).
 */
export interface CardValidationMessage {
  fieldName: string | null;
  message: string;
}

export async function validateCard(boardId: string, card: Partial<WorkItem>, isNew: boolean): Promise<CardValidationMessage[]> {
  const result = await invokeUjmw<{ messages: { severity: string; fieldName: string | null; message: string }[] | null } | null>(
    getWorkItemServiceUrl(boardId), "Validate", { item: card, isNew: isNew }
  );
  if (result === null || !result.messages) {
    return [];
  }
  return result.messages
    .filter((message) => message.severity === "Error")
    .map((message) => ({ fieldName: message.fieldName, message: message.message }));
}

/**
 * IWorkItemRepository.GetDiscussionCapabilities() of the given board.
 */
export async function getDiscussionCapabilities(boardId: string): Promise<WorkItemDiscussionCapabilities> {
  const capabilities = await invokeUjmw<WorkItemDiscussionCapabilities | null>(getWorkItemServiceUrl(boardId), "GetDiscussionCapabilities", {});
  if (capabilities === null) {
    return { canReadComments: false, canAddComments: false, preferredTextMimetype: "text/plain", acceptedTextMimetypes: ["text/plain"], maxCommentLength: 0 };
  }
  return capabilities;
}

/**
 * IWorkItemRepository.GetComments(): the discussion of the card (oldest first). Errors are thrown - an empty
 * array always means 'no comments'.
 */
export async function getComments(boardId: string, card: WorkItem): Promise<WorkItemComment[]> {
  const comments = await invokeUjmw<WorkItemComment[] | null>(getWorkItemServiceUrl(boardId), "GetComments", {
    key: { origin: card.origin, originRelatedId: card.originRelatedId }
  });
  if (comments === null) {
    throw new Error("The discussion of '" + card.origin + " #" + card.originRelatedId + "' could not be loaded (no result).");
  }
  return comments;
}

/**
 * IWorkItemRepository.AddComment(): appends a comment (never retried automatically - see the epic, DS-5).
 */
export async function addComment(boardId: string, card: WorkItem, text: string, textMimetype: string): Promise<WorkItemComment | null> {
  return await invokeUjmw<WorkItemComment | null>(getWorkItemServiceUrl(boardId), "AddComment", {
    key: { origin: card.origin, originRelatedId: card.originRelatedId },
    text: text,
    textMimetype: textMimetype
  });
}

/**
 * IWorkItemRepository.TryUpdateEntityFields() of the given board.
 * The key fields (Origin, OriginRelatedId) are added automatically; 'changedFields' uses the PascalCase field names.
 * Returns the fields which were actually updated (null, if the card does not exist anymore).
 */
export async function tryUpdateCardFields(
  boardId: string,
  card: WorkItem,
  changedFields: Record<string, unknown>
): Promise<Record<string, unknown> | null> {
  const fields: Record<string, unknown> = {
    Origin: card.origin,
    OriginRelatedId: card.originRelatedId
  };
  for (const [fieldName, value] of Object.entries(changedFields)) {
    fields[fieldName] = value;
  }
  return await invokeUjmw<Record<string, unknown> | null>(getWorkItemServiceUrl(boardId), "TryUpdateEntityFields", {
    fields: fields
  });
}
