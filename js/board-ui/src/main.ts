import "./app.css";
import {
  BoardRoutingFieldName,
  addCard,
  addComment,
  addRoutingKey,
  getBoardCatalog,
  getBoards,
  getCards,
  getComments,
  getDiscussionCapabilities,
  removeRoutingKey,
  renameRoutingKey,
  tryUpdateCardFields,
  validateCard
} from "./boardApi";
import { getKnownPersons, getKnownValues, setCatalog } from "./catalog";
import { BoardDescriptor, BoardFieldDefinition, RootStates, StandardFields, WorkItem, getAreaRoot, getRootState } from "./model";
import { DropTarget, renderBoard, renderMobileBoard } from "./boardRenderer";
import { openCardEditor } from "./cardEditor";
import { ContextMenuItem, showContextMenu } from "./contextMenu";
import { openConfigurationDialog } from "./configurationDialog";
import { PendingCardEntry, PendingCardOutbox, isTemporaryFailure } from "./pendingCards";
import { showErrorToast } from "./toasts";
import { FilterBar } from "./filterBar";
import { FilterChip, buildFilterTree, getFilterableFields } from "./filters";
import { Assignment, ColumnNode, countHiddenColumns, isAreaWithin } from "./columns";
import { ChromeIcons, createBoardBadge, createIconSvg, getBoardColor } from "./boardIcons";
import {
  BuiltInDimension,
  ColumnDimensionLabels,
  DefaultCardLimit,
  Dimension,
  DimensionLabels,
  EmptyFieldLabel,
  UnassignedLabel,
  ViewState,
  createDefaultViewState,
  getDimensionLabel,
  getDimensionValue,
  getFieldDefinition,
  getCardFields,
  getCardStandardFields,
  getDetailFields,
  getGroupableFields,
  getOrderedDimensions,
  isDimensionAvailable,
  isFieldDimension,
  isStandardFieldOnCard,
  loadViewState,
  normalizeArea,
  parseFieldValue,
  readCardField,
  saveViewState,
  setFieldDefinitions,
  setFieldLayout,
  toFieldDimension
} from "./viewState";

const priorityStep = 1000;

const railWideStorageKey = "uwi-board-rail-wide";

/** Whether the board rail was pinned wide (icon + name); failures of the local storage are ignored. */
function loadRailWide(): boolean {
  try {
    return window.localStorage.getItem(railWideStorageKey) === "true";
  } catch (error) {
    return false;
  }
}

function saveRailWide(wide: boolean): void {
  try {
    window.localStorage.setItem(railWideStorageKey, wide ? "true" : "false");
  } catch (error) {
    console.warn("The state of the board rail could not be stored.", error);
  }
}

/** The offered maximum numbers of loaded cards (Azure DevOps cannot return more than 20000 per query). */
const CardLimitOptions: readonly number[] = [100, 500, 1000, 2000, 5000, 10000, 20000];

/**
 * The routing field of the current board: the configured routing field of a routing table, otherwise the
 * virtual 'Board.RoutingKey' field (both are stored by the board itself, not by the connected systems).
 */
let currentRoutingFieldName: string = BoardRoutingFieldName;

function getRoutingFieldName(board: BoardDescriptor | undefined): string {

  if (board !== undefined && board.routingFieldName) {
    return board.routingFieldName;
  }

  return BoardRoutingFieldName;
}

function getCreationRoutingFieldNames(board: BoardDescriptor): string[] {

  if (board.storageFieldNames !== null && board.storageFieldNames !== undefined && board.storageFieldNames.length > 0) {
    return board.storageFieldNames;
  }

  if (board.routingFieldName && board.routingFieldName !== BoardRoutingFieldName) {
    return [board.routingFieldName];
  }

  if (board.sources !== null && board.sources !== undefined && board.sources.length > 1) {
    return ["ConcernArea"];
  }

  return [];
}

/**
 * Fills a dimension selector with the dimensions in the order of the field layout of the board (built-in dimensions
 * of the standard fields and the groupable promoted fields); the routing field is always on top.
 */
function populateDimensionSelect(select: HTMLSelectElement, labels: Partial<Record<BuiltInDimension, string>>): void {
  select.replaceChildren();

  // routing fields (stored by the board itself) are superordinate to all other dimensions - always on top
  const allFields = getGroupableFields();
  const routingFields = allFields.filter((field) => field.fieldName === currentRoutingFieldName);
  for (const field of routingFields) {
    select.appendChild(createFieldOption(field));
  }

  if (labels.none !== undefined) {
    select.appendChild(createBuiltInOption("none", labels.none));
  }

  for (const dimension of getOrderedDimensions()) {
    if (isFieldDimension(dimension)) {
      const field = getFieldDefinition(dimension);
      if (field !== undefined && field.fieldName !== currentRoutingFieldName) {
        select.appendChild(createFieldOption(field));
      }
      continue;
    }
    const label = labels[dimension];
    if (label !== undefined) {
      select.appendChild(createBuiltInOption(dimension, label));
    }
  }
}

function createBuiltInOption(dimension: BuiltInDimension, label: string): HTMLOptionElement {
  const option = document.createElement("option");
  option.value = dimension;
  option.textContent = label;
  return option;
}

function createFieldOption(field: BoardFieldDefinition): HTMLOptionElement {
  const option = document.createElement("option");
  option.value = toFieldDimension(field.fieldName);
  option.textContent = (field.label || field.fieldName) + (field.isWritable ? "" : " (read-only)");
  option.title = field.fieldName;
  return option;
}

function createSelect(labels: Partial<Record<BuiltInDimension, string>>): HTMLSelectElement {
  const select = document.createElement("select");
  populateDimensionSelect(select, labels);
  return select;
}

/**
 * Wraps a native select into a web-style combobox (custom border, chevron, focus ring).
 */
function createCombo(labelText: string, select: HTMLSelectElement): HTMLElement {
  const field = document.createElement("label");
  field.className = "toolbar-field";

  const caption = document.createElement("span");
  caption.className = "field-caption";
  caption.textContent = labelText;

  const combo = document.createElement("span");
  combo.className = "combo";
  combo.appendChild(select);

  field.appendChild(caption);
  field.appendChild(combo);
  return field;
}

/**
 * Creates a toggle switch (checkbox based, so it is keyboard accessible).
 */
function createSwitch(input: HTMLInputElement, offText: string, onText: string): HTMLElement {
  const field = document.createElement("label");
  field.className = "switch-field";

  input.type = "checkbox";
  input.className = "switch-input";

  const offLabel = document.createElement("span");
  offLabel.className = "switch-text switch-off";
  offLabel.textContent = offText;

  const track = document.createElement("span");
  track.className = "switch-track";
  track.appendChild(document.createElement("span")).className = "switch-thumb";

  const onLabel = document.createElement("span");
  onLabel.className = "switch-text switch-on";
  onLabel.textContent = onText;

  field.appendChild(input);
  field.appendChild(offLabel);
  field.appendChild(track);
  field.appendChild(onLabel);
  return field;
}

/**
 * Replaces the area root of 'area' ('/repo-alpha/ui' + '/repo-beta' -> '/repo-beta/ui').
 */
function replaceAreaRoot(area: string, targetRoot: string): string {
  const currentArea = normalizeArea(area);
  const currentRoot = getAreaRoot(currentArea);
  let rest = "";
  if (currentRoot !== "/") {
    rest = currentArea.substring(currentRoot.length);
  }
  if (targetRoot === "/") {
    return rest || "/";
  }
  return targetRoot + rest;
}

/**
 * Applies one assignment of the drop target to the field changes (working on 'pending', the card as it will be).
 * Throws if the dimension cannot be edited or two assignments contradict each other.
 */
