import {
  BoardTagSemantic,
  ConnectorConfiguration,
  ConnectorType,
  RoutingDefinition,
  RoutingRow,
  RoutingValidationResult,
  RoutingWildcardRow,
  TagSemanticKinds,
  deleteConnectorConfiguration,
  discoverFieldSchema,
  getConnectorConfigurations,
  getFieldDefinitions,
  getTeams,
  getWorkItemClasses,
  saveConnectorConfiguration,
  testConnectorConfiguration,
  validateRoutingDefinition
} from "./boardApi";
import { BoardFieldDefinition } from "./model";
import { BoardColors, BoardIcons, DefaultBoardIconName, createBoardIconSvg, getBoardColor } from "./boardIcons";

/**
 * UI metadata of the supported connector types.
 */
interface ConnectorTypeInfo {
  type: ConnectorType;
  label: string;
  systemName: string;
}

const connectorTypeInfos: ConnectorTypeInfo[] = [
  { type: "GitHubIssues", label: "GitHub Issues", systemName: "GitHub" },
  { type: "AzureDevOps", label: "Azure DevOps", systemName: "Azure DevOps" },
  { type: "Trello", label: "Trello", systemName: "Trello" },
  { type: "FileSystem", label: "File system (JSON files)", systemName: "the file system" },
  { type: "Composite", label: "Multi-source board (combines boards)", systemName: "the source boards" }
];

/**
 * Tabs of the board configuration editor ('Routing' only for multi-source boards, 'Connection' only for the others).
 */
type ConfigTab = "General" | "Routing" | "Connection" | "Schema" | "Misc";

const configTabOrder: ConfigTab[] = ["General", "Routing", "Connection", "Schema", "Misc"];

function getConnectorTypeInfo(type: string): ConnectorTypeInfo {
  for (const info of connectorTypeInfos) {
    if (info.type === type) {
      return info;
    }
  }
  return connectorTypeInfos[0];
}

function createNewConfiguration(connectorType: ConnectorType): ConnectorConfiguration {
  return {
    boardId: "",
    title: "",
    connectorType: connectorType,
    owner: "",
    repositoryName: "",
    serverUrl: "",
    projectName: "",
    workItemType: "",
    externalBoardId: "",
    directoryPath: "",
    accessToken: "",
    hasAccessToken: false,
    removeAccessToken: false,
    apiKey: "",
    hasApiKey: false,
    isReadOnly: false,
    maxIssues: 500,
    allowFullTextApproximation: false,
    clearableFieldNames: [],
    fieldSchemaJson: "",
    promotedFieldNames: [],
    teamName: "",
    hiddenWorkItemClasses: [],
    knownWorkItemClasses: [],
    tagSemantics: [],
    iconName: "",
    color: "",
    sourceBoardIds: [],
    defaultSourceBoardId: "",
    allowCrossSourceMoves: false,
    routingDefinition: null,
    isHiddenInNavigation: false
  };
}

/**
 * The magic routing key which catches all otherwise unmatched cards (mapped to the wildcard row of the routing definition).
 */
const WildcardRoutingKey = "*";

/**
 * One key mapping of a source board within the routing editor.
 */
interface SourceRoutingLine {
  routingKey: string;
  bindingFilter: string;
}

/**
 * The routing settings of one source board within the routing editor (the display override applies to the whole source).
 */
interface SourceRouting {
  lines: SourceRoutingLine[];
  displayOverride: string;
}

/**
 * Converts a routing definition into the per-source structure of the routing editor (key = lower case source board id).
 * The wildcard row becomes a key mapping with the magic routing key '*'.
 */
function createSourceRoutings(definition: RoutingDefinition | null): Map<string, SourceRouting> {
  const result = new Map<string, SourceRouting>();
  if (definition === null) {
    return result;
  }

  const getEntry = (sourceBoardId: string): SourceRouting => {
    const key = sourceBoardId.toLowerCase();
    let entry = result.get(key);
    if (entry === undefined) {
      entry = { lines: [], displayOverride: "" };
      result.set(key, entry);
    }
    return entry;
  };

  for (const row of definition.rows || []) {
    const entry = getEntry(row.sourceBoardId);
    entry.lines.push({ routingKey: row.routingKey, bindingFilter: row.bindingFilter });
    if (entry.displayOverride.length === 0 && row.displayOverride) {
      entry.displayOverride = row.displayOverride;
    }
  }

  const wildcard = definition.wildcardRow;
  if (wildcard !== null && wildcard.isEnabled) {
    const entry = getEntry(wildcard.sourceBoardId);
    entry.lines.push({ routingKey: WildcardRoutingKey, bindingFilter: wildcard.bindingFilter });
    if (entry.displayOverride.length === 0 && wildcard.displayOverride) {
      entry.displayOverride = wildcard.displayOverride;
    }
  }

  return result;
}

function createElement<TElement extends HTMLElement>(tagName: string, className: string, text?: string): TElement {
  const element = document.createElement(tagName) as TElement;
  element.className = className;
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}

