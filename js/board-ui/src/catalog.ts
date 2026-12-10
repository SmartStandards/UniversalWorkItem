import { BoardCatalog, BoardCatalogEntry, BoardColorRule, WorkItem } from "./model";
import { formatFieldValue, readCardField } from "./viewState";

/**
 * The palette of the fallback colors (identical to BoardColors.Palette on the server).
 */
const palette: readonly string[] = [
  "#009CCC", "#CC293D", "#339947", "#773B93", "#F2CB1D", "#E87025", "#0078D4", "#B4009E",
  "#5C7E2F", "#8A6D3B", "#00A2AD", "#D13438", "#6B69D6", "#498205", "#CA5010", "#4F6BED"
];

const emptyCatalog: BoardCatalog = { areas: [], persons: [], tags: [], workItemClasses: [], cardColorRules: [] };

let currentCatalog: BoardCatalog = emptyCatalog;
const tagColors = new Map<string, string>();

/**
 * Sets the catalog of the current board (null = empty catalog, colors fall back to the stable palette).
 */
export function setCatalog(catalog: BoardCatalog | null): void {
  currentCatalog = catalog || emptyCatalog;
  tagColors.clear();
  for (const entry of currentCatalog.tags || []) {
    if (entry && entry.value && entry.color) {
      tagColors.set(entry.value.toLowerCase(), entry.color);
    }
  }
}

export function getCatalog(): BoardCatalog {
  return currentCatalog;
}

/**
 * Stable palette color of a value (FNV-1a over the lower-case UTF-16 code units - same as the server).
 */
export function getStableColor(value: string | null | undefined): string {
  if (!value) {
    return palette[0];
  }
  const normalized = value.trim().toLowerCase();
  let hash = 2166136261;
  for (let index = 0; index < normalized.length; index++) {
    hash = (hash ^ normalized.charCodeAt(index)) >>> 0;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return palette[hash % palette.length];
}

/**
 * Returns black or white (whichever is better readable on the given background).
 */
export function getContrastTextColor(background: string): string {
  const hex = background.replace("#", "");
  if (hex.length !== 6) {
    return "#ffffff";
  }
  const red = parseInt(hex.substring(0, 2), 16);
  const green = parseInt(hex.substring(2, 4), 16);
  const blue = parseInt(hex.substring(4, 6), 16);
  const luminance = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
  return luminance > 0.62 ? "#1f2937" : "#ffffff";
}

/**
 * The color of tags without a configured color (identical to BoardCatalogBuilder.DefaultTagColor on the server).
 */
export const DefaultTagColor = "#94a3b8";

export function getTagColor(tag: string): string {
  const color = tagColors.get(tag.toLowerCase());
  if (color !== undefined) {
    return color;
  }
  return DefaultTagColor;
}

function readRuleValues(card: WorkItem, fieldName: string): string[] {
  const value = readCardField(card, fieldName);
  if (Array.isArray(value)) {
    return value.map((element) => String(element));
  }
  if (value === null || value === undefined) {
    return [""];
  }
  return [formatFieldValue(value)];
}

function matchesRule(card: WorkItem, rule: BoardColorRule): boolean {
  const expected = (rule.value || "").toLowerCase();
  const actualValues = readRuleValues(card, rule.fieldName).map((value) => value.toLowerCase());
  switch (rule.operator) {
    case "contains":
      return actualValues.some((actual) => actual.indexOf(expected) >= 0);
    case "startsWith":
      return actualValues.some((actual) => actual.indexOf(expected) === 0);
    default:
      return actualValues.some((actual) => actual === expected);
  }
}

/**
 * Resolves the card color by the rules of the backend (first matching rule wins; default: per work item type).
 * Cards without a matching rule get a stable color of their work item type.
 */
export function getCardColor(card: WorkItem): string {
  for (const rule of currentCatalog.cardColorRules || []) {
    if (rule && rule.fieldName && rule.color && matchesRule(card, rule)) {
      return rule.color;
    }
  }
  return getStableColor(card.class || "");
}

/**
 * Display label of a work item type ('AzureDevOps.Bug' -> 'Bug').
 */
export function getClassLabel(workItemClass: string | null | undefined): string {
  if (!workItemClass) {
    return "";
  }
  for (const entry of currentCatalog.workItemClasses || []) {
    if (entry && entry.value === workItemClass && entry.label) {
      return entry.label;
    }
  }
  const separatorIndex = workItemClass.lastIndexOf(".");
  if (separatorIndex < 0) {
    return workItemClass;
  }
  return workItemClass.substring(separatorIndex + 1);
}

function getValues(entries: BoardCatalogEntry[] | null): string[] {
  return (entries || []).filter((entry) => entry && entry.value).map((entry) => entry.value);
}

/**
 * The known values of a universal field (for dropdowns); empty = no catalog for this field.
 */
export function getKnownValues(fieldName: string): string[] {
  switch (fieldName) {
    case "ConcernArea":
      return getValues(currentCatalog.areas);
    case "AssignedTo":
      return getValues(currentCatalog.persons);
    case "Tags":
      return getValues(currentCatalog.tags);
    case "Class":
      return getValues(currentCatalog.workItemClasses);
    default:
      return [];
  }
}

/**
 * The known persons (also used for promoted identity fields).
 */
export function getKnownPersons(): string[] {
  return getValues(currentCatalog.persons);
}
