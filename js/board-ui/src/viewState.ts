import {
  BoardFieldDefinition, FieldLayoutEntry, WorkItem, RootStates, completeFieldLayout, getAreaRoot, getRootState,
  getSubStateLabel, isStandardFieldName
} from "./model";
import { getClassLabel } from "./catalog";

/**
 * 'status' = the full (detailed) state of a card, 'statusCategory' = only its root state (New, Working, Done, ...).
 */
export type BuiltInDimension = "none" | "status" | "statusCategory" | "workItemType" | "areaRoot" | "area" | "assignedTo" | "origin";

/** Default number of cards which are loaded per board. */
export const DefaultCardLimit = 10000;

/**
 * A built-in dimension or an additional field of the board ('field:' + field name, e.g. 'field:Custom.Severity').
 */
export type Dimension = BuiltInDimension | `field:${string}`;

export const FieldDimensionPrefix = "field:";

/** Label of the column/group of cards which have no value in a field dimension. */
export const EmptyFieldLabel = "(empty)";

export type GroupingMode = "crossColumn" | "withinColumn";

/**
 * The (not yet persisted) view of a board. It will be persisted via IBoardManagementService (backlog I3).
 */
export interface ViewState {
  /** Dimension of the first column level. */
  columns: Dimension;
  /** Dimension of the second column level ('none' = no sub-columns). */
  secondLevel: Dimension;
  groupBy: Dimension;
  groupingMode: GroupingMode;
  /** Columns which are narrowed to a slim strip (only showing counts). */
  collapsedColumns: Set<string>;
  /** Columns whose sub-column split deviates from the default (area sub-columns are merged by default, all others split). */
  toggledSplits: Set<string>;
  /** Area columns which are drilled down into their sub-areas (default: not drilled down). */
  expandedAreas: Set<string>;
  collapsedGroups: Set<string>;
  /** User-defined order of the column values per dimension (values not listed follow in their default order). */
  columnOrders: Record<string, string[]>;
  /** Maximum number of cards which are loaded. */
  cardLimit: number;
  /** True = the newest cards are loaded (default), false = the oldest ones. */
  newestFirst: boolean;
  /** Permanently hidden column values (key: dimension + '=' + value, see getHiddenColumnKey). */
  hiddenColumns: Set<string>;
  /** True = hidden columns are displayed anyway (dimmed). */
  showHiddenColumns: boolean;
  /** Optional per-dimension display labels for unknown, empty, or unassigned values. */
  emptyValueLabels: Record<string, string>;
}

/**
 * The key of a hidden column: per dimension (field) and value - independent of the position within the column tree.
 */
export function getHiddenColumnKey(dimension: Dimension, value: string): string {
  return dimension + "=" + value;
}

export const UnassignedLabel = "(unassigned)";

export const DimensionLabels: Record<BuiltInDimension, string> = {
  none: "(none)",
  status: "State (incl. sub-states)",
  statusCategory: "State",
  workItemType: "Work item type",
  areaRoot: "Area root (source)",
  area: "Area (tree)",
  assignedTo: "Assigned to",
  origin: "Origin"
};

/** The first column level always needs a dimension ('none' is not offered). */
export const ColumnDimensionLabels: Record<Exclude<BuiltInDimension, "none">, string> = {
  status: "State (incl. sub-states)",
  statusCategory: "State",
  workItemType: "Work item type",
  areaRoot: "Area root (source)",
  area: "Area (tree)",
  assignedTo: "Assigned to",
  origin: "Origin"
};

/** The additional fields of the current board (set when the board changes). */
let currentFields: BoardFieldDefinition[] = [];

/** The complete field layout of the current board (standard fields + promoted fields, ordered). */
let currentLayout: FieldLayoutEntry[] = completeFieldLayout([]);

export function setFieldDefinitions(fields: BoardFieldDefinition[] | null | undefined): void {
  currentFields = (fields || []).filter((field) => field && field.fieldName);
}

export function setFieldLayout(layout: FieldLayoutEntry[] | null | undefined): void {
  currentLayout = completeFieldLayout(layout);
}

export function getFieldLayout(): FieldLayoutEntry[] {
  return currentLayout;
}

/** The built-in dimensions which represent a standard field. */
export const StandardFieldDimensions: Record<string, BuiltInDimension[]> = {
  "$State": ["status", "statusCategory"],
  "$WorkItemType": ["workItemType"],
  "$Area": ["areaRoot", "area"],
  "$AssignedTo": ["assignedTo"],
  "$Origin": ["origin"],
  "$Tags": []
};

