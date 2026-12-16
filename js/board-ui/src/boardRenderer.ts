import { BoardFieldDefinition, StandardFields, WorkItem, getRootState, getSubStateLabel } from "./model";
import { getCardColor, getClassLabel, getContrastTextColor, getTagColor } from "./catalog";
import { Dimension, EmptyFieldLabel, ViewState, formatDimensionValue, formatFieldValue, getDimensionValue, getDistinctValues, getHiddenColumnKey, getStateColorKey, isEmptyDimensionValue, moveColumn, moveColumnTo, readCardField, toggle } from "./viewState";
import { ContextMenuItem, showContextMenu } from "./contextMenu";
import {
  Assignment,
  ColumnNode,
  buildColumnTree,
  collectLeaves,
  countLeaves,
  createGroupAssignment,
  getMaxDepth
} from "./columns";

// Rendering only - no transport code here (keeps a later UShell migration a shell-only change).

/**
 * Describes where a card was dropped.
 */
export interface DropTarget {
  /** Everything the target zone stands for (column levels + group). */
  assignments: Assignment[];
  /** Cards of the target zone in display order (without the dragged card); null = keep the priority. */
  orderedCards: WorkItem[] | null;
  /** Insert position within 'orderedCards'. */
  insertIndex: number;
}

export interface BoardCallbacks {
  onViewChanged: () => void;
  /** null = read-only board (drag and drop disabled). */
  onCardDropped: ((card: WorkItem, target: DropTarget) => void) | null;
  /** Opens the card (editor). */
  onCardOpened: (card: WorkItem) => void;
  /** Pending (not yet synchronized) cards: the title was edited inline (the only allowed change). */
  onPendingTitleChanged?: (card: WorkItem, title: string) => void;
  /** A tag within a card was clicked (e.g. adds a tag filter); undefined = tags are not clickable. */
  onTagClicked?: (tag: string) => void;
  /** The title of a card was edited inline; undefined = titles are not editable (read-only board). */
  onTitleChanged?: (card: WorkItem, title: string) => void;
  /** Right click on a card; 'startTitleEdit' switches the title of this card into the inline editor. */
  onCardContextMenu?: (card: WorkItem, event: MouseEvent, startTitleEdit: (() => void) | null) => void;
  /** Additional entries of the context menu of a column header (e.g. adding / removing board columns). */
  getColumnMenuItems?: (node: ColumnNode) => ContextMenuItem[];
  /** Known values for a group dimension, including values which currently have no cards. */
  getGroupValues?: (dimension: Dimension) => string[];
  /**
   * Creates a new card within a column ('zoneCards' = cards of the column in display order, 'atTop' = above or below them);
   * undefined = no card creation (read-only board).
   */
  onCreateCard?: (assignments: Assignment[], zoneCards: WorkItem[], atTop: boolean) => void;
  /** Adds a new column (button right of the last column); undefined = not offered. */
  onAddColumn?: () => void;
  /** The additional fields which are shown on the cards (default: none). */
  cardFields?: BoardFieldDefinition[];
  /**
   * The standard fields (reserved layout names like '$State') which are shown on the cards, in display order
   * (undefined = state, area, assignee and tags).
   */
  cardStandardFields?: string[];
  /** An additional field was edited inline on a card; undefined = no inline editing (read-only board). */
  onFieldChanged?: (card: WorkItem, field: BoardFieldDefinition, value: string) => void;
  /**
   * The values offered by the inline editor of a standard field (e.g. '$AssignedTo');
   * null = the standard field is not editable inline. Undefined = no inline editing (read-only board).
   */
  getStandardFieldOptions?: (card: WorkItem, standardField: string) => string[] | null;
  /** A standard field was edited inline on a card (value of the universal field, e.g. the new assignee). */
  onStandardFieldChanged?: (card: WorkItem, standardField: string, value: string) => void;
}

/**
 * Creates a colored tag element; clickable if 'onClick' is given (the click does not open the card).
 */
export function createTagElement(tag: string, onClick: ((tag: string) => void) | undefined): HTMLElement {
  const color = getTagColor(tag);
  const element = createElement(onClick === undefined ? "span" : "button", "tag", tag);
  element.style.background = color;
  element.style.color = getContrastTextColor(color);
  if (onClick !== undefined) {
    (element as HTMLButtonElement).type = "button";
    element.classList.add("tag-clickable");
    element.title = "Filter by tag '" + tag + "'";
    element.addEventListener("click", (event) => {
      event.stopPropagation();
      onClick(tag);
    });
    element.addEventListener("keydown", (event) => event.stopPropagation());
  }
  return element;
}

interface DropZoneContext {
  assignments: Assignment[];
  /** null = the zone does not support ordering (e.g. collapsed columns or group headers). */
  cards: WorkItem[] | null;
}

const collapsedColumnWidth = "44px";
const expandedColumnWidth = "minmax(220px, 280px)";
const headerRowHeight = 36;
const svgNamespace = "http://www.w3.org/2000/svg";

let draggedCard: WorkItem | null = null;
let draggedElement: HTMLElement | null = null;
const dropIndicator = createElement("div", "drop-indicator");

function createElement(tagName: string, className: string, text?: string): HTMLElement {
  const element = document.createElement(tagName);
  element.className = className;
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}

/**
 * Small line icons (16x16, stroke = currentColor).
 * 'merge': two columns pushed together, 'split': two columns pushed apart, 'drill': tree branch.
 */
function createIcon(kind: "merge" | "split" | "drillIn" | "drillOut"): SVGElement {
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");

  const paths: string[] = [];
  switch (kind) {
    case "merge":
      // |>  <|
      paths.push("M2 3v10", "M14 3v10", "M4.5 8h2.5", "M5.5 6l2 2-2 2", "M11.5 8H9", "M10.5 6l-2 2 2 2");
      break;
    case "split":
      // <|  |>
      paths.push("M8 3v10", "M2 8h4", "M4 6L2 8l2 2", "M14 8h-4", "M12 6l2 2-2 2");
      break;
    case "drillIn":
      // tree: parent with two children
      paths.push("M4 3v10", "M4 7h5", "M4 12h5", "M11 7h3", "M11 12h3");
      break;
    case "drillOut":
      // collapsed tree: parent only
      paths.push("M4 3v10", "M4 8h8");
      break;
  }

  for (const definition of paths) {
    const path = document.createElementNS(svgNamespace, "path");
    path.setAttribute("d", definition);
    svg.appendChild(path);
  }
  return svg;
}

function createIconButton(className: string, icon: SVGElement, title: string, onClick: () => void): HTMLElement {
  const button = createElement("button", className);
  (button as HTMLButtonElement).type = "button";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.appendChild(icon);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return button;
}

// drag and drop

function removeDropIndicator(): void {
  if (dropIndicator.parentElement !== null) {
    dropIndicator.parentElement.removeChild(dropIndicator);
  }
}