function createButton(text: string, className: string, onClick: () => void): HTMLButtonElement {
  const button = createElement<HTMLButtonElement>("button", className, text);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

function createRow(caption: string, input: HTMLElement, hint?: string, wide?: boolean): HTMLElement {
  const row = createElement<HTMLLabelElement>("label", wide ? "editor-row editor-row-wide" : "editor-row");
  row.appendChild(createElement("span", "editor-caption", caption));
  row.appendChild(input);
  if (hint !== undefined) {
    row.appendChild(createElement("span", "config-hint", hint));
  }
  return row;
}

function createTextInput(value: string, type: string = "text"): HTMLInputElement {
  const input = createElement<HTMLInputElement>("input", "editor-input");
  input.type = type;
  input.value = value;
  return input;
}

function createSecretInput(isStored: boolean, emptyPlaceholder: string): HTMLInputElement {
  const input = createTextInput("", "password");
  input.autocomplete = "off";
  input.placeholder = isStored ? "\u2022\u2022\u2022\u2022\u2022\u2022 stored - leave empty to keep" : emptyPlaceholder;
  return input;
}

function createCheckbox(checked: boolean, text: string): { row: HTMLElement; input: HTMLInputElement } {
  const input = createElement<HTMLInputElement>("input", "");
  input.type = "checkbox";
  input.checked = checked;
  const row = createElement<HTMLLabelElement>("label", "config-checkbox");
  row.appendChild(input);
  row.appendChild(document.createTextNode(" " + text));
  return { row: row, input: input };
}

/**
 * Returns a short description of the connected source (for the list of boards).
 */
function describeSource(configuration: ConnectorConfiguration): string {
  switch (configuration.connectorType) {
    case "AzureDevOps":
      return configuration.serverUrl + "/" + configuration.projectName;
    case "Trello":
      return "board " + configuration.externalBoardId;
    case "FileSystem":
      return configuration.directoryPath;
    case "Composite":
      return (configuration.sourceBoardIds || []).length + " source boards";
    default:
      return configuration.owner + "/" + configuration.repositoryName;
  }
}

/**
 * Opens the connector configuration (list of connector boards + editor).
 * 'selectBoardId' preselects a board (e.g. to edit its board properties).
 * The offered work item types are stable per board (persisted known types of the board; multi-source boards: the
 * union of the available types of the selected source boards).
 * Resolves the id of the last saved board (null, if nothing was changed).
 */
export function openConfigurationDialog(selectBoardId: string | null = null): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    let changedBoardId: string | null = null;
    let changed = false;
    let allConfigurations: ConnectorConfiguration[] = [];

    const dialog = createElement<HTMLDialogElement>("dialog", "editor-dialog config-dialog");
    const form = createElement<HTMLFormElement>("form", "editor-form");
    form.method = "dialog";

    const header = createElement("div", "editor-header");
    header.appendChild(createElement("h2", "editor-title", "\u2699 Connector configuration"));

    const body = createElement("div", "config-body");
    const list = createElement("div", "config-list");
    const editor = createElement("div", "editor-body config-editor");
    const status = createElement("div", "config-status");

    body.appendChild(list);
    body.appendChild(editor);

    const buttons = createElement("div", "confirm-buttons");
    const closeButton = createButton("Close", "button button-secondary", () => {
      if (confirmDiscard()) {
        dialog.close();
      }
    });
    buttons.appendChild(closeButton);

    form.appendChild(header);
    form.appendChild(body);
    form.appendChild(status);
    form.appendChild(buttons);
    dialog.appendChild(form);
    document.body.appendChild(dialog);

    const setStatus = (text: string, isError: boolean): void => {
      status.textContent = text;
      status.classList.toggle("error", isError);
      status.classList.toggle("success", !isError && text.length > 0);
    };

    // the selected tab survives re-rendering (e.g. after saving or changing the connector type)
    let activeTab: ConfigTab = "General";
    let selectTab: (tab: ConfigTab) => void = (tab: ConfigTab): void => {
      activeTab = tab;
    };

    // debounced live validation of the routing table (a request number discards outdated results)
    let routingValidationTimer = 0;
    let routingValidationRequest = 0;

    // unsaved changes of the board shown in the editor (displayed as marker on its item in the board list)
    let isDirty = false;
    let dirtyListItem: HTMLElement | null = null;
    const setDirty = (dirty: boolean): void => {
      isDirty = dirty;
      if (dirtyListItem !== null) {
        dirtyListItem.classList.toggle("dirty", dirty);
      }
    };
    const confirmDiscard = (): boolean => {
      if (!isDirty) {
        return true;
      }
      return window.confirm("The board has unsaved changes. Discard them?");
    };

    const renderEditor = (configuration: ConnectorConfiguration): void => {
      const isNew = configuration.boardId === "";
      const info = getConnectorTypeInfo(configuration.connectorType);

      // connector type (can only be chosen for new boards)
      const typeSelect = createElement<HTMLSelectElement>("select", "editor-input");
      for (const candidate of connectorTypeInfos) {
        const option = document.createElement("option");
        option.value = candidate.type;
        option.textContent = candidate.label;
        option.selected = candidate.type === info.type;
        typeSelect.appendChild(option);
      }
      typeSelect.disabled = !isNew;
      typeSelect.addEventListener("change", () => {
        setStatus("", false);
        renderEditor(createNewConfiguration(typeSelect.value as ConnectorType));
      });

      const titleInput = createTextInput(configuration.title);
      const readOnly = createCheckbox(configuration.isReadOnly, "read-only board (no changes are written to " + info.systemName + ")");
      const removeToken = createCheckbox(false, "remove the stored token");

      // connector specific inputs (only the ones of the selected type are shown)
      const ownerInput = createTextInput(configuration.owner);
      ownerInput.placeholder = "e.g. SmartStandards";
      const repositoryInput = createTextInput(configuration.repositoryName);
      repositoryInput.placeholder = "e.g. UniversalWorkItem.Contract";
      const serverUrlInput = createTextInput(configuration.serverUrl, "url");
      serverUrlInput.placeholder = "https://dev.azure.com/MyOrg";
      const projectInput = createTextInput(configuration.projectName);
      projectInput.placeholder = "e.g. MyProject";
      const workItemTypeInput = createTextInput(configuration.workItemType);
      workItemTypeInput.placeholder = "default: Task";
      const trelloBoardInput = createTextInput(configuration.externalBoardId);
      trelloBoardInput.placeholder = "https://trello.com/b/AbCdEf12/... or the short link";
      const directoryInput = createTextInput(configuration.directoryPath);
      directoryInput.placeholder = "e.g. C:\\Boards\\MyBoard or %LOCALAPPDATA%\\UWIboard\\MyBoard";
      const apiKeyInput = createSecretInput(configuration.hasApiKey, "API key of your Trello Power-Up");
      const maxIssuesInput = createTextInput(String(configuration.maxIssues), "number");
      maxIssuesInput.min = "1";
      maxIssuesInput.max = "5000";

      // AzureDevOps team (the options are loaded on demand, because the settings may not be saved yet)
      const teamSelect = createElement<HTMLSelectElement>("select", "editor-input");
      const setTeamOptions = (teams: string[], selected: string): void => {
        teamSelect.replaceChildren();
        const noneOption = document.createElement("option");
        noneOption.value = "";
        noneOption.textContent = "(no team - state categories only)";
        teamSelect.appendChild(noneOption);
        const names = teams.slice();
        if (selected && names.indexOf(selected) < 0) {
          names.unshift(selected);
        }
        for (const name of names) {
          const option = document.createElement("option");
          option.value = name;
          option.textContent = name;
          teamSelect.appendChild(option);
        }
        teamSelect.value = selected || "";
      };
      setTeamOptions([], configuration.teamName || "");
      const teamField = createElement("div", "config-inline");
      teamField.appendChild(teamSelect);
      teamField.appendChild(createButton("Load teams", "button button-secondary", async () => {
        if (!validate()) {
          return;
        }
        setStatus("Loading the teams...", false);
        try {
          const teams = await getTeams(collect());
          setTeamOptions(teams, teamSelect.value);
          setStatus(teams.length + " teams loaded - choose one and load / promote the field 'TeamBoard.Column'.", false);
        } catch (error) {
          setStatus(error instanceof Error ? error.message : String(error), true);
        }
      }));

      let tokenPlaceholder = "";
      let requiredInputs: HTMLInputElement[] = [];

      // the editor is structured in tabs; 'rows' always points to the element list of the tab which is filled currently
      const tabRows = new Map<ConfigTab, HTMLElement[]>();
      let rows: HTMLElement[] = [];
      const useTab = (tab: ConfigTab): void => {

        let tabList = tabRows.get(tab);
        if (tabList === undefined) {
          tabList = [];
          tabRows.set(tab, tabList);
        }
        rows = tabList;

      };

      // multi-source board: the combined single-source boards (a checkbox table)
      const selectedSources: string[] = (configuration.sourceBoardIds || []).slice();
      const sourceTable = createElement("div", "config-source-table editor-row-wide");
      const defaultSourceSelect = createElement<HTMLSelectElement>("select", "editor-input");
      const crossMoves = createCheckbox(
        configuration.allowCrossSourceMoves === true,
        "allow moving cards between the source boards (changing the root area = copy into the other system + delete)"
      );

      const getSourceTitle = (boardId: string): string => {
        const source = allConfigurations.find((candidate) => candidate.boardId === boardId);
        if (source === undefined) {
          return boardId;
        }
        return source.title;
      };

      // the selected sources in display order: the default target for new cards always comes first
      const getOrderedSources = (): string[] => {
        const ordered = selectedSources.slice();
        const index = ordered.indexOf(defaultSourceSelect.value);
        if (index > 0) {
          ordered.splice(index, 1);
          ordered.unshift(defaultSourceSelect.value);
        }
        return ordered;
      };

      const renderDefaultSourceOptions = (selected: string): void => {
        defaultSourceSelect.replaceChildren();
        for (const boardId of selectedSources) {
          const option = document.createElement("option");
          option.value = boardId;
          option.textContent = getSourceTitle(boardId) + " (" + boardId + ")";
          defaultSourceSelect.appendChild(option);
        }
        if (selectedSources.indexOf(selected) >= 0) {
          defaultSourceSelect.value = selected;
        }
      };

      const renderSourceList = (): void => {
        sourceTable.replaceChildren();
        const candidates = allConfigurations.filter(
          (candidate) => candidate.connectorType !== "Composite" && candidate.boardId !== configuration.boardId
        );
        if (candidates.length === 0) {
          sourceTable.appendChild(createElement("span", "config-hint", "Configure the single-source boards (GitHub, Azure DevOps, Trello, ...) first."));
          return;
        }

        const table = createElement<HTMLTableElement>("table", "config-table");
        const head = createElement("thead", "");
        const headRow = createElement("tr", "");
        for (const caption of ["", "Source board", "Connector", "Area root"]) {
          headRow.appendChild(createElement("th", "", caption));
        }
        head.appendChild(headRow);
        table.appendChild(head);

        const tableBody = createElement("tbody", "");
        for (const candidate of candidates) {
          const line = createElement("tr", "");
          const checkbox = createElement<HTMLInputElement>("input", "");
          checkbox.type = "checkbox";
          checkbox.checked = selectedSources.indexOf(candidate.boardId) >= 0;
          const checkCell = createElement("td", "config-table-check");
          checkCell.appendChild(checkbox);
          line.appendChild(checkCell);
          line.appendChild(createElement("td", "", candidate.title));
          line.appendChild(createElement("td", "config-table-muted", getConnectorTypeInfo(candidate.connectorType).label));
          line.appendChild(createElement("td", "config-table-muted", "/" + candidate.boardId));
          line.classList.toggle("selected", checkbox.checked);

          // the whole line toggles the checkbox
          line.addEventListener("click", (event) => {
            if (event.target !== checkbox) {
              checkbox.checked = !checkbox.checked;
              checkbox.dispatchEvent(new Event("change", { bubbles: true }));
            }
          });
          checkbox.addEventListener("change", () => {
            const index = selectedSources.indexOf(candidate.boardId);
            if (checkbox.checked && index < 0) {
              selectedSources.push(candidate.boardId);
            } else if (!checkbox.checked && index >= 0) {
              selectedSources.splice(index, 1);
            }
            line.classList.toggle("selected", checkbox.checked);
            renderDefaultSourceOptions(defaultSourceSelect.value);
            renderRouting();
            scheduleRoutingValidation();
            refreshWorkItemClasses();
          });

          tableBody.appendChild(line);
        }
        table.appendChild(tableBody);
        sourceTable.appendChild(table);
      };

      // multi-source board: the routing table, edited as one card per selected source board
      // (the magic routing key '*' is mapped to the wildcard row of the routing definition)
      // (a multi-source board always has a routing table - by default every source is routed through completely:
      // one key mapping per source with the source board id as key and without binding filter)
      let routingActive = info.type === "Composite";
      let routingFieldName = "BoardColumn";
      let routingVersion = 1;
      if (configuration.routingDefinition) {
        routingFieldName = configuration.routingDefinition.fieldName || "BoardColumn";
        routingVersion = configuration.routingDefinition.configurationVersion || 1;
      }
      const sourceRoutings = createSourceRoutings(configuration.routingDefinition || null);

      const getSourceRouting = (sourceBoardId: string): SourceRouting => {
        const key = sourceBoardId.toLowerCase();
        let entry = sourceRoutings.get(key);
        if (entry === undefined) {
          entry = { lines: [], displayOverride: "" };
          sourceRoutings.set(key, entry);
        }

        // every source board needs at least one key mapping
        if (entry.lines.length === 0) {
          entry.lines.push({ routingKey: sourceBoardId, bindingFilter: "" });
        }

        return entry;
      };

      const routingContainer = createElement("div", "config-routing editor-row-wide");
      const routingValidationBox = createElement("div", "config-routing-validation");
      const routingCards = createElement("div", "config-routing-cards");
      const fieldNameInput = createTextInput(routingFieldName);
      fieldNameInput.placeholder = "default: BoardColumn";
      fieldNameInput.addEventListener("input", () => {
        routingFieldName = fieldNameInput.value.trim();
      });
      routingContainer.appendChild(createRow(
        "Routing field",
        fieldNameInput,
        "The name of the virtual field (use it as Columns / Group by). It does not have to exist in the sources.",
        true
      ));
      routingContainer.appendChild(routingValidationBox);
      routingContainer.appendChild(routingCards);

      // every change within the routing table triggers a (debounced) validation
      routingContainer.addEventListener("input", () => {
        scheduleRoutingValidation();
      });

      const createRoutingCard = (sourceBoardId: string): HTMLElement => {
        const entry = getSourceRouting(sourceBoardId);
        const card = createElement("div", "config-routing-card");

        const title = createElement("div", "config-routing-card-title");
        title.appendChild(document.createTextNode("Route to '"));
        title.appendChild(createElement("strong", "", getSourceTitle(sourceBoardId)));
        title.appendChild(document.createTextNode("' is represented by key-value:"));
        if (sourceBoardId === defaultSourceSelect.value) {
          title.appendChild(createElement("span", "config-routing-card-badge", "default target for new cards"));
        }
        card.appendChild(title);

        const header = createElement("div", "config-routing-line config-routing-header");
        header.appendChild(createElement("span", "", "Routing key"));
        header.appendChild(createElement("span", "", "Binding filter"));
        header.appendChild(createElement("span", "", ""));
        card.appendChild(header);

        entry.lines.forEach((line, index) => {
          const lineElement = createElement("div", "config-routing-line");
          const keyInput = createTextInput(line.routingKey);
          keyInput.placeholder = "e.g. Customer A (or *)";
          const filterInput = createTextInput(line.bindingFilter);

          const updateFilterPlaceholder = (): void => {
            if (keyInput.value.trim() === WildcardRoutingKey) {
              filterInput.placeholder = "e.g. TAG=Concern:* (empty = the key is kept on the board)";
            } else {
              filterInput.placeholder = "e.g. TAG=customer-a (empty = all cards)";
            }
          };
          updateFilterPlaceholder();

          keyInput.addEventListener("input", () => {
            line.routingKey = keyInput.value;
            updateFilterPlaceholder();
          });
          filterInput.addEventListener("input", () => {
            line.bindingFilter = filterInput.value;
          });
          lineElement.appendChild(keyInput);
          lineElement.appendChild(filterInput);

          // the first key mapping of a source board cannot be removed
          if (index === 0) {
            lineElement.appendChild(createElement("span", "config-routing-spacer", ""));
          } else {
            const removeButton = createButton("\u2716", "button button-secondary", () => {
              entry.lines.splice(index, 1);
              renderRouting();
              scheduleRoutingValidation();
            });
            removeButton.title = "Remove this key mapping";
            lineElement.appendChild(removeButton);
          }

          card.appendChild(lineElement);
        });

        const cardActions = createElement("div", "config-actions");
        cardActions.appendChild(createButton("+ Add key mapping", "button button-secondary", () => {
          entry.lines.push({ routingKey: "", bindingFilter: "" });
          renderRouting();
          scheduleRoutingValidation();
        }));
        card.appendChild(cardActions);

        const overrideInput = createTextInput(entry.displayOverride);
        overrideInput.placeholder = "e.g. TAG-=customer-a (applies to all cards of this source board)";
        overrideInput.addEventListener("input", () => {
          entry.displayOverride = overrideInput.value;
        });
        card.appendChild(createRow("Display override", overrideInput, undefined, true));

        return card;
      };

      const renderRouting = (): void => {
        routingContainer.hidden = !routingActive;
        routingCards.replaceChildren();
        if (!routingActive) {
          return;
        }

        const orderedSources = getOrderedSources();
        if (orderedSources.length === 0) {
          routingCards.appendChild(createElement(
            "span", "config-hint", "Select the source boards above - every source board gets its own routing card."
          ));
          return;
        }

        for (const sourceBoardId of orderedSources) {
          routingCards.appendChild(createRoutingCard(sourceBoardId));
        }
      };

      const collectRouting = (): RoutingDefinition | null => {
        if (info.type !== "Composite" || !routingActive) {
          return null;
        }

        const rowsOfTable: RoutingRow[] = [];
        let wildcardRow: RoutingWildcardRow = { isEnabled: false, sourceBoardId: "", bindingFilter: "", displayOverride: "" };

        for (const sourceBoardId of selectedSources) {
          const entry = getSourceRouting(sourceBoardId);
          const displayOverride = entry.displayOverride.trim();

          for (const line of entry.lines) {
            const routingKey = line.routingKey.trim();
            const bindingFilter = line.bindingFilter.trim();

            // the first '*' becomes the wildcard row (a second one is reported by the validation)
            if (routingKey === WildcardRoutingKey && !wildcardRow.isEnabled) {
              wildcardRow = { isEnabled: true, sourceBoardId: sourceBoardId, bindingFilter: bindingFilter, displayOverride: displayOverride };
            } else {
              rowsOfTable.push({ routingKey: routingKey, sourceBoardId: sourceBoardId, bindingFilter: bindingFilter, displayOverride: displayOverride });
            }
          }
        }

        return {
          fieldName: routingFieldName.trim(),
          mode: "Advanced",
          rows: rowsOfTable,
          wildcardRow: wildcardRow,
          configurationVersion: routingVersion
        };
      };

      // checks which are not covered by the server-side validation of the routing table
      const getClientRoutingErrors = (): string[] => {
        const errors: string[] = [];
        if (selectedSources.length === 0) {
          errors.push("Select at least one source board.");
        }
        if (!routingActive) {
          return errors;
        }

        let wildcardCount = 0;
        for (const sourceBoardId of selectedSources) {
          for (const line of getSourceRouting(sourceBoardId).lines) {
            if (line.routingKey.trim() === WildcardRoutingKey) {
              wildcardCount++;
            }
          }
        }
        if (wildcardCount > 1) {
          errors.push("The magic routing key '*' may only be used once in the whole routing table.");
        }

        return errors;
      };

      const showRoutingValidation = (errors: string[], warnings: string[]): void => {
        routingValidationBox.replaceChildren();
        routingValidationBox.classList.remove("pending");
        routingValidationBox.classList.toggle("error", errors.length > 0);
        routingValidationBox.classList.toggle("warning", errors.length === 0 && warnings.length > 0);
        routingValidationBox.classList.toggle("success", errors.length === 0 && warnings.length === 0);

        if (errors.length === 0 && warnings.length === 0) {
          routingValidationBox.appendChild(createElement("span", "", "\u2714 The routing table is valid."));
          return;
        }

        const messages = createElement("ul", "config-routing-messages");
        for (const message of errors) {
          messages.appendChild(createElement("li", "error", "\u2716 " + message));
        }
        for (const message of warnings) {
          messages.appendChild(createElement("li", "warning", "\u26A0 " + message));
        }
        routingValidationBox.appendChild(messages);
      };

      const runRoutingValidation = async (): Promise<void> => {
        const routingToValidate = collectRouting();
        if (routingToValidate === null) {
          return;
        }

        routingValidationRequest++;
        const requestNumber = routingValidationRequest;
        const clientErrors = getClientRoutingErrors();
        let result: RoutingValidationResult;
        try {
          result = await validateRoutingDefinition(routingToValidate, selectedSources.slice());
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          result = { errors: ["The routing table could not be validated: " + message], warnings: [] };
        }

        // a newer validation (or another board) superseded this one
        if (requestNumber !== routingValidationRequest) {
          return;
        }
        showRoutingValidation(clientErrors.concat(result.errors), result.warnings);
      };

      const scheduleRoutingValidation = (): void => {
        window.clearTimeout(routingValidationTimer);
        if (info.type !== "Composite" || !routingActive) {
          return;
        }
        routingValidationBox.classList.add("pending");
        routingValidationTimer = window.setTimeout(() => {
          runRoutingValidation();
        }, 2000);
      };

      defaultSourceSelect.addEventListener("change", () => {
        renderRouting();
      });

      renderSourceList();
      renderDefaultSourceOptions(configuration.defaultSourceBoardId || "");
      renderRouting();
      if (info.type === "Composite" && routingActive) {
        runRoutingValidation();
      }

      const hiddenInNavigation = createCheckbox(
        configuration.isHiddenInNavigation === true,
        "hide this board in the board navigation (e.g. when it is only used as source of a multi-source board)"
      );

      useTab("General");
      rows.push(createElement("div", "config-section-title editor-row-wide", isNew ? "New " + info.label + " board" : "Board '" + configuration.boardId + "'"));
      rows.push(createRow("Connector type", typeSelect, undefined, true));

      if (info.type === "Composite") {
        useTab("Routing");
      } else {
        useTab("Connection");
      }

      switch (info.type) {
        case "AzureDevOps":
          titleInput.placeholder = "default: Azure DevOps: project";
          tokenPlaceholder = "Azure DevOps PAT (required)";
          requiredInputs = [serverUrlInput, projectInput];
          rows.push(createRow("Organization url", serverUrlInput, undefined, true));
          rows.push(createRow("Project", projectInput));
          rows.push(createRow("Type of new work items", workItemTypeInput));
          rows.push(createRow(
            "Team",
            teamField,
            "Optional. The columns of the Kanban board of this team (e.g. 'Signed-Off') are offered as field " +
            "'TeamBoard.Column' - promote it below to use it as Columns / Group by. Moving a card into a column also sets the mapped state.",
            true
          ));
          break;
        case "Trello":
          titleInput.placeholder = "default: Trello: board";
          tokenPlaceholder = "Trello token (required)";
          requiredInputs = [trelloBoardInput];
          rows.push(createRow("Trello board", trelloBoardInput, "Board url, short link or id.", true));
          rows.push(createRow(
            "API key",
            apiKeyInput,
            "From https://trello.com/power-ups/admin (API key of your Power-Up). Stored encrypted, never sent back to the browser.",
            true
          ));
          break;
        case "FileSystem":
          titleInput.placeholder = "default: Files: directory name";
          requiredInputs = [directoryInput];
          rows.push(createRow(
            "Directory (on the server)",
            directoryInput,
            "Every card is stored as JSON file in this directory; it is created if it does not exist.",
            true
          ));
          break;
        case "Composite":
          titleInput.placeholder = "e.g. My personal board";
          titleInput.required = true;
          requiredInputs = [titleInput];
          rows.push(createElement(
            "span", "config-hint editor-row-wide",
            "Combines the cards of several configured boards (any connector types) on one board. The credentials stay " +
            "with the source boards. The area of every card starts with the id of its source board - new cards go to the " +
            "selected target unless their area starts with another source board id."
          ));
          rows.push(createElement("div", "config-section-title editor-row-wide", "Source boards"));
          rows.push(sourceTable);
          rows.push(createRow(
            "Default target for new cards", defaultSourceSelect,
            "Only preselects the routing key in the create dialog; its routing card is always shown first.", true
          ));
          rows.push(crossMoves.row);
          rows.push(createElement("div", "config-section-title editor-row-wide", "Routing table"));
          rows.push(createElement(
            "span", "config-hint editor-row-wide",
            "Every selected source board has its own card with at least one key mapping: the routing key (the value of the " +
            "routing field on this board) and an optional binding filter (e.g. TAG=customer-a); new cards and moves write the " +
            "binding values into the source. The display override (e.g. TAG-=customer-a) applies to all cards of the source board. " +
            "The magic routing key '*' catches all other cards of its source board and may only be used once in the whole table " +
            "(binding filter TAG=Concern:* keeps the key in the source, without filter the key is kept on the board)."
          ));
          rows.push(routingContainer);
          break;
        default:
          titleInput.placeholder = "default: GitHub: owner/repository";
          tokenPlaceholder = "ghp_... / github_pat_... (empty = anonymous, public repos only)";
          requiredInputs = [ownerInput, repositoryInput];
          rows.push(createRow("Owner (user / organization)", ownerInput));
          rows.push(createRow("Repository", repositoryInput));
          break;
      }

      for (const input of requiredInputs) {
        input.required = true;
      }

      const tokenInput = createSecretInput(configuration.hasAccessToken, tokenPlaceholder);

      useTab("General");
      rows.push(createRow("Title", titleInput, undefined, true));

      useTab("Connection");
      if (info.type === "GitHubIssues") {
        rows.push(createRow(
          "Personal access token",
          tokenInput,
          "Fine-grained PAT with 'Issues: Read' (or 'Read and write' for editing). Stored encrypted on the server, never sent back to the browser.",
          true
        ));
        rows.push(createRow("Max. issues", maxIssuesInput));
      } else if (info.type === "AzureDevOps") {
        rows.push(createRow(
          "Personal access token",
          tokenInput,
          "PAT with scope 'Work Items: Read' (or 'Read & write' for editing). Stored encrypted on the server, never sent back to the browser.",
          true
        ));
      } else if (info.type === "Trello") {
        rows.push(createRow(
          "Token",
          tokenInput,
          "User token authorized for the API key (scope 'read' or 'read,write'). Stored encrypted on the server.",
          true
        ));
      }

      if (info.type === "Composite") {
        readOnly.input.nextSibling!.textContent = " read-only board (no changes are written to the source boards)";
      }
      useTab("General");
      rows.push(readOnly.row);
      rows.push(hiddenInNavigation.row);

      useTab("Connection");
      if (configuration.hasAccessToken && info.type === "GitHubIssues") {
        rows.push(removeToken.row);
      }

      // advanced Azure DevOps settings
      const fullText = createCheckbox(
        configuration.allowFullTextApproximation === true,
        "approximate 'contains' filters on long texts via full-text search ('CONTAINS WORDS', word/prefix matching)"
      );
      const clearableInput = createTextInput((configuration.clearableFieldNames || []).join(", "));
      clearableInput.placeholder = "e.g. Tags, AssignedTo, Custom.Severity (empty = nothing is cleared)";

      if (info.type === "AzureDevOps") {
        rows.push(createElement("div", "config-section-title editor-row-wide", "Advanced"));
        rows.push(fullText.row);
        rows.push(createRow(
          "Clearable fields",
          clearableInput,
          "Fields which may be CLEARED when a whole card is saved with an empty value. By default empty values keep the " +
          "current value, so no data gets lost. Editing single fields can always clear them.",
          true
        ));
      }

      // field schema overlay (all connector types: declares the additional fields offered as columns / groups)
      const schemaInput = createElement<HTMLTextAreaElement>("textarea", "editor-input config-schema");
      schemaInput.rows = 8;
      schemaInput.spellcheck = false;
      schemaInput.value = configuration.fieldSchemaJson || "";
      schemaInput.placeholder =
        "{\n  \"includeDiscoveredFields\": true,\n  \"fields\": [\n" +
        "    { \"fieldName\": \"Custom.Severity\", \"label\": \"Severity\", \"allowedValues\": [\"1 - Critical\", \"2 - High\"] },\n" +
        "    { \"fieldName\": \"System.Reason\", \"hidden\": true }\n  ]\n}";

      let schemaHint = "Optional. Declares/overrides the additional fields which can be chosen as Columns, Sub-columns and Group by " +
        "(label, type, allowed values, hidden, writable=false). Empty = only the fields discovered from " + info.systemName + ".";
      if (info.type !== "AzureDevOps") {
        schemaHint = "Optional. Declares the additional fields of the cards which can be chosen as Columns, Sub-columns and Group by " +
          "(fieldName, label, type, allowedValues, writable).";
      }
      useTab("Schema");
      rows.push(createElement("div", "config-section-title editor-row-wide", "Field schema"));
      rows.push(createRow("Field schema (JSON)", schemaInput, schemaHint, true));

      const formatSchema = (): boolean => {
        const text = schemaInput.value.trim();
        if (text.length === 0) {
          return true;
        }
        try {
          schemaInput.value = JSON.stringify(JSON.parse(text), null, 2);
          return true;
        } catch (error) {
          selectTab("Schema");
          setStatus("The field schema is no valid JSON: " + (error instanceof Error ? error.message : String(error)), true);
          schemaInput.focus();
          return false;
        }
      };

      const schemaActions = createElement("div", "config-actions editor-row-wide");
      schemaActions.appendChild(createButton("Format", "button button-secondary", () => {
        if (formatSchema()) {
          setStatus("", false);
        }
      }));
      if (info.type === "AzureDevOps") {
        schemaActions.appendChild(createButton("Load fields from " + info.systemName, "button button-secondary", async () => {
          if (!validate()) {
            return;
          }
          if (schemaInput.value.trim().length > 0 &&
            !window.confirm("Replace the current field schema with the fields discovered from " + info.systemName + "?")) {
            return;
          }
          setStatus("Loading the fields of " + info.systemName + "...", false);
          try {
            schemaInput.value = await discoverFieldSchema(collect());
            setStatus("\u2714 Fields loaded - adjust (rename, hide, restrict) and save.", false);
          } catch (error) {
            setStatus(error instanceof Error ? error.message : String(error), true);
          }
        }));
      }
      rows.push(schemaActions);

      // promoted fields: discovered / declared fields which become "real" board fields (dropdowns, filters, card details)
      const promotedNames = new Set<string>((configuration.promotedFieldNames || []).map((name) => name.toLowerCase()));
      const promotedOriginalNames = new Map<string, string>();
      for (const name of configuration.promotedFieldNames || []) {
        promotedOriginalNames.set(name.toLowerCase(), name);
      }
      const promotedList = createElement("div", "config-promoted-list editor-row-wide");

      const renderPromotedSummary = (): void => {
        promotedList.replaceChildren();
        if (promotedOriginalNames.size === 0) {
          promotedList.appendChild(createElement("span", "config-hint", "No field is promoted yet - load the fields and tick the ones you need."));
          return;
        }
        for (const name of promotedOriginalNames.values()) {
          promotedList.appendChild(createElement("span", "config-promoted-chip", name));
        }
      };

      const renderPromotedFields = (fields: BoardFieldDefinition[]): void => {
        promotedList.replaceChildren();
        if (fields.length === 0) {
          promotedList.appendChild(createElement(
            "span", "config-hint", "No additional fields found - declare them via the field schema (JSON) above."
          ));
          return;
        }
        const sorted = fields.slice().sort((a, b) => (a.label || a.fieldName).localeCompare(b.label || b.fieldName));
        for (const field of sorted) {
          const key = field.fieldName.toLowerCase();
          const checkbox = createCheckbox(promotedNames.has(key), (field.label || field.fieldName));
          checkbox.row.classList.add("config-promoted-item");
          checkbox.row.title = field.fieldName + " (" + field.fieldType + (field.isWritable ? "" : ", read-only") + ")";
          checkbox.row.appendChild(createElement("span", "config-promoted-detail", field.fieldName + " \u00B7 " + field.fieldType));
          checkbox.input.addEventListener("change", () => {
            if (checkbox.input.checked) {
              promotedNames.add(key);
              promotedOriginalNames.set(key, field.fieldName);
            } else {
              promotedNames.delete(key);
              promotedOriginalNames.delete(key);
            }
          });
          promotedList.appendChild(checkbox.row);
        }
      };

      const loadPromotableFields = async (): Promise<void> => {
        if (!validate()) {
          return;
        }
        setStatus("Loading the fields of " + info.systemName + "...", false);
        try {
          renderPromotedFields(await getFieldDefinitions(collect()));
          setStatus("Tick the fields which should be offered as columns, groups, filters and in the card details - then save.", false);
        } catch (error) {
          setStatus(error instanceof Error ? error.message : String(error), true);
        }
      };

      rows.push(createElement("div", "config-section-title editor-row-wide", "Promoted fields"));
      rows.push(createElement(
        "span", "config-hint editor-row-wide",
        "Promoted fields appear in the Columns / Sub-columns / Group by selectors, in the filter bar and in the card details."
      ));
      rows.push(promotedList);
      const promotedActions = createElement("div", "config-actions editor-row-wide");
      promotedActions.appendChild(createButton("Load fields", "button button-secondary", () => {
        loadPromotableFields();
      }));
      rows.push(promotedActions);
      renderPromotedSummary();

      // board properties: shown work item types (opt-out - types which are not unticked are shown, so newly
      // discovered types are shown by default; persisted as the list of hidden work item types)
      const hiddenClasses = new Set<string>(configuration.hiddenWorkItemClasses || []);
      const addedClasses = new Set<string>();
      const shownTypesTable = createElement("div", "config-source-table editor-row-wide");
      const addTypeInput = createTextInput("");
      addTypeInput.placeholder = "e.g. AzureDevOps.Epic";

      // the available types are stable per board: single-source boards use their persisted known types, multi-source
      // boards the union of the selected sources without the types hidden there (those cards are not available at all)
      const getInitialWorkItemClasses = (): string[] => {
        if (configuration.connectorType !== "Composite") {
          return (configuration.knownWorkItemClasses || []).slice();
        }
        const union = new Set<string>();
        for (const sourceBoardId of selectedSources) {
          const source = allConfigurations.find((candidate) => candidate.boardId === sourceBoardId);
          if (source === undefined) {
            continue;
          }
          const sourceHidden = new Set<string>((source.hiddenWorkItemClasses || []).map((value) => value.toLowerCase()));
          for (const value of source.knownWorkItemClasses || []) {
            if (!sourceHidden.has(value.toLowerCase())) {
              union.add(value);
            }
          }
        }
        return Array.from(union);
      };
      let availableClasses: string[] = getInitialWorkItemClasses();

      const renderShownTypes = (): void => {
        shownTypesTable.replaceChildren();
        const candidates = new Set<string>(availableClasses);
        for (const value of hiddenClasses) {
          candidates.add(value);
        }
        for (const value of addedClasses) {
          candidates.add(value);
        }
        if (candidates.size === 0) {
          shownTypesTable.appendChild(createElement(
            "span", "config-hint", "No work item types known yet - all types are shown (add a type by name to hide it)."
          ));
          return;
        }

        const table = createElement<HTMLTableElement>("table", "config-table");
        const head = createElement("thead", "");
        const headRow = createElement("tr", "");
        for (const caption of ["", "Work item type"]) {
          headRow.appendChild(createElement("th", "", caption));
        }
        head.appendChild(headRow);
        table.appendChild(head);

        const tableBody = createElement("tbody", "");
        for (const value of Array.from(candidates).sort((a, b) => a.localeCompare(b))) {
          const line = createElement("tr", "");
          const checkbox = createElement<HTMLInputElement>("input", "");
          checkbox.type = "checkbox";
          checkbox.checked = !hiddenClasses.has(value);
          const checkCell = createElement("td", "config-table-check");
          checkCell.appendChild(checkbox);
          line.appendChild(checkCell);
          line.appendChild(createElement("td", "", value));
          line.classList.toggle("selected", checkbox.checked);

          // the whole line toggles the checkbox
          line.addEventListener("click", (event) => {
            if (event.target !== checkbox) {
              checkbox.checked = !checkbox.checked;
              checkbox.dispatchEvent(new Event("change", { bubbles: true }));
            }
          });
          checkbox.addEventListener("change", () => {
            if (checkbox.checked) {
              hiddenClasses.delete(value);
            } else {
              hiddenClasses.add(value);
            }
            line.classList.toggle("selected", checkbox.checked);
          });

          tableBody.appendChild(line);
        }
        table.appendChild(tableBody);
        shownTypesTable.appendChild(table);
      };

      useTab("General");
      rows.push(createElement("div", "config-section-title editor-row-wide", "Appearance"));

      // board properties: icon and color (board navigation)
      let selectedIcon = configuration.iconName || DefaultBoardIconName;
      let selectedColor = getBoardColor(configuration.color, configuration.boardId || titleInput.value || "new");
      const appearance = createElement("div", "config-appearance editor-row-wide");
      const iconList = createElement("div", "config-icon-list");
      const colorList = createElement("div", "config-color-list");
      const colorInput = createTextInput(selectedColor, "color");
      colorInput.className = "config-color-input";
      colorInput.title = "Custom color";

      const renderAppearance = (): void => {
        iconList.replaceChildren();
        for (const icon of BoardIcons) {
          const button = createButton("", "config-icon-choice", () => {
            selectedIcon = icon.name;
            renderAppearance();
          });
          button.title = icon.label;
          button.style.backgroundColor = selectedColor;
          button.classList.toggle("selected", icon.name === selectedIcon);
          button.appendChild(createBoardIconSvg(icon));
          iconList.appendChild(button);
        }
        colorList.replaceChildren();
        for (const color of BoardColors) {
          const swatch = createButton("", "config-color-choice", () => {
            selectedColor = color;
            colorInput.value = color;
            renderAppearance();
          });
          swatch.title = color;
          swatch.style.backgroundColor = color;
          swatch.classList.toggle("selected", color.toLowerCase() === selectedColor.toLowerCase());
          colorList.appendChild(swatch);
        }
        colorList.appendChild(colorInput);
      };
      colorInput.addEventListener("input", () => {
        selectedColor = colorInput.value;
        renderAppearance();
      });
      appearance.appendChild(createElement("span", "editor-caption", "Icon and color (board navigation)"));
      appearance.appendChild(iconList);
      appearance.appendChild(colorList);
      rows.push(appearance);
      renderAppearance();

      useTab("Misc");
      rows.push(createElement("div", "config-section-title editor-row-wide", "Shown work item types"));
      rows.push(createElement(
        "span", "config-hint editor-row-wide",
        "Only ticked work item types are shown on this board. Newly discovered types are shown by default."
      ));
      rows.push(shownTypesTable);
      const addTypeActions = createElement("div", "config-inline editor-row-wide");
      addTypeActions.appendChild(addTypeInput);
      addTypeActions.appendChild(createButton("Add type", "button button-secondary", () => {
        const value = addTypeInput.value.trim();
        if (value.length > 0) {
          addedClasses.add(value);
          addTypeInput.value = "";
          renderShownTypes();
        }
      }));
      rows.push(addTypeActions);
      renderShownTypes();

      // board properties: tag semantics
      const tagSemantics: BoardTagSemantic[] = (configuration.tagSemantics || []).map((entry) => ({
        tag: entry.tag, semantic: entry.semantic, value: entry.value
      }));
      const tagTable = createElement("div", "config-tag-semantics editor-row-wide");

      const renderTagSemantics = (): void => {
        tagTable.replaceChildren();
        if (tagSemantics.length === 0) {
          tagTable.appendChild(createElement("span", "config-hint", "All tags are plain tags."));
        }
        tagSemantics.forEach((entry, index) => {
          const line = createElement("div", "config-inline");
          const tagInput = createTextInput(entry.tag);
          tagInput.placeholder = "tag";
          tagInput.addEventListener("input", () => {
            entry.tag = tagInput.value;
          });
          const semanticSelect = createElement<HTMLSelectElement>("select", "editor-input");
          for (const kind of TagSemanticKinds) {
            const option = document.createElement("option");
            option.value = kind;
            option.textContent = kind;
            semanticSelect.appendChild(option);
          }
          semanticSelect.value = entry.semantic || "Tag";
          semanticSelect.addEventListener("change", () => {
            entry.semantic = semanticSelect.value;
          });
          const valueInput = createTextInput(entry.value);
          valueInput.placeholder = "value, e.g. /area, Working, Working.Review";
          valueInput.addEventListener("input", () => {
            entry.value = valueInput.value;
          });
          line.appendChild(tagInput);
          line.appendChild(semanticSelect);
          line.appendChild(valueInput);
          line.appendChild(createButton("\u2716", "button button-secondary", () => {
            tagSemantics.splice(index, 1);
            renderTagSemantics();
          }));
          tagTable.appendChild(line);
        });
      };

      rows.push(createElement("div", "config-section-title editor-row-wide", "Tag meanings"));
      rows.push(createElement(
        "span", "config-hint editor-row-wide",
        "Gives tags a meaning: ConcernArea (value: area path), State (value: root state), SubState (value: e.g. 'Working.Review'), " +
        "High/LowPriorityIndicator (priority marker)."
      ));
      rows.push(tagTable);
      const tagActions = createElement("div", "config-actions editor-row-wide");
      tagActions.appendChild(createButton("+ Add tag meaning", "button button-secondary", () => {
        tagSemantics.push({ tag: "", semantic: "SubState", value: "" });
        renderTagSemantics();
      }));
      rows.push(tagActions);
      renderTagSemantics();

      const collect = (): ConnectorConfiguration => ({
        boardId: configuration.boardId,
        title: titleInput.value.trim(),
        connectorType: info.type,
        owner: ownerInput.value.trim(),
        repositoryName: repositoryInput.value.trim(),
        serverUrl: serverUrlInput.value.trim(),
        projectName: projectInput.value.trim(),
        workItemType: workItemTypeInput.value.trim(),
        externalBoardId: trelloBoardInput.value.trim(),
        directoryPath: directoryInput.value.trim(),
        accessToken: tokenInput.value.trim(),
        hasAccessToken: configuration.hasAccessToken,
        removeAccessToken: removeToken.input.checked,
        apiKey: apiKeyInput.value.trim(),
        hasApiKey: configuration.hasApiKey,
        isReadOnly: readOnly.input.checked,
        maxIssues: Number(maxIssuesInput.value) || 500,
        allowFullTextApproximation: fullText.input.checked,
        clearableFieldNames: clearableInput.value.split(/[,;\n]/).map((name) => name.trim()).filter((name) => name.length > 0),
        fieldSchemaJson: schemaInput.value.trim(),
        promotedFieldNames: Array.from(promotedOriginalNames.values()),
        teamName: info.type === "AzureDevOps" ? teamSelect.value : "",
        hiddenWorkItemClasses: Array.from(hiddenClasses),
        knownWorkItemClasses: info.type === "Composite" ? [] : availableClasses.slice(),
        iconName: selectedIcon,
        color: selectedColor,
        sourceBoardIds: selectedSources.slice(),
        defaultSourceBoardId: info.type === "Composite" ? defaultSourceSelect.value : "",
        allowCrossSourceMoves: crossMoves.input.checked,
        routingDefinition: collectRouting(),
        isHiddenInNavigation: hiddenInNavigation.input.checked,
        tagSemantics: tagSemantics
          .filter((entry) => entry.tag.trim().length > 0)
          .map((entry) => ({ tag: entry.tag.trim(), semantic: entry.semantic, value: entry.value.trim() }))
      });

      // completes the available types from the server (discovery of the connected system / the selected sources);
      // a request number discards outdated results, failures (e.g. incomplete settings) keep the current list
      let workItemClassesRequest = 0;
      const refreshWorkItemClasses = (): void => {
        workItemClassesRequest++;
        const request = workItemClassesRequest;
        availableClasses = getInitialWorkItemClasses();
        renderShownTypes();
        if (info.type === "Composite" && selectedSources.length === 0) {
          return;
        }
        if (info.type !== "Composite" && isNew) {
          return;
        }
        getWorkItemClasses(collect()).then((classes) => {
          if (request !== workItemClassesRequest) {
            return;
          }
          const merged = new Set<string>(availableClasses);
          for (const value of classes) {
            merged.add(value);
          }
          availableClasses = Array.from(merged);
          renderShownTypes();
        }).catch(() => {
          // the persisted list stays in use
        });
      };
      refreshWorkItemClasses();

      const validate = (): boolean => {
        for (const input of requiredInputs) {
          if (!input.checkValidity()) {

            // a hidden tab cannot show the validation bubble - switch to the tab of the invalid input first
            const panel = input.closest(".config-tab-panel");
            if (panel !== null) {
              selectTab(panel.getAttribute("data-tab") as ConfigTab);
            }
            input.reportValidity();
            return false;

          }
        }
        if (info.type === "Composite") {
          const routingErrors = getClientRoutingErrors();
          if (routingErrors.length > 0) {
            selectTab("Routing");
            setStatus(routingErrors.join(" "), true);
            return false;
          }
        }
        return formatSchema();
      };

      const actions = createElement("div", "config-actions editor-row-wide");

      const testButton = createButton("Test connection", "button button-secondary", async () => {
        if (!validate()) {
          return;
        }
        setStatus("Connecting to " + info.systemName + "...", false);
        try {
          const message = await testConnectorConfiguration(collect());
          if (message === "") {
            setStatus("\u2714 Connection successful.", false);
          } else {
            setStatus("\u2716 " + message, true);
          }
        } catch (error) {
          setStatus(error instanceof Error ? error.message : String(error), true);
        }
      });

      const saveButton = createButton(isNew ? "Add board" : "Save", "button", async () => {
        if (!validate()) {
          return;
        }
        setStatus("Saving...", false);
        try {
          const boardId = await saveConnectorConfiguration(collect());
          changedBoardId = boardId;
          changed = true;
          setDirty(false);
          setStatus("\u2714 Saved - the board '" + boardId + "' is available now.", false);
          await reloadList(boardId);
        } catch (error) {
          setStatus(error instanceof Error ? error.message : String(error), true);
        }
      });

      actions.appendChild(saveButton);

      // connection test: only for single-source boards (a multi-source board has no own connection)
      if (info.type !== "Composite") {
        useTab("Connection");
        const connectionActions = createElement("div", "config-actions editor-row-wide");
        connectionActions.appendChild(testButton);
        rows.push(connectionActions);
      }

      if (!isNew) {
        useTab("Misc");
        rows.push(createElement("div", "config-section-title editor-row-wide", "Remove board"));
        const deleteActions = createElement("div", "config-actions editor-row-wide");
        deleteActions.appendChild(createButton("Delete", "button button-danger", async () => {
          if (!window.confirm("Remove the board '" + configuration.boardId + "' (" + info.systemName + " is not affected)?")) {
            return;
          }
          try {
            await deleteConnectorConfiguration(configuration.boardId);
            changed = true;
            changedBoardId = null;
            setDirty(false);
            setStatus("Board removed.", false);
            await reloadList(null);
          } catch (error) {
            setStatus(error instanceof Error ? error.message : String(error), true);
          }
        }));
        rows.push(deleteActions);
      }

      // tab bar + one panel per non-empty tab; the actions stay visible below all tabs
      const tabBar = createElement("div", "config-tabs editor-row-wide");
      const tabButtons = new Map<ConfigTab, HTMLButtonElement>();
      const tabPanels = new Map<ConfigTab, HTMLElement>();

      for (const tab of configTabOrder) {
        const tabList = tabRows.get(tab);
        if (tabList === undefined || tabList.length === 0) {
          continue;
        }

        const panel = createElement("div", "config-tab-panel editor-row-wide");
        panel.setAttribute("data-tab", tab);
        panel.replaceChildren(...tabList);
        tabPanels.set(tab, panel);

        const tabButton = createButton(tab, "config-tab", () => selectTab(tab));
        tabButtons.set(tab, tabButton);
        tabBar.appendChild(tabButton);
      }

      selectTab = (tab: ConfigTab): void => {

        let effectiveTab: ConfigTab = tab;
        if (!tabPanels.has(effectiveTab)) {
          effectiveTab = "General";
        }
        activeTab = effectiveTab;

        tabPanels.forEach((panel, key) => {
          panel.hidden = key !== effectiveTab;
        });
        tabButtons.forEach((button, key) => {
          button.classList.toggle("active", key === effectiveTab);
        });

      };

      editor.replaceChildren(tabBar, ...Array.from(tabPanels.values()), actions);
      selectTab(activeTab);

      // dirty detection: compares the current form values with the values right after rendering
      const cleanSnapshot = JSON.stringify(collect());
      updateDirty = (): void => {
        setDirty(JSON.stringify(collect()) !== cleanSnapshot);
      };
      setDirty(false);
    };

    let updateDirty: () => void = (): void => {
    };
    const scheduleDirtyCheck = (): void => {
      window.setTimeout(() => updateDirty(), 0);
    };
    editor.addEventListener("input", scheduleDirtyCheck);
    editor.addEventListener("change", scheduleDirtyCheck);
    editor.addEventListener("click", scheduleDirtyCheck);

    const reloadList = async (selectBoardId: string | null): Promise<void> => {
      const configurations = await getConnectorConfigurations();
      allConfigurations = configurations;
      list.replaceChildren();

      let selected: ConnectorConfiguration | null = null;

      for (const configuration of configurations) {
        const item = createButton("", "config-list-item", () => {
          if (item === dirtyListItem || !confirmDiscard()) {
            return;
          }
          list.querySelectorAll(".config-list-item").forEach((element) => element.classList.remove("active", "dirty"));
          item.classList.add("active");
          dirtyListItem = item;
          setStatus("", false);
          renderEditor(configuration);
        });
        const info = getConnectorTypeInfo(configuration.connectorType);
        item.appendChild(createElement("span", "config-list-title", configuration.title));
        item.appendChild(createElement(
          "span",
          "config-list-detail",
          info.label + " \u00B7 " + describeSource(configuration) + (configuration.hasAccessToken ? " \u00B7 \uD83D\uDD11" : "")
        ));
        const marker = createElement("span", "config-list-dirty", "\u25CF");
        marker.title = "Unsaved changes";
        item.appendChild(marker);
        if (configuration.boardId === selectBoardId) {
          item.classList.add("active");
          selected = configuration;
          dirtyListItem = item;
        }
        list.appendChild(item);
      }

      const addItem = createButton("+ Add board", "config-list-item config-list-add", () => {
        if (addItem === dirtyListItem || !confirmDiscard()) {
          return;
        }
        list.querySelectorAll(".config-list-item").forEach((element) => element.classList.remove("active", "dirty"));
        addItem.classList.add("active");
        dirtyListItem = addItem;
        setStatus("", false);
        renderEditor(createNewConfiguration("GitHubIssues"));
      });
      const addMarker = createElement("span", "config-list-dirty", "\u25CF");
      addMarker.title = "Unsaved changes";
      addItem.appendChild(addMarker);
      list.appendChild(addItem);

      if (selected !== null) {
        renderEditor(selected);
      } else {
        addItem.classList.add("active");
        dirtyListItem = addItem;
        renderEditor(createNewConfiguration("GitHubIssues"));
      }
    };

    dialog.addEventListener("cancel", (event) => {
      if (!confirmDiscard()) {
        event.preventDefault();
      }
    });

    dialog.addEventListener("close", () => {
      window.clearTimeout(routingValidationTimer);
      dialog.remove();
      if (changed) {
        resolve(changedBoardId === null ? "" : changedBoardId);
      } else {
        resolve(null);
      }
    });

    dialog.showModal();

    reloadList(selectBoardId).catch((error) => {
      setStatus(error instanceof Error ? error.message : String(error), true);
    });
  });
}