/**
 * The selectable dimensions in layout order: built-in dimensions of the standard fields and groupable promoted fields
 * (promoted fields without layout entry follow at the end).
 */
export function getOrderedDimensions(): Dimension[] {
  const result: Dimension[] = [];
  const usedFields = new Set<string>();
  const groupable = getGroupableFields();
  for (const entry of currentLayout) {
    if (isStandardFieldName(entry.fieldName)) {
      for (const dimension of StandardFieldDimensions[entry.fieldName] || []) {
        result.push(dimension);
      }
      continue;
    }
    const field = groupable.find((candidate) => candidate.fieldName.toLowerCase() === entry.fieldName.toLowerCase());
    if (field !== undefined) {
      usedFields.add(field.fieldName.toLowerCase());
      result.push(toFieldDimension(field.fieldName));
    }
  }
  for (const field of groupable) {
    if (!usedFields.has(field.fieldName.toLowerCase())) {
      result.push(toFieldDimension(field.fieldName));
    }
  }
  return result;
}

/** The standard fields (reserved layout names) which are shown on the cards of the view, in layout order. */
export function getCardStandardFields(view: ViewState): string[] {
  return currentLayout
    .filter((entry) => isStandardFieldName(entry.fieldName) && isStandardFieldOnCard(entry.fieldName, view))
    .map((entry) => entry.fieldName);
}

/**
 * True, if the standard field is shown on the cards of the view
 * while one of their dimensions is used as column / sub-column / group dimension).
 */
export function isStandardFieldOnCard(fieldName: string, view: ViewState): boolean {
  const entry = currentLayout.find((candidate) => candidate.fieldName === fieldName);
  if (entry === undefined || !entry.showOnCard) {
    return false;
  }
  if (entry.autoHide && entry.showInColumns) {
    for (const dimension of StandardFieldDimensions[fieldName] || []) {
      if (view.columns === dimension || view.secondLevel === dimension || view.groupBy === dimension) {
        return false;
      }
    }
  }
  return true;
}

/** The additional fields of the current board which were promoted to "real" UI fields (per connector configuration). */
export function getPromotedFields(): BoardFieldDefinition[] {
  return currentFields
    .filter((field) => field.isPromoted)
    .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
}

/** The promoted additional fields of the current board which can be used as dimension. */
export function getGroupableFields(): BoardFieldDefinition[] {
  return getPromotedFields().filter((field) => field.isGroupable && field.showInColumns !== false);
}

/** The promoted fields which are shown in the card details (missing flag = shown, the default of new fields). */
export function getDetailFields(): BoardFieldDefinition[] {
  return getPromotedFields().filter((field) => field.showInDetails !== false);
}

/**
 * The promoted fields which are shown on the cards (missing flag = not shown, the default of new fields).
 * Auto-hide fields are omitted while they are used as column / sub-column / group dimension of the view.
 */
export function getCardFields(view: ViewState): BoardFieldDefinition[] {
  return getPromotedFields().filter((field) => {
    if (field.showOnCard !== true) {
      return false;
    }
    if (field.autoHide === true && field.showInColumns !== false) {
      const dimension = toFieldDimension(field.fieldName);
      if (view.columns === dimension || view.secondLevel === dimension || view.groupBy === dimension) {
        return false;
      }
    }
    return true;
  });
}

export function isFieldDimension(dimension: Dimension): dimension is `field:${string}` {
  return dimension.indexOf(FieldDimensionPrefix) === 0;
}

export function toFieldDimension(fieldName: string): Dimension {
  return `field:${fieldName}`;
}

/**
 * Returns the definition of a field dimension (undefined for built-in dimensions or unknown fields).
 */
export function getFieldDefinition(dimension: Dimension): BoardFieldDefinition | undefined {
  if (!isFieldDimension(dimension)) {
    return undefined;
  }
  const fieldName = dimension.substring(FieldDimensionPrefix.length).toLowerCase();
  return currentFields.find((field) => field.fieldName.toLowerCase() === fieldName);
}

/**
 * True, if the dimension can be offered for the current board (unknown fields are not).
 */
export function isDimensionAvailable(dimension: Dimension): boolean {
  if (!isFieldDimension(dimension)) {
    return true;
  }
  const field = getFieldDefinition(dimension);
  return field !== undefined && field.isPromoted && field.isGroupable && field.showInColumns !== false;
}

export function getDimensionLabel(dimension: Dimension): string {
  if (isFieldDimension(dimension)) {
    const field = getFieldDefinition(dimension);
    if (field === undefined) {
      return dimension.substring(FieldDimensionPrefix.length);
    }
    return field.label || field.fieldName;
  }
  return DimensionLabels[dimension];
}

