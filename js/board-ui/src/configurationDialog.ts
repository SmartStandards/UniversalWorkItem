import {
  BoardTagSemantic,
  ConnectorConfiguration,
  ConnectorType,
  RoutingDefinition,
  RoutingRow,
  TagSemanticKinds,
  deleteConnectorConfiguration,
  discoverFieldSchema,
  getConnectorConfigurations,
  getFieldDefinitions,
  getTeams,
  saveConnectorConfiguration,
  testConnectorConfiguration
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
 * Creates the routing table equivalent of the legacy area routing: one row per source (key = source board id).
 */
function createRoutingDefinitionFromSources(sourceBoardIds: string[]): RoutingDefinition {
  const rows: RoutingRow[] = sourceBoardIds.map((boardId) => ({
    routingKey: boardId,
    sourceBoardId: boardId,
    bindingFilter: "",
    displayOverride: ""
  }));
  return {
    fieldName: "BoardColumn",
    mode: "Advanced",
    rows: rows,
    wildcardRow: { isEnabled: false, sourceBoardId: "", bindingFilter: "" },
    configurationVersion: 1
  };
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
 * 'selectBoardId' preselects a board (e.g. to edit its board properties), 'knownWorkItemClasses' are offered
 * as checkboxes for the hidden work item types.
 * Resolves the id of the last saved board (null, if nothing was changed).
 */
export function openConfigurationDialog(selectBoardId: string | null = null, knownWorkItemClasses: string[] = []): Promise<string | null> {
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
    const closeButton = createButton("Close", "button button-secondary", () => dialog.close());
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

      // multi-source board: the combined single-source boards
      const selectedSources: string[] = (configuration.sourceBoardIds || []).slice();
      const sourceList = createElement("div", "config-promoted-list editor-row-wide");
      const defaultSourceSelect = createElement<HTMLSelectElement>("select", "editor-input");
      const crossMoves = createCheckbox(
        configuration.allowCrossSourceMoves === true,
        "allow moving cards between the source boards (changing the root area = copy into the other system + delete)"
      );
      const renderDefaultSourceOptions = (selected: string): void => {
        defaultSourceSelect.replaceChildren();
        for (const boardId of selectedSources) {
          const option = document.createElement("option");
          option.value = boardId;
          const source = allConfigurations.find((candidate) => candidate.boardId === boardId);
          option.textContent = source !== undefined ? source.title + " (" + boardId + ")" : boardId;
          defaultSourceSelect.appendChild(option);
        }
        if (selectedSources.indexOf(selected) >= 0) {
          defaultSourceSelect.value = selected;
        }
      };
      const renderSourceList = (): void => {
        sourceList.replaceChildren();
        const candidates = allConfigurations.filter(
          (candidate) => candidate.connectorType !== "Composite" && candidate.boardId !== configuration.boardId
        );
        if (candidates.length === 0) {
          sourceList.appendChild(createElement("span", "config-hint", "Configure the single-source boards (GitHub, Azure DevOps, Trello, ...) first."));
        }
        for (const candidate of candidates) {
          const checkbox = createCheckbox(selectedSources.indexOf(candidate.boardId) >= 0, candidate.title);
          checkbox.row.classList.add("config-promoted-item");
          checkbox.row.appendChild(createElement(
            "span", "config-promoted-detail", getConnectorTypeInfo(candidate.connectorType).label + " \u00B7 area root '/" + candidate.boardId + "'"
          ));
          checkbox.input.addEventListener("change", () => {
            const index = selectedSources.indexOf(candidate.boardId);
            if (checkbox.input.checked && index < 0) {
              selectedSources.push(candidate.boardId);
            } else if (!checkbox.input.checked && index >= 0) {
              selectedSources.splice(index, 1);
            }
            renderDefaultSourceOptions(defaultSourceSelect.value);
          });
          sourceList.appendChild(checkbox.row);
        }
      };
      renderSourceList();
      renderDefaultSourceOptions(configuration.defaultSourceBoardId || "");

      // multi-source board: the configurable routing table (null = legacy area-root routing)
      let routing: RoutingDefinition | null = null;
      if (configuration.routingDefinition) {
        routing = JSON.parse(JSON.stringify(configuration.routingDefinition)) as RoutingDefinition;
      }
      const routingContainer = createElement("div", "config-routing editor-row-wide");
      const routingEnabled = createCheckbox(
        routing !== null,
        "use a routing table (routing keys become the values of a virtual board field, e.g. columns)"
      );
      const createSourceSelect = (selected: string, onChange: (value: string) => void): HTMLSelectElement => {
        const select = createElement<HTMLSelectElement>("select", "editor-input");
        const candidates = allConfigurations.filter(
          (candidate) => candidate.connectorType !== "Composite" && candidate.boardId !== configuration.boardId
        );
        const emptyOption = document.createElement("option");
        emptyOption.value = "";
        emptyOption.textContent = "(source board)";
        select.appendChild(emptyOption);
        for (const candidate of candidates) {
          const option = document.createElement("option");
          option.value = candidate.boardId;
          option.textContent = candidate.title + " (" + candidate.boardId + ")";
          select.appendChild(option);
        }
        if (selected && !candidates.some((candidate) => candidate.boardId === selected)) {
          const unknownOption = document.createElement("option");
          unknownOption.value = selected;
          unknownOption.textContent = selected + " (unknown)";
          select.appendChild(unknownOption);
        }
        select.value = selected || "";
        select.addEventListener("change", () => onChange(select.value));
        return select;
      };
      const renderRouting = (): void => {
        routingContainer.replaceChildren();
        if (routing === null) {
          return;
        }
        const definition: RoutingDefinition = routing;
        if (!definition.rows) {
          definition.rows = [];
        }
        if (!definition.wildcardRow) {
          definition.wildcardRow = { isEnabled: false, sourceBoardId: "", bindingFilter: "" };
        }
        const rowsOfTable: RoutingRow[] = definition.rows;
        const wildcard = definition.wildcardRow;

        const fieldNameInput = createTextInput(definition.fieldName || "");
        fieldNameInput.placeholder = "default: BoardColumn";
        fieldNameInput.addEventListener("input", () => {
          definition.fieldName = fieldNameInput.value.trim();
        });
        routingContainer.appendChild(createRow(
          "Routing field",
          fieldNameInput,
          "The name of the virtual field (use it as Columns / Group by). It does not have to exist in the sources.",
          true
        ));

        const table = createElement("div", "config-routing-table");
        const header = createElement("div", "config-routing-line config-routing-header");
        header.appendChild(createElement("span", "", "Routing key"));
        header.appendChild(createElement("span", "", "Source board"));
        header.appendChild(createElement("span", "", "Binding filter"));
        header.appendChild(createElement("span", "", "Display override"));
        header.appendChild(createElement("span", "", ""));
        table.appendChild(header);

        rowsOfTable.forEach((row, index) => {
          const line = createElement("div", "config-routing-line");
          const keyInput = createTextInput(row.routingKey);
          keyInput.placeholder = "e.g. Customer A";
          keyInput.addEventListener("input", () => {
            row.routingKey = keyInput.value;
          });
          const sourceSelect = createSourceSelect(row.sourceBoardId, (value) => {
            row.sourceBoardId = value;
          });
          const filterInput = createTextInput(row.bindingFilter);
          filterInput.placeholder = "e.g. TAG=customer-a (empty = all cards)";
          filterInput.addEventListener("input", () => {
            row.bindingFilter = filterInput.value;
          });
          const overrideInput = createTextInput(row.displayOverride);
          overrideInput.placeholder = "e.g. TAG-=customer-a";
          overrideInput.addEventListener("input", () => {
            row.displayOverride = overrideInput.value;
          });
          line.appendChild(keyInput);
          line.appendChild(sourceSelect);
          line.appendChild(filterInput);
          line.appendChild(overrideInput);
          line.appendChild(createButton("\u2716", "button button-secondary", () => {
            rowsOfTable.splice(index, 1);
            renderRouting();
          }));
          table.appendChild(line);
        });

        const wildcardLine = createElement("div", "config-routing-line config-routing-wildcard");
        const wildcardEnabled = createCheckbox(wildcard.isEnabled === true, "* (all other cards)");
        wildcardEnabled.input.addEventListener("change", () => {
          wildcard.isEnabled = wildcardEnabled.input.checked;
        });
        const wildcardSource = createSourceSelect(wildcard.sourceBoardId, (value) => {
          wildcard.sourceBoardId = value;
        });
        const wildcardFilter = createTextInput(wildcard.bindingFilter);
        wildcardFilter.placeholder = "e.g. TAG=Concern:* (empty = key kept on the board)";
        wildcardFilter.addEventListener("input", () => {
          wildcard.bindingFilter = wildcardFilter.value;
        });
        wildcardLine.appendChild(wildcardEnabled.row);
        wildcardLine.appendChild(wildcardSource);
        wildcardLine.appendChild(wildcardFilter);
        wildcardLine.appendChild(createElement("span", "", ""));
        wildcardLine.appendChild(createElement("span", "", ""));
        table.appendChild(wildcardLine);

        routingContainer.appendChild(table);
        const routingActions = createElement("div", "config-actions");
        routingActions.appendChild(createButton("+ Add routing row", "button button-secondary", () => {
          let sourceBoardId = "";
          if (selectedSources.length > 0) {
            sourceBoardId = selectedSources[0];
          }
          rowsOfTable.push({ routingKey: "", sourceBoardId: sourceBoardId, bindingFilter: "", displayOverride: "" });
          renderRouting();
        }));
        routingContainer.appendChild(routingActions);
      };
      routingEnabled.input.addEventListener("change", () => {
        if (routingEnabled.input.checked) {
          routing = createRoutingDefinitionFromSources(selectedSources);
        } else {
          routing = null;
        }
        renderRouting();
      });
      renderRouting();

      const collectRouting = (): RoutingDefinition | null => {
        if (info.type !== "Composite" || routing === null) {
          return null;
        }
        const rowsOfTable = (routing.rows || [])
          .filter((row) => row.routingKey.trim().length > 0 || row.sourceBoardId.length > 0)
          .map((row) => ({
            routingKey: row.routingKey.trim(),
            sourceBoardId: row.sourceBoardId,
            bindingFilter: row.bindingFilter.trim(),
            displayOverride: row.displayOverride.trim()
          }));
        return {
          fieldName: (routing.fieldName || "").trim(),
          mode: "Advanced",
          rows: rowsOfTable,
          wildcardRow: routing.wildcardRow,
          configurationVersion: routing.configurationVersion || 1
        };
      };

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
          rows.push(sourceList);
          rows.push(createRow("Target for new cards", defaultSourceSelect, undefined, true));
          rows.push(crossMoves.row);
          rows.push(createElement("div", "config-section-title editor-row-wide", "Routing table"));
          rows.push(createElement(
            "span", "config-hint editor-row-wide",
            "Optional. Every row maps a routing key to a source board and an optional binding filter (e.g. TAG=customer-a); " +
            "new cards and moves write the binding values into the source. The wildcard row catches all other cards of one " +
            "source (TAG=Concern:* keeps the key in the source, without filter the key is kept on the board)."
          ));
          rows.push(routingEnabled.row);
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

      // board properties: hidden work item types
      const hiddenClasses = new Set<string>(configuration.hiddenWorkItemClasses || []);
      const hiddenList = createElement("div", "config-promoted-list editor-row-wide");
      const hiddenInput = createTextInput("");
      hiddenInput.placeholder = "e.g. AzureDevOps.Epic";

      const renderHiddenClasses = (): void => {
        hiddenList.replaceChildren();
        const candidates = new Set<string>(knownWorkItemClasses);
        for (const value of hiddenClasses) {
          candidates.add(value);
        }
        if (candidates.size === 0) {
          hiddenList.appendChild(createElement("span", "config-hint", "No work item types known yet - add them by name."));
          return;
        }
        for (const value of Array.from(candidates).sort((a, b) => a.localeCompare(b))) {
          const checkbox = createCheckbox(hiddenClasses.has(value), value);
          checkbox.row.classList.add("config-promoted-item");
          checkbox.input.addEventListener("change", () => {
            if (checkbox.input.checked) {
              hiddenClasses.add(value);
            } else {
              hiddenClasses.delete(value);
            }
          });
          hiddenList.appendChild(checkbox.row);
        }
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
      rows.push(createElement("div", "config-section-title editor-row-wide", "Hidden work item types"));
      rows.push(createElement(
        "span", "config-hint editor-row-wide",
        "Ticked work item types are never shown on this board (mandatory default filter)."
      ));
      rows.push(hiddenList);
      const hiddenActions = createElement("div", "config-inline editor-row-wide");
      hiddenActions.appendChild(hiddenInput);
      hiddenActions.appendChild(createButton("Hide type", "button button-secondary", () => {
        const value = hiddenInput.value.trim();
        if (value.length > 0) {
          hiddenClasses.add(value);
          hiddenInput.value = "";
          renderHiddenClasses();
        }
      }));
      rows.push(hiddenActions);
      renderHiddenClasses();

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
        const routingToValidate = collectRouting();
        if (routingToValidate !== null) {
          const routingRows = routingToValidate.rows || [];
          for (const row of routingRows) {
            if (row.routingKey.length === 0 || row.sourceBoardId.length === 0) {
              selectTab("Routing");
              setStatus("Every routing row needs a routing key and a source board.", true);
              return false;
            }
          }
          const wildcardRow = routingToValidate.wildcardRow;
          const wildcardActive = wildcardRow !== null && wildcardRow.isEnabled;
          if (wildcardActive && wildcardRow!.sourceBoardId.length === 0) {
            selectTab("Routing");
            setStatus("The active wildcard row needs a source board.", true);
            return false;
          }
          if (routingRows.length === 0 && !wildcardActive) {
            selectTab("Routing");
            setStatus("The routing table needs at least one row or an active wildcard row.", true);
            return false;
          }
        } else if (info.type === "Composite" && selectedSources.length === 0) {
          selectTab("Routing");
          setStatus("Select at least one source board.", true);
          return false;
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
          setStatus("\u2714 Saved - the board '" + boardId + "' is available now.", false);
          await reloadList(boardId);
        } catch (error) {
          setStatus(error instanceof Error ? error.message : String(error), true);
        }
      });

      actions.appendChild(testButton);
      actions.appendChild(saveButton);

      if (!isNew) {
        actions.appendChild(createButton("Delete", "button button-danger", async () => {
          if (!window.confirm("Remove the board '" + configuration.boardId + "' (" + info.systemName + " is not affected)?")) {
            return;
          }
          try {
            await deleteConnectorConfiguration(configuration.boardId);
            changed = true;
            changedBoardId = null;
            setStatus("Board removed.", false);
            await reloadList(null);
          } catch (error) {
            setStatus(error instanceof Error ? error.message : String(error), true);
          }
        }));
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
    };

    const reloadList = async (selectBoardId: string | null): Promise<void> => {
      const configurations = await getConnectorConfigurations();
      allConfigurations = configurations;
      list.replaceChildren();

      let selected: ConnectorConfiguration | null = null;

      for (const configuration of configurations) {
        const item = createButton("", "config-list-item", () => {
          list.querySelectorAll(".config-list-item").forEach((element) => element.classList.remove("active"));
          item.classList.add("active");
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
        if (configuration.boardId === selectBoardId) {
          item.classList.add("active");
          selected = configuration;
        }
        list.appendChild(item);
      }

      const addItem = createButton("+ Add board", "config-list-item config-list-add", () => {
        list.querySelectorAll(".config-list-item").forEach((element) => element.classList.remove("active"));
        addItem.classList.add("active");
        setStatus("", false);
        renderEditor(createNewConfiguration("GitHubIssues"));
      });
      list.appendChild(addItem);

      if (selected !== null) {
        renderEditor(selected);
      } else {
        addItem.classList.add("active");
        renderEditor(createNewConfiguration("GitHubIssues"));
      }
    };

    dialog.addEventListener("close", () => {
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