function clearDropHighlights(): void {
  removeDropIndicator();
  for (const element of Array.from(document.querySelectorAll(".drop-target"))) {
    element.classList.remove("drop-target");
  }
}

function getCardElements(container: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = [];
  for (const child of Array.from(container.children)) {
    if (child.classList.contains("card") && child !== draggedElement) {
      result.push(child as HTMLElement);
    }
  }
  return result;
}

/**
 * Places the drop indicator at the insert position (based on the mouse position) and returns the insert index.
 */
function placeDropIndicator(container: HTMLElement, clientY: number): number {
  const cardElements = getCardElements(container);
  let index = 0;

  for (const cardElement of cardElements) {
    const rect = cardElement.getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) {
      if (dropIndicator.nextSibling !== cardElement) {
        container.insertBefore(dropIndicator, cardElement);
      }
      return index;
    }
    index++;
  }

  if (cardElements.length > 0) {
    const lastCard = cardElements[cardElements.length - 1];
    if (lastCard.nextSibling !== dropIndicator) {
      lastCard.after(dropIndicator);
    }
  } else if (dropIndicator.parentElement !== container) {
    const bottomStrip = container.querySelector(":scope > .new-card-strip.bottom");
    if (bottomStrip !== null) {
      container.insertBefore(dropIndicator, bottomStrip);
    } else {
      container.appendChild(dropIndicator);
    }
  }
  return index;
}

/**
 * Turns 'zone' into a drop target. Cards are expected as direct children of 'cardContainer'.
 */