/**
 * Reads an additional field of a card. The wire keys are camelCase normalized ('Custom.Severity' -> 'custom.Severity'),
 * so the lookup is case-insensitive.
 */
export function readCardField(card: WorkItem, fieldName: string): unknown {
  if (fieldName in card) {
    return card[fieldName];
  }
  const lowerName = fieldName.toLowerCase();
  for (const key of Object.keys(card)) {
    if (key.toLowerCase() === lowerName) {
      return card[key];
    }
  }
  return undefined;
}

export function formatFieldValue(value: unknown): string {
  if (value === null || value === undefined) {
    return EmptyFieldLabel;
  }
  if (typeof value === "object") {
    // e.g. identity references: prefer a readable name
    const record = value as Record<string, unknown>;
    const name = record["displayName"] || record["uniqueName"] || record["name"];
    if (typeof name === "string" && name.length > 0) {
      return name;
    }
    return JSON.stringify(value);
  }
  const text = String(value);
  return text.length === 0 ? EmptyFieldLabel : text;
}

/**
 * Converts a column/group value of a field dimension into the value which is written into the field
 * (EmptyFieldLabel = null, numbers/booleans are typed according to the field type).
 */
export function parseFieldValue(field: BoardFieldDefinition, value: string): unknown {
  if (value === EmptyFieldLabel) {
    return null;
  }
  switch (field.fieldType) {
    case "integer":
    case "double": {
      const numeric = Number(value);
      if (isNaN(numeric)) {
        throw new Error("'" + value + "' is not a valid number for the field '" + (field.label || field.fieldName) + "'.");
      }
      return numeric;
    }
    case "boolean":
      return value.toLowerCase() === "true";
    default:
      return value;
  }
}

export function createDefaultViewState(): ViewState {
  return {
    columns: "status",
    secondLevel: "none",
    groupBy: "none",
    groupingMode: "crossColumn",
    collapsedColumns: new Set<string>(),
    toggledSplits: new Set<string>(),
    expandedAreas: new Set<string>(),
    collapsedGroups: new Set<string>(),
    columnOrders: {},
    cardLimit: DefaultCardLimit,
    newestFirst: true,
    hiddenColumns: new Set<string>(),
    showHiddenColumns: false,
    emptyValueLabels: {}
  };
}

/**
 * True when a dimension value represents an empty, unknown, or unassigned value.
 */
export function isEmptyDimensionValue(dimension: Dimension, value: string): boolean {
  if (isFieldDimension(dimension)) {
    return value === EmptyFieldLabel;
  }
  if (dimension === "assignedTo") {
    return value === UnassignedLabel;
  }
  if (dimension === "area" || dimension === "areaRoot") {
    return value === "/";
  }
  return (dimension === "workItemType" || dimension === "origin") && value === "(none)";
}

/**
 * The text which is displayed for a column / group value (e.g. 'Working.Signed-Off' -> 'Signed-Off').
 */
export function formatDimensionValue(dimension: Dimension, value: string, view?: ViewState): string {
  if (isEmptyDimensionValue(dimension, value)) {
    const customLabel = view === undefined ? undefined : view.emptyValueLabels[dimension];
    if (customLabel !== undefined && customLabel.trim().length > 0) {
      return customLabel;
    }
  }
  if (dimension === "status") {
    return getSubStateLabel(value);
  }
  if (dimension === "area" || dimension === "areaRoot") {
    // area labels never start with '/' (the root itself has no name)
    const trimmed = value.replace(/^\/+/, "");
    return trimmed.length > 0 ? trimmed : "(no area)";
  }
  return value;
}

/**
 * The root state of a column / group value of a status dimension (used for coloring), null for other dimensions.
 */
export function getStateColorKey(dimension: Dimension, value: string): string | null {
  if (dimension === "status" || dimension === "statusCategory") {
    return getRootState(value).toLowerCase();
  }
  return null;
}

/**
 * Maps dimensions of older stored views onto the current ones ('status' was the root state, 'detailedStatus' the full state).
 */
function migrateDimension(value: string, version: number): Dimension {
  if (version < 2) {
    if (value === "status") {
      return "statusCategory";
    }
    if (value === "detailedStatus") {
      return "status";
    }
  }
  return value as Dimension;
}

const viewStorageKeyPrefix = "uwi-board-view:";

/**
 * Persists the view of a board in the local storage of the browser (failures are ignored - the view is optional).
 */