function applyAssignment(
  pending: WorkItem, assignment: Assignment, board: BoardDescriptor | undefined, fieldChanges: Record<string, unknown>
): void {
  const value = assignment.value;

  if (isFieldDimension(assignment.dimension)) {
    const field = getFieldDefinition(assignment.dimension);
    if (field === undefined) {
      throw new Error("The field '" + getDimensionLabel(assignment.dimension) + "' is not known for this board.");
    }
    if (getDimensionValue(pending, assignment.dimension) === value) {
      return;
    }
    if (!field.isWritable) {
      throw new Error("The field '" + (field.label || field.fieldName) + "' is read-only - the card cannot be moved there.");
    }
    const parsed = parseFieldValue(field, value);
    // keep the (camelCase normalized) wire key of the card, so the contradiction check reads the new value
    let cardKey = field.fieldName;
    for (const key of Object.keys(pending)) {
      if (key.toLowerCase() === field.fieldName.toLowerCase()) {
        cardKey = key;
      }
    }
    pending[cardKey] = parsed;
    fieldChanges[field.fieldName] = parsed;
    return;
  }

  switch (assignment.dimension) {
    case "none":
      return;
    case "statusCategory":
      if (getRootState(pending.progressState) !== value) {
        pending.progressState = value;
      }
      return;
    case "status":
      if ((pending.progressState || "New") !== value) {
        pending.progressState = value;
      }
      return;
    case "area":
      if (assignment.subtree) {
        if (!isAreaWithin(pending.concernArea, value)) {
          pending.concernArea = value;
        }
      } else if (normalizeArea(pending.concernArea) !== value) {
        pending.concernArea = value;
      }
      return;
    case "areaRoot":
      if (getAreaRoot(pending.concernArea) !== value) {
        pending.concernArea = replaceAreaRoot(pending.concernArea, value);
      }
      return;
    case "assignedTo":
      pending.assignedTo = value === UnassignedLabel ? "" : value;
      return;
    case "workItemType":
      // the type of an existing work item cannot be changed by the board
      if (getDimensionValue(pending, "workItemType") !== value) {
        throw new Error("The work item type cannot be changed via drag and drop (the card is no '" + value + "').");
      }
      return;
    case "origin": {
      if (pending.origin === value) {
        return;
      }
      // composed boards: the origin is changed by moving the card into the area root of the target source
      const source = board === undefined ? undefined : (board.sources || []).find((candidate) => candidate.origin === value);
      if (source === undefined) {
        throw new Error("The origin '" + value + "' is not a source of this board - the card cannot be moved there.");
      }
      pending.concernArea = replaceAreaRoot(pending.concernArea, source.areaRoot);
      return;
    }
    default:
      throw new Error("The dimension '" + getDimensionLabel(assignment.dimension) + "' cannot be changed via drag and drop.");
  }
}

/**
 * Returns the source (origin) which owns the given board area (null = not a composed board / unknown root).
 */
function findSourceOrigin(board: BoardDescriptor | undefined, area: string): string | null {
  if (board === undefined || !board.sources) {
    return null;
  }
  const root = getAreaRoot(area);
  const source = board.sources.find((candidate) => candidate.areaRoot.toLowerCase() === root.toLowerCase());
  return source === undefined ? null : source.origin;
}

function isTransitionAllowed(board: BoardDescriptor, sourceOrigin: string, targetOrigin: string): boolean {
  return (board.allowedOriginTransitions || []).some((transition) =>
    transition.sourceOrigin.toLowerCase() === sourceOrigin.toLowerCase() &&
    transition.targetOrigin.toLowerCase() === targetOrigin.toLowerCase()
  );
}

/**
 * Modal warning dialog. Resolves true if the user confirmed.
 */
function confirmDialog(title: string, message: string, confirmText: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "confirm-dialog";

    const heading = document.createElement("h2");
    heading.className = "confirm-title";
    heading.textContent = "\u26A0 " + title;

    const text = document.createElement("p");
    text.className = "confirm-text";
    text.textContent = message;

    const buttons = document.createElement("div");
    buttons.className = "confirm-buttons";

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "button";
    cancelButton.textContent = "Cancel";

    const okButton = document.createElement("button");
    okButton.type = "button";
    okButton.className = "button button-danger";
    okButton.textContent = confirmText;

    buttons.appendChild(cancelButton);
    buttons.appendChild(okButton);
    dialog.appendChild(heading);
    dialog.appendChild(text);
    dialog.appendChild(buttons);
    document.body.appendChild(dialog);

    let result = false;
    cancelButton.addEventListener("click", () => dialog.close());
    okButton.addEventListener("click", () => {
      result = true;
      dialog.close();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(result);
    });

    dialog.showModal();
    cancelButton.focus();
  });
}

/**
 * Maps the PascalCase names of the universal fields (as returned by the card editor) onto the camelCase
 * properties of a WorkItem; additional fields keep their name.
 */
function toWireFieldName(fieldName: string): string {
  const universalFields = ["Title", "Class", "ProgressState", "ConcernArea", "AssignedTo", "Tags", "ProgressNote", "BodyContent", "BodyContentMimetype"];
  if (universalFields.indexOf(fieldName) >= 0) {
    return fieldName.charAt(0).toLowerCase() + fieldName.substring(1);
  }
  return fieldName;
}

/**
 * Calculates a priority which places the card between its new neighbours (priority is ordered DESC).
 */
function calculatePriority(target: DropTarget): number | null {
  if (target.orderedCards === null || target.orderedCards.length === 0) {
    return null;
  }

  const above = target.insertIndex > 0 ? target.orderedCards[target.insertIndex - 1] : null;
  const below = target.insertIndex < target.orderedCards.length ? target.orderedCards[target.insertIndex] : null;

  if (above !== null && below !== null) {
    const upper = Number(above.manualReorderedPriority) || 0;
    const lower = Number(below.manualReorderedPriority) || 0;
    const middle = Math.floor((upper + lower) / 2);
    if (middle <= lower) {
      return lower + 1; // no gap left - the card shares the slot with its upper neighbour
    }
    return middle;
  }
  if (above !== null) {
    return (Number(above.manualReorderedPriority) || 0) - priorityStep;
  }
  if (below !== null) {
    return (Number(below.manualReorderedPriority) || 0) + priorityStep;
  }
  return null;
}

class BoardApp {
  private boards: BoardDescriptor[] = [];

  // boards which still load in the background (slow sources / field metadata) are fetched again a little later
  private backgroundRefreshTimer = 0;
  private backgroundRefreshCount = 0;
  private backgroundRefreshBoardId = "";
  private cards: WorkItem[] = [];
  private readonly viewStates = new Map<string, ViewState>();
  /** The filter bubbles per board (kept when switching boards). */
  private readonly filterStates = new Map<string, FilterChip[]>();
  private readonly filterBar = new FilterBar((chips) => this.onFiltersChanged(chips));
  private filteredBoardId = "";
  private catalogBoardId = "";
  private loadSequence = 0;

  // new cards are shown immediately and sent in the background (persisted, retried while offline)
  private readonly outbox: PendingCardOutbox = new PendingCardOutbox({
    send: (boardId, card) => addCard(boardId, card as Partial<WorkItem>),
    updateTitle: async (boardId, key, title) => {
      await tryUpdateCardFields(boardId, { origin: key.origin, originRelatedId: key.originRelatedId } as WorkItem, { Title: title });
    },
    reload: () => this.reloadForOutbox(),
    findCreated: (entry) => this.findCreatedCard(entry),
    onChanged: () => this.render()
  });
  /** The board whose cards are currently held in 'cards' (empty while none is loaded). */
  private loadedBoardId = "";
  /** While not "none", the board area shows the loading ring instead of cards ("failed": red, stopped). */
  private boardLoadState: "none" | "loading" | "failed" = "none";
  /** Serializes inline updates (title / tags), so quick consecutive toggles do not overtake each other. */
  private pendingUpdate: Promise<void> = Promise.resolve();