function makeDropZone(zone: HTMLElement, cardContainer: HTMLElement, context: DropZoneContext, callbacks: BoardCallbacks): void {
  const onCardDropped = callbacks.onCardDropped;
  if (onCardDropped === null) {
    return;
  }

  zone.addEventListener("dragover", (event) => {
    if (draggedCard === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer !== null) {
      event.dataTransfer.dropEffect = "move";
    }
    if (!zone.classList.contains("drop-target")) {
      clearDropHighlights();
      zone.classList.add("drop-target");
    }
    if (context.cards !== null) {
      placeDropIndicator(cardContainer, event.clientY);
    }
  });

  zone.addEventListener("dragleave", (event) => {
    const related = event.relatedTarget as Node | null;
    if (related === null || !zone.contains(related)) {
      zone.classList.remove("drop-target");
      if (dropIndicator.parentElement === cardContainer) {
        removeDropIndicator();
      }
    }
  });

  zone.addEventListener("drop", (event) => {
    if (draggedCard === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const card = draggedCard;
    let orderedCards: WorkItem[] | null = null;
    let insertIndex = 0;

    if (context.cards !== null) {
      insertIndex = placeDropIndicator(cardContainer, event.clientY);
      orderedCards = context.cards.filter((candidate) => candidate !== card);
    }

    clearDropHighlights();

    onCardDropped(card, {
      assignments: context.assignments,
      orderedCards: orderedCards,
      insertIndex: insertIndex
    });
  });
}

// cards

const PendingStateTexts: Record<string, string> = {
  sending: "Creating the card...",
  syncing: "Created - waiting for the synchronization...",
  offline: "Not reachable - the card is sent again automatically (click: try now)",
  failed: "The card could not be created (click: try again / discard)"
};

/**
 * Creates the identity line of a card, e.g. 'BUG #123' (the id shows the origin as tooltip).
 */
export function createCardIdentity(card: WorkItem, className: string): HTMLElement {
  const identity = createElement("div", className);
  const classLabel = getClassLabel(card.class);
  if (classLabel) {
    identity.appendChild(createElement("span", "card-class", classLabel.toUpperCase() + " "));
  }
  const id = createElement("span", "card-id", "#" + card.originRelatedId);
  id.title = "Origin: " + card.origin + " #" + card.originRelatedId;
  identity.appendChild(id);
  return identity;
}

/**
 * Appends one standard field (reserved layout name) to a card.
 */
function appendStandardField(
  element: HTMLElement, card: WorkItem, standardField: string, callbacks: BoardCallbacks, showEmptyFields: boolean
): void {
  switch (standardField) {
    case StandardFields.state: {
      const meta = createElement("div", "card-meta");
      const rootState = getRootState(card.progressState);
      meta.appendChild(createElement("span", "state-badge state-" + rootState.toLowerCase(), getSubStateLabel(card.progressState)));
      element.appendChild(meta);
      return;
    }
    case StandardFields.workItemType: {
      // the type is already part of the identity line - shown only there
      return;
    }
    case StandardFields.area:
      element.appendChild(createElement("div", "card-area", card.concernArea || "/"));
      return;
    case StandardFields.assignedTo: {
      // empty: hidden - the '...' at the bottom of the card reveals it temporarily (e.g. to assign the card inline)
      if (!card.assignedTo && !showEmptyFields) {
        return;
      }
      const assignee = createElement("div", "card-assignee", card.assignedTo || EmptyFieldLabel);
      if (!card.assignedTo) {
        assignee.classList.add("card-field-empty");
      }
      makeStandardFieldEditable(assignee, card, standardField, card.assignedTo || "", "Assigned to", true, callbacks);
      element.appendChild(assignee);
      return;
    }
    case StandardFields.origin:
      if (card.origin) {
        element.appendChild(createElement("div", "card-origin", card.origin));
      }
      return;
    case StandardFields.tags:
      if (card.tags && card.tags.length > 0) {
        const tags = createElement("div", "card-tags");
        for (const tag of card.tags) {
          tags.appendChild(createTagElement(tag, callbacks.onTagClicked));
        }
        element.appendChild(tags);
      }
      return;
  }
}

/** Inline editing on the card: allowed values, booleans and simple text / number fields. */
function isInlineEditable(field: BoardFieldDefinition): boolean {
  if (field.allowedValues && field.allowedValues.length > 0) {
    return true;
  }
  const type = (field.fieldType || "").toLowerCase();
  return type === "string" || type === "integer" || type === "double" || type === "boolean";
}

/**
 * Makes a standard field on a card editable (click opens a menu of the known values), if the board offers
 * values for it. 'allowEmpty' adds an entry which clears the field (e.g. unassign).
 */
function makeStandardFieldEditable(
  valueElement: HTMLElement, card: WorkItem, standardField: string, currentText: string, label: string,
  allowEmpty: boolean, callbacks: BoardCallbacks
): void {
  const getOptions = callbacks.getStandardFieldOptions;
  const onChanged = callbacks.onStandardFieldChanged;
  if (getOptions === undefined || onChanged === undefined) {
    return;
  }
  const options = getOptions(card, standardField);
  if (options === null) {
    return;
  }
  attachValueMenu(valueElement, label, currentText, options, allowEmpty, true, (value) => onChanged(card, standardField, value));
}

/**
 * Makes a value on a card clickable: the click opens a menu with the given values (current value checked),
 * optionally an entry clearing the value and an entry for entering another value. The click does not open the card.
 */
function attachValueMenu(
  valueElement: HTMLElement, label: string, currentText: string, values: string[], allowEmpty: boolean, allowOther: boolean,
  onSelected: (value: string) => void
): void {
  valueElement.classList.add("card-inline-editable");
  valueElement.title = "Change '" + label + "'";
  valueElement.addEventListener("mousedown", (event) => event.stopPropagation());
  valueElement.addEventListener("click", (event) => {
    event.stopPropagation();
    const select = (value: string): void => {
      if (value !== currentText) {
        onSelected(value);
      }
    };
    const rect = valueElement.getBoundingClientRect();
    showContextMenu(rect.left, rect.bottom, () => {
      const items: ContextMenuItem[] = [];
      if (allowEmpty) {
        items.push({ label: EmptyFieldLabel, checked: currentText.length === 0, onClick: () => select("") });
      }
      const offered = values.slice();
      if (currentText.length > 0 && offered.indexOf(currentText) < 0) {
        offered.unshift(currentText);
      }
      for (const value of offered) {
        items.push({ label: value, checked: value === currentText, onClick: () => select(value) });
      }
      if (allowOther) {
        items.push({
          label: "Other...",
          onClick: () => {
            const entered = window.prompt(label, currentText);
            if (entered !== null) {
              select(entered.trim());
            }
          }
        });
      }
      return items;
    });
  });
}

/**
 * Makes a free text / number value on a card editable: the click replaces it with an input
 * (Enter / leaving commits, Escape cancels). The card is not draggable while editing, otherwise the mouse
 * could not place the cursor or select text within the input.
 */
function attachTextEditor(
  cardElement: HTMLElement, valueElement: HTMLElement, label: string, currentText: string, inputType: string,
  draggable: boolean, onCommit: (value: string) => void
): void {
  valueElement.classList.add("card-inline-editable");
  valueElement.title = "Edit '" + label + "'";
  valueElement.addEventListener("mousedown", (event) => event.stopPropagation());
  valueElement.addEventListener("click", (event) => {
    event.stopPropagation();
    if (cardElement.classList.contains("editing")) {
      return;
    }

    const input = document.createElement("input");
    input.className = "card-field-input";
    input.type = inputType;
    if (inputType === "number") {
      input.step = "any";
    }
    input.value = currentText;
    input.setAttribute("aria-label", label);

    let finished = false;
    const finish = (commit: boolean): void => {
      if (finished) {
        return;
      }
      finished = true;
      const newText = input.value.trim();
      cardElement.classList.remove("editing");
      cardElement.draggable = draggable;
      if (input.parentElement !== null) {
        input.parentElement.replaceChild(valueElement, input);
      }
      if (commit && newText !== currentText) {
        onCommit(newText);
      }
    };

    input.addEventListener("click", (clickEvent) => clickEvent.stopPropagation());
    input.addEventListener("mousedown", (mouseEvent) => mouseEvent.stopPropagation());
    input.addEventListener("contextmenu", (menuEvent) => menuEvent.stopPropagation());
    input.addEventListener("keydown", (keyEvent) => {
      keyEvent.stopPropagation();
      if (keyEvent.key === "Enter") {
        keyEvent.preventDefault();
        finish(true);
      } else if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));

    cardElement.classList.add("editing");
    cardElement.draggable = false;
    valueElement.parentElement?.replaceChild(input, valueElement);
    input.focus();
    input.select();
  });
}

/**
 * Creates the (inline editable) value of an additional field on a card: allowed values and booleans open a menu,
 * text and numbers switch into an input.
 */
function createInlineFieldValue(
  cardElement: HTMLElement, card: WorkItem, field: BoardFieldDefinition, value: unknown, text: string, callbacks: BoardCallbacks
): HTMLElement {
  const valueElement = createElement("span", "card-field-value", text);
  const onFieldChanged = callbacks.onFieldChanged;
  if (onFieldChanged === undefined || !field.isWritable || !isInlineEditable(field)) {
    return valueElement;
  }

  let currentText = "";
  if (value !== null && value !== undefined) {
    currentText = String(value);
  }
  const label = field.label || field.fieldName;
  const commit = (newValue: string): void => onFieldChanged(card, field, newValue);
  const type = (field.fieldType || "").toLowerCase();

  if (field.allowedValues && field.allowedValues.length > 0) {
    attachValueMenu(valueElement, label, currentText, field.allowedValues, true, false, commit);
  } else if (type === "boolean") {
    attachValueMenu(valueElement, label, currentText, ["true", "false"], false, false, commit);
  } else {
    let inputType = "text";
    if (type === "integer" || type === "double") {
      inputType = "number";
    }
    attachTextEditor(cardElement, valueElement, label, currentText, inputType, callbacks.onCardDropped !== null, commit);
  }
  return valueElement;
}

/**
 * Cards whose empty on-card fields are currently revealed (temporary UI state, survives re-renders of the board).
 */
const expandedCardKeys = new Set<string>();

/**
 * The key of a card within the expansion state.
 */
function getCardExpansionKey(card: WorkItem): string {
  return (card.origin || "") + "|" + (card.originRelatedId || "");
}

/**
 * Appends the '...' toggle at the bottom edge of a card which temporarily reveals the empty on-card fields
 * (e.g. to fill them inline). Only rendered if the card has empty on-card fields.
 */
function appendEmptyFieldsToggle(element: HTMLElement, card: WorkItem, standardFields: string[], callbacks: BoardCallbacks): void {
  const cardFields = callbacks.cardFields || [];
  let emptyFieldCount = 0;
  // the only standard field which is hidden while empty (the others always show a value)
  if (standardFields.indexOf(StandardFields.assignedTo) >= 0 && !card.assignedTo) {
    emptyFieldCount++;
  }
  for (const field of cardFields) {
    const text = formatFieldValue(readCardField(card, field.fieldName));
    if (text === EmptyFieldLabel || text.length === 0) {
      emptyFieldCount++;
    }
  }
  if (emptyFieldCount === 0) {
    return;
  }

  const cardKey = getCardExpansionKey(card);
  const toggle = createElement("button", "card-more-fields");
  toggle.setAttribute("type", "button");
  if (expandedCardKeys.has(cardKey)) {
    toggle.textContent = "\u25B4";
    toggle.title = "Hide the empty fields";
  } else {
    toggle.textContent = "\u2026";
    toggle.title = "Show the empty fields (" + String(emptyFieldCount) + ")";
  }
  toggle.addEventListener("mousedown", (event) => event.stopPropagation());
  toggle.addEventListener("click", (event) => {
    event.stopPropagation();
    if (expandedCardKeys.has(cardKey)) {
      expandedCardKeys.delete(cardKey);
    } else {
      expandedCardKeys.add(cardKey);
    }
    element.replaceWith(createCard(card, callbacks));
  });
  element.appendChild(toggle);
}

function createCard(card: WorkItem, originalCallbacks: BoardCallbacks): HTMLElement {
  const element = createElement("article", "card");
  element.style.borderLeftColor = getCardColor(card);
  element.title = "Priority: " + String(card.manualReorderedPriority);

  // pending cards (not yet synchronized, see pendingCards.ts): animated border; until the card is synchronized
  // nothing may change it within the target system (move, fields, context menu) - only the title can be edited
  let callbacks = originalCallbacks;
  if (card.clientSyncState) {
    element.classList.add("card-sync", "card-sync-" + card.clientSyncState);
    element.title = PendingStateTexts[card.clientSyncState] + (card.clientSyncError ? "\n" + card.clientSyncError : "");
    callbacks = {
      ...originalCallbacks,
      onCardDropped: null,
      onTitleChanged: originalCallbacks.onPendingTitleChanged,
      onCardContextMenu: undefined,
      onFieldChanged: undefined,
      onStandardFieldChanged: undefined
    };
  }

  element.appendChild(createCardIdentity(card, "card-identity"));
  const title = createElement("div", "card-title", card.title);
  element.appendChild(title);

  let startTitleEdit: (() => void) | null = null;
  const onTitleChanged = callbacks.onTitleChanged;
  if (onTitleChanged !== undefined) {
    startTitleEdit = () => beginInlineTitleEdit(card, element, title, onTitleChanged, callbacks.onCardDropped !== null);
    const begin = startTitleEdit;
    title.classList.add("card-title-editable");
    title.title = "Click to edit the title";
    title.addEventListener("click", (event) => {
      event.stopPropagation();
      begin();
    });
  }

  const standardFields = callbacks.cardStandardFields || [
    StandardFields.state, StandardFields.workItemType, StandardFields.area, StandardFields.assignedTo, StandardFields.tags
  ];

  // the work item type is part of the identity line: removed there if it is not shown on the card
  if (standardFields.indexOf(StandardFields.workItemType) < 0) {
    for (const classElement of Array.from(element.querySelectorAll(".card-class"))) {
      classElement.remove();
    }
  }

  const showEmptyFields = expandedCardKeys.has(getCardExpansionKey(card));
  for (const standardField of standardFields) {
    appendStandardField(element, card, standardField, callbacks, showEmptyFields);
  }

  const cardFields = callbacks.cardFields || [];
  if (cardFields.length > 0) {
    const fieldList = createElement("div", "card-fields");
    for (const field of cardFields) {
      const value = readCardField(card, field.fieldName);
      let text = formatFieldValue(value);
      const isEmpty = text === EmptyFieldLabel || text.length === 0;

      // empty fields are hidden - the '...' at the bottom of the card reveals them temporarily (e.g. to fill them inline)
      if (isEmpty && !showEmptyFields) {
        continue;
      }
      const line = createElement("div", "card-field");
      if (isEmpty) {
        line.classList.add("card-field-empty");
        text = EmptyFieldLabel;
      }
      line.appendChild(createElement("span", "card-field-label", (field.label || field.fieldName) + ": "));
      line.appendChild(createInlineFieldValue(element, card, field, value, text, callbacks));
      line.title = field.fieldName;
      fieldList.appendChild(line);
    }
    if (fieldList.childElementCount > 0) {
      element.appendChild(fieldList);
    }
  }

  // toggle for the empty on-card fields (like Azure DevOps: '...' at the bottom edge of the card)
  appendEmptyFieldsToggle(element, card, standardFields, callbacks);

  element.tabIndex = 0;
  element.addEventListener("click", () => callbacks.onCardOpened(card));
  element.addEventListener("keydown", (event) => {
    if (event.target !== element) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      callbacks.onCardOpened(card);
    } else if (event.key === "F2" && startTitleEdit !== null) {
      event.preventDefault();
      startTitleEdit();
    }
  });

  const onCardContextMenu = callbacks.onCardContextMenu;
  if (onCardContextMenu !== undefined) {
    element.addEventListener("contextmenu", (event) => {
      if (element.classList.contains("editing")) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onCardContextMenu(card, event, startTitleEdit);
    });
  }

  if (callbacks.onCardDropped !== null) {
    element.draggable = true;
    element.addEventListener("dragstart", (event) => {
      draggedCard = card;
      draggedElement = element;
      if (event.dataTransfer !== null) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", card.origin + "#" + card.originRelatedId);
      }
      const boardGrid = element.closest(".board-grid, .mobile-board");
      if (boardGrid !== null) {
        boardGrid.classList.add("dragging-card");
      }
      // defer, otherwise the drag image would be rendered semi-transparent as well
      window.setTimeout(() => element.classList.add("dragging"), 0);
    });
    element.addEventListener("dragend", () => {
      element.classList.remove("dragging");
      // the board may have been re-rendered meanwhile (mobile column switch) - reset every board container
      document.querySelectorAll(".board-grid.dragging-card, .mobile-board.dragging-card").forEach((boardGrid) => {
        boardGrid.classList.remove("dragging-card");
      });
      draggedCard = null;
      draggedElement = null;
      clearDropHighlights();
    });
  }

  return element;
}

