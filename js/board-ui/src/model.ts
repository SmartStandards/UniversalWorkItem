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
  /** Offered as Columns / Sub-columns / Group by (promoted fields only). */
  showInColumns?: boolean;
  /** Shown in the card details (default for new fields). */
  showInDetails?: boolean;
  /** Shown on the card (default: not). */
  showOnCard?: boolean;
  /** Hidden on the card while the field is used as column / group dimension. */
  autoHide?: boolean;
  /** Position within the field layout. */
  displayOrder?: number;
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
  /** The board still loads data in the background (field metadata, slow sources) - the UI fetches it again later. */
  isLoadingInBackground?: boolean;
  /** The name of the virtual routing field (routing table boards, empty = legacy routing). */
  routingFieldName: string | null;
  /** The fields which decide in which store a new card is persisted (highlighted on top of the create dialog). */
  storageFieldNames?: string[] | null;
  /** The complete, ordered field layout (standard fields with reserved names like '$State' and promoted fields). */
  fieldLayout?: FieldLayoutEntry[] | null;
}

/**
 * Where a field is shown (see BoardFieldLayoutEntry on the server).
 */
export interface FieldLayoutEntry {
  fieldName: string;
  showInColumns: boolean;
  showInDetails: boolean;
  showOnCard: boolean;
  /** Only effective with showInColumns and showOnCard: hidden on the card while the field is a column / group dimension. */
  autoHide: boolean;
}

/**
 * The universal (standard) fields of every card within the field layout (reserved names, see BoardStandardFields).
 */
export const StandardFields = {
  state: "$State",
  workItemType: "$WorkItemType",
  area: "$Area",
  assignedTo: "$AssignedTo",
  origin: "$Origin",
  tags: "$Tags"
} as const;

export const StandardFieldNames: readonly string[] = [
  StandardFields.state, StandardFields.workItemType, StandardFields.area,
  StandardFields.assignedTo, StandardFields.origin, StandardFields.tags
];

export const StandardFieldLabels: Record<string, string> = {
  "$State": "State",
  "$WorkItemType": "Work item type",
  "$Area": "Area",
  "$AssignedTo": "Assigned to",
  "$Origin": "Origin",
  "$Tags": "Tags"
};

export function isStandardFieldName(fieldName: string): boolean {
  return fieldName.indexOf("$") === 0;
}

/** True, if the standard field can be used as column / group dimension (all except the tags). */
export function isStandardFieldGroupable(fieldName: string): boolean {
  return fieldName.toLowerCase() !== StandardFields.tags.toLowerCase();
}

/**
 * The default layout entry of a standard field (the state is not shown on the card by default - the column shows it).
 */
export function createStandardFieldLayoutEntry(fieldName: string): FieldLayoutEntry {
  const onCard =
    fieldName === StandardFields.workItemType || fieldName === StandardFields.area ||
    fieldName === StandardFields.assignedTo || fieldName === StandardFields.tags;
  return {
    fieldName: fieldName,
    showInColumns: isStandardFieldGroupable(fieldName),
    showInDetails: true,
    showOnCard: onCard,
    autoHide: false
  };
}

/**
 * Completes a layout with the (fixed) standard fields: missing ones are inserted at the top, the fixed flags are enforced.
 */
export function completeFieldLayout(layout: FieldLayoutEntry[] | null | undefined): FieldLayoutEntry[] {
  const result: FieldLayoutEntry[] = [];
  const seen = new Set<string>();
  for (const entry of layout || []) {
    if (!entry || !entry.fieldName) {
      continue;
    }
    let fieldName = entry.fieldName.trim();
    if (isStandardFieldName(fieldName)) {
      const known = StandardFieldNames.find((candidate) => candidate.toLowerCase() === fieldName.toLowerCase());
      if (known === undefined) {
        continue;
      }
      fieldName = known;
    }
    if (seen.has(fieldName.toLowerCase())) {
      continue;
    }
    seen.add(fieldName.toLowerCase());
    const copy: FieldLayoutEntry = { ...entry, fieldName: fieldName };
    if (isStandardFieldName(fieldName)) {
      copy.showInColumns = isStandardFieldGroupable(fieldName);
      copy.showInDetails = true;
    }
    if (!copy.showInColumns || !copy.showOnCard) {
      copy.autoHide = false;
    }
    result.push(copy);
  }
  const missing: FieldLayoutEntry[] = [];
  for (const fieldName of StandardFieldNames) {
    if (!seen.has(fieldName.toLowerCase())) {
      missing.push(createStandardFieldLayoutEntry(fieldName));
    }
  }
  return missing.concat(result);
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
  /** UI only: the card is not (completely) synchronized yet - see pendingCards.ts. */
  clientSyncState?: "sending" | "syncing" | "offline" | "failed";
  /** UI only: the id of the outbox entry of a pending card. */
  clientLocalId?: string;
  /** UI only: the last error of a pending card. */
  clientSyncError?: string;
  [fieldName: string]: unknown;
}

/**
 * One comment of the discussion of a work item ('Collaboration.WorkTracking.WorkItemComment').
 */
export interface WorkItemComment {
  commentId: string;
  text: string;
  /** 'text/plain' | 'text/html' | 'text/markdown'. */
  textMimetype: string;
  createdBy: string;
  createdTimestamp: string;
  /** Only set if the comment was edited after its creation. */
  modifiedTimestamp: string | null;
}

/**
 * What the discussion of a board supports ('Collaboration.WorkTracking.WorkItemDiscussionCapabilities').
 */
export interface WorkItemDiscussionCapabilities {
  canReadComments: boolean;
  canAddComments: boolean;
  preferredTextMimetype: string;
  acceptedTextMimetypes: string[] | null;
  /** 0 = unknown / unlimited. */
  maxCommentLength: number;
}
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