  private readonly boardSelector = document.createElement("select");
  private readonly readOnlyBadge = document.createElement("span");
  private readonly columnsSelector = createSelect(ColumnDimensionLabels);
  private readonly secondLevelSelector = createSelect(DimensionLabels);
  private readonly groupBySelector = createSelect(DimensionLabels);
  private readonly crossColumnSwitch = document.createElement("input");
  private readonly crossColumnField = createSwitch(this.crossColumnSwitch, "Within column", "Cross-column rows");
  private readonly showHiddenSwitch = document.createElement("input");
  private readonly showHiddenField = createSwitch(this.showHiddenSwitch, "", "Show hidden columns");
  private readonly reloadButton = document.createElement("button");
  private readonly newCardButton = document.createElement("button");
  private readonly settingsButton = document.createElement("button");
  private readonly cardLimitSelector = document.createElement("select");
  private readonly cardOrderSelector = document.createElement("select");
  private readonly statusElement = document.createElement("span");
  private readonly boardElement = document.createElement("main");
  private readonly boardRail = document.createElement("nav");
  private readonly boardRailList = document.createElement("div");
  private readonly railPinButton = document.createElement("button");
  private readonly mobileBoardButton = document.createElement("button");
  private readonly mobileBoardList = document.createElement("div");
  private readonly mobileQuery = window.matchMedia("(max-width: 700px)");
  private mobileColumnIndex = 0;

  constructor(root: HTMLElement) {
    const toolbar = document.createElement("header");
    toolbar.className = "toolbar";

    this.readOnlyBadge.className = "readonly-badge";
    this.readOnlyBadge.textContent = "read-only";
    this.readOnlyBadge.hidden = true;

    this.reloadButton.type = "button";
    this.reloadButton.className = "icon-button";
    this.reloadButton.title = "Reload the cards and the catalogs";
    this.reloadButton.appendChild(createIconSvg(ChromeIcons.reload));
    this.statusElement.className = "status";
    this.boardElement.className = "board";
    this.setBoardLoadState("loading");

    // the board picker is only visible on small screens (fixed footer, the list opens upwards);
    // the (invisible) select keeps the selected board, wider screens use the board rail
    this.boardSelector.hidden = true;
    this.mobileBoardButton.type = "button";
    this.mobileBoardButton.className = "mobile-board-button";
    this.mobileBoardButton.addEventListener("click", (event) => {
      event.stopPropagation();
      this.mobileBoardList.hidden = !this.mobileBoardList.hidden;
    });
    this.mobileBoardList.className = "mobile-board-list";
    this.mobileBoardList.hidden = true;
    document.addEventListener("click", () => {
      this.mobileBoardList.hidden = true;
    });
    const mobileFooter = document.createElement("footer");
    mobileFooter.className = "mobile-board-footer";
    mobileFooter.appendChild(this.boardSelector);
    mobileFooter.appendChild(this.mobileBoardList);
    mobileFooter.appendChild(this.mobileBoardButton);

    this.showHiddenField.title = "Also show the columns which were hidden via their context menu";

    toolbar.appendChild(this.settingsButton);
    toolbar.appendChild(this.readOnlyBadge);
    toolbar.appendChild(createCombo("Columns", this.columnsSelector));
    toolbar.appendChild(createCombo("Sub-columns", this.secondLevelSelector));
    toolbar.appendChild(createCombo("Group by", this.groupBySelector));
    toolbar.appendChild(this.crossColumnField);
    toolbar.appendChild(this.showHiddenField);
    toolbar.appendChild(createCombo("Cards", this.cardLimitSelector));
    toolbar.appendChild(createCombo("Load", this.cardOrderSelector));
    toolbar.appendChild(this.newCardButton);
    toolbar.appendChild(this.reloadButton);
    toolbar.appendChild(this.statusElement);

    this.boardRail.className = "board-rail";
    this.boardRailList.className = "board-rail-list";
    this.railPinButton.type = "button";
    this.railPinButton.className = "board-rail-pin";
    this.railPinButton.addEventListener("click", () => {
      this.setRailWide(!this.boardRail.classList.contains("wide"));
    });
    this.boardRail.appendChild(this.boardRailList);
    this.boardRail.appendChild(this.railPinButton);
    this.setRailWide(loadRailWide());

    const content = document.createElement("div");
    content.className = "app-content";
    content.appendChild(toolbar);
    content.appendChild(this.filterBar.element);
    content.appendChild(this.boardElement);

    const shell = document.createElement("div");
    shell.className = "app-shell";
    shell.appendChild(this.boardRail);
    shell.appendChild(content);

    root.replaceChildren(shell, mobileFooter);

    this.boardSelector.addEventListener("change", () => {
      this.renderBoardRail();
      this.loadCards();
    });
    this.showHiddenSwitch.addEventListener("change", () => {
      this.currentView.showHiddenColumns = this.showHiddenSwitch.checked;
      this.render();
    });

    for (const limit of CardLimitOptions) {
      const option = document.createElement("option");
      option.value = String(limit);
      option.textContent = String(limit);
      this.cardLimitSelector.appendChild(option);
    }
    this.cardLimitSelector.title = "Maximum number of cards which are loaded";
    this.cardLimitSelector.addEventListener("change", () => {
      this.currentView.cardLimit = Number(this.cardLimitSelector.value) || DefaultCardLimit;
      this.loadCards();
    });

    const newestOption = document.createElement("option");
    newestOption.value = "newest";
    newestOption.textContent = "Newest first";
    const oldestOption = document.createElement("option");
    oldestOption.value = "oldest";
    oldestOption.textContent = "Oldest first";
    this.cardOrderSelector.appendChild(newestOption);
    this.cardOrderSelector.appendChild(oldestOption);
    this.cardOrderSelector.title = "Whether the newest or the oldest cards are loaded (by creation date)";
    this.cardOrderSelector.addEventListener("change", () => {
      this.currentView.newestFirst = this.cardOrderSelector.value !== "oldest";
      this.loadCards();
    });
    this.newCardButton.type = "button";
    this.newCardButton.className = "button";
    this.newCardButton.textContent = "+ New card";
    this.newCardButton.title = "Create a new card (or use the '+ New card' strips at the top / bottom of each column)";
    this.newCardButton.addEventListener("click", () => this.createCard([], [], true));
    this.reloadButton.addEventListener("click", () => {
      this.catalogBoardId = "";
      this.loadCards(true);
    });
    this.settingsButton.type = "button";
    this.settingsButton.className = "icon-button";
    this.settingsButton.title = "Settings: connectors and board options (icon, color, team, visible work item types, tag meanings, fields)";
    this.settingsButton.setAttribute("aria-label", "Settings");
    this.settingsButton.appendChild(createIconSvg(ChromeIcons.gear));
    this.settingsButton.addEventListener("click", async () => {
      const savedBoardId = await openConfigurationDialog(this.currentBoardId || null);
      if (savedBoardId !== null) {
        this.catalogBoardId = "";
        await this.loadBoards(savedBoardId);
      }
    });
    this.columnsSelector.addEventListener("change", () => {
      const view = this.currentView;
      view.columns = this.columnsSelector.value as Dimension;
      if (view.secondLevel === view.columns) {
        view.secondLevel = "none";
      }
      if (view.groupBy === view.columns) {
        view.groupBy = "none";
      }
      // structure changed - the old column keys are meaningless now (area columns start condensed again)
      view.collapsedColumns.clear();
      view.toggledSplits.clear();
      view.expandedAreas.clear();
      this.syncViewControls();
      this.render();
    });
    this.secondLevelSelector.addEventListener("change", () => {
      this.currentView.secondLevel = this.secondLevelSelector.value as Dimension;
      this.currentView.toggledSplits.clear();
      this.render();
    });
    this.groupBySelector.addEventListener("change", () => {
      this.currentView.groupBy = this.groupBySelector.value as Dimension;
      this.syncViewControls();
      this.render();
    });
    this.crossColumnSwitch.addEventListener("change", () => {
      this.currentView.groupingMode = this.crossColumnSwitch.checked ? "crossColumn" : "withinColumn";
      this.render();
    });
    this.mobileQuery.addEventListener("change", () => this.render());
  }