/**
 * Replaces the title of a card with a (multi-line, wrapping) text area.
 * Enter / leaving the field commits, Escape cancels, Shift+Enter is ignored (titles are single-line).
 */
function beginInlineTitleEdit(
  card: WorkItem,
  cardElement: HTMLElement,
  titleElement: HTMLElement,
  onTitleChanged: (card: WorkItem, title: string) => void,
  draggable: boolean
): void {
  if (cardElement.classList.contains("editing")) {
    return;
  }

  const input = document.createElement("textarea");
  input.className = "card-title-input";
  input.value = card.title || "";
  input.rows = 1;
  input.setAttribute("aria-label", "Title");

  const autoSize = (): void => {
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
  };

  let finished = false;
  const finish = (commit: boolean): void => {
    if (finished) {
      return;
    }
    finished = true;
    cardElement.classList.remove("editing");
    cardElement.draggable = draggable;
    const newTitle = input.value.replace(/\s*[\r\n]+\s*/g, " ").trim();
    if (input.parentElement !== null) {
      input.parentElement.replaceChild(titleElement, input);
    }
    if (commit && newTitle.length > 0 && newTitle !== card.title) {
      titleElement.textContent = newTitle;
      onTitleChanged(card, newTitle);
    }
    cardElement.focus();
  };

  input.addEventListener("click", (event) => event.stopPropagation());
  input.addEventListener("mousedown", (event) => event.stopPropagation());
  input.addEventListener("contextmenu", (event) => event.stopPropagation());
  input.addEventListener("input", autoSize);
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));

  cardElement.classList.add("editing");
  // otherwise text selection with the mouse would start a card drag
  cardElement.draggable = false;
  titleElement.parentElement?.replaceChild(input, titleElement);
  autoSize();
  input.focus();
  input.select();
}

