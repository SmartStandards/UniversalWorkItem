import {
  BoardFieldLayoutEntry,
  ConnectorConfiguration,
  ConnectorType,
  RoutingDefinition,
  RoutingRow,
  RoutingValidationResult,
  RoutingWildcardRow,
  TagSemanticKinds,
  createFieldLayoutEntry,
  deleteConnectorConfiguration,
  discoverFieldSchema,
  getBoardCatalog,
  getConnectorConfigurations,
  getFieldDefinitions,
  moveConnectorConfiguration,
  TrelloBoardInfo,
  GitHubClassLabelMapping,
  GitHubRepositoryAreaMapping,
  GitHubRepositoryInfo,
  getGitHubRepositories,
  checkTrelloCredentials,
  getTeams,
  getTrelloAuthorizeUrl,
  getWorkItemClasses,
  saveConnectorConfiguration,
  testConnectorConfiguration,
  validateRoutingDefinition
} from "./boardApi";
import { BoardFieldDefinition, StandardFieldLabels, completeFieldLayout, isStandardFieldName } from "./model";
import { BoardColors, BoardIcons, DefaultBoardIconName, createBoardIconSvg, getBoardColor } from "./boardIcons";
import { DefaultTagColor, getStableColor } from "./catalog";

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
type ConfigTab = "General" | "Routing" | "Connection" | "Schema" | "Fields" | "Tags";

const configTabOrder: ConfigTab[] = ["General", "Routing", "Connection", "Schema", "Fields", "Tags"];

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
    fieldLayout: [],
    workItemClassColors: [],
    sourceBasedCardColors: false,
    sourceColors: [],
    tagColors: [],
    teamName: "",
    trelloListMapping: "State",
    classLabelMappings: null,
    gitHubRepositories: [],
    gitHubExcludedRepositories: [],
    gitHubRepositoryAreaMappings: [],
    gitHubAutoIncludeRepositories: false,
    gitHubRepositoryMapping: "Field",
    gitHubAllowRepositoryMoves: false,
    gitHubClosedIssueDays: 90,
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
const DefaultTrelloApiKey = "f618b23d8baca2498bc6a44035a32390";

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
    default: {
      const repositories = configuration.gitHubRepositories || [];
      if (repositories.length > 1 || configuration.gitHubAutoIncludeRepositories) {
        return repositories.length + " repositories" + (configuration.gitHubAutoIncludeRepositories ? " (+ new ones)" : "");
      }
      return configuration.owner + "/" + configuration.repositoryName;
    }
  }
}

/**
 * GitHub: the repository selection of a connector board (several repositories, automatic inclusion, representation).
 */
interface GitHubRepositorySelection {
  rows: HTMLElement[];
  getRepositories: () => string[];
  getExcluded: () => string[];
  isAutoInclude: () => boolean;
  getMapping: () => string;
  getAreaMappings: () => GitHubRepositoryAreaMapping[];
  isMovesAllowed: () => boolean;
  /** More than one repository or automatic inclusion. */
  isMultiRepository: () => boolean;
}

function formatRepositoryLabel(fullName: string): string {
  const parts = fullName.split("/");
  return parts.length === 2 ? parts[1] + " (" + parts[0] + ")" : fullName;
}

function createGitHubRepositorySelection(
  configuration: ConnectorConfiguration,
  collect: () => ConnectorConfiguration,
  setStatus: (text: string, isError: boolean) => void,
  onChanged: () => void
): GitHubRepositorySelection {
  // keys: lower case 'owner/repo'
  const selected = new Map<string, string>();
  for (const name of configuration.gitHubRepositories || []) {
    selected.set(name.toLowerCase(), name);
  }
  if (selected.size === 0 && configuration.owner && configuration.repositoryName) {
    const legacy = configuration.owner + "/" + configuration.repositoryName;
    selected.set(legacy.toLowerCase(), legacy);
  }
  const excluded = new Map<string, string>();
  for (const name of configuration.gitHubExcludedRepositories || []) {
    excluded.set(name.toLowerCase(), name);
  }
  const areaMappings = new Map<string, GitHubRepositoryAreaMapping>();
  for (const mapping of configuration.gitHubRepositoryAreaMappings || []) {
    areaMappings.set(mapping.repository.toLowerCase(), mapping);
  }
  let loaded: GitHubRepositoryInfo[] | null = null;

  const autoInclude = createCheckbox(
    configuration.gitHubAutoIncludeRepositories === true,
    "include new repositories automatically (of the owners of the ticked repositories; no forks, not archived)"
  );
  const mappingSelect = createElement<HTMLSelectElement>("select", "editor-input");
  for (const [value, text] of [
    ["Field", "Field 'Repo' (column / group / filter dimension)"],
    ["Area", "Area root (default: owner/repo; editable per repository)"],
    ["Tag", "Emulated tag 'repo:<repo (owner)>' (never written to GitHub)"]
  ]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    mappingSelect.appendChild(option);
  }
  mappingSelect.value = configuration.gitHubRepositoryMapping || "Field";
  const moves = createCheckbox(
    configuration.gitHubAllowRepositoryMoves === true,
    "allow moving issues between the repositories (GitHub issue transfer - same owner only, not private -> public)"
  );

  const filterInput = createTextInput("");
  filterInput.placeholder = "filter...";
  const table = createElement("div", "config-source-table config-repository-table editor-row-wide");

  const getOwners = (): Set<string> => new Set<string>(Array.from(selected.values()).map((name) => name.split("/")[0].toLowerCase()));
  const isAutoIncluded = (info: GitHubRepositoryInfo): boolean =>
    autoInclude.input.checked && !info.isFork && !info.isArchived && getOwners().has(info.owner.toLowerCase()) &&
    !excluded.has(info.fullName.toLowerCase());

  const render = (): void => {
    table.replaceChildren();
    const filter = filterInput.value.trim().toLowerCase();
    const entries: GitHubRepositoryInfo[] = (loaded || []).slice();
    // selected repositories which are not part of the loaded list (not loaded yet / not visible anymore)
    for (const name of selected.values()) {
      if (!entries.some((info) => info.fullName.toLowerCase() === name.toLowerCase())) {
        const parts = name.split("/");
        entries.push({
          fullName: name, owner: parts[0], name: parts[1], label: formatRepositoryLabel(name),
          isPrivate: false, isArchived: false, isFork: false
        });
      }
    }
    if (entries.length === 0) {
      table.appendChild(createElement("span", "config-hint", "Enter the token and click 'Load repositories' (or add a public repository by name below)."));
      return;
    }
    const tableElement = createElement<HTMLTableElement>("table", "config-table");
    const body = createElement("tbody", "");
    for (const info of entries) {
      if (filter && info.fullName.toLowerCase().indexOf(filter) < 0) {
        continue;
      }
      const key = info.fullName.toLowerCase();
      const isSelected = selected.has(key);
      const isAuto = !isSelected && isAutoIncluded(info);
      const line = createElement("tr", isSelected || isAuto ? "selected" : "");
      const checkbox = createElement<HTMLInputElement>("input", "");
      checkbox.type = "checkbox";
      checkbox.checked = isSelected || isAuto;
      const checkCell = createElement("td", "config-table-check");
      checkCell.appendChild(checkbox);
      line.appendChild(checkCell);
      const nameCell = createElement("td", "");
      nameCell.appendChild(createElement("span", "", formatRepositoryLabel(info.fullName)));
      const badges: string[] = [];
      if (info.isPrivate) {
        badges.push("private");
      }
      if (info.isArchived) {
        badges.push("archived");
      }
      if (info.isFork) {
        badges.push("fork");
      }
      if (isAuto) {
        badges.push("included automatically");
      }
      if (loaded !== null && !loaded.some((candidate) => candidate.fullName.toLowerCase() === key)) {
        badges.push("not visible to the token");
      }
      if (badges.length > 0) {
        nameCell.appendChild(createElement("span", "config-promoted-detail", badges.join(", ")));
      }
      line.appendChild(nameCell);
      const areaCell = createElement("td", "config-repository-area");
      if (mappingSelect.value === "Area" && isSelected) {
        const areaInput = createTextInput(areaMappings.get(key)?.areaRoot || "");
        areaInput.placeholder = "default: " + info.fullName;
        areaInput.title = "Area-root override; leave empty to use " + info.fullName;
        areaInput.addEventListener("change", () => {
          const areaRoot = areaInput.value.trim();
          if (areaRoot.length === 0) {
            areaMappings.delete(key);
          } else {
            areaMappings.set(key, { repository: info.fullName, areaRoot: areaRoot });
          }
          onChanged();
        });
        areaCell.appendChild(areaInput);
      }
      line.appendChild(areaCell);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          selected.set(key, info.fullName);
          excluded.delete(key);
        } else {
          selected.delete(key);
          // unticked repositories of the included owners must not be re-added automatically
          if (autoInclude.input.checked && getOwners().has(info.owner.toLowerCase())) {
            excluded.set(key, info.fullName);
          }
        }
        render();
        onChanged();
      });
      body.appendChild(line);
    }
    tableElement.appendChild(body);
    table.appendChild(tableElement);
  };

  const loadButton = createButton("Load repositories", "button button-secondary", async () => {
    setStatus("Loading the repositories...", false);
    try {
      loaded = await getGitHubRepositories(collect());
      setStatus(loaded.length + " repositories loaded.", false);
      render();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
    }
  });

  const manualInput = createTextInput("");
  manualInput.placeholder = "owner/repository (e.g. a public repository without token)";
  const manualField = createElement("div", "config-inline");
  manualField.appendChild(manualInput);
  manualField.appendChild(createButton("Add", "button button-secondary", () => {
    const name = manualInput.value.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/+$/, "");
    if (!/^[^/\s]+\/[^/\s]+$/.test(name)) {
      setStatus("Enter the repository as 'owner/repository'.", true);
      return;
    }
    selected.set(name.toLowerCase(), name);
    excluded.delete(name.toLowerCase());
    manualInput.value = "";
    render();
    onChanged();
  }));

  const listHeader = createElement("div", "config-inline editor-row-wide");
  listHeader.appendChild(loadButton);
  listHeader.appendChild(filterInput);
  filterInput.addEventListener("input", render);

  autoInclude.input.addEventListener("change", () => {
    render();
    onChanged();
  });
  mappingSelect.addEventListener("change", () => {
    render();
    onChanged();
  });

  render();

  const rows: HTMLElement[] = [
    createElement("div", "config-section-title editor-row-wide", "Repositories"),
    listHeader,
    table,
    createRow("Add repository by name", manualField, undefined, true),
    autoInclude.row,
    createRow(
      "Repository on the board as",
      mappingSelect,
      "Only for more than one repository: every card shows its repository this way, and new cards need a valid value " +
      "(there is no default repository). With exactly one repository the cards are simply created there.",
      true
    ),
    moves.row
  ];

  return {
    rows: rows,
    getRepositories: () => Array.from(selected.values()),
    getExcluded: () => Array.from(excluded.values()),
    isAutoInclude: () => autoInclude.input.checked,
    getMapping: () => mappingSelect.value,
    getAreaMappings: () => Array.from(areaMappings.values()).filter((mapping) => selected.has(mapping.repository.toLowerCase())),
    isMovesAllowed: () => moves.input.checked,
    isMultiRepository: () => autoInclude.input.checked || selected.size > 1
  };
}

