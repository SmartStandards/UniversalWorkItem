import { BoardFieldDefinition, FuseExpressionTree, FuseOperators, FusePredicate } from "./model";

/**
 * The operators offered by the filter bar (mapped onto the FUSE operator constants).
 */
export type FilterOperator = "contains" | "equal" | "notEqual" | "greater" | "less" | "in";

export const FilterOperatorLabels: Record<FilterOperator, string> = {
  contains: "contains",
  equal: "=",
  notEqual: "\u2260",
  greater: ">",
  less: "<",
  in: "is one of"
};

/**
 * How a filter is linked with its PREDECESSOR ('and' binds stronger than 'or').
 */
export type FilterLink = "and" | "or";

/**
 * One bubble of the filter bar: either a full-text term or a field condition.
 */
export interface FilterChip {
  kind: "fullText" | "field";
  link: FilterLink;
  /** PascalCase field name (as understood by the connectors); empty for full-text terms. */
  fieldName: string;
  fieldLabel: string;
  /** string | integer | double | boolean | dateTime | tags | ... (decides how the value is typed). */
  fieldType: string;
  operator: FilterOperator;
  /** The value as entered (for 'in': comma separated). */
  text: string;
  /** Disabled bubbles stay visible but are not sent to the connector. */
  isEnabled: boolean;
}

/**
 * A field which can be used within the filter bar.
 */
export interface FilterableField {
  fieldName: string;
  label: string;
  fieldType: string;
  operators: FilterOperator[];
  allowedValues: string[];
}

/** Fallback if the server does not provide the full-text fields. */
export const DefaultFullTextFieldNames: readonly string[] = ["Title", "Tags"];

/**
 * The universal fields which can always be filtered (the connectors map them onto their native fields).
 */
const builtInFilterableFields: FilterableField[] = [
  { fieldName: "Title", label: "Title", fieldType: "string", operators: ["contains", "equal", "notEqual"], allowedValues: [] },
  { fieldName: "Tags", label: "Tag", fieldType: "tags", operators: ["contains", "in"], allowedValues: [] },
  { fieldName: "AssignedTo", label: "Assigned to", fieldType: "string", operators: ["equal", "notEqual", "in"], allowedValues: [] },
  { fieldName: "ProgressState", label: "State", fieldType: "string", operators: ["equal", "notEqual", "in"], allowedValues: [] },
  { fieldName: "ConcernArea", label: "Area", fieldType: "string", operators: ["equal", "notEqual"], allowedValues: [] }
];

function getOperatorsForType(fieldType: string): FilterOperator[] {
  switch (fieldType) {
    case "integer":
    case "double":
    case "dateTime":
      return ["equal", "notEqual", "greater", "less"];
    case "boolean":
      return ["equal"];
    case "html":
    case "plainText":
      return ["contains"];
    case "string":
      return ["contains", "equal", "notEqual", "in"];
    default:
      return ["equal", "notEqual"];
  }
}

/**
 * Returns the built-in fields plus the PROMOTED additional fields of the board.
 * 'getKnownValues' provides the known values (catalog) of the built-in fields for the value dropdown.
 */
export function getFilterableFields(
  fields: BoardFieldDefinition[] | null | undefined,
  getKnownValues: ((fieldName: string) => string[]) | null = null
): FilterableField[] {
  const result: FilterableField[] = builtInFilterableFields.map((field) => {
    if (getKnownValues === null) {
      return field;
    }
    return Object.assign({}, field, { allowedValues: getKnownValues(field.fieldName) });
  });
  for (const field of fields || []) {
    if (!field || !field.fieldName || !field.isPromoted) {
      continue;
    }
    let allowedValues: string[] = field.allowedValues || [];
    if (allowedValues.length === 0 && field.fieldType === "identity" && getKnownValues !== null) {
      allowedValues = getKnownValues("AssignedTo");
    }
    result.push({
      fieldName: field.fieldName,
      label: field.label || field.fieldName,
      fieldType: field.fieldType,
      operators: getOperatorsForType(field.fieldType),
      allowedValues: allowedValues
    });
  }
  return result;
}

/**
 * Human readable text of a bubble (e.g. 'Severity = 2 - High' or '"login"').
 */