function appendCards(container: HTMLElement, cards: WorkItem[], callbacks: BoardCallbacks): void {
  for (const card of cards) {
    container.appendChild(createCard(card, callbacks));
  }
}

/**
 * Surrounds the content of a column cell with the 'new card' strips (top and bottom); does nothing for read-only boards.
 * An empty column only gets one strip (top and bottom would be the same position).
 */
function addNewCardStrips(cell: HTMLElement, assignments: Assignment[], zoneCards: WorkItem[], callbacks: BoardCallbacks): void {
  const onCreateCard = callbacks.onCreateCard;
  if (onCreateCard === undefined) {
    return;
  }
  if (zoneCards.length === 0) {
    cell.prepend(createNewCardStrip("single", () => onCreateCard(assignments, zoneCards, true)));
    return;
  }
  cell.prepend(createNewCardStrip("top", () => onCreateCard(assignments, zoneCards, true)));
  cell.appendChild(createNewCardStrip("bottom", () => onCreateCard(assignments, zoneCards, false)));
}

function createNewCardStrip(position: "top" | "bottom" | "single", onClick: () => void): HTMLElement {
  const strip = createElement("button", "new-card-strip " + position, "+ New card");
  (strip as HTMLButtonElement).type = "button";
  if (position === "top") {
    strip.title = "Create a new card at the top of this column";
  } else if (position === "bottom") {
    strip.title = "Create a new card at the bottom of this column";
  } else {
    strip.title = "Create a new card in this column";
  }
  strip.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return strip;
}

function createCell(leaf: ColumnNode, column: number, row: number): HTMLElement {
  const cell = createElement("div", leaf.collapsed ? "cell collapsed" : "cell");
  if (isHiddenLeaf(leaf)) {
    cell.classList.add("hidden-column");
  }
  cell.style.gridColumn = String(column);
  cell.style.gridRow = String(row);
  return cell;
}

/** True, if the leaf (or one of its parents) is a permanently hidden column (only rendered with 'show hidden columns'). */
function isHiddenLeaf(leaf: ColumnNode): boolean {
  return leaf.hidden || hiddenAncestorKeys.has(leaf.key);
}

/** Keys of the leaves below a hidden parent column (filled while rendering the headers). */
const hiddenAncestorKeys = new Set<string>();

function markHiddenDescendants(node: ColumnNode): void {
  for (const child of node.children) {
    hiddenAncestorKeys.add(child.key);
    markHiddenDescendants(child);
  }
}

function getGroupValues(cards: WorkItem[], dimension: Dimension, callbacks: BoardCallbacks): string[] {
  const values = getDistinctValues(cards, dimension);
  if (callbacks.getGroupValues !== undefined) {
    for (const value of callbacks.getGroupValues(dimension)) {
      if (values.indexOf(value) < 0) {
        values.push(value);
      }
    }
  }
  return values;
}

function renderWithinColumnGroups(cell: HTMLElement, leaf: ColumnNode, view: ViewState, callbacks: BoardCallbacks): void {
  for (const group of getGroupValues(leaf.cards, view.groupBy, callbacks)) {
    const groupKey = "within|" + leaf.key + "|" + group;
    const groupCards = leaf.cards.filter((card) => getDimensionValue(card, view.groupBy) === group);
    const collapsed = view.collapsedGroups.has(groupKey);
    const isDropOnly = groupCards.length === 0;

    const section = createElement("section", isDropOnly ? "group-section drop-only-group" : "group-section");
    const header = createElement("div", collapsed ? "group-header within collapsed" : "group-header within");
    if (isEmptyDimensionValue(view.groupBy, group)) {
      header.classList.add("empty-value");
    }
    header.appendChild(createElement("span", "group-chevron", collapsed ? "\u25B8" : "\u25BE"));
    header.appendChild(createElement("span", "group-title", formatDimensionValue(view.groupBy, group, view)));
    header.appendChild(createElement("span", "count-pill", String(groupCards.length)));
    header.addEventListener("click", () => {
      toggle(view.collapsedGroups, groupKey);
      callbacks.onViewChanged();
    });
    section.appendChild(header);

    const body = createElement("div", "group-body");
    if (!collapsed) {
      appendCards(body, groupCards, callbacks);
    }
    section.appendChild(body);

    makeDropZone(section, body, {
      assignments: leaf.assignments.concat([createGroupAssignment(view.groupBy, group)]),
      cards: collapsed ? null : groupCards
    }, callbacks);

    cell.appendChild(section);
  }
}

/**
 * Creates the header of a column node (any level). Leaf headers of upper levels span down to the card rows.
 */