const TrelloPowerUpAdminUrl = "https://trello.com/power-ups/admin";

/**
 * The inputs and callbacks of the connector editor which are used by the Trello setup rows.
 */
interface TrelloSetupContext {
  configuration: ConnectorConfiguration;
  apiKeyInput: HTMLInputElement;
  tokenInput: HTMLInputElement;
  boardInput: HTMLInputElement;
  listMappingSelect: HTMLSelectElement;
  collect: () => ConnectorConfiguration;
  setStatus: (text: string, isError: boolean) => void;
  /** Registers the receiver of tokens which are transferred automatically by 'trelloAuthCallback.html'. */
  setTokenReceiver: (receiver: (token: string) => void) => void;
}

function createExternalLink(text: string, url: string): HTMLAnchorElement {
  const link = createElement<HTMLAnchorElement>("a", "", text);
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function appendParts(target: HTMLElement, parts: (string | Node)[]): HTMLElement {
  for (const part of parts) {
    target.appendChild(typeof part === "string" ? document.createTextNode(part) : part);
  }
  return target;
}

/**
 * Trello: the rows of the 'Connection' tab - a step-by-step setup guide, API key, token (with 'Authorize at Trello'),
 * the credential check and the board selection (filled with the boards of the authorized account).
 * Trello always needs BOTH: the API key of a Power-Up and a token which was authorized FOR THIS KEY.
 */
function createTrelloSetupRows(context: TrelloSetupContext): HTMLElement[] {
  const rows: HTMLElement[] = [];
  const isConfigured = context.configuration.hasApiKey && context.configuration.hasAccessToken;
  // the token can only be returned to an http(s) origin (web host); the desktop app opens Trello in the default browser
  const canTransferAutomatically = window.location.protocol === "http:" || window.location.protocol === "https:";
  const origin = window.location.origin;

  // setup guide (open as long as the credentials are not stored)
  const guide = createElement<HTMLDetailsElement>("details", "config-guide editor-row-wide");
  guide.open = !isConfigured;
  guide.appendChild(createElement("summary", "", "Setup guide (one-time, about 3 minutes)"));
  guide.appendChild(createElement(
    "p", "",
    "Trello needs two values: the API key of a Power-Up (identifies this application) and a token (your consent " +
    "that this application may access your boards). The token is bound to the API key - the 'Secret' of the " +
    "Power-Up, an Atlassian API token (id.atlassian.com) or a token of another key do NOT work ('invalid app token')."
  ));

  const steps = createElement("ol", "");
  steps.appendChild(appendParts(createElement("li", ""), [
    createElement("b", "", "Create a Power-Up"),
    " (only once - it can be reused for all your boards): open ",
    createExternalLink("trello.com/power-ups/admin", TrelloPowerUpAdminUrl),
    ", click 'New', enter a name (e.g. 'UWI Board'), choose one of your workspaces and fill in the required contact " +
    "fields (e-mail, support contact, author). The 'Iframe connector URL' stays empty. Click 'Create'."
  ]));

  const keyStep = appendParts(createElement("li", ""), [
    createElement("b", "", "Copy the API key"),
    ": open the Power-Up, tab 'API key' ('API-Schlüssel'), click 'Generate a new API key' if none is shown yet, and " +
    "copy the value 'API key' (32 characters) into the field 'API key' below. The value 'Secret' is not needed. "
  ]);
  if (canTransferAutomatically) {
    const copyOriginButton = createButton("Copy", "button button-secondary config-inline-button", async () => {
      try {
        await navigator.clipboard.writeText(origin);
        context.setStatus("'" + origin + "' copied - paste it into 'Allowed origins' of the Power-Up and save there.", false);
      } catch {
        context.setStatus("Copy failed - please copy '" + origin + "' manually.", true);
      }
    });
    appendParts(keyStep, [
      "Optional, for the automatic token transfer: add ",
      createElement("code", "", origin),
      " ",
      copyOriginButton,
      " to 'Allowed origins' and save. Otherwise 'Allowed origins' can stay empty."
    ]);
  } else {
    keyStep.appendChild(document.createTextNode("'Allowed origins' can stay empty."));
  }
  steps.appendChild(keyStep);

  steps.appendChild(appendParts(createElement("li", ""), [
    createElement("b", "", "Authorize"),
    ": click 'Authorize at Trello'. Trello opens " +
    (canTransferAutomatically ? "in a new window" : "in your default browser") +
    " - check the account shown at the top, then click 'Allow'. Trello shows the token (usually starting with 'ATTA'): " +
    "copy it into the field 'Token'." +
    (canTransferAutomatically
      ? " With 'Authorize + transfer' (requires the allowed origin of step 2) the token is filled in automatically."
      : "")
  ]));
  steps.appendChild(appendParts(createElement("li", ""), [
    createElement("b", "", "Check"),
    ": click 'Check credentials' - the boards of your account are loaded; choose the board."
  ]));
  steps.appendChild(appendParts(createElement("li", ""), [
    createElement("b", "", "Save"),
    ". Access can be revoked at any time in Trello: profile > Settings > Applications."
  ]));
  guide.appendChild(steps);
  rows.push(guide);

  rows.push(createRow(
    "API key",
    context.apiKeyInput,
    "32 characters from the tab 'API key' of your Power-Up (NOT the 'Secret'). Stored encrypted, never sent back to the browser.",
    true
  ));

  // token + authorization buttons
  const authorizeHint = createElement("span", "config-hint editor-row-wide");
  authorizeHint.hidden = true;

  const authorize = async (transferAutomatically: boolean): Promise<void> => {
    context.setStatus("Opening the Trello authorization page...", false);
    try {
      const returnUrl = transferAutomatically ? new URL("trelloAuthCallback.html", window.location.href).href : "";
      const url = await getTrelloAuthorizeUrl(context.collect(), returnUrl);
      // the automatic transfer may use 'window.opener' as fallback (the token is primarily sent via BroadcastChannel)
      window.open(url, "_blank", transferAutomatically ? "" : "noopener");
      authorizeHint.replaceChildren();
      appendParts(authorizeHint, ["No Trello page opened? ", createExternalLink("Open the authorization page", url)]);
      authorizeHint.hidden = false;
      context.setStatus(
        transferAutomatically
          ? "Confirm with 'Allow' at Trello - the token is transferred automatically."
          : "Confirm with 'Allow' at Trello, then paste the shown token into the field 'Token'.",
        false
      );
    } catch (error) {
      context.setStatus(error instanceof Error ? error.message : String(error), true);
    }
  };

  const tokenField = createElement("div", "config-inline");
  tokenField.appendChild(context.tokenInput);
  tokenField.appendChild(createButton("Authorize at Trello", "button button-secondary", () => {
    authorize(false);
  }));
  if (canTransferAutomatically) {
    tokenField.appendChild(createButton("Authorize + transfer", "button button-secondary", () => {
      authorize(true);
    }));
  }
  rows.push(createRow(
    "Token",
    tokenField,
    "Requested with scope 'read,write' ('read' for read-only boards) and without expiration. Stored encrypted on the server.",
    true
  ));
  rows.push(authorizeHint);

  // credential check + board selection
  const result = createElement("div", "config-trello-result editor-row-wide");
  result.hidden = true;
  const boardSelect = createElement<HTMLSelectElement>("select", "editor-input");
  boardSelect.hidden = true;

  const fillBoards = (boards: TrelloBoardInfo[]): void => {
    boardSelect.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "(choose a board - " + boards.length + " available)";
    boardSelect.appendChild(placeholder);

    const current = context.boardInput.value.trim();
    const groups = new Map<string, HTMLElement>();
    for (const board of boards) {
      const groupName = board.workspaceName || "Other boards";
      let group = groups.get(groupName);
      if (group === undefined) {
        group = document.createElement("optgroup");
        group.setAttribute("label", groupName);
        groups.set(groupName, group);
        boardSelect.appendChild(group);
      }
      const option = document.createElement("option");
      option.value = board.shortLink;
      option.textContent = board.name;
      option.selected = current.length > 0 && (current === board.id || current === board.shortLink || current.indexOf("/b/" + board.shortLink) >= 0);
      group.appendChild(option);
    }
    boardSelect.hidden = boards.length === 0;
  };

  boardSelect.addEventListener("change", () => {
    if (boardSelect.value !== "") {
      context.boardInput.value = boardSelect.value;
      context.boardInput.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });

  const runCheck = async (): Promise<void> => {
    context.setStatus("Checking the Trello credentials...", false);
    try {
      const check = await checkTrelloCredentials(context.collect());
      result.replaceChildren();
      result.classList.toggle("error", !check.success);
      result.appendChild(createElement("div", "", (check.success ? "✔ " : "✖ ") + check.message));
      if (check.hints.length > 0) {
        const hintList = createElement("ul", "");
        for (const hint of check.hints) {
          hintList.appendChild(createElement("li", "", hint));
        }
        result.appendChild(hintList);
      }
      result.hidden = false;
      if (check.success) {
        fillBoards(check.boards);
        context.setStatus(
          context.boardInput.value.trim() === "" ? "✔ Credentials are valid - choose the board." : "✔ Credentials are valid.",
          false
        );
      } else {
        context.setStatus("✖ The Trello credentials do not work - see the hints above.", true);
      }
    } catch (error) {
      context.setStatus(error instanceof Error ? error.message : String(error), true);
    }
  };

  const checkActions = createElement("div", "config-actions");
  checkActions.appendChild(createButton("Check credentials", "button button-secondary", () => {
    runCheck();
  }));
  rows.push(createRow("", checkActions, undefined, true));
  rows.push(result);

  const boardField = createElement("div", "config-inline");
  boardField.appendChild(context.boardInput);
  boardField.appendChild(boardSelect);
  rows.push(createRow(
    "Trello board",
    boardField,
    "Choose a board after 'Check credentials' or enter the board url / short link (https://trello.com/b/AbCdEf12/...).",
    true
  ));

  rows.push(createRow(
    "Trello lists as",
    context.listMappingSelect,
    "The list of a card is always available as field 'Trello list' (promote it below to use it as Columns / Group by; " +
    "moving a card into a column moves it into the list). 'Area' / 'Trello list only': the state is Done when the card " +
    "is marked complete. Custom fields of the board are offered as 'Trello.Custom.<name>' in the promoted fields.",
    true
  ));

  context.setTokenReceiver((token: string) => {
    context.tokenInput.value = token;
    context.tokenInput.dispatchEvent(new Event("input", { bubbles: true }));
    runCheck();
  });

  return rows;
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
    let selectedBoardId: string | null = null;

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

    // Trello: tokens handed over by 'trelloAuthCallback.html' (automatic transfer after 'Authorize at Trello');
    // the receiver is replaced by every rendering of a Trello editor
    let receiveTrelloToken: ((token: string) => void) | null = null;
    const onTrelloTokenMessage = (data: unknown): void => {
      const message = data as { kind?: string; token?: string } | null;
      if (message && message.kind === "uwi-trello-token" && typeof message.token === "string" && receiveTrelloToken !== null) {
        receiveTrelloToken(message.token);
      }
    };
    const onWindowMessage = (event: MessageEvent): void => {
      if (event.origin === window.location.origin) {
        onTrelloTokenMessage(event.data);
      }
    };
    window.addEventListener("message", onWindowMessage);
    const trelloChannel: BroadcastChannel | null = typeof BroadcastChannel === "function" ? new BroadcastChannel("uwi-trello-auth") : null;
    if (trelloChannel !== null) {
      trelloChannel.onmessage = (event: MessageEvent): void => onTrelloTokenMessage(event.data);
    }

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
      receiveTrelloToken = null;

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
      const listMappingSelect = createElement<HTMLSelectElement>("select", "editor-input");
      for (const [value, text] of [
        ["State", "State - every list is a state ('Doing' = Working, 'Done' = Done, ...)"],
        ["Area", "Area - every list is the root of the area (/List/area label)"],
        ["TrelloList", "Trello list only - field 'Trello list' (state = 'complete' flag)"]
      ]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        listMappingSelect.appendChild(option);
      }
      listMappingSelect.value = configuration.trelloListMapping || "State";
      trelloBoardInput.placeholder = "https://trello.com/b/AbCdEf12/... or the short link";
      const directoryInput = createTextInput(configuration.directoryPath);
      directoryInput.placeholder = "e.g. C:\\Boards\\MyBoard or %LOCALAPPDATA%\\UWIboard\\MyBoard";
      const apiKeyInput = createSecretInput(configuration.hasApiKey, "API key of your Trello Power-Up");
      if (info.type === "Trello" && !configuration.hasApiKey && !configuration.apiKey) {
        apiKeyInput.value = DefaultTrelloApiKey;
      }
      const closedDaysInput = createTextInput(String(configuration.gitHubClosedIssueDays ?? 90), "number");
      closedDaysInput.min = "0";
      closedDaysInput.max = "3650";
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

      // multi-source board: source based card colors (the cards are colored by their source board instead of their
      // work item type); only explicitly chosen colors are persisted (others: the board color of the source)
      const sourceColors = new Map<string, string>();
      for (const mapping of configuration.sourceColors || []) {
        if (mapping && mapping.key && mapping.color) {
          sourceColors.set(mapping.key.toLowerCase(), mapping.color);
        }
      }
      const sourceBasedColors = createCheckbox(
        configuration.sourceBasedCardColors === true,
        "Source-based card colors - the cards are colored by their source board (not by their work item type)"
      );
      const getSourceColor = (sourceBoardId: string): string => {
        const configured = sourceColors.get(sourceBoardId.toLowerCase());
        if (configured !== undefined) {
          return configured;
        }
        const source = allConfigurations.find((candidate) => candidate.boardId === sourceBoardId);
        if (source === undefined) {
          return getBoardColor("", sourceBoardId);
        }
        return getBoardColor(source.color, source.boardId);
      };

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

        // the card color of the source (only offered with source based card colors)
        if (sourceBasedColors.input.checked) {
          const sourceColorInput = createTextInput(getSourceColor(sourceBoardId), "color");
          sourceColorInput.className = "config-color-input config-routing-card-color";
          sourceColorInput.title = "Card color of the cards of this source board";
          sourceColorInput.addEventListener("input", () => {
            sourceColors.set(sourceBoardId.toLowerCase(), sourceColorInput.value);
          });
          title.appendChild(sourceColorInput);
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
      // the board heading; existing boards get a small delete button at its right edge
      const boardHeading = createElement("div", "config-section-title config-board-heading editor-row-wide");
      boardHeading.appendChild(createElement("span", "", isNew ? "New " + info.label + " board" : "Board '" + configuration.boardId + "'"));
      rows.push(boardHeading);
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
          tokenPlaceholder = "Trello token, usually starting with 'ATTA' (required)";
          requiredInputs = [trelloBoardInput];
          // the rows (setup guide, key, token, board) are added together with the token input below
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
          rows.push(sourceBasedColors.row);
          sourceBasedColors.input.addEventListener("change", () => {
            renderRouting();
            renderShownTypes();
          });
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
          // the repositories are chosen within the repository selection (below the token)
          break;
      }

      for (const input of requiredInputs) {
        input.required = true;
      }

      const tokenInput = createSecretInput(configuration.hasAccessToken, tokenPlaceholder);
      const gitHubSelection = createGitHubRepositorySelection(configuration, () => collect(), setStatus, () => {
        ensureMandatoryFields();
        renderFieldLayout();
      });

      useTab("General");
      rows.push(createRow("Title", titleInput, undefined, true));

      useTab("Connection");
      if (info.type === "GitHubIssues") {
        rows.push(createRow(
          "Personal access token",
          tokenInput,
          "Fine-grained PAT with 'Issues: Read' (or 'Read and write' for editing) and 'Metadata: Read' to list the repositories. " +
          "Stored encrypted on the server, never sent back to the browser.",
          true
        ));
        rows.push(...gitHubSelection.rows);
        rows.push(createRow(
          "Max. issues (per repository)", maxIssuesInput,
          "Open issues are loaded first (most recently updated first), recently closed ones fill the rest."
        ));
        rows.push(createRow(
          "Closed issues of the last ... days", closedDaysInput,
          "Only closed issues updated within this number of days are loaded (0 = no closed issues). Keeps the loading fast."
        ));
      } else if (info.type === "AzureDevOps") {
        rows.push(createRow(
          "Personal access token",
          tokenInput,
          "PAT with scope 'Work Items: Read' (or 'Read & write' for editing). Stored encrypted on the server, never sent back to the browser.",
          true
        ));
      } else if (info.type === "Trello") {
        rows.push(...createTrelloSetupRows({
          configuration: configuration,
          apiKeyInput: apiKeyInput,
          tokenInput: tokenInput,
          boardInput: trelloBoardInput,
          listMappingSelect: listMappingSelect,
          collect: () => collect(),
          setStatus: setStatus,
          setTokenReceiver: (receiver) => {
            receiveTrelloToken = receiver;
          }
        }));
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

      // the field table: the (fixed) standard fields plus the promoted fields of the board in display order; every
      // field has its display levels (columns / groups, details, card, auto-hide) - the order also drives the
      // Columns / Sub-columns / Group by selectors (except the routing field which is always on top)
      const fieldLayout = new Map<string, BoardFieldLayoutEntry>();
      const initialLayout: BoardFieldLayoutEntry[] = (configuration.fieldLayout || []).slice();
      for (const name of configuration.promotedFieldNames || []) {
        initialLayout.push(createFieldLayoutEntry(name));
      }
      for (const entry of completeFieldLayout(initialLayout)) {
        fieldLayout.set(entry.fieldName.toLowerCase(), { ...entry });
      }
      const fieldLabels = new Map<string, string>();
      const fieldTypes = new Map<string, string>();

      // mandatory fields: always promoted, offered as columns / groups and shown in the details (cannot be removed);
      // Trello boards which deliver the lists as field only need 'Trello.List' (the server enforces the same)
      // multi-repository GitHub boards with the representation 'field' need 'GitHub.Repo' (the repository of new cards)
      fieldLabels.set("trello.list", "Trello list");
      fieldLabels.set("github.repo", "Repo");
      const getMandatoryFieldNames = (): string[] => {
        const names: string[] = [];
        if (info.type === "Trello" && listMappingSelect.value === "TrelloList") {
          names.push("Trello.List");
        }
        if (info.type === "GitHubIssues" && gitHubSelection.isMultiRepository() && gitHubSelection.getMapping() === "Field") {
          names.push("GitHub.Repo");
        }
        return names;
      };
      const isMandatoryField = (key: string): boolean => getMandatoryFieldNames().some((name) => name.toLowerCase() === key);
      const ensureMandatoryFields = (): void => {
        for (const fieldName of getMandatoryFieldNames()) {
          const key = fieldName.toLowerCase();
          let entry = fieldLayout.get(key);
          if (entry === undefined) {
            entry = { ...createFieldLayoutEntry(fieldName), showOnCard: true, autoHide: true };
            fieldLayout.set(key, entry);
          }
          entry.showInColumns = true;
          entry.showInDetails = true;
        }
      };
      ensureMandatoryFields();
      let loadedFields: BoardFieldDefinition[] | null = null;
      let loadingFields: Promise<void> | null = null;
      const fieldLayoutTable = createElement("div", "config-source-table config-field-table editor-row-wide");

      // moves a field within the (ordered) layout: the order of the map is the display order
      const moveLayoutEntry = (key: string, targetKey: string, after: boolean): void => {
        if (key === targetKey) {
          return;
        }
        const entries = Array.from(fieldLayout.entries());
        const index = entries.findIndex((candidate) => candidate[0] === key);
        if (index < 0) {
          return;
        }
        const moved = entries.splice(index, 1)[0];
        let target = entries.findIndex((candidate) => candidate[0] === targetKey);
        if (target < 0) {
          return;
        }
        if (after) {
          target++;
        }
        entries.splice(target, 0, moved);
        fieldLayout.clear();
        for (const entry of entries) {
          fieldLayout.set(entry[0], entry[1]);
        }
        renderFieldLayout();
        scheduleDirtyCheck();
      };

      // loads the fields of the connected system once (lazily, when the add dropdown is opened)
      const ensureFieldsLoaded = (): Promise<void> => {
        if (loadedFields !== null) {
          return Promise.resolve();
        }
        if (loadingFields !== null) {
          return loadingFields;
        }
        if (!validate()) {
          return Promise.resolve();
        }
        setStatus("Loading the fields of " + info.systemName + "...", false);
        loadingFields = getFieldDefinitions(collect()).then((fields) => {
          loadedFields = fields;
          for (const field of fields) {
            fieldLabels.set(field.fieldName.toLowerCase(), field.label || field.fieldName);
            fieldTypes.set(field.fieldName.toLowerCase(), field.fieldType + (field.isWritable ? "" : ", read-only"));
          }
          setStatus("", false);
          renderFieldLayout();
        }).catch((error) => {
          setStatus(error instanceof Error ? error.message : String(error), true);
        }).finally(() => {
          loadingFields = null;
        });
        return loadingFields;
      };

      let draggedKey: string | null = null;

      const renderFieldLayout = (): void => {
        fieldLayoutTable.replaceChildren();

        const table = createElement<HTMLTableElement>("table", "config-table config-field-layout-table");
        const head = createElement("thead", "");
        const headRow = createElement("tr", "");
        for (const caption of ["", "Field", "Columns / Groups", "In details", "On card", "Auto-hide", ""]) {
          headRow.appendChild(createElement("th", "", caption));
        }
        head.appendChild(headRow);
        table.appendChild(head);

        const tableBody = createElement("tbody", "");
        for (const key of Array.from(fieldLayout.keys())) {
          const entry = fieldLayout.get(key)!;
          const isStandard = isStandardFieldName(entry.fieldName);
          const isMandatory = isMandatoryField(key);
          const line = createElement("tr", isStandard || isMandatory ? "config-field-standard" : "");

          // drag handle: only the handle starts a drag (the switches stay clickable)
          const handleCell = createElement("td", "config-table-drag");
          const handle = createElement("span", "config-drag-handle", "\u2630");
          handle.title = "Drag to reorder";
          handle.addEventListener("mousedown", () => {
            line.draggable = true;
          });
          handleCell.appendChild(handle);
          line.appendChild(handleCell);
          line.addEventListener("dragstart", (event) => {
            draggedKey = key;
            line.classList.add("dragging");
            if (event.dataTransfer !== null) {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", key);
            }
          });
          line.addEventListener("dragend", () => {
            draggedKey = null;
            line.draggable = false;
            line.classList.remove("dragging");
            for (const element of Array.from(tableBody.querySelectorAll(".drop-before, .drop-after"))) {
              element.classList.remove("drop-before", "drop-after");
            }
          });
          line.addEventListener("dragover", (event) => {
            if (draggedKey === null || draggedKey === key) {
              return;
            }
            event.preventDefault();
            const bounds = line.getBoundingClientRect();
            const after = event.clientY > bounds.top + bounds.height / 2;
            line.classList.toggle("drop-after", after);
            line.classList.toggle("drop-before", !after);
          });
          line.addEventListener("dragleave", () => {
            line.classList.remove("drop-before", "drop-after");
          });
          line.addEventListener("drop", (event) => {
            if (draggedKey === null) {
              return;
            }
            event.preventDefault();
            const after = line.classList.contains("drop-after");
            moveLayoutEntry(draggedKey, key, after);
          });

          const nameCell = createElement("td", "");
          let label = fieldLabels.get(key);
          if (isStandard) {
            label = StandardFieldLabels[entry.fieldName] || entry.fieldName;
          }
          if (label !== undefined && label !== entry.fieldName) {
            nameCell.appendChild(createElement("span", "", label));
            if (!isStandard) {
              nameCell.appendChild(createElement("span", "config-promoted-detail", entry.fieldName));
            }
          } else {
            nameCell.appendChild(createElement("span", "", entry.fieldName));
          }
          if (isStandard) {
            nameCell.appendChild(createElement("span", "config-promoted-detail", "standard field"));
          } else if (isMandatory) {
            nameCell.appendChild(createElement("span", "config-promoted-detail", "required by the connection settings"));
          } else {
            const typeText = fieldTypes.get(key);
            if (typeText !== undefined) {
              nameCell.title = entry.fieldName + " (" + typeText + ")";
            }
          }
          line.appendChild(nameCell);

          const createSwitch = (checked: boolean, title: string): HTMLInputElement => {
            const input = createElement<HTMLInputElement>("input", "");
            input.type = "checkbox";
            input.checked = checked;
            input.title = title;
            const cell = createElement("td", "config-table-check");
            cell.appendChild(input);
            line.appendChild(cell);
            return input;
          };
          const columns = createSwitch(entry.showInColumns, "Offered in the Columns / Sub-columns / Group by selectors");
          const details = createSwitch(entry.showInDetails, "Shown in the card details");
          const onCard = createSwitch(entry.showOnCard, "Shown on the card itself (editable there, if the field is writable)");
          const autoHide = createSwitch(
            entry.autoHide, "Only shown on the card while the field is NEITHER used as column NOR as group (saves space)"
          );

          // standard fields are always offered as columns / groups (if groupable) and always shown in the details
          if (isStandard || isMandatory) {
            columns.disabled = true;
            details.disabled = true;
          }

          const updateAutoHide = (): void => {
            autoHide.disabled = !(columns.checked && onCard.checked);
            if (autoHide.disabled) {
              autoHide.checked = false;
            }
            entry.autoHide = autoHide.checked;
          };
          columns.addEventListener("change", () => {
            entry.showInColumns = columns.checked;
            updateAutoHide();
          });
          details.addEventListener("change", () => {
            entry.showInDetails = details.checked;
          });
          onCard.addEventListener("change", () => {
            entry.showOnCard = onCard.checked;
            updateAutoHide();
          });
          autoHide.addEventListener("change", () => {
            entry.autoHide = autoHide.checked;
          });
          updateAutoHide();

          const removeCell = createElement("td", "config-table-remove");
          if (!isStandard && !isMandatory) {
            const removeButton = createButton("\u2715", "button button-secondary config-remove-button", () => {
              fieldLayout.delete(key);
              renderFieldLayout();
              scheduleDirtyCheck();
            });
            removeButton.title = "Remove the field from the board";
            removeCell.appendChild(removeButton);
          }
          line.appendChild(removeCell);

          tableBody.appendChild(line);
        }

        // the add line: opening the dropdown loads the fields of the connected system and offers the not yet added ones
        const addLine = createElement("tr", "config-field-add");
        addLine.appendChild(createElement("td", "config-table-drag", "+"));
        const addCell = createElement<HTMLTableCellElement>("td", "");
        addCell.colSpan = 6;
        const addSelect = createElement<HTMLSelectElement>("select", "editor-input config-field-add-select");
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "Add field of " + info.systemName + "...";
        addSelect.appendChild(placeholder);
        if (loadedFields !== null) {
          const candidates = loadedFields
            .filter((field) => !fieldLayout.has(field.fieldName.toLowerCase()))
            .sort((a, b) => (a.label || a.fieldName).localeCompare(b.label || b.fieldName));
          if (candidates.length === 0) {
            const none = document.createElement("option");
            none.value = "";
            none.disabled = true;
            none.textContent = "(all known fields are added)";
            addSelect.appendChild(none);
          }
          for (const field of candidates) {
            const option = document.createElement("option");
            option.value = field.fieldName;
            option.textContent = (field.label || field.fieldName) + " \u00B7 " + field.fieldName + " \u00B7 " + field.fieldType +
              (field.isWritable ? "" : " (read-only)");
            addSelect.appendChild(option);
          }
        }
        addSelect.value = "";
        const loadOnOpen = (): void => {
          if (loadedFields !== null) {
            return;
          }
          ensureFieldsLoaded().then(() => {
            // the table was rebuilt with the loaded fields - focus the new dropdown
            const select = fieldLayoutTable.querySelector<HTMLSelectElement>(".config-field-add-select");
            if (select !== null) {
              select.focus();
            }
          });
        };
        addSelect.addEventListener("mousedown", loadOnOpen);
        addSelect.addEventListener("keydown", loadOnOpen);
        addSelect.addEventListener("change", () => {
          const fieldName = addSelect.value;
          if (fieldName.length === 0 || fieldLayout.has(fieldName.toLowerCase())) {
            return;
          }
          // newly added fields: in the details, but not on the card
          fieldLayout.set(fieldName.toLowerCase(), createFieldLayoutEntry(fieldName));
          renderFieldLayout();
          scheduleDirtyCheck();
        });
        addCell.appendChild(addSelect);
        addLine.appendChild(addCell);
        tableBody.appendChild(addLine);

        table.appendChild(tableBody);
        fieldLayoutTable.appendChild(table);
      };

      listMappingSelect.addEventListener("change", () => {
        ensureMandatoryFields();
        renderFieldLayout();
      });

      useTab("Schema");
      rows.push(createElement("div", "config-section-title editor-row-wide", "Fields"));
      rows.push(createElement(
        "span", "config-hint editor-row-wide",
        "Standard fields are always part of the board. Add further fields of " + info.systemName + " via the last line " +
        "(newly added fields are shown in the details, but not on the card). Columns / Groups: offered in the Columns / " +
        "Sub-columns / Group by selectors. On card: shown (and editable, if writable) on the card. Auto-hide: not shown on " +
        "the card while the field is used as column or group. Drag the lines to change the order."
      ));
      rows.push(fieldLayoutTable);

      // field schema overlay (advanced; all connector types: declares / overrides the additional fields)
      const schemaInput = createElement<HTMLTextAreaElement>("textarea", "editor-input config-schema");
      schemaInput.rows = 8;
      schemaInput.spellcheck = false;
      schemaInput.value = configuration.fieldSchemaJson || "";
      schemaInput.placeholder =
        "{\n  \"includeDiscoveredFields\": true,\n  \"fields\": [\n" +
        "    { \"fieldName\": \"Custom.Severity\", \"label\": \"Severity\", \"allowedValues\": [\"1 - Critical\", \"2 - High\"] },\n" +
        "    { \"fieldName\": \"System.Reason\", \"hidden\": true }\n  ]\n}";

      let schemaHint = "Optional. Declares/overrides the additional fields " +
        "(label, type, allowed values, hidden, writable=false). Empty = only the fields discovered from " + info.systemName + ".";
      if (info.type !== "AzureDevOps" && info.type !== "Trello") {
        schemaHint = "Optional. Declares the additional fields of the cards (fieldName, label, type, allowedValues, writable).";
      }

      const schemaDetails = createElement<HTMLDetailsElement>("details", "config-schema-details editor-row-wide");
      schemaDetails.open = schemaInput.value.trim().length > 0;
      schemaDetails.appendChild(createElement("summary", "config-section-title", "Advanced: field schema (JSON)"));
      schemaDetails.appendChild(createRow("Field schema (JSON)", schemaInput, schemaHint, true));
      schemaInput.addEventListener("change", () => {
        // the schema influences the offered fields: reload them on the next opening of the add dropdown
        loadedFields = null;
      });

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
          schemaDetails.open = true;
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
      if (info.type === "AzureDevOps" || info.type === "Trello") {
        schemaActions.appendChild(createButton("Load schema from " + info.systemName, "button button-secondary", async () => {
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
            loadedFields = null;
            setStatus("\u2714 Fields loaded - adjust (rename, hide, restrict) and save.", false);
          } catch (error) {
            setStatus(error instanceof Error ? error.message : String(error), true);
          }
        }));
      }
      schemaDetails.appendChild(schemaActions);
      rows.push(schemaDetails);
      renderFieldLayout();

      // board properties: shown work item types (opt-out - types which are not unticked are shown, so newly
      // discovered types are shown by default; persisted as the list of hidden work item types)
      const hiddenClasses = new Set<string>(configuration.hiddenWorkItemClasses || []);
      const addedClasses = new Set<string>();

      // card colors per work item type: only explicitly chosen colors are persisted (others: stable default color)
      const classColors = new Map<string, string>();
      for (const mapping of configuration.workItemClassColors || []) {
        if (mapping && mapping.key && mapping.color) {
          classColors.set(mapping.key.toLowerCase(), mapping.color);
        }
      }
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

      // GitHub only knows issues: further types are derived from labels (key = lower case class); the labels are
      // maintained by the connector and hidden from the tags
      const GitHubDefaultClass = "GitHub.Issue";
      const classLabels = new Map<string, { workItemClass: string; labels: string }>();
      // never configured: the out-of-the-box mappings of the server (GitHubClassLabelMapping.CreateDefaults)
      const initialClassLabelMappings: GitHubClassLabelMapping[] = configuration.classLabelMappings ||
        (info.type === "GitHubIssues"
          ? [{ workItemClass: "GitHub.Bug", labels: ["bug"] }, { workItemClass: "GitHub.FeatureRequest", labels: ["enhancement"] }]
          : []);
      for (const mapping of initialClassLabelMappings) {
        if (mapping && mapping.workItemClass) {
          classLabels.set(mapping.workItemClass.toLowerCase(), { workItemClass: mapping.workItemClass, labels: (mapping.labels || []).join(", ") });
        }
      }
      const collectClassLabelMappings = (): GitHubClassLabelMapping[] => Array.from(classLabels.values())
        .map((entry) => ({
          workItemClass: entry.workItemClass,
          labels: entry.labels.split(",").map((label) => label.trim()).filter((label) => label.length > 0)
        }))
        .filter((mapping) => mapping.labels.length > 0);
      const getClassesWithoutLabels = (): string[] => {
        if (info.type !== "GitHubIssues") {
          return [];
        }
        // only newly added types need labels (clearing the labels of an existing type removes its mapping)
        return Array.from(classLabels.values())
          .filter((entry) => entry.labels.trim().length === 0 && addedClasses.has(entry.workItemClass))
          .map((entry) => entry.workItemClass);
      };

      const renderShownTypes = (): void => {
        shownTypesTable.replaceChildren();
        const candidates = new Set<string>(availableClasses);
        if (info.type === "GitHubIssues") {
          candidates.add(GitHubDefaultClass);
          for (const entry of classLabels.values()) {
            candidates.add(entry.workItemClass);
          }
        }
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

        // with source based card colors (multi-source boards) the type colors do not apply
        const typeColorsActive = !(info.type === "Composite" && sourceBasedColors.input.checked);

        const table = createElement<HTMLTableElement>("table", "config-table");
        const head = createElement("thead", "");
        const headRow = createElement("tr", "");
        const captions = ["", "Work item type", typeColorsActive ? "Card color" : ""];
        if (info.type === "GitHubIssues") {
          captions.push("Derived from labels");
        }
        for (const caption of captions) {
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
          const colorCell = createElement("td", "config-table-color");
          if (typeColorsActive) {
            const configuredColor = classColors.get(value.toLowerCase());
            let shownColor = getStableColor(value);
            if (configuredColor !== undefined) {
              shownColor = configuredColor;
            }
            const colorPicker = createTextInput(shownColor, "color");
            colorPicker.className = "config-color-input";
            colorPicker.title = "Card color of '" + value + "'";
            colorPicker.addEventListener("click", (event) => event.stopPropagation());
            colorPicker.addEventListener("input", () => {
              classColors.set(value.toLowerCase(), colorPicker.value);
              resetButton.hidden = false;
            });
            const resetButton = createButton("\u21BA", "button button-secondary config-color-reset", () => {
              classColors.delete(value.toLowerCase());
              colorPicker.value = getStableColor(value);
              resetButton.hidden = true;
            });
            resetButton.title = "Use the default color";
            resetButton.hidden = configuredColor === undefined;
            resetButton.addEventListener("click", (event) => event.stopPropagation());
            colorCell.appendChild(colorPicker);
            colorCell.appendChild(resetButton);
          }
          line.appendChild(colorCell);
          if (info.type === "GitHubIssues") {
            const labelCell = createElement("td", "");
            if (value.toLowerCase() === GitHubDefaultClass.toLowerCase()) {
              labelCell.appendChild(createElement("span", "config-hint", "default - all issues without a type label"));
            } else {
              const key = value.toLowerCase();
              const labelInput = createTextInput(classLabels.has(key) ? classLabels.get(key)!.labels : "");
              labelInput.placeholder = addedClasses.has(value) ? "label(s), e.g. EPIC (required)" : "no labels = type is not derived";
              labelInput.title = "Issues with one of these labels (comma separated) get the type '" + value + "'. " +
                "The first label is set when a card gets this type; the labels are not shown as tags.";
              labelInput.addEventListener("click", (event) => event.stopPropagation());
              labelInput.addEventListener("input", () => {
                classLabels.set(key, { workItemClass: value, labels: labelInput.value });
              });
              labelCell.appendChild(labelInput);
            }
            line.appendChild(labelCell);
          }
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
      // the color input is never re-rendered: detaching it from the DOM would close the open picker of the browser
      const swatchList = createElement("div", "config-color-swatches");
      colorList.appendChild(swatchList);
      colorList.appendChild(colorInput);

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
        swatchList.replaceChildren();
        for (const color of BoardColors) {
          const swatch = createButton("", "config-color-choice", () => {
            selectedColor = color;
            colorInput.value = color;
            renderAppearance();
          });
          swatch.title = color;
          swatch.style.backgroundColor = color;
          swatch.classList.toggle("selected", color.toLowerCase() === selectedColor.toLowerCase());
          swatchList.appendChild(swatch);
        }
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
          if (info.type === "GitHubIssues" && value.toLowerCase() !== GitHubDefaultClass.toLowerCase() && !classLabels.has(value.toLowerCase())) {
            // the type only survives saving with a label mapping (it is entered in the new line)
            classLabels.set(value.toLowerCase(), { workItemClass: value, labels: "" });
          }
          addTypeInput.value = "";
          renderShownTypes();
        }
      }));
      rows.push(addTypeActions);
      renderShownTypes();

      // board properties: tags (colors and semantic representation) - the known tags of the board / its source boards
      // are always listed, additional tags can be entered manually; only explicitly configured tags are persisted
      interface TagRow {
        tag: string;
        semantic: string;
        value: string;
        color: string;
        isManual: boolean;
      }
      const tagRows: TagRow[] = [];
      const findTagRow = (tag: string): TagRow | undefined => {
        const key = tag.trim().toLowerCase();
        return tagRows.find((row) => row.tag.trim().toLowerCase() === key);
      };
      const getOrAddTagRow = (tag: string): TagRow => {
        let row = findTagRow(tag);
        if (row === undefined) {
          row = { tag: tag.trim(), semantic: "Tag", value: "", color: "", isManual: false };
          tagRows.push(row);
        }
        return row;
      };
      for (const entry of configuration.tagSemantics || []) {
        if (entry && entry.tag) {
          const row = getOrAddTagRow(entry.tag);
          row.semantic = entry.semantic || "Tag";
          row.value = entry.value || "";
        }
      }
      for (const mapping of configuration.tagColors || []) {
        if (mapping && mapping.key && mapping.color) {
          getOrAddTagRow(mapping.key).color = mapping.color;
        }
      }
      const tagTable = createElement("div", "config-source-table config-tag-table editor-row-wide");

      const renderTags = (): void => {
        tagTable.replaceChildren();
        if (tagRows.length === 0) {
          tagTable.appendChild(createElement("span", "config-hint", "No tags known yet - add a tag manually below."));
          return;
        }

        const table = createElement<HTMLTableElement>("table", "config-table");
        const head = createElement("thead", "");
        const headRow = createElement("tr", "");
        for (const caption of ["Tag", "Color", "Semantic Representation", "Value", ""]) {
          headRow.appendChild(createElement("th", "", caption));
        }
        head.appendChild(headRow);
        table.appendChild(head);

        const tableBody = createElement("tbody", "");
        const sortedRows = tagRows.slice().sort((a, b) => a.tag.localeCompare(b.tag));
        for (const row of sortedRows) {
          const line = createElement("tr", "");

          // tag name (editable only for manually entered tags)
          const tagCell = createElement("td", "");
          if (row.isManual) {
            const tagInput = createTextInput(row.tag);
            tagInput.placeholder = "tag";
            tagInput.addEventListener("input", () => {
              row.tag = tagInput.value;
            });
            tagCell.appendChild(tagInput);
          } else {
            tagCell.textContent = row.tag;
          }
          line.appendChild(tagCell);

          // color (default: gray)
          const colorCell = createElement("td", "config-table-color");
          let shownColor = DefaultTagColor;
          if (row.color.length > 0) {
            shownColor = row.color;
          }
          const colorPicker = createTextInput(shownColor, "color");
          colorPicker.className = "config-color-input";
          colorPicker.title = "Color of the tag '" + row.tag + "'";
          const resetButton = createButton("\u21BA", "button button-secondary config-color-reset", () => {
            row.color = "";
            colorPicker.value = DefaultTagColor;
            resetButton.hidden = true;
          });
          resetButton.title = "Use the default color (gray)";
          resetButton.hidden = row.color.length === 0;
          colorPicker.addEventListener("input", () => {
            row.color = colorPicker.value;
            resetButton.hidden = false;
          });
          colorCell.appendChild(colorPicker);
          colorCell.appendChild(resetButton);
          line.appendChild(colorCell);

          // semantic representation + value (the value is only offered once a representation is chosen)
          const semanticCell = createElement("td", "");
          const semanticSelect = createElement<HTMLSelectElement>("select", "editor-input");
          for (const kind of TagSemanticKinds) {
            const option = document.createElement("option");
            option.value = kind;
            if (kind === "Tag") {
              option.textContent = "(plain tag)";
            } else {
              option.textContent = kind;
            }
            semanticSelect.appendChild(option);
          }
          semanticSelect.value = row.semantic || "Tag";
          semanticCell.appendChild(semanticSelect);
          line.appendChild(semanticCell);

          const valueCell = createElement("td", "");
          const valueInput = createTextInput(row.value);
          valueInput.placeholder = "e.g. /area, Working, Working.Review";
          valueInput.addEventListener("input", () => {
            row.value = valueInput.value;
          });
          valueInput.hidden = semanticSelect.value === "Tag";
          valueCell.appendChild(valueInput);
          line.appendChild(valueCell);
          semanticSelect.addEventListener("change", () => {
            row.semantic = semanticSelect.value;
            valueInput.hidden = row.semantic === "Tag";
          });

          // the settings of a tag can be reset; manually entered tags are removed
          const removeCell = createElement("td", "config-table-remove");
          const removeButton = createButton("\u2716", "button button-secondary config-remove-button", () => {
            row.color = "";
            row.semantic = "Tag";
            row.value = "";
            if (row.isManual || !knownTags.has(row.tag.trim().toLowerCase())) {
              tagRows.splice(tagRows.indexOf(row), 1);
            }
            renderTags();
          });
          removeButton.title = "Remove the settings of this tag";
          removeCell.appendChild(removeButton);
          line.appendChild(removeCell);

          tableBody.appendChild(line);
        }
        table.appendChild(tableBody);
        tagTable.appendChild(table);
      };

      // the known tags of the board and of its source boards (loaded asynchronously from the catalogs)
      const knownTags = new Set<string>();
      const loadKnownTags = (): void => {
        const boardIds: string[] = [];
        if (!isNew) {
          boardIds.push(configuration.boardId);
        }
        if (info.type === "Composite") {
          for (const sourceBoardId of selectedSources) {
            boardIds.push(sourceBoardId);
          }
        }
        for (const boardId of boardIds) {
          getBoardCatalog(boardId).then((catalog) => {
            if (catalog === null) {
              return;
            }
            let added = false;
            for (const entry of catalog.tags || []) {
              if (entry && entry.value) {
                knownTags.add(entry.value.trim().toLowerCase());
                if (findTagRow(entry.value) === undefined) {
                  getOrAddTagRow(entry.value);
                  added = true;
                }
              }
            }
            if (added) {
              renderTags();
            }
          }).catch(() => {
            // the configured tags stay available
          });
        }
      };

      useTab("Tags");
      rows.push(createElement("div", "config-section-title editor-row-wide", "Tags"));
      rows.push(createElement(
        "span", "config-hint editor-row-wide",
        "The tags of this board and its source boards are always listed. Every tag can get its own color on this board " +
        "(default: gray) and a semantic representation: ConcernArea (value: area path), State (value: root state), " +
        "SubState (value: e.g. 'Working.Review'), High/LowPriorityIndicator (priority marker). Only tags with explicit " +
        "settings are stored in the board configuration."
      ));
      rows.push(tagTable);
      const addTagInput = createTextInput("");
      addTagInput.placeholder = "new tag";
      const addTagActions = createElement("div", "config-inline editor-row-wide");
      addTagActions.appendChild(addTagInput);
      addTagActions.appendChild(createButton("Add tag", "button button-secondary", () => {
        const value = addTagInput.value.trim();
        if (value.length === 0) {
          return;
        }
        const isNewRow = findTagRow(value) === undefined;
        const row = getOrAddTagRow(value);
        if (isNewRow) {
          row.isManual = true;
        }
        if (row.color.length === 0) {
          row.color = DefaultTagColor;
        }
        addTagInput.value = "";
        renderTags();
      }));
      rows.push(addTagActions);
      renderTags();
      loadKnownTags();

      // the color maps are keyed in lower case - the persisted keys keep the known spelling
      const findClassName = (key: string): string => {
        const candidates = availableClasses.concat(Array.from(hiddenClasses), Array.from(addedClasses));
        const found = candidates.find((candidate) => candidate.toLowerCase() === key);
        if (found === undefined) {
          return key;
        }
        return found;
      };
      const findSourceBoardId = (key: string): string => {
        const found = selectedSources.find((candidate) => candidate.toLowerCase() === key);
        if (found === undefined) {
          return key;
        }
        return found;
      };

      const collect = (): ConnectorConfiguration => ({
        boardId: configuration.boardId,
        title: titleInput.value.trim(),
        connectorType: info.type,
        owner: info.type === "GitHubIssues" && gitHubSelection.getRepositories().length > 0 ? gitHubSelection.getRepositories()[0].split("/")[0] : ownerInput.value.trim(),
        repositoryName: info.type === "GitHubIssues" && gitHubSelection.getRepositories().length > 0 ? gitHubSelection.getRepositories()[0].split("/")[1] : repositoryInput.value.trim(),
        gitHubRepositories: info.type === "GitHubIssues" ? gitHubSelection.getRepositories() : [],
        gitHubExcludedRepositories: info.type === "GitHubIssues" ? gitHubSelection.getExcluded() : [],
        gitHubRepositoryAreaMappings: info.type === "GitHubIssues" ? gitHubSelection.getAreaMappings() : [],
        gitHubAutoIncludeRepositories: info.type === "GitHubIssues" && gitHubSelection.isAutoInclude(),
        gitHubRepositoryMapping: info.type === "GitHubIssues" ? gitHubSelection.getMapping() : "",
        gitHubAllowRepositoryMoves: info.type === "GitHubIssues" && gitHubSelection.isMovesAllowed(),
        gitHubClosedIssueDays: closedDaysInput.value.trim() === "" ? 90 : Math.max(0, Number(closedDaysInput.value) || 0),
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
        promotedFieldNames: Array.from(fieldLayout.values())
          .filter((entry) => !isStandardFieldName(entry.fieldName))
          .map((entry) => entry.fieldName),
        fieldLayout: Array.from(fieldLayout.values()).map((entry) => ({ ...entry })),
        workItemClassColors: Array.from(classColors.entries()).map((entry) => ({ key: findClassName(entry[0]), color: entry[1] })),
        sourceBasedCardColors: info.type === "Composite" && sourceBasedColors.input.checked,
        sourceColors: Array.from(sourceColors.entries()).map((entry) => ({ key: findSourceBoardId(entry[0]), color: entry[1] })),
        teamName: info.type === "AzureDevOps" ? teamSelect.value : "",
        trelloListMapping: info.type === "Trello" ? listMappingSelect.value : "",
        classLabelMappings: info.type === "GitHubIssues" ? collectClassLabelMappings() : [],
        hiddenWorkItemClasses: Array.from(hiddenClasses),
        knownWorkItemClasses: info.type === "Composite" ? [] : availableClasses.slice(),
        iconName: selectedIcon,
        color: selectedColor,
        sourceBoardIds: selectedSources.slice(),
        defaultSourceBoardId: info.type === "Composite" ? defaultSourceSelect.value : "",
        allowCrossSourceMoves: crossMoves.input.checked,
        routingDefinition: collectRouting(),
        isHiddenInNavigation: hiddenInNavigation.input.checked,
        tagSemantics: tagRows
          .filter((row) => row.tag.trim().length > 0 && row.semantic !== "Tag")
          .map((row) => ({ tag: row.tag.trim(), semantic: row.semantic, value: row.value.trim() })),
        tagColors: tagRows
          .filter((row) => row.tag.trim().length > 0 && row.color.length > 0)
          .map((row) => ({ key: row.tag.trim(), color: row.color }))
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
        if (info.type === "GitHubIssues" && gitHubSelection.getRepositories().length === 0) {
          selectTab("Connection");
          setStatus("Select at least one repository (load the repositories with the token or add one by name).", true);
          return false;
        }
        const classesWithoutLabels = getClassesWithoutLabels();
        if (classesWithoutLabels.length > 0) {
          selectTab("General");
          setStatus("Enter the label(s) for the work item type(s) " + classesWithoutLabels.join(", ") + " (column 'Derived from labels').", true);
          return false;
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
        const deleteButton = createButton("Delete board", "button button-danger config-delete-button", async () => {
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
        });
        deleteButton.title = "Remove this board (" + info.systemName + " is not affected)";
        boardHeading.appendChild(deleteButton);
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
      selectedBoardId = selectBoardId;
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
          selectedBoardId = configuration.boardId;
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
        const orderControls = createElement("span", "config-list-order");
        const moveUpButton = createButton("↑", "config-list-order-button", async () => {
          if (!confirmDiscard()) {
            return;
          }
          try {
            await moveConnectorConfiguration(configuration.boardId, -1);
            await reloadList(selectedBoardId);
          } catch (error) {
            setStatus(error instanceof Error ? error.message : String(error), true);
          }
        });
        moveUpButton.title = "Move board up";
        moveUpButton.disabled = configurations.indexOf(configuration) === 0;
        const moveDownButton = createButton("↓", "config-list-order-button", async () => {
          if (!confirmDiscard()) {
            return;
          }
          try {
            await moveConnectorConfiguration(configuration.boardId, 1);
            await reloadList(selectedBoardId);
          } catch (error) {
            setStatus(error instanceof Error ? error.message : String(error), true);
          }
        });
        moveDownButton.title = "Move board down";
        moveDownButton.disabled = configurations.indexOf(configuration) === configurations.length - 1;
        orderControls.appendChild(moveUpButton);
        orderControls.appendChild(moveDownButton);
        const entry = createElement("div", "config-list-entry");
        entry.appendChild(item);
        entry.appendChild(orderControls);
        list.appendChild(entry);
      }

      const addItem = createButton("+ Add board", "config-list-item config-list-add", () => {
        if (addItem === dirtyListItem || !confirmDiscard()) {
          return;
        }
        list.querySelectorAll(".config-list-item").forEach((element) => element.classList.remove("active", "dirty"));
        addItem.classList.add("active");
        dirtyListItem = addItem;
        selectedBoardId = null;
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
      window.removeEventListener("message", onWindowMessage);
      if (trelloChannel !== null) {
        trelloChannel.close();
      }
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
