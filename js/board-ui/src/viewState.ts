import { BoardFieldDefinition, WorkItem, RootStates, getAreaRoot, getRootState } from "./model";

export type BuiltInDimension = "none" | "status" | "areaRoot" | "area" | "assignedTo" | "origin";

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
}

export const UnassignedLabel = "(unassigned)";

export const DimensionLabels: Record<BuiltInDimension, string> = {
  none: "(none)",
  status: "Status",
  areaRoot: "Area root (source)",
  area: "Area (tree)",
  assignedTo: "Assigned to",
  origin: "Origin"
};

/** The first column level always needs a dimension ('none' is not offered). */
export const ColumnDimensionLabels: Record<Exclude<BuiltInDimension, "none">, string> = {
  status: "Status",
  areaRoot: "Area root (source)",
  area: "Area (tree)",
  assignedTo: "Assigned to",
  origin: "Origin"
};

/** The additional fields of the current board (set when the board changes). */
let currentFields: BoardFieldDefinition[] = [];

export function setFieldDefinitions(fields: BoardFieldDefinition[] | null | undefined): void {
  currentFields = (fields || []).filter((field) => field && field.fieldName);
}

/** The additional fields of the current board which were promoted to "real" UI fields (per connector configuration). */
export function getPromotedFields(): BoardFieldDefinition[] {
  return currentFields.filter((field) => field.isPromoted);
}

/** The promoted additional fields of the current board which can be used as dimension. */
export function getGroupableFields(): BoardFieldDefinition[] {
  return currentFields.filter((field) => field.isPromoted && field.isGroupable);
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
  return field !== undefined && field.isPromoted && field.isGroupable;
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
    collapsedGroups: new Set<string>()
  };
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
      return getRootState(card.progressState);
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
  if (dimension === "status") {
    return result.sort((a, b) => getStateOrder(a) - getStateOrder(b));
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
  for (const value of getDistinctValues(cards, "status")) {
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