function createColumnHeader(node: ColumnNode, column: number, maxDepth: number, view: ViewState, callbacks: BoardCallbacks): HTMLElement {
  const header = createElement("div", node.depth === 0 ? "column-header level-0" : "column-header level-n");
  const stateKey = getStateColorKey(node.dimension, node.value);
  if (stateKey !== null) {
    header.classList.add("state-header-" + stateKey);
  }
  if (node.collapsed) {
    header.classList.add("collapsed");
  }
  if (node.hidden || hiddenAncestorKeys.has(node.key)) {
    header.classList.add("hidden-column");
  }
  if (node.isEmptyValue) {
    header.classList.add("empty-value");
  }
  if (node.hidden) {
    markHiddenDescendants(node);
  }

  let rowSpan = 1;
  if (node.children.length === 0) {
    rowSpan = maxDepth - node.depth;
  }
  header.style.gridColumn = column + " / span " + countLeaves(node);
  header.style.gridRow = (node.depth + 1) + " / span " + rowSpan;
  header.style.top = (node.depth * headerRowHeight) + "px";
  header.title = node.path;

  const title = createElement("button", "header-toggle");
  (title as HTMLButtonElement).type = "button";
  title.title = (node.collapsed ? "Expand " : "Collapse ") + node.path;
  if (!node.collapsed) {
    title.appendChild(createElement("span", "header-title", node.label));
  }
  title.appendChild(createElement("span", "count-pill", String(node.cards.length)));
  title.addEventListener("click", () => {
    toggle(view.collapsedColumns, node.key);
    callbacks.onViewChanged();
  });
  header.appendChild(title);

  const siblings = node.siblingValues;
  const isReorderable = siblings !== null && siblings.length > 1;
  header.addEventListener("contextmenu", (event) => {
    const items: ContextMenuItem[] = [];
    if (siblings !== null && isReorderable) {
      const index = siblings.indexOf(node.value);
      items.push(
        {
          label: "Move column to the left",
          disabled: index <= 0,
          onClick: () => {
            moveColumn(view, node.dimension, siblings, node.value, -1);
            callbacks.onViewChanged();
          }
        },
        {
          label: "Move column to the right",
          disabled: index < 0 || index >= siblings.length - 1,
          onClick: () => {
            moveColumn(view, node.dimension, siblings, node.value, 1);
            callbacks.onViewChanged();
          }
        },
        {
          label: "Move column to first",
          disabled: index <= 0,
          onClick: () => {
            moveColumnTo(view, node.dimension, siblings, node.value, 0);
            callbacks.onViewChanged();
          }
        },
        {
          label: "Move column to last",
          disabled: index < 0 || index >= siblings.length - 1,
          onClick: () => {
            moveColumnTo(view, node.dimension, siblings, node.value, siblings.length - 1);
            callbacks.onViewChanged();
          }
        }
      );
    }
    if (node.isEmptyValue) {
      const currentLabel = formatDimensionValue(node.dimension, node.value, view);
      items.push({
        label: "Rename unknown / unassigned column...",
        onClick: () => {
          const label = window.prompt("Display label for unknown / unassigned values", currentLabel);
          if (label !== null && label.trim().length > 0) {
            view.emptyValueLabels[node.dimension] = label.trim();
            callbacks.onViewChanged();
          }
        }
      });
      if (view.emptyValueLabels[node.dimension] !== undefined) {
        items.push({
          label: "Reset unknown / unassigned label",
          onClick: () => {
            delete view.emptyValueLabels[node.dimension];
            callbacks.onViewChanged();
          }
        });
      }
    }
    items.push({
      label: "Hide column",
      checked: node.hidden,
      onClick: () => {
        toggle(view.hiddenColumns, getHiddenColumnKey(node.dimension, node.value));
        callbacks.onViewChanged();
      }
    });
    if (callbacks.getColumnMenuItems !== undefined) {
      for (const item of callbacks.getColumnMenuItems(node)) {
        items.push(item);
      }
    }
    event.preventDefault();
    event.stopPropagation();
    showContextMenu(event.clientX, event.clientY, () => items);
  });

  if (node.areaExpanded !== null) {
    let drillTitle = "Show the sub-areas of '" + node.label + "' as separate columns";
    if (node.areaExpanded) {
      drillTitle = "Condense the sub-areas of '" + node.label + "' into one column";
    }
    header.appendChild(createIconButton(
      node.areaExpanded ? "header-icon-button active" : "header-icon-button",
      createIcon(node.areaExpanded ? "drillOut" : "drillIn"),
      drillTitle,
      () => {
        toggle(view.expandedAreas, node.key);
        callbacks.onViewChanged();
      }
    ));
  }

  if (node.merged !== null) {
    let mergeTitle = "Merge the sub-columns of '" + node.label + "' into one column";
    if (node.merged) {
      mergeTitle = "Split '" + node.label + "' into its sub-columns";
    }
    header.appendChild(createIconButton(
      node.merged ? "header-icon-button active" : "header-icon-button",
      createIcon(node.merged ? "split" : "merge"),
      mergeTitle,
      () => {
        toggle(view.toggledSplits, node.key);
        callbacks.onViewChanged();
      }
    ));
  }

  return header;
}

function appendHeaders(grid: HTMLElement, nodes: ColumnNode[], firstColumn: number, maxDepth: number, view: ViewState, callbacks: BoardCallbacks): void {
  let column = firstColumn;
  for (const node of nodes) {
    grid.appendChild(createColumnHeader(node, column, maxDepth, view, callbacks));
    if (node.children.length > 0) {
      appendHeaders(grid, node.children, column, maxDepth, view, callbacks);
    }
    column += countLeaves(node);
  }
}

/**
 * Renders the board as one CSS grid: one header row per column level,
 * followed by either one card row or (cross-column grouping) one header row + card row per group.
 * All columns start at the same vertical position; cards are ordered by the global priority (DESC).
 */
export function renderBoard(host: HTMLElement, cards: WorkItem[], view: ViewState, callbacks: BoardCallbacks): void {
  const sortedCards = cards.slice().sort(
    (a, b) => (Number(b.manualReorderedPriority) || 0) - (Number(a.manualReorderedPriority) || 0)
  );
  const columns = buildColumnTree(sortedCards, view);
  const leaves = collectLeaves(columns, []);
  const maxDepth = Math.max(1, getMaxDepth(columns));

  const grid = createElement("div", "board-grid");
  grid.style.gridTemplateColumns = leaves.map((leaf) => (leaf.collapsed ? collapsedColumnWidth : expandedColumnWidth)).join(" ");
  if (callbacks.onCardDropped === null) {
    grid.classList.add("read-only");
  }

  // opaque band behind all header rows: covers the column gaps and rounded corners,
  // so scrolled cells / group rows never shine through between or above the sticky headers
  const headerBackdrop = createElement("div", "header-backdrop");
  headerBackdrop.style.gridColumn = "1 / -1";
  headerBackdrop.style.gridRow = "1 / span " + maxDepth;
  grid.appendChild(headerBackdrop);

  hiddenAncestorKeys.clear();
  appendHeaders(grid, columns, 1, maxDepth, view, callbacks);

  const onAddColumn = callbacks.onAddColumn;
  if (onAddColumn !== undefined) {
    grid.style.gridTemplateColumns += " auto";
    const addColumnButton = createElement("button", "add-column-button", "+");
    (addColumnButton as HTMLButtonElement).type = "button";
    addColumnButton.title = "Add a board column";
    addColumnButton.style.gridColumn = String(leaves.length + 1);
    addColumnButton.style.gridRow = "1 / span " + maxDepth;
    addColumnButton.addEventListener("click", () => onAddColumn());
    grid.appendChild(addColumnButton);
  }

  let row = maxDepth + 1;

  if (view.groupBy !== "none" && view.groupingMode === "crossColumn") {
    for (const group of getGroupValues(sortedCards, view.groupBy, callbacks)) {
      const groupKey = "cross|" + view.groupBy + "|" + group;
      const groupCards = sortedCards.filter((card) => getDimensionValue(card, view.groupBy) === group);
      const groupAssignment = createGroupAssignment(view.groupBy, group);
      const collapsed = view.collapsedGroups.has(groupKey);
      const isDropOnly = groupCards.length === 0;

      const groupHeader = createElement("div", "group-header cross");
      if (isDropOnly) {
        groupHeader.classList.add("drop-only-group");
      }
      if (collapsed) {
        groupHeader.classList.add("collapsed");
      }
      if (isEmptyDimensionValue(view.groupBy, group)) {
        groupHeader.classList.add("empty-value");
      }
      const groupStateKey = getStateColorKey(view.groupBy, group);
      if (groupStateKey !== null) {
        groupHeader.classList.add("state-header-" + groupStateKey);
      }
      groupHeader.appendChild(createElement("span", "group-chevron", collapsed ? "\u25B8" : "\u25BE"));
      groupHeader.appendChild(createElement("span", "group-title", formatDimensionValue(view.groupBy, group, view)));
      groupHeader.appendChild(createElement("span", "count-pill", String(groupCards.length)));
      groupHeader.style.gridColumn = "1 / -1";
      groupHeader.style.gridRow = String(row);
      groupHeader.addEventListener("click", () => {
        toggle(view.collapsedGroups, groupKey);
        callbacks.onViewChanged();
      });
      makeDropZone(groupHeader, groupHeader, { assignments: [groupAssignment], cards: null }, callbacks);
      grid.appendChild(groupHeader);
      row++;

      if (!collapsed) {
        leaves.forEach((leaf, index) => {
          const cell = createCell(leaf, index + 1, row);
          const cellCards = leaf.cards.filter((card) => getDimensionValue(card, view.groupBy) === group);
          if (isDropOnly) {
            cell.classList.add("drop-only-group");
          }
          if (leaf.collapsed) {
            // collapsed columns show the number of cards per group
            cell.appendChild(createElement("div", cellCards.length > 0 ? "collapsed-count" : "collapsed-count empty", String(cellCards.length)));
          } else {
            appendCards(cell, cellCards, callbacks);
            addNewCardStrips(cell, leaf.assignments.concat([groupAssignment]), cellCards, callbacks);
          }
          makeDropZone(cell, cell, {
            assignments: leaf.assignments.concat([groupAssignment]),
            cards: leaf.collapsed ? null : cellCards
          }, callbacks);
          grid.appendChild(cell);
        });
        row++;
      }
    }

    // filler row: the columns always reach down to the bottom edge of the viewport
    leaves.forEach((leaf, index) => {
      const filler = createCell(leaf, index + 1, row);
      filler.classList.add("filler");
      grid.appendChild(filler);
    });
    row++;
  } else {
    leaves.forEach((leaf, index) => {
      const cell = createCell(leaf, index + 1, row);
      const grouped = view.groupBy !== "none";
      if (leaf.collapsed) {
        cell.appendChild(createElement("div", "collapsed-count", String(leaf.cards.length)));
        cell.appendChild(createElement("div", "collapsed-label", leaf.path));
      } else if (grouped) {
        renderWithinColumnGroups(cell, leaf, view, callbacks);
        addNewCardStrips(cell, leaf.assignments, leaf.cards, callbacks);
      } else {
        appendCards(cell, leaf.cards, callbacks);
        addNewCardStrips(cell, leaf.assignments, leaf.cards, callbacks);
      }
      makeDropZone(cell, cell, {
        assignments: leaf.assignments,
        cards: leaf.collapsed || grouped ? null : leaf.cards
      }, callbacks);
      grid.appendChild(cell);
    });
    row++;
  }

  // all rows take their natural height, the last one stretches the columns down to the bottom of the viewport
  grid.style.gridTemplateRows = "repeat(" + (row - 2) + ", auto) 1fr";

  host.replaceChildren(grid);
}

