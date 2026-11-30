import {
  ConnectorConfiguration,
  ConnectorType,
  deleteConnectorConfiguration,
  getConnectorConfigurations,
  saveConnectorConfiguration,
  testConnectorConfiguration
} from "./boardApi";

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
  { type: "FileSystem", label: "File system (JSON files)", systemName: "the file system" }
];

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
    maxIssues: 500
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
    default:
      return configuration.owner + "/" + configuration.repositoryName;
  }
}

/**
 * Opens the connector configuration (list of connector boards + editor).
 * Resolves the id of the last saved board (null, if nothing was changed).
 */
export function openConfigurationDialog(): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    let changedBoardId: string | null = null;
    let changed = false;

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

      let tokenPlaceholder = "";
      let requiredInputs: HTMLInputElement[] = [];
      const rows: HTMLElement[] = [];

      rows.push(createElement("div", "config-section-title editor-row-wide", isNew ? "New " + info.label + " board" : "Board '" + configuration.boardId + "'"));
      rows.push(createRow("Connector type", typeSelect, undefined, true));

      switch (info.type) {
        case "AzureDevOps":
          titleInput.placeholder = "default: Azure DevOps: project";
          tokenPlaceholder = "Azure DevOps PAT (required)";
          requiredInputs = [serverUrlInput, projectInput];
          rows.push(createRow("Organization url", serverUrlInput, undefined, true));
          rows.push(createRow("Project", projectInput));
          rows.push(createRow("Type of new work items", workItemTypeInput));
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

      rows.push(createRow("Title", titleInput, undefined, true));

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

      rows.push(readOnly.row);

      if (configuration.hasAccessToken && info.type === "GitHubIssues") {
        rows.push(removeToken.row);
      }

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
        maxIssues: Number(maxIssuesInput.value) || 500
      });

      const validate = (): boolean => {
        for (const input of requiredInputs) {
          if (!input.reportValidity()) {
            return false;
          }
        }
        return true;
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

      rows.push(actions);
      editor.replaceChildren(...rows);
    };

    const reloadList = async (selectBoardId: string | null): Promise<void> => {
      const configurations = await getConnectorConfigurations();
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

    reloadList(null).catch((error) => {
      setStatus(error instanceof Error ? error.message : String(error), true);
    });
  });
}
