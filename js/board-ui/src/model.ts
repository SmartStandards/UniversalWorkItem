export interface BoardSource {
  /** Root segment of 'ConcernArea' including the leading slash, e.g. '/repo-alpha'. */
  areaRoot: string;
  origin: string;
}

/**
 * A DIRECTED transition (explicitly enabled in the backend) which allows moving cards between origins.
 */
export interface OriginTransition {
  sourceOrigin: string;
  targetOrigin: string;
}

/**
 * An additional (non-universal) field of the cards of a board, e.g. an Azure DevOps custom field.
 * Discovered from the connected system and/or declared via the field schema overlay of the connector configuration.
 */
export interface BoardFieldDefinition {
  /** Name of the field within the card (e.g. 'Custom.Severity'); also used for writing it. */
  fieldName: string;
  label: string;
  /** string | integer | double | boolean | dateTime | treePath | identity | html | plainText | other */
  fieldType: string;
  isWritable: boolean;
  isGroupable: boolean;
  /** True, if the field was promoted to a 'real' board field (dropdowns, filters, card details). */
  isPromoted: boolean;
  /** Allowed values in display order (empty = free values). */
  allowedValues: string[] | null;
}

export interface BoardDescriptor {
  boardId: string;
  title: string;
  isReadOnly: boolean;
  sources: BoardSource[] | null;
  allowedOriginTransitions: OriginTransition[] | null;
  /** Additional (custom) fields which can be used as column / sub-column / group dimension. */
  fields: BoardFieldDefinition[] | null;
  /** The fields which are searched by the full-text search (server-approved, connector-aware). */
  fullTextFieldNames: string[] | null;
  /** The icon of the board within the board navigation (empty = default icon). */
  iconName: string | null;
  /** The background color behind the white board icon (empty = derived from the board id). */
  color: string | null;
  /** The board is not offered within the board navigation (but stays addressable by id). */
  isHiddenInNavigation: boolean;
  /** The name of the virtual routing field (routing table boards, empty = legacy routing). */
  routingFieldName: string | null;
}

/**
 * Wire shape of a FUSE 'FieldPredicate'. NOTE: FUSE uses '>=' for 'Contains' and '<=' for 'SubstringOf'.
 */
export interface FusePredicate {
  fieldName: string;
  operator: string;
  value: unknown;
  valueSerialized: string;
}

/**
 * Wire shape of a FUSE 'ExpressionTree' (an empty tree matches everything).
 */
export interface FuseExpressionTree {
  matchAll: boolean;
  negate: boolean;
  predicates: FusePredicate[];
  subTree: FuseExpressionTree[];
}

/** The FUSE operator constants (see System.Data.Fuse.FieldOperators). */
export const FuseOperators = {
  equal: "==",
  notEqual: "!=",
  less: "<",
  greater: ">",
  contains: ">=",
  in: "in"
} as const;

/**
 * The (camelCase normalized) wire shape of 'Collaboration.WorkTracking.WorkItem'.
 * Additional fields are flattened onto the root level.
 */
export interface WorkItem {
  origin: string;
  originRelatedId: string;
  title: string;
  concernArea: string;
  progressState: string;
  manualReorderedPriority: number;
  assignedTo: string;
  tags: string[] | null;
  /** Work item type, e.g. 'AzureDevOps.Bug'. */
  class?: string;
  bodyContent?: string;
  /** 'text/plain' | 'text/html' | 'text/markdown' (delivered by the connector). */
  bodyContentMimetype?: string;
  [fieldName: string]: unknown;
}

/**
 * A known value of a catalog (area, person, tag, work item type) - see IBoardCatalogService.
 */
export interface BoardCatalogEntry {
  value: string;
  /** Display text (empty = value). */
  label: string;
  /** '#RRGGBB' or empty. */
  color: string;
  description: string;
}

/**
 * A card color rule: the first matching rule (field / operator / value) wins.
 */
export interface BoardColorRule {
  fieldName: string;
  /** '=' | 'contains' | 'startsWith' */
  operator: string;
  value: string;
  color: string;
}

/**
 * The catalogs of the known values of a board and its color rules (delivered by the backend).
 */
export interface BoardCatalog {
  areas: BoardCatalogEntry[] | null;
  persons: BoardCatalogEntry[] | null;
  tags: BoardCatalogEntry[] | null;
  workItemClasses: BoardCatalogEntry[] | null;
  cardColorRules: BoardColorRule[] | null;
}

/**
 * Well-known root states of 'WorkItem.ProgressState' in board order.
 */
export const RootStates: readonly string[] = ["New", "Suspended", "Working", "Done", "Discontinued"];

/**
 * 'Working.Implementation' -> 'Working'
 */
export function getRootState(progressState: string | null | undefined): string {
  if (!progressState) {
    return "New";
  }
  const separatorIndex = progressState.indexOf(".");
  if (separatorIndex < 0) {
    return progressState;
  }
  return progressState.substring(0, separatorIndex);
}

/**
 * 'Working.Implementation' -> 'Implementation' (the UI displays only the sub-state name).
 */
export function getSubStateLabel(progressState: string | null | undefined): string {
  if (!progressState) {
    return "New";
  }
  const separatorIndex = progressState.lastIndexOf(".");
  if (separatorIndex < 0) {
    return progressState;
  }
  return progressState.substring(separatorIndex + 1);
}

/**
 * '/repo-alpha/ui/forms' -> '/repo-alpha' (MVP rule D14: the root segment represents the source repository).
 */
export function getAreaRoot(area: string | null | undefined): string {
  const trimmed = (area || "").replace(/^\/+|\/+$/g, "");
  if (trimmed.length === 0) {
    return "/";
  }
  const separatorIndex = trimmed.indexOf("/");
  if (separatorIndex < 0) {
    return "/" + trimmed;
  }
  return "/" + trimmed.substring(0, separatorIndex);
}