export function saveViewState(boardId: string, view: ViewState): void {
  try {
    const stored = {
      version: 3,
      cardLimit: view.cardLimit,
      newestFirst: view.newestFirst,
      columns: view.columns,
      secondLevel: view.secondLevel,
      groupBy: view.groupBy,
      groupingMode: view.groupingMode,
      collapsedColumns: Array.from(view.collapsedColumns),
      toggledSplits: Array.from(view.toggledSplits),
      expandedAreas: Array.from(view.expandedAreas),
      collapsedGroups: Array.from(view.collapsedGroups),
      columnOrders: view.columnOrders,
      hiddenColumns: Array.from(view.hiddenColumns),
      showHiddenColumns: view.showHiddenColumns,
      emptyValueLabels: view.emptyValueLabels
    };
    window.localStorage.setItem(viewStorageKeyPrefix + boardId, JSON.stringify(stored));
  } catch (error) {
    console.warn("The view of board '" + boardId + "' could not be stored.", error);
  }
}

/**
 * Loads the persisted view of a board (unknown / ill-typed values fall back to the defaults).
 */
export function loadViewState(boardId: string): ViewState {
  const view = createDefaultViewState();
  try {
    const text = window.localStorage.getItem(viewStorageKeyPrefix + boardId);
    if (!text) {
      return view;
    }
    const stored = JSON.parse(text) as Record<string, unknown>;
    const readString = (value: unknown, fallback: string): string => (typeof value === "string" && value.length > 0 ? value : fallback);
    const readSet = (value: unknown): Set<string> => new Set<string>(Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : []);

    let version = 1;
    if (typeof stored["version"] === "number") {
      version = stored["version"] as number;
    }

    view.columns = migrateDimension(readString(stored["columns"], view.columns), version);
    view.secondLevel = migrateDimension(readString(stored["secondLevel"], view.secondLevel), version);
    view.groupBy = migrateDimension(readString(stored["groupBy"], view.groupBy), version);

    const cardLimit = stored["cardLimit"];
    if (typeof cardLimit === "number" && cardLimit > 0) {
      view.cardLimit = Math.floor(cardLimit);
    }
    if (stored["newestFirst"] === false) {
      view.newestFirst = false;
    }
    view.groupingMode = stored["groupingMode"] === "withinColumn" ? "withinColumn" : "crossColumn";
    view.collapsedColumns = readSet(stored["collapsedColumns"]);
    view.toggledSplits = readSet(stored["toggledSplits"]);
    view.expandedAreas = readSet(stored["expandedAreas"]);
    view.collapsedGroups = readSet(stored["collapsedGroups"]);
    view.hiddenColumns = readSet(stored["hiddenColumns"]);
    view.showHiddenColumns = stored["showHiddenColumns"] === true;

    const emptyValueLabels = stored["emptyValueLabels"];
    if (emptyValueLabels !== null && typeof emptyValueLabels === "object" && !Array.isArray(emptyValueLabels)) {
      for (const [dimension, label] of Object.entries(emptyValueLabels as Record<string, unknown>)) {
        if (typeof label === "string" && label.trim().length > 0) {
          view.emptyValueLabels[migrateDimension(dimension, version)] = label.trim();
        }
      }
    }

    const orders = stored["columnOrders"];
    if (orders !== null && typeof orders === "object" && !Array.isArray(orders)) {
      for (const [dimension, values] of Object.entries(orders as Record<string, unknown>)) {
        if (Array.isArray(values)) {
          view.columnOrders[migrateDimension(dimension, version)] = values.filter((entry) => typeof entry === "string");
        }
      }
    }
  } catch (error) {
    console.warn("The stored view of board '" + boardId + "' could not be read.", error);
  }
  return view;
}

/**
 * Applies the user-defined order of a dimension to the given values (unlisted values keep their order behind them).
 */
export function applyColumnOrder(view: ViewState, dimension: Dimension, values: string[]): string[] {
  const order = view.columnOrders[dimension];
  if (!order || order.length === 0) {
    return values;
  }
  const rank = (value: string): number => {
    const index = order.indexOf(value);
    return index < 0 ? order.length : index;
  };
  return values
    .map((value, index) => ({ value: value, index: index }))
    .sort((a, b) => (rank(a.value) - rank(b.value)) || (a.index - b.index))
    .map((entry) => entry.value);
}

/**
 * Moves a column value one position to the left (-1) or right (+1) within the currently displayed values.
 */
