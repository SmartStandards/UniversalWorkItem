import { invokeUjmw } from "./ujmwClient";
import { BoardCatalog, BoardDescriptor, BoardFieldDefinition, FuseExpressionTree, WorkItem } from "./model";

const managementServiceUrl = "boardApi/management/";
const configurationServiceUrl = "boardApi/configuration/";
const catalogServiceUrl = "boardApi/catalog/";

/**
 * The connector types supported by the configuration UI (see ConnectorTypes on the server).
 */
export type ConnectorType = "GitHubIssues" | "AzureDevOps" | "Trello" | "FileSystem";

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
  /** Work item classes (e.g. 'AzureDevOps.Epic') which are never shown on this board. */
  hiddenWorkItemClasses: string[] | null;
  /** The meaning of tags on this board (tags without entry are plain tags). */
  tagSemantics: BoardTagSemantic[] | null;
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

export async function getConnectorConfigurations(): Promise<ConnectorConfiguration[]> {
  const configurations = await invokeUjmw<ConnectorConfiguration[] | null>(configurationServiceUrl, "GetConnectorConfigurations", {});
  return configurations || [];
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