export function describeChip(chip: FilterChip): string {
  if (chip.kind === "fullText") {
    return "\u201C" + chip.text + "\u201D";
  }
  return chip.fieldLabel + " " + FilterOperatorLabels[chip.operator] + " " + chip.text;
}

function toTypedValue(fieldType: string, text: string, fieldLabel: string): unknown {
  switch (fieldType) {
    case "integer":
    case "double": {
      const numeric = Number(text);
      if (text.trim().length === 0 || isNaN(numeric)) {
        throw new Error("'" + text + "' is not a valid number for the filter on '" + fieldLabel + "'.");
      }
      return numeric;
    }
    case "boolean":
      return text.trim().toLowerCase() === "true" || text.trim() === "1" || text.trim().toLowerCase() === "yes";
    default:
      return text;
  }
}

function createPredicate(fieldName: string, operator: string, value: unknown): FusePredicate {
  return {
    fieldName: fieldName,
    operator: operator,
    value: value,
    valueSerialized: JSON.stringify(value)
  };
}

function createTree(matchAll: boolean): FuseExpressionTree {
  return { matchAll: matchAll, negate: false, predicates: [], subTree: [] };
}

/**
 * Converts one bubble into a FUSE sub tree.
 */
function buildChipTree(chip: FilterChip, fullTextFieldNames: readonly string[]): FuseExpressionTree {
  if (chip.kind === "fullText") {
    // every term must be contained in at least ONE of the full-text fields
    const anyField = createTree(false);
    for (const fieldName of fullTextFieldNames) {
      anyField.predicates.push(createPredicate(fieldName, FuseOperators.contains, chip.text));
    }
    return anyField;
  }

  const tree = createTree(true);

  switch (chip.operator) {
    case "contains":
      tree.predicates.push(createPredicate(chip.fieldName, FuseOperators.contains, chip.text));
      break;
    case "in": {
      const values = chip.text
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value.length > 0)
        .map((value) => toTypedValue(chip.fieldType, value, chip.fieldLabel));
      tree.predicates.push(createPredicate(chip.fieldName, FuseOperators.in, values));
      break;
    }
    case "equal":
      tree.predicates.push(createPredicate(chip.fieldName, FuseOperators.equal, toTypedValue(chip.fieldType, chip.text, chip.fieldLabel)));
      break;
    case "notEqual":
      tree.predicates.push(createPredicate(chip.fieldName, FuseOperators.notEqual, toTypedValue(chip.fieldType, chip.text, chip.fieldLabel)));
      break;
    case "greater":
      tree.predicates.push(createPredicate(chip.fieldName, FuseOperators.greater, toTypedValue(chip.fieldType, chip.text, chip.fieldLabel)));
      break;
    case "less":
      tree.predicates.push(createPredicate(chip.fieldName, FuseOperators.less, toTypedValue(chip.fieldType, chip.text, chip.fieldLabel)));
      break;
  }

  return tree;
}

/**
 * Builds the FUSE expression tree of the (enabled) bubbles: 'and' binds stronger than 'or', so
 * 'A and B or C' becomes '(A and B) or C'. Returns null if no bubble is active (= all cards).
 */
export function buildFilterTree(chips: readonly FilterChip[], fullTextFieldNames: readonly string[] | null | undefined): FuseExpressionTree | null {
  const activeChips = chips.filter((chip) => chip.isEnabled);
  if (activeChips.length === 0) {
    return null;
  }

  let effectiveFullTextFields: readonly string[] = DefaultFullTextFieldNames;
  if (fullTextFieldNames && fullTextFieldNames.length > 0) {
    effectiveFullTextFields = fullTextFieldNames;
  }

  const orGroups: FuseExpressionTree[] = [];
  let currentGroup = createTree(true);

  activeChips.forEach((chip, index) => {
    if (index > 0 && chip.link === "or") {
      orGroups.push(currentGroup);
      currentGroup = createTree(true);
    }
    currentGroup.subTree.push(buildChipTree(chip, effectiveFullTextFields));
  });
  orGroups.push(currentGroup);

  if (orGroups.length === 1) {
    return orGroups[0];
  }

  const root = createTree(false);
  root.subTree = orGroups;
  return root;
}