export function moveColumn(view: ViewState, dimension: Dimension, displayedValues: string[], value: string, direction: number): void {
  const values = displayedValues.slice();
  const index = values.indexOf(value);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= values.length) {
    return;
  }
  values[index] = values[target];
  values[target] = value;

  // keep the positions of values which are currently not displayed
  const previous = view.columnOrders[dimension] || [];
  for (const known of previous) {
    if (values.indexOf(known) < 0) {
      values.push(known);
    }
  }
  view.columnOrders[dimension] = values;
}

/**
 * Moves a displayed column value to the requested index and preserves previously ordered hidden values.
 */
export function moveColumnTo(view: ViewState, dimension: Dimension, displayedValues: string[], value: string, targetIndex: number): void {
  const values = displayedValues.slice();
  const currentIndex = values.indexOf(value);
  if (currentIndex < 0 || targetIndex < 0 || targetIndex >= values.length || currentIndex === targetIndex) {
    return;
  }

  values.splice(currentIndex, 1);
  values.splice(targetIndex, 0, value);

  const previous = view.columnOrders[dimension] || [];
  for (const known of previous) {
    if (values.indexOf(known) < 0) {
      values.push(known);
    }
  }
  view.columnOrders[dimension] = values;
}

/**
 * '/a//b/' -> '/a/b', '' -> '/'
 */
export function normalizeArea(area: string | null | undefined): string {
  const segments = (area || "").split("/").filter((segment) => segment.length > 0);
  return "/" + segments.join("/");
}

/**
 * True if 'area' equals 'path' or is located below it.
 */
export function isAreaWithin(area: string | null | undefined, path: string): boolean {
  const normalized = normalizeArea(area);
  if (path === "/") {
    return true;
  }
  return normalized === path || normalized.indexOf(path + "/") === 0;
}

export function getDimensionValue(card: WorkItem, dimension: Dimension): string {
  if (isFieldDimension(dimension)) {
    return formatFieldValue(readCardField(card, dimension.substring(FieldDimensionPrefix.length)));
  }
  switch (dimension) {
    case "status":
      return card.progressState || "New";
    case "statusCategory":
      return getRootState(card.progressState);
    case "workItemType":
      return getClassLabel(card.class) || "(none)";
    case "areaRoot":
      return getAreaRoot(card.concernArea);
    case "area":
      return normalizeArea(card.concernArea);
    case "assignedTo":
      return card.assignedTo || UnassignedLabel;
    case "origin":
      return card.origin || "(none)";
    default:
      return "";
  }
}

export function getDistinctValues(cards: WorkItem[], dimension: Dimension): string[] {
  const values = new Set<string>();
  for (const card of cards) {
    values.add(getDimensionValue(card, dimension));
  }
  const result = Array.from(values);
  if (dimension === "statusCategory") {
    return result.sort((a, b) => getStateOrder(a) - getStateOrder(b));
  }
  if (dimension === "status") {
    return result.sort((a, b) => (getStateOrder(getRootState(a)) - getStateOrder(getRootState(b))) || a.localeCompare(b));
  }
  const field = getFieldDefinition(dimension);
  if (field !== undefined && field.allowedValues && field.allowedValues.length > 0) {
    const order = field.allowedValues;
    const rank = (value: string): number => {
      const index = order.indexOf(value);
      return index < 0 ? order.length : index;
    };
    return result.sort((a, b) => (rank(a) - rank(b)) || a.localeCompare(b));
  }
  return result.sort((a, b) => a.localeCompare(b));
}

/**
 * All allowed values of a field dimension (also empty ones, so cards can be dropped there) plus the values in use.
 * Only writable fields show empty columns - read-only fields just show the values in use.
 */
export function getAllFieldValues(cards: WorkItem[], dimension: Dimension): string[] {
  const field = getFieldDefinition(dimension);
  const inUse = getDistinctValues(cards, dimension);
  if (field === undefined || !field.isWritable || !field.allowedValues || field.allowedValues.length === 0) {
    return inUse;
  }
  const result = field.allowedValues.slice();
  for (const value of inUse) {
    if (result.indexOf(value) < 0) {
      result.push(value);
    }
  }
  return result;
}

/**
 * All well-known root states (also empty ones, so cards can be dropped there) plus unknown ones.
 */
export function getAllStateValues(cards: WorkItem[]): string[] {
  const states = RootStates.slice();
  for (const value of getDistinctValues(cards, "statusCategory")) {
    if (states.indexOf(value) < 0) {
      states.push(value);
    }
  }
  return states;
}

function getStateOrder(state: string): number {
  const index = RootStates.indexOf(state);
  if (index < 0) {
    return RootStates.length;
  }
  return index;
}

export function toggle(set: Set<string>, key: string): void {
  if (set.has(key)) {
    set.delete(key);
  } else {
    set.add(key);
  }
}