/**
 * Mobile layout (Trello-like): exactly one (leaf) column per screen width, the columns are changed by a
 * horizontal swipe (native scroll snapping). Cards are opened by a tap; moving is done in the card editor.
 * Returns the number of columns.
 */
export function renderMobileBoard(
  host: HTMLElement,
  cards: WorkItem[],
  view: ViewState,
  callbacks: BoardCallbacks,
  activeIndex: number,
  onActiveIndexChanged: (index: number) => void
): number {
  const sortedCards = cards.slice().sort(
    (a, b) => (Number(b.manualReorderedPriority) || 0) - (Number(a.manualReorderedPriority) || 0)
  );
  const leaves = collectLeaves(buildColumnTree(sortedCards, view), []);
  const pageIndex = Math.max(0, Math.min(activeIndex, leaves.length - 1));

  const container = createElement("div", "mobile-board");
  const tabs = createElement("nav", "mobile-tabs");
  const pages = createElement("div", "mobile-pages");
  const tabElements: HTMLElement[] = [];

  leaves.forEach((leaf, index) => {
    const tab = createElement("button", "mobile-tab");
    (tab as HTMLButtonElement).type = "button";
    const leafStateKey = getStateColorKey(leaf.dimension, leaf.value);
    if (leafStateKey !== null) {
      tab.classList.add("state-header-" + leafStateKey);
    }
    tab.appendChild(createElement("span", "mobile-tab-title", leaf.path));
    tab.appendChild(createElement("span", "count-pill", String(leaf.cards.length)));
    tab.addEventListener("click", () => {
      pages.scrollTo({ left: index * pages.clientWidth, behavior: "smooth" });
    });
    tabs.appendChild(tab);
    tabElements.push(tab);

    const page = createElement("section", "mobile-page");
    const header = createElement("div", "column-header level-0 mobile-page-header");
    if (leafStateKey !== null) {
      header.classList.add("state-header-" + leafStateKey);
    }
    header.appendChild(createElement("span", "header-title", leaf.path));
    header.appendChild(createElement("span", "count-pill", String(leaf.cards.length)));
    page.appendChild(header);

    const cell = createElement("div", "cell mobile-cell");
    const grouped = view.groupBy !== "none";
    if (grouped) {
      renderWithinColumnGroups(cell, leaf, view, callbacks);
    } else {
      appendCards(cell, leaf.cards, callbacks);
    }
    if (leaf.cards.length === 0) {
      cell.appendChild(createElement("div", "mobile-empty", "No cards"));
    }
    addNewCardStrips(cell, leaf.assignments, leaf.cards, callbacks);
    makeDropZone(cell, cell, { assignments: leaf.assignments, cards: grouped ? null : leaf.cards }, callbacks);
    page.appendChild(cell);
    pages.appendChild(page);

    // dropping a card onto a column tab moves it into that column (keeping its priority)
    makeDropZone(tab, tab, { assignments: leaf.assignments, cards: null }, callbacks);
  });

  // dragging a card (mouse) to the left / right edge switches to the neighbor column after a short delay
  let edgeTimer = 0;
  let edgeDirection = 0;
  const clearEdgeTimer = (): void => {
    if (edgeTimer !== 0) {
      window.clearTimeout(edgeTimer);
    }
    edgeTimer = 0;
    edgeDirection = 0;
  };
  const pageArea = createElement("div", "mobile-page-area");
  const acceptDrag = (event: DragEvent): void => {
    // the whole mobile board accepts the drag (no 'forbidden' cursor at the edges, headers or gaps)
    if (draggedCard === null || callbacks.onCardDropped === null) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer !== null) {
      event.dataTransfer.dropEffect = "move";
    }
  };
  container.addEventListener("dragover", acceptDrag);
  container.addEventListener("dragenter", acceptDrag);
  pageArea.addEventListener("drop", (event) => {
    // dropped outside of a cell (edge, header, scroll indicator): the card goes into the visible column
    const onCardDropped = callbacks.onCardDropped;
    if (draggedCard === null || onCardDropped === null || pages.clientWidth === 0) {
      return;
    }
    event.preventDefault();
    const card = draggedCard;
    const leaf = leaves[Math.round(pages.scrollLeft / pages.clientWidth)];
    clearDropHighlights();
    if (leaf !== undefined) {
      onCardDropped(card, { assignments: leaf.assignments, orderedCards: null, insertIndex: 0 });
    }
  });
  pageArea.addEventListener("dragover", (event) => {
    if (draggedCard === null || pages.clientWidth === 0) {
      return;
    }
    acceptDrag(event);
    const rect = pages.getBoundingClientRect();
    let direction = 0;
    if (event.clientX < rect.left + mobileEdgeWidth) {
      direction = -1;
    } else if (event.clientX > rect.right - mobileEdgeWidth) {
      direction = 1;
    }
    pages.classList.toggle("edge-left", direction === -1);
    pages.classList.toggle("edge-right", direction === 1);
    if (direction === edgeDirection) {
      return;
    }
    clearEdgeTimer();
    if (direction === 0) {
      return;
    }
    edgeDirection = direction;
    edgeTimer = window.setTimeout(() => {
      edgeTimer = 0;
      edgeDirection = 0;
      const target = Math.round(pages.scrollLeft / pages.clientWidth) + direction;
      if (target >= 0 && target < leaves.length) {
        pages.scrollTo({ left: target * pages.clientWidth, behavior: "smooth" });
      }
    }, mobileEdgeDelay);
  }, true);
  const endEdgeScrolling = (): void => {
    clearEdgeTimer();
    pages.classList.remove("edge-left", "edge-right");
  };
  pageArea.addEventListener("drop", endEdgeScrolling, true);
  pageArea.addEventListener("dragend", endEdgeScrolling, true);
  pageArea.addEventListener("dragleave", (event) => {
    const related = event.relatedTarget as Node | null;
    if (related === null || !pageArea.contains(related)) {
      endEdgeScrolling();
    }
  });

  const scrollIndicator = createMobileScrollIndicator(() => {
    const page = pages.children[Math.round(pages.scrollLeft / Math.max(1, pages.clientWidth))];
    if (page === undefined) {
      return null;
    }
    return page as HTMLElement;
  });
  for (const page of Array.from(pages.children)) {
    page.addEventListener("scroll", () => scrollIndicator.update(), { passive: true });
  }

  let currentIndex = pageIndex;

  const markActiveTab = (index: number): void => {
    tabElements.forEach((tab, tabIndex) => tab.classList.toggle("active", tabIndex === index));
    const activeTab = tabElements[index];
    if (activeTab !== undefined) {
      tabs.scrollTo({ left: activeTab.offsetLeft - (tabs.clientWidth - activeTab.offsetWidth) / 2, behavior: "smooth" });
    }
  };

  pages.addEventListener("scroll", () => {
    if (pages.clientWidth === 0) {
      return;
    }
    const index = Math.round(pages.scrollLeft / pages.clientWidth);
    if (index !== currentIndex) {
      currentIndex = index;
      markActiveTab(index);
      onActiveIndexChanged(index);
      scrollIndicator.update();
    }
  }, { passive: true });

  // the column tabs are at the bottom (directly above the board picker of the footer)
  pageArea.appendChild(pages);
  pageArea.appendChild(scrollIndicator.element);
  container.appendChild(pageArea);
  container.appendChild(tabs);
  host.replaceChildren(container);

  // restore the active column (after layout, otherwise the width is unknown)
  pages.scrollLeft = pageIndex * pages.clientWidth;
  markActiveTab(pageIndex);
  scrollIndicator.update();

  return leaves.length;
}