  private get currentBoardId(): string {
    return this.boardSelector.value;
  }

  private get currentBoard(): BoardDescriptor | undefined {
    return this.boards.find((candidate) => candidate.boardId === this.currentBoardId);
  }

  private get currentView(): ViewState {
    let view = this.viewStates.get(this.currentBoardId);
    if (view === undefined) {
      view = loadViewState(this.currentBoardId);
      this.viewStates.set(this.currentBoardId, view);
    }
    return view;
  }

  public start(): void {
    this.loadBoards();
  }

  /**
   * The boards offered within the navigation: hidden boards are skipped unless they are currently opened.
   */
  private get navigationBoards(): BoardDescriptor[] {
    return this.boards.filter((board) => board.isHiddenInNavigation !== true || board.boardId === this.currentBoardId);
  }

  /**
   * Renders the board rail (left edge, wider screens): one colored icon per board, plus the name when pinned wide.
   */
  private renderBoardRail(): void {
    this.boardRailList.replaceChildren();
    for (const board of this.navigationBoards) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = board.boardId === this.currentBoardId ? "board-rail-item active" : "board-rail-item";
      button.title = board.title;
      button.appendChild(createBoardBadge(board.iconName, board.color, board.boardId));
      const name = document.createElement("span");
      name.className = "board-rail-name";
      name.textContent = board.title;
      button.appendChild(name);
      button.addEventListener("click", () => {
        if (this.boardSelector.value === board.boardId) {
          return;
        }
        this.boardSelector.value = board.boardId;
        this.renderBoardRail();
        this.loadCards();
      });
      this.boardRailList.appendChild(button);
    }
    this.renderMobileBoardPicker();
  }

  /**
   * Renders the board picker of the mobile footer: the current board as button, all boards in a list opening upwards.
   */
  private renderMobileBoardPicker(): void {
    this.mobileBoardButton.replaceChildren();
    this.mobileBoardList.replaceChildren();

    const current = this.currentBoard;
    if (current !== undefined) {
      this.mobileBoardButton.appendChild(createBoardBadge(current.iconName, current.color, current.boardId));
      const currentName = document.createElement("span");
      currentName.className = "mobile-board-name";
      currentName.textContent = current.title;
      this.mobileBoardButton.appendChild(currentName);
    }

    for (const board of this.navigationBoards) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = board.boardId === this.currentBoardId ? "mobile-board-item active" : "mobile-board-item";
      item.appendChild(createBoardBadge(board.iconName, board.color, board.boardId));
      const name = document.createElement("span");
      name.className = "mobile-board-name";
      name.textContent = board.title;
      item.appendChild(name);
      item.addEventListener("click", () => {
        this.mobileBoardList.hidden = true;
        if (this.boardSelector.value === board.boardId) {
          return;
        }
        this.boardSelector.value = board.boardId;
        this.renderBoardRail();
        this.loadCards();
      });
      this.mobileBoardList.appendChild(item);
    }
  }

  private setRailWide(wide: boolean): void {
    this.boardRail.classList.toggle("wide", wide);
    this.railPinButton.classList.toggle("active", wide);
    this.railPinButton.replaceChildren(createIconSvg(wide ? ChromeIcons.collapse : ChromeIcons.expand, 16));
    this.railPinButton.title = wide ? "Collapse: show only the board icons" : "Expand: show the board icons with their names";
    saveRailWide(wide);
  }

  /**
   * Remembers the bubbles of the current board and reloads the cards (the filter is evaluated by the connector).
   */
  private onFiltersChanged(chips: FilterChip[]): void {
    this.filterStates.set(this.currentBoardId, chips);
    this.loadCards();
  }

  private async loadBoards(preferredBoardId: string = ""): Promise<void> {
    try {
      const previousBoardId = this.currentBoardId;
      this.setStatus("Loading boards...");
      this.boards = await getBoards();
      this.boardSelector.replaceChildren();
      for (const board of this.boards) {
        const option = document.createElement("option");
        option.value = board.boardId;
        option.textContent = board.title;
        this.boardSelector.appendChild(option);
      }
      const selection = preferredBoardId || previousBoardId;
      if (selection && this.boards.some((board) => board.boardId === selection)) {
        this.boardSelector.value = selection;
      }
      this.renderBoardRail();
      await this.loadCards();
    } catch (error) {
      this.cards = [];
      this.loadedBoardId = "";
      this.setBoardLoadState("failed");
      this.reportError(error);
    }
  }

  private async loadCards(refreshCatalog: boolean = false): Promise<void> {
    const boardId = this.currentBoardId;
    const sequence = ++this.loadSequence;

    // switching to another board: the cards of the previous board must never remain visible
    if (boardId !== this.loadedBoardId) {
      this.cards = [];
      this.loadedBoardId = "";
      this.setBoardLoadState("loading");
    }

    if (boardId && this.catalogBoardId !== boardId) {
      await this.loadCatalog(boardId, refreshCatalog);
      if (sequence !== this.loadSequence) {
        return;
      }
    }

    this.syncViewControls();

    if (!boardId) {
      this.cards = [];
      this.boardLoadState = "none";
      this.render();
      this.setStatus("No board available.");
      return;
    }

    try {
      this.setStatus("Loading...");
      const board = this.currentBoard;
      const filter = buildFilterTree(this.filterBar.getChips(), board === undefined ? null : board.fullTextFieldNames);
      const view = this.currentView;
      const cards = await getCards(boardId, filter, view.cardLimit, view.newestFirst);
      if (sequence !== this.loadSequence) {
        return; // a newer load was started meanwhile
      }
      this.cards = cards;
      this.loadedBoardId = boardId;
      this.boardLoadState = "none";
      // the value dropdowns of the filters also offer the values of the loaded cards
      this.refreshFilterFields(false);
      this.render();
      let statusText = cards.length + " cards";
      if (cards.length >= view.cardLimit) {
        statusText += view.newestFirst ? " (limit reached - newest shown)" : " (limit reached - oldest shown)";
      }
      if (filter !== null) {
        statusText += " (filtered)";
      }
      if (this.isBoardLoadingInBackground(boardId)) {
        statusText += " - still loading in the background...";
      }
      this.setStatus(statusText);
      this.scheduleBackgroundRefresh(boardId);
    } catch (error) {
      if (sequence === this.loadSequence) {
        if (this.loadedBoardId !== boardId) {
          this.setBoardLoadState("failed");
        }
        this.reportError(error);
      }
    }
  }

  private isBoardLoadingInBackground(boardId: string): boolean {
    const board = this.boards.find((candidate) => candidate.boardId === boardId);
    return board !== undefined && board.isLoadingInBackground === true;
  }

  /**
   * While the board still loads in the background, its descriptor (field metadata) and its cards are fetched again
   * every 3 seconds (at most 20 times per board) - the UI stays usable meanwhile.
   */
  private scheduleBackgroundRefresh(boardId: string): void {
    window.clearTimeout(this.backgroundRefreshTimer);
    if (boardId !== this.backgroundRefreshBoardId) {
      this.backgroundRefreshBoardId = boardId;
      this.backgroundRefreshCount = 0;
    }
    if (!this.isBoardLoadingInBackground(boardId) || this.backgroundRefreshCount >= 20) {
      return;
    }
    this.backgroundRefreshTimer = window.setTimeout(async () => {
      if (this.currentBoardId !== boardId) {
        return;
      }
      this.backgroundRefreshCount++;
      try {
        this.boards = await getBoards();
        this.renderBoardRail();
      } catch {
        // the next card load tries again
      }
      if (this.currentBoardId === boardId) {
        await this.loadCards();
      }
    }, 3000);
  }

  /**
   * Shows the loading ring (spinning grey while loading, red and stopped after a failure) instead of the cards.
   */
  private setBoardLoadState(state: "loading" | "failed"): void {
    this.boardLoadState = state;

    const ring = document.createElement("div");
    ring.className = "board-loading-ring";
    if (state === "failed") {
      ring.classList.add("failed");
    }

    const overlay = document.createElement("div");
    overlay.className = "board-loading";
    overlay.appendChild(ring);

    this.boardElement.classList.remove("mobile");
    this.boardElement.replaceChildren(overlay);
  }

  /**
   * Loads the catalogs (known areas / persons / tags / types) and the color rules of the board.
   * The catalog is optional - if it cannot be loaded the board works with the values of its cards.
   */
  private async loadCatalog(boardId: string, refresh: boolean): Promise<void> {
    try {
      setCatalog(await getBoardCatalog(boardId, refresh));
    } catch (error) {
      console.warn("Loading the catalog of board '" + boardId + "' failed.", error);
      setCatalog(null);
    }
    this.catalogBoardId = boardId;
  }

  /**
   * Updates the filterable fields and their known values (catalog incl. configured areas plus the loaded cards).
   */
  private refreshFilterFields(rerenderOpenForm: boolean): void {
    const board = this.currentBoard;
    // the board column field is stored by the board itself - the connected systems cannot filter it
    const filterableFields = (board === undefined ? [] : (board.fields || [])).filter((field) => field.fieldName !== currentRoutingFieldName);
    this.filterBar.setFields(getFilterableFields(filterableFields, (fieldName) => this.getKnownValues(fieldName)), rerenderOpenForm);
  }

  private syncViewControls(): void {
    const board = this.currentBoard;
    this.readOnlyBadge.hidden = !(board && board.isReadOnly);

    const view = this.currentView;

    // the field dimensions depend on the board
    currentRoutingFieldName = getRoutingFieldName(board);
    setFieldDefinitions(board === undefined ? [] : board.fields);
    setFieldLayout(board === undefined ? [] : board.fieldLayout);
    this.refreshFilterFields(true);
    if (this.filteredBoardId !== this.currentBoardId) {
      this.filteredBoardId = this.currentBoardId;
      this.filterBar.setChips(this.filterStates.get(this.currentBoardId) || [], false);
    }
    populateDimensionSelect(this.columnsSelector, ColumnDimensionLabels);
    populateDimensionSelect(this.secondLevelSelector, DimensionLabels);
    populateDimensionSelect(this.groupBySelector, DimensionLabels);
    if (!isDimensionAvailable(view.columns)) {
      view.columns = "status";
      view.collapsedColumns.clear();
      view.toggledSplits.clear();
      view.expandedAreas.clear();
    }
    if (!isDimensionAvailable(view.secondLevel)) {
      view.secondLevel = "none";
    }
    if (!isDimensionAvailable(view.groupBy)) {
      view.groupBy = "none";
    }

    this.columnsSelector.value = view.columns;
    this.secondLevelSelector.value = view.secondLevel;
    this.groupBySelector.value = view.groupBy;
    this.crossColumnSwitch.checked = view.groupingMode === "crossColumn";
    this.crossColumnSwitch.disabled = view.groupBy === "none";
    this.crossColumnField.classList.toggle("disabled", view.groupBy === "none");
    this.showHiddenSwitch.checked = view.showHiddenColumns;
    this.filterBar.setQuickTags(this.getKnownValues("Tags"));

    const limitText = String(view.cardLimit);
    let limitKnown = false;
    for (const option of Array.from(this.cardLimitSelector.options)) {
      if (option.value === limitText) {
        limitKnown = true;
      }
    }
    if (!limitKnown) {
      const option = document.createElement("option");
      option.value = limitText;
      option.textContent = limitText;
      this.cardLimitSelector.appendChild(option);
    }
    this.cardLimitSelector.value = limitText;
    this.cardOrderSelector.value = view.newestFirst ? "newest" : "oldest";
  }

  private deferredRenderTimer = 0;

  private render(): void {
    // an inline edit on a card (e.g. the title of a pending card while it is synchronized) must not be interrupted
    // by a background reload: rendering is deferred until the edit is finished
    window.clearTimeout(this.deferredRenderTimer);
    if (this.boardElement.querySelector(".card.editing") !== null) {
      this.deferredRenderTimer = window.setTimeout(() => this.render(), 400);
      return;
    }

    const board = this.currentBoard;
    const isReadOnly = board === undefined || board.isReadOnly;
    // the loaded cards plus the pending (not yet synchronized) new cards of the board
    const cards = this.loadedBoardId ? this.outbox.merge(this.loadedBoardId, this.cards) : this.cards;

    if (this.currentBoardId) {
      saveViewState(this.currentBoardId, this.currentView);
    }

    this.newCardButton.disabled = isReadOnly;
    this.updateHiddenColumnsSwitch();
    this.filterBar.setQuickTags(this.getKnownValues("Tags"));

    if (this.boardLoadState !== "none") {
      // the board is (re)loading or failed - keep the loading ring instead of rendering any cards
      this.setBoardLoadState(this.boardLoadState);
      return;
    }

    if (this.mobileQuery.matches) {
      // mouse: drag and drop within the column and (via the column tabs / the screen edges) into other columns;
      // touch: cards are moved via the editor
      this.boardElement.classList.add("mobile");
      renderMobileBoard(this.boardElement, cards, this.currentView, {
        onViewChanged: () => this.render(),
        onCardDropped: isReadOnly ? null : (card, target) => this.moveCard(card, target),
        onCardOpened: (card) => this.editCard(card),
        onTagClicked: (tag) => this.filterBar.addTagFilter(tag),
        onCreateCard: isReadOnly ? undefined : (assignments, zoneCards, atTop) => this.createCard(assignments, zoneCards, atTop),
        getGroupValues: (dimension) => this.getKnownGroupValues(dimension),
        cardFields: getCardFields(this.currentView),
        cardStandardFields: getCardStandardFields(this.currentView),
        onFieldChanged: isReadOnly ? undefined : (card, field, value) => this.updateCardField(card, field, value),
        getStandardFieldOptions: isReadOnly ? undefined : (card, standardField) => this.getStandardFieldOptions(standardField),
        onStandardFieldChanged: isReadOnly ? undefined : (card, standardField, value) => this.updateStandardField(card, standardField, value)
      }, this.mobileColumnIndex, (index) => {
        this.mobileColumnIndex = index;
      });
      return;
    }

    this.boardElement.classList.remove("mobile");
    renderBoard(this.boardElement, cards, this.currentView, {
      onViewChanged: () => this.render(),
      onCardDropped: isReadOnly ? null : (card, target) => this.moveCard(card, target),
      onCardOpened: (card) => this.editCard(card),
      onTagClicked: (tag) => this.filterBar.addTagFilter(tag),
      onTitleChanged: isReadOnly ? undefined : (card, title) => this.updateCard(card, { Title: title }),
      onPendingTitleChanged: (card, title) => this.outbox.setTitle(card.clientLocalId || "", title),
      onCardContextMenu: (card, event, startTitleEdit) => this.showCardMenu(card, event, startTitleEdit, isReadOnly),
      getColumnMenuItems: isReadOnly ? undefined : (node) => this.getRoutingColumnMenuItems(node),
      onCreateCard: isReadOnly ? undefined : (assignments, zoneCards, atTop) => this.createCard(assignments, zoneCards, atTop),
      getGroupValues: (dimension) => this.getKnownGroupValues(dimension),
      onAddColumn: this.isRoutingColumnView(isReadOnly) ? () => this.addRoutingColumn() : undefined,
      cardFields: getCardFields(this.currentView),
      cardStandardFields: getCardStandardFields(this.currentView),
      onFieldChanged: isReadOnly ? undefined : (card, field, value) => this.updateCardField(card, field, value),
      getStandardFieldOptions: isReadOnly ? undefined : (card, standardField) => this.getStandardFieldOptions(standardField),
      onStandardFieldChanged: isReadOnly ? undefined : (card, standardField, value) => this.updateStandardField(card, standardField, value)
    });
  }

  /** The 'show hidden columns' switch is only offered if columns of the current view are hidden. */
  private updateHiddenColumnsSwitch(): void {
    const view = this.currentView;
    const hiddenCount = countHiddenColumns(this.cards, view);
    this.showHiddenField.hidden = hiddenCount === 0 && !view.showHiddenColumns;
    this.showHiddenSwitch.checked = view.showHiddenColumns;
    const onText = this.showHiddenField.querySelector(".switch-on");
    if (onText !== null) {
      onText.textContent = "Show hidden columns (" + hiddenCount + ")";
    }
  }

  /** The '+' button right of the last column is offered when the (first level) columns are the board columns. */
  private isRoutingColumnView(isReadOnly: boolean): boolean {
    if (isReadOnly) {
      return false;
    }
    return this.currentView.columns === toFieldDimension(getRoutingFieldName(this.currentBoard));
  }

  private addRoutingColumn(): void {
    const boardId = this.currentBoardId;
    const routingKey = window.prompt("Name of the new board column", "");
    if (routingKey !== null && routingKey.trim().length > 0) {
      this.runRoutingKeyAction(() => addRoutingKey(boardId, routingKey.trim()), "Board column added.");
    }
  }

  /**
   * Asks for the title and creates a new card. The assignments (e.g. of the column) are applied to the new card,
   * so it appears within the column it was created in - above ('atTop') or below the given cards of that column.
   */
  private async createCard(assignments: Assignment[], zoneCards: WorkItem[], atTop: boolean): Promise<void> {
    const board = this.currentBoard;
    if (board === undefined || board.isReadOnly) {
      return;
    }

    try {
      // the card is prefilled with the values of the column it is created in
      const pending = {
        origin: "",
        originRelatedId: "",
        title: "",
        concernArea: "/",
        progressState: "New",
        manualReorderedPriority: 0,
        assignedTo: "",
        tags: []
      } as unknown as WorkItem;
      const fieldChanges: Record<string, unknown> = {};
      let preselectedClass: string | undefined = undefined;
      for (const assignment of assignments) {
        if (assignment.dimension === "workItemType") {
          // a column / group of a type preselects the type of the new card
          preselectedClass = assignment.value;
        } else {
          applyAssignment(pending, assignment, board, fieldChanges);
        }
      }

      const workItemClasses = this.getKnownValues("Class");
      const routingFieldNames = getCreationRoutingFieldNames(board);
      const editorFields = getDetailFields();
      for (const routingFieldName of routingFieldNames.slice().reverse()) {
        if (editorFields.some((field) => field.fieldName.toLowerCase() === routingFieldName.toLowerCase())) {
          continue;
        }
        const routingField = (board.fields || []).find((field) => field.fieldName.toLowerCase() === routingFieldName.toLowerCase());
        if (routingField !== undefined) {
          editorFields.unshift(routingField);
        }
      }
      const createCandidate = (values: Record<string, unknown>): Record<string, unknown> => {
        const candidate: Record<string, unknown> = {
          concernArea: pending.concernArea,
          progressState: pending.progressState,
          assignedTo: pending.assignedTo,
          tags: pending.tags,
          manualReorderedPriority: this.getNewCardPriority(zoneCards, atTop)
        };
        for (const fieldName of Object.keys(fieldChanges)) {
          candidate[fieldName] = fieldChanges[fieldName];
        }
        for (const fieldName of Object.keys(values)) {
          candidate[toWireFieldName(fieldName)] = values[fieldName];
        }
        return candidate;
      };

      const values = await openCardEditor(pending, {
        workItemClasses: workItemClasses,
        workItemClass: preselectedClass !== undefined ? preselectedClass : this.getMostUsedClass(workItemClasses),
        readOnly: false,
        states: this.getKnownValues("ProgressState"),
        areas: this.getKnownValues("ConcernArea"),
        assignees: this.getKnownValues("AssignedTo"),
        tags: this.getKnownValues("Tags"),
        fields: editorFields,
        isNew: true,
        routingFieldNames: routingFieldNames,
        validateNewCard: async (candidateValues) => {
          try {
            return await validateCard(this.currentBoardId, createCandidate(candidateValues) as Partial<WorkItem>, true);
          } catch (error) {
            console.warn("Validating the new card failed" + (isTemporaryFailure(error) ? " (not reachable)" : ""), error);
            if (isTemporaryFailure(error)) {
              return [];
            }
            return [{ message: "The card could not be validated: " + (error instanceof Error ? error.message : String(error)) }];
          }
        }
      });
      if (values === null) {
        return;
      }

      const newCard = createCandidate(values);

      // the card is shown immediately (marked as pending) and created in the background
      this.outbox.add(this.currentBoardId, newCard);
      this.setStatus("Card created - synchronizing...");
    } catch (error) {
      this.reportError(error);
    }
  }

  /** Outbox: reloads the cards of the current board (waiting for created cards / before a card is sent again). */
  private async reloadForOutbox(): Promise<void> {
    if (this.currentBoardId && this.boardLoadState === "none") {
      await this.loadCards();
    }
  }

  /**
   * Outbox: a card which was created by an attempt whose response got lost (same title / type, created after the
   * card was queued) - prevents duplicates when the card is sent again.
   */
  private findCreatedCard(entry: PendingCardEntry): { origin: string; originRelatedId: string } | null {
    if (entry.boardId !== this.loadedBoardId) {
      return null;
    }
    const title = String(entry.card["title"] || "");
    const workItemClass = entry.card["class"] ? String(entry.card["class"]) : "";
    const toleranceMs = 5 * 60 * 1000;
    for (const card of this.cards) {
      if (card.title !== title || (workItemClass && card.class && card.class !== workItemClass)) {
        continue;
      }
      const created = card["createdTimestamp"] ? Date.parse(String(card["createdTimestamp"])) : NaN;
      if (!isNaN(created) && created >= entry.createdAt - toleranceMs) {
        return { origin: card.origin, originRelatedId: card.originRelatedId };
      }
    }
    return null;
  }

  /** A click on a pending card: failed cards can be sent again or discarded, the others only show their state. */
  private handlePendingCard(card: WorkItem): void {
    const localId = card.clientLocalId || "";
    switch (card.clientSyncState) {
      case "failed":
        if (window.confirm("The card could not be created:\n" + (card.clientSyncError || "") + "\n\nOK = try again, Cancel = discard the card")) {
          this.outbox.retry(localId);
        } else if (window.confirm("Discard the card '" + card.title + "'?")) {
          this.outbox.discard(localId);
        }
        return;
      case "offline":
        if (window.confirm("The card is not created yet - the target is not reachable (" + (card.clientSyncError || "") +
          "). It is sent again automatically.\n\nOK = try again now, Cancel = keep waiting")) {
          this.outbox.retry(localId);
        }
        return;
      default:
        this.setStatus("The card is being synchronized...");
    }
  }

  /**
   * The type of most of the loaded cards (preselection of the type of new cards), the first type if no card is loaded.
   */
  private getMostUsedClass(workItemClasses: string[]): string | undefined {
    const counts = new Map<string, number>();
    for (const card of this.cards) {
      if (card.class && workItemClasses.indexOf(card.class) >= 0) {
        counts.set(card.class, (counts.get(card.class) || 0) + 1);
      }
    }
    let result: string | undefined = workItemClasses.length > 0 ? workItemClasses[0] : undefined;
    let maximum = 0;
    for (const [workItemClass, count] of counts) {
      if (count > maximum) {
        result = workItemClass;
        maximum = count;
      }
    }
    return result;
  }

  /**
   * Priority of a new card: above the first or below the last card of the column (the board sorts by priority DESC).
   * Without any cards in the column the card is placed above all loaded cards.
   */
  private getNewCardPriority(zoneCards: WorkItem[], atTop: boolean): number {
    if (zoneCards.length === 0) {
      return this.getTopPriority();
    }
    if (atTop) {
      return (Number(zoneCards[0].manualReorderedPriority) || 0) + priorityStep;
    }
    return (Number(zoneCards[zoneCards.length - 1].manualReorderedPriority) || 0) - priorityStep;
  }

  /** A priority above all loaded cards (new cards appear on top). */
  private getTopPriority(): number {
    let top = 0;
    for (const card of this.cards) {
      const priority = Number(card.manualReorderedPriority) || 0;
      if (priority > top) {
        top = priority;
      }
    }
    return top + priorityStep;
  }

  /**
   * Context menu entries of the board columns (field 'Board.RoutingKey', stored by the board itself):
   * rename a column, remove an empty column (adding is done by the '+' button right of the last column).
   */
  private getRoutingColumnMenuItems(node: ColumnNode): ContextMenuItem[] {
    if (node.dimension !== toFieldDimension(getRoutingFieldName(this.currentBoard))) {
      return [];
    }
    const boardId = this.currentBoardId;
    const isRealColumn = node.value !== EmptyFieldLabel;
    return [
      {
        label: "Rename board column...",
        disabled: !isRealColumn,
        onClick: () => {
          const routingKey = window.prompt("New name of the board column '" + node.value + "'", node.value);
          if (routingKey !== null && routingKey.trim().length > 0) {
            this.runRoutingKeyAction(() => renameRoutingKey(boardId, node.value, routingKey.trim()), "Board column renamed.");
          }
        }
      },
      {
        label: "Remove board column",
        disabled: !isRealColumn || node.cards.length > 0,
        onClick: () => {
          this.runRoutingKeyAction(() => removeRoutingKey(boardId, node.value), "Board column removed.");
        }
      }
    ];
  }

  private async runRoutingKeyAction(action: () => Promise<unknown>, successText: string): Promise<void> {
    try {
      this.setStatus("Saving...");
      await action();
      await this.loadBoards(this.currentBoardId);
      this.setStatus(successText);
    } catch (error) {
      this.reportError(error);
    }
  }

  /**
   * Right-click menu of a card: edit title, open the editor and toggle tags (sub-menu with check marks).
   */
  private showCardMenu(card: WorkItem, event: MouseEvent, startTitleEdit: (() => void) | null, isReadOnly: boolean): void {
    // tags toggled in the open menu are tracked locally, so the check marks follow without reloading
    const currentTags = new Set<string>(card.tags || []);

    showContextMenu(event.clientX, event.clientY, () => {
      const items: ContextMenuItem[] = [];

      items.push({
        label: "Edit title",
        disabled: isReadOnly || startTitleEdit === null,
        onClick: () => {
          if (startTitleEdit !== null) {
            startTitleEdit();
          }
        }
      });
      items.push({ label: "Open...", onClick: () => this.editCard(card) });

      const knownTags = new Set<string>(this.getKnownValues("Tags"));
      for (const tag of currentTags) {
        knownTags.add(tag);
      }
      const tagItems: ContextMenuItem[] = Array.from(knownTags)
        .sort((a, b) => a.localeCompare(b))
        .map((tag) => ({
          label: tag,
          checked: currentTags.has(tag),
          disabled: isReadOnly,
          keepOpen: true,
          onClick: () => {
            if (currentTags.has(tag)) {
              currentTags.delete(tag);
            } else {
              currentTags.add(tag);
            }
            this.updateCard(card, { Tags: Array.from(currentTags) });
          }
        }));

      if (tagItems.length === 0) {
        tagItems.push({ label: "(no tags known)", disabled: true });
      }
      items.push({ label: "Tags", children: tagItems });

      return items;
    });
  }

  /**
   * The values offered by the inline editor of a standard field on a card (null = not editable inline).
   * Only the assignee is edited inline - state and area are changed by moving the card or within the card dialog.
   */
  private getStandardFieldOptions(standardField: string): string[] | null {
    if (standardField === StandardFields.assignedTo) {
      return this.getKnownValues("AssignedTo");
    }
    return null;
  }

  /**
   * Saves a standard field which was edited inline on a card.
   */
  private updateStandardField(card: WorkItem, standardField: string, value: string): void {
    if (standardField === StandardFields.assignedTo) {
      this.updateCard(card, { AssignedTo: value });
    }
  }

  /**
   * Saves an additional field which was edited inline on a card (invalid values are reported, the card is re-rendered).
   */
  private updateCardField(card: WorkItem, field: BoardFieldDefinition, value: string): void {
    let parsed: unknown;
    try {
      parsed = parseFieldValue(field, value);
    } catch (error) {
      this.reportError(error);
      this.render();
      return;
    }
    const changedFields: Record<string, unknown> = {};
    changedFields[field.fieldName] = parsed;
    this.updateCard(card, changedFields);
  }

  /**
   * Saves a few fields of a card (inline edits) and reloads the board. Concurrent saves are serialized.
   */
  private updateCard(card: WorkItem, changedFields: Record<string, unknown>): void {
    this.pendingUpdate = this.pendingUpdate.then(async () => {
      try {
        this.setStatus("Saving...");
        const updated = await tryUpdateCardFields(this.currentBoardId, card, changedFields);
        if (updated === null) {
          throw new Error("The card '" + card.origin + " #" + card.originRelatedId + "' was not found (anymore).");
        }
        await this.loadCards();
        this.setStatus("Updated: " + Object.keys(changedFields).join(", "));
      } catch (error) {
        this.reportError(error);
        this.render();
      }
    });
  }

  /**
   * Known values of a universal field: the catalog of the backend merged with the values of the loaded cards.
   */
  private getKnownGroupValues(dimension: Dimension): string[] {
    if (dimension.startsWith("field:")) {
      const definition = getFieldDefinition(dimension);
      return definition !== undefined && definition.allowedValues !== null ? definition.allowedValues.slice() : [];
    }

    switch (dimension) {
      case "statusCategory":
        return Array.from(new Set(this.getKnownValues("ProgressState").map((state) => getRootState(state))));
      case "status":
        return this.getKnownValues("ProgressState");
      case "area":
        return this.getKnownValues("ConcernArea");
      case "areaRoot":
        return Array.from(new Set(this.getKnownValues("ConcernArea").map((area) => getAreaRoot(area))));
      case "assignedTo": {
        const values = this.getKnownValues("AssignedTo");
        if (values.indexOf(UnassignedLabel) < 0) {
          values.unshift(UnassignedLabel);
        }
        return values;
      }
      case "workItemType":
        return this.getKnownValues("Class");
      case "origin":
        return this.collectDistinct((card) => card.origin || "", []);
      default:
        return [];
    }
  }

  private getKnownValues(fieldName: string): string[] {
    switch (fieldName) {
      case "ConcernArea":
        return this.collectDistinct((card) => normalizeArea(card.concernArea), getKnownValues(fieldName));
      case "AssignedTo":
        return this.collectDistinct((card) => card.assignedTo, getKnownPersons());
      case "ProgressState":
        return this.collectDistinct((card) => card.progressState, RootStates);
      case "Tags": {
        const values = new Set<string>(getKnownValues(fieldName));
        for (const card of this.cards) {
          for (const tag of card.tags || []) {
            values.add(tag);
          }
        }
        return Array.from(values).sort((a, b) => a.localeCompare(b));
      }
      default:
        return getKnownValues(fieldName);
    }
  }

  private collectDistinct(selector: (card: WorkItem) => string, initial: readonly string[]): string[] {
    const values = new Set<string>(initial);
    for (const card of this.cards) {
      const value = selector(card);
      if (value) {
        values.add(value);
      }
    }
    return Array.from(values).sort((a, b) => a.localeCompare(b));
  }

  /**
   * Ensures that an area change which moves the card into another origin (composed boards) is enabled
   * and confirmed. Returns false if the user cancelled.
   */
  private async confirmOriginChange(card: WorkItem, newArea: string): Promise<boolean> {
    const board = this.currentBoard;
    if (board === undefined) {
      return true;
    }

    const sourceOrigin = findSourceOrigin(board, card.concernArea);
    const targetOrigin = findSourceOrigin(board, newArea);

    if (sourceOrigin === null || targetOrigin === null || sourceOrigin === targetOrigin) {
      return true;
    }
    if (!isTransitionAllowed(board, sourceOrigin, targetOrigin)) {
      throw new Error(
        "Moving cards from '" + sourceOrigin + "' to '" + targetOrigin + "' is not enabled for this board " +
        "(the directed origin transition must be allowed in the backend)."
      );
    }
    return confirmDialog(
      "Move card to another origin?",
      "The card '" + card.title + "' (" + card.origin + " #" + card.originRelatedId + ") will be MOVED from '" +
      sourceOrigin + "' to '" + targetOrigin + "'. It is created as a new item in the target and DELETED in the " +
      "original source - its identity (Origin/Id) changes and links to the original item may break.",
      "Move card"
    );
  }

  /**
   * Opens the card editor and saves the changed fields via 'TryUpdateEntityFields'.
   */
  private async editCard(card: WorkItem): Promise<void> {
    if (card.clientSyncState) {
      this.handlePendingCard(card);
      return;
    }
    const board = this.currentBoard;
    const isReadOnly = board === undefined || board.isReadOnly;
    const boardId = this.currentBoardId;
    let isCommentAdded = false;

    try {
      const changedFields = await openCardEditor(card, {
        readOnly: isReadOnly,
        states: this.getKnownValues("ProgressState"),
        areas: this.getKnownValues("ConcernArea"),
        assignees: this.getKnownValues("AssignedTo"),
        tags: this.getKnownValues("Tags"),
        fields: getDetailFields(),
        discussion: {
          canAdd: !isReadOnly,
          getCapabilities: () => getDiscussionCapabilities(boardId),
          getComments: () => getComments(boardId, card),
          addComment: async (text: string, textMimetype: string) => {
            // set before the call: an uncertain outcome (timeout) may have created the comment as well
            isCommentAdded = true;
            return await addComment(boardId, card, text, textMimetype);
          }
        }
      });

      if (changedFields === null) {
        // the card (revision / 'changed' timestamp) may have changed by adding comments (DS-8)
        if (isCommentAdded) {
          await this.loadCards();
        }
        return;
      }

      if ("ConcernArea" in changedFields) {
        const confirmed = await this.confirmOriginChange(card, String(changedFields["ConcernArea"]));
        if (!confirmed) {
          this.setStatus("Change cancelled.");
          return;
        }
      }

      this.setStatus("Saving...");
      const updated = await tryUpdateCardFields(this.currentBoardId, card, changedFields);
      if (updated === null) {
        throw new Error("The card '" + card.origin + " #" + card.originRelatedId + "' was not found (anymore).");
      }
      await this.loadCards();
      this.setStatus("Updated: " + Object.keys(changedFields).join(", "));
    } catch (error) {
      this.reportError(error);
    }
  }

  /**
   * Translates a drop into field updates: every column level and the group of the target zone stand for
   * a dimension value (status, area, assignee, origin), the position stands for the priority.
   * Moving a card into another origin (source) requires a confirmation and an enabled backend transition.
   */
  private async moveCard(card: WorkItem, target: DropTarget): Promise<void> {
    const board = this.currentBoard;
    const changedFields: Record<string, unknown> = {};
    const pending: WorkItem = Object.assign({}, card);
    const fieldChanges: Record<string, unknown> = {};

    try {
      for (const assignment of target.assignments) {
        applyAssignment(pending, assignment, board, fieldChanges);
      }

      for (const assignment of target.assignments) {
        const checkable = assignment.dimension !== "none" && assignment.dimension !== "origin" && !assignment.subtree;
        if (checkable && getDimensionValue(pending, assignment.dimension) !== assignment.value) {
          throw new Error("The target contradicts itself: '" + getDimensionLabel(assignment.dimension) + "' cannot be '" + assignment.value + "' here.");
        }
      }

      for (const fieldName of Object.keys(fieldChanges)) {
        changedFields[fieldName] = fieldChanges[fieldName];
      }

      if (pending.progressState !== card.progressState) {
        changedFields["ProgressState"] = pending.progressState;
      }
      if (normalizeArea(pending.concernArea) !== normalizeArea(card.concernArea)) {
        changedFields["ConcernArea"] = pending.concernArea;
      }
      if (pending.assignedTo !== card.assignedTo) {
        changedFields["AssignedTo"] = pending.assignedTo;
      }

      if ("ConcernArea" in changedFields) {
        const confirmed = await this.confirmOriginChange(card, pending.concernArea);
        if (!confirmed) {
          this.render();
          this.setStatus("Move cancelled.");
          return;
        }
      }

      const priority = calculatePriority(target);
      if (priority !== null && priority !== Number(card.manualReorderedPriority)) {
        changedFields["ManualReorderedPriority"] = priority;
      }

      if (Object.keys(changedFields).length === 0) {
        return;
      }

      this.setStatus("Saving...");
      const updated = await tryUpdateCardFields(this.currentBoardId, card, changedFields);
      if (updated === null) {
        throw new Error("The card '" + card.origin + " #" + card.originRelatedId + "' was not found (anymore).");
      }
      await this.loadCards();
      this.setStatus("Updated: " + Object.keys(changedFields).join(", "));
    } catch (error) {
      this.reportError(error);
      this.render();
    }
  }

  private setStatus(text: string): void {
    this.statusElement.textContent = text;
    this.statusElement.classList.remove("error");
  }

  private reportError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.statusElement.textContent = "Error: " + message;
    this.statusElement.classList.add("error");
    showErrorToast(message);
  }
}

let appRoot = document.getElementById("app");
if (appRoot === null) {
  appRoot = document.createElement("div");
  appRoot.id = "app";
  document.body.appendChild(appRoot);
}

new BoardApp(appRoot).start();