const mobileEdgeWidth = 36;
const mobileEdgeDelay = 600;
const mobileIndicatorIdleDelay = 2500;

interface MobileScrollIndicator {
  element: HTMLElement;
  update: () => void;
}

/**
 * Thin vertical scroll indicator (right edge). Touching it expands it to a bar with a 'to top' and a
 * 'to bottom' button; dragging along the track scrolls the current column proportionally.
 */
function createMobileScrollIndicator(getScroller: () => HTMLElement | null): MobileScrollIndicator {
  const element = createElement("div", "mobile-scroll");
  const topButton = createElement("button", "mobile-scroll-button", "\u25B2");
  const track = createElement("div", "mobile-scroll-track");
  const thumb = createElement("div", "mobile-scroll-thumb");
  const bottomButton = createElement("button", "mobile-scroll-button", "\u25BC");
  (topButton as HTMLButtonElement).type = "button";
  (bottomButton as HTMLButtonElement).type = "button";
  topButton.title = "To the top of the column";
  bottomButton.title = "To the bottom of the column";
  track.appendChild(thumb);
  element.appendChild(topButton);
  element.appendChild(track);
  element.appendChild(bottomButton);

  let idleTimer = 0;

  const collapseLater = (): void => {
    if (idleTimer !== 0) {
      window.clearTimeout(idleTimer);
    }
    idleTimer = window.setTimeout(() => {
      idleTimer = 0;
      element.classList.remove("expanded");
    }, mobileIndicatorIdleDelay);
  };

  const update = (): void => {
    const scroller = getScroller();
    if (scroller === null || scroller.scrollHeight <= scroller.clientHeight + 1) {
      element.hidden = true;
      return;
    }
    element.hidden = false;
    const visibleRatio = scroller.clientHeight / scroller.scrollHeight;
    const maxScroll = scroller.scrollHeight - scroller.clientHeight;
    const position = scroller.scrollTop / maxScroll;
    const thumbPercent = Math.max(8, visibleRatio * 100);
    thumb.style.height = thumbPercent + "%";
    thumb.style.top = (position * (100 - thumbPercent)) + "%";
  };

  const scrollToTrackPosition = (clientY: number): void => {
    const scroller = getScroller();
    if (scroller === null) {
      return;
    }
    const rect = track.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    scroller.scrollTop = ratio * (scroller.scrollHeight - scroller.clientHeight);
  };

  element.addEventListener("pointerdown", (event) => {
    if (!element.classList.contains("expanded")) {
      // the first touch only expands the indicator
      event.preventDefault();
      element.classList.add("expanded");
      collapseLater();
      return;
    }
    collapseLater();
    if (event.target === track || event.target === thumb) {
      event.preventDefault();
      track.setPointerCapture(event.pointerId);
      scrollToTrackPosition(event.clientY);
    }
  });
  track.addEventListener("pointermove", (event) => {
    if (track.hasPointerCapture(event.pointerId)) {
      scrollToTrackPosition(event.clientY);
      collapseLater();
    }
  });
  topButton.addEventListener("click", () => {
    const scroller = getScroller();
    if (scroller !== null && element.classList.contains("expanded")) {
      scroller.scrollTo({ top: 0, behavior: "smooth" });
    }
    collapseLater();
  });
  bottomButton.addEventListener("click", () => {
    const scroller = getScroller();
    if (scroller !== null && element.classList.contains("expanded")) {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
    }
    collapseLater();
  });

  return { element: element, update: update };
}
