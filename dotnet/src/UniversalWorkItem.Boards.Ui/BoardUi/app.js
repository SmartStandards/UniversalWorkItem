(function() {
	// src/ujmwClient.ts
	var UjmwFaultError = class extends Error {
		constructor(message) {
			super(message);
			this.name = "UjmwFaultError";
		}
	};
	function toCamelCase(name) {
		if (name.length === 0) return name;
		return name.charAt(0).toLowerCase() + name.substring(1);
	}
	/**
	* Normalizes all object keys to camelCase (the host serializer may use PascalCase or camelCase).
	*/
	function normalizeKeys(value) {
		if (Array.isArray(value)) return value.map((item) => normalizeKeys(item));
		if (value !== null && typeof value === "object") {
			const result = {};
			for (const [key, inner] of Object.entries(value)) result[toCamelCase(key)] = normalizeKeys(inner);
			return result;
		}
		return value;
	}
	async function invokeUjmw(serviceUrl, methodName, requestDto) {
		const response = await fetch(serviceUrl + methodName, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(requestDto)
		});
		const text = await response.text();
		let json = null;
		if (text.length > 0) try {
			json = normalizeKeys(JSON.parse(text));
		} catch {
			throw new Error(`HTTP ${response.status}: ${text.substring(0, 500)}`);
		}
		const fault = json !== null ? json["fault"] : null;
		if (typeof fault === "string" && fault.length > 0) throw new UjmwFaultError(fault);
		if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.substring(0, 500)}`);
		if (json === null) return null;
		return json["return"];
	}
	// src/boardApi.ts
	var managementServiceUrl = "boardApi/management/";
	var configurationServiceUrl = "boardApi/configuration/";
	var catalogServiceUrl = "boardApi/catalog/";
	/** Well-known tag meanings (see BoardTagSemantics on the server). */
	var TagSemanticKinds = [
		"Tag",
		"ConcernArea",
		"State",
		"SubState",
		"HighPriorityIndicator",
		"LowPriorityIndicator"
	];
	/**
	* AzureDevOps: the teams of the project of the given (unsaved) settings.
	*/
	async function getTeams(configuration) {
		return await invokeUjmw(configurationServiceUrl, "GetTeams", { configuration }) || [];
	}
	async function getConnectorConfigurations() {
		return await invokeUjmw(configurationServiceUrl, "GetConnectorConfigurations", {}) || [];
	}
	/**
	* Returns an empty string on success, otherwise the error message.
	*/
	async function testConnectorConfiguration(configuration) {
		return await invokeUjmw(configurationServiceUrl, "TestConnectorConfiguration", { configuration }) || "";
	}
	/**
	* Returns the board id of the saved configuration.
	*/
	async function saveConnectorConfiguration(configuration) {
		return await invokeUjmw(configurationServiceUrl, "SaveConnectorConfiguration", { configuration }) || "";
	}
	async function deleteConnectorConfiguration(boardId) {
		return await invokeUjmw(configurationServiceUrl, "DeleteConnectorConfiguration", { boardId }) === true;
	}
	/**
	* Discovers the fields of the connected system and returns them as field schema JSON (template for an own overlay).
	*/
	async function discoverFieldSchema(configuration) {
		return await invokeUjmw(configurationServiceUrl, "DiscoverFieldSchema", { configuration }) || "";
	}
	/**
	* Returns the effective fields (discovered + overlay, 'isPromoted' according to the given settings).
	*/
	async function getFieldDefinitions(configuration) {
		return await invokeUjmw(configurationServiceUrl, "GetFieldDefinitions", { configuration }) || [];
	}
	function getWorkItemServiceUrl(boardId) {
		return "boardApi/workItems/" + encodeURIComponent(boardId) + "/";
	}
	/**
	* IBoardCatalogService.GetBoardCatalog(): the known areas / persons / tags / work item types and the color rules.
	*/
	async function getBoardCatalog(boardId, refresh = false) {
		return await invokeUjmw(catalogServiceUrl, "GetBoardCatalog", {
			boardId,
			refresh
		});
	}
	/**
	* IBoardManagementService.GetBoards()
	*/
	async function getBoards() {
		return await invokeUjmw(managementServiceUrl, "GetBoards", {}) || [];
	}
	/**
	* IWorkItemRepository.GetEntities() of the given board: the newest (or oldest) 'limit' cards by creation date.
	* The board itself orders the cards by the global priority. The filter is evaluated by the connector
	* (e.g. translated into WIQL for Azure DevOps); null = all cards.
	*/
	async function getCards(boardId, filter = null, limit = 1e4, newestFirst = true) {
		let effectiveFilter = {
			matchAll: true,
			negate: false,
			predicates: [],
			subTree: []
		};
		if (filter !== null) effectiveFilter = filter;
		let sortedBy = ["CreatedTimestamp"];
		if (newestFirst) sortedBy = ["^CreatedTimestamp"];
		return await invokeUjmw(getWorkItemServiceUrl(boardId), "GetEntities", {
			filter: effectiveFilter,
			sortedBy,
			limit,
			skip: 0
		}) || [];
	}
	/**
	* IWorkItemRepository.TryUpdateEntityFields() of the given board.
	* The key fields (Origin, OriginRelatedId) are added automatically; 'changedFields' uses the PascalCase field names.
	* Returns the fields which were actually updated (null, if the card does not exist anymore).
	*/
	async function tryUpdateCardFields(boardId, card, changedFields) {
		const fields = {
			Origin: card.origin,
			OriginRelatedId: card.originRelatedId
		};
		for (const [fieldName, value] of Object.entries(changedFields)) fields[fieldName] = value;
		return await invokeUjmw(getWorkItemServiceUrl(boardId), "TryUpdateEntityFields", { fields });
	}
	// src/model.ts
	/** The FUSE operator constants (see System.Data.Fuse.FieldOperators). */
	var FuseOperators = {
		equal: "==",
		notEqual: "!=",
		less: "<",
		greater: ">",
		contains: ">=",
		in: "in"
	};
	/**
	* Well-known root states of 'WorkItem.ProgressState' in board order.
	*/
	var RootStates = [
		"New",
		"Suspended",
		"Working",
		"Done",
		"Discontinued"
	];
	/**
	* 'Working.Implementation' -> 'Working'
	*/
	function getRootState(progressState) {
		if (!progressState) return "New";
		const separatorIndex = progressState.indexOf(".");
		if (separatorIndex < 0) return progressState;
		return progressState.substring(0, separatorIndex);
	}
	/**
	* 'Working.Implementation' -> 'Implementation' (the UI displays only the sub-state name).
	*/
	function getSubStateLabel(progressState) {
		if (!progressState) return "New";
		const separatorIndex = progressState.lastIndexOf(".");
		if (separatorIndex < 0) return progressState;
		return progressState.substring(separatorIndex + 1);
	}
	/**
	* '/repo-alpha/ui/forms' -> '/repo-alpha' (MVP rule D14: the root segment represents the source repository).
	*/
	function getAreaRoot(area) {
		const trimmed = (area || "").replace(/^\/+|\/+$/g, "");
		if (trimmed.length === 0) return "/";
		const separatorIndex = trimmed.indexOf("/");
		if (separatorIndex < 0) return "/" + trimmed;
		return "/" + trimmed.substring(0, separatorIndex);
	}
	// src/viewState.ts
	/** Default number of cards which are loaded per board. */
	var DefaultCardLimit = 1e4;
	var FieldDimensionPrefix = "field:";
	/** Label of the column/group of cards which have no value in a field dimension. */
	var EmptyFieldLabel = "(empty)";
	var DimensionLabels = {
		none: "(none)",
		status: "Status",
		statusCategory: "Status category",
		workItemType: "Work item type",
		areaRoot: "Area root (source)",
		area: "Area (tree)",
		assignedTo: "Assigned to",
		origin: "Origin"
	};
	/** The first column level always needs a dimension ('none' is not offered). */
	var ColumnDimensionLabels = {
		status: "Status",
		statusCategory: "Status category",
		workItemType: "Work item type",
		areaRoot: "Area root (source)",
		area: "Area (tree)",
		assignedTo: "Assigned to",
		origin: "Origin"
	};
	/** The additional fields of the current board (set when the board changes). */
	var currentFields = [];
	function setFieldDefinitions(fields) {
		currentFields = (fields || []).filter((field) => field && field.fieldName);
	}
	/** The additional fields of the current board which were promoted to "real" UI fields (per connector configuration). */
	function getPromotedFields() {
		return currentFields.filter((field) => field.isPromoted);
	}
	/** The promoted additional fields of the current board which can be used as dimension. */
	function getGroupableFields() {
		return currentFields.filter((field) => field.isPromoted && field.isGroupable);
	}
	function isFieldDimension(dimension) {
		return dimension.indexOf(FieldDimensionPrefix) === 0;
	}
	function toFieldDimension(fieldName) {
		return `field:${fieldName}`;
	}
	/**
	* Returns the definition of a field dimension (undefined for built-in dimensions or unknown fields).
	*/
	function getFieldDefinition(dimension) {
		if (!isFieldDimension(dimension)) return;
		const fieldName = dimension.substring(6).toLowerCase();
		return currentFields.find((field) => field.fieldName.toLowerCase() === fieldName);
	}
	/**
	* True, if the dimension can be offered for the current board (unknown fields are not).
	*/
	function isDimensionAvailable(dimension) {
		if (!isFieldDimension(dimension)) return true;
		const field = getFieldDefinition(dimension);
		return field !== void 0 && field.isPromoted && field.isGroupable;
	}
	function getDimensionLabel(dimension) {
		if (isFieldDimension(dimension)) {
			const field = getFieldDefinition(dimension);
			if (field === void 0) return dimension.substring(6);
			return field.label || field.fieldName;
		}
		return DimensionLabels[dimension];
	}
	/**
	* Reads an additional field of a card. The wire keys are camelCase normalized ('Custom.Severity' -> 'custom.Severity'),
	* so the lookup is case-insensitive.
	*/
	function readCardField(card, fieldName) {
		if (fieldName in card) return card[fieldName];
		const lowerName = fieldName.toLowerCase();
		for (const key of Object.keys(card)) if (key.toLowerCase() === lowerName) return card[key];
	}
	function formatFieldValue(value) {
		if (value === null || value === void 0) return EmptyFieldLabel;
		if (typeof value === "object") {
			const record = value;
			const name = record["displayName"] || record["uniqueName"] || record["name"];
			if (typeof name === "string" && name.length > 0) return name;
			return JSON.stringify(value);
		}
		const text = String(value);
		return text.length === 0 ? EmptyFieldLabel : text;
	}
	/**
	* Converts a column/group value of a field dimension into the value which is written into the field
	* (EmptyFieldLabel = null, numbers/booleans are typed according to the field type).
	*/
	function parseFieldValue(field, value) {
		if (value === "(empty)") return null;
		switch (field.fieldType) {
			case "integer":
			case "double": {
				const numeric = Number(value);
				if (isNaN(numeric)) throw new Error("'" + value + "' is not a valid number for the field '" + (field.label || field.fieldName) + "'.");
				return numeric;
			}
			case "boolean": return value.toLowerCase() === "true";
			default: return value;
		}
	}
	function createDefaultViewState() {
		return {
			columns: "status",
			secondLevel: "none",
			groupBy: "none",
			groupingMode: "crossColumn",
			collapsedColumns: /* @__PURE__ */ new Set(),
			toggledSplits: /* @__PURE__ */ new Set(),
			expandedAreas: /* @__PURE__ */ new Set(),
			collapsedGroups: /* @__PURE__ */ new Set(),
			columnOrders: {},
			cardLimit: DefaultCardLimit,
			newestFirst: true
		};
	}
	/**
	* The text which is displayed for a column / group value (e.g. 'Working.Signed-Off' -> 'Signed-Off').
	*/
	function formatDimensionValue(dimension, value) {
		if (dimension === "status") return getSubStateLabel(value);
		return value;
	}
	/**
	* The root state of a column / group value of a status dimension (used for coloring), null for other dimensions.
	*/
	function getStateColorKey(dimension, value) {
		if (dimension === "status" || dimension === "statusCategory") return getRootState(value).toLowerCase();
		return null;
	}
	/**
	* Maps dimensions of older stored views onto the current ones ('status' was the root state, 'detailedStatus' the full state).
	*/
	function migrateDimension(value, version) {
		if (version < 2) {
			if (value === "status") return "statusCategory";
			if (value === "detailedStatus") return "status";
		}
		return value;
	}
	var viewStorageKeyPrefix = "uwi-board-view:";
	/**
	* Persists the view of a board in the local storage of the browser (failures are ignored - the view is optional).
	*/
	function saveViewState(boardId, view) {
		try {
			const stored = {
				version: 2,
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
				columnOrders: view.columnOrders
			};
			window.localStorage.setItem(viewStorageKeyPrefix + boardId, JSON.stringify(stored));
		} catch (error) {
			console.warn("The view of board '" + boardId + "' could not be stored.", error);
		}
	}
	/**
	* Loads the persisted view of a board (unknown / ill-typed values fall back to the defaults).
	*/
	function loadViewState(boardId) {
		const view = createDefaultViewState();
		try {
			const text = window.localStorage.getItem(viewStorageKeyPrefix + boardId);
			if (!text) return view;
			const stored = JSON.parse(text);
			const readString = (value, fallback) => typeof value === "string" && value.length > 0 ? value : fallback;
			const readSet = (value) => new Set(Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : []);
			let version = 1;
			if (typeof stored["version"] === "number") version = stored["version"];
			view.columns = migrateDimension(readString(stored["columns"], view.columns), version);
			view.secondLevel = migrateDimension(readString(stored["secondLevel"], view.secondLevel), version);
			view.groupBy = migrateDimension(readString(stored["groupBy"], view.groupBy), version);
			const cardLimit = stored["cardLimit"];
			if (typeof cardLimit === "number" && cardLimit > 0) view.cardLimit = Math.floor(cardLimit);
			if (stored["newestFirst"] === false) view.newestFirst = false;
			view.groupingMode = stored["groupingMode"] === "withinColumn" ? "withinColumn" : "crossColumn";
			view.collapsedColumns = readSet(stored["collapsedColumns"]);
			view.toggledSplits = readSet(stored["toggledSplits"]);
			view.expandedAreas = readSet(stored["expandedAreas"]);
			view.collapsedGroups = readSet(stored["collapsedGroups"]);
			const orders = stored["columnOrders"];
			if (orders !== null && typeof orders === "object" && !Array.isArray(orders)) {
				for (const [dimension, values] of Object.entries(orders)) if (Array.isArray(values)) view.columnOrders[migrateDimension(dimension, version)] = values.filter((entry) => typeof entry === "string");
			}
		} catch (error) {
			console.warn("The stored view of board '" + boardId + "' could not be read.", error);
		}
		return view;
	}
	/**
	* Applies the user-defined order of a dimension to the given values (unlisted values keep their order behind them).
	*/
	function applyColumnOrder(view, dimension, values) {
		const order = view.columnOrders[dimension];
		if (!order || order.length === 0) return values;
		const rank = (value) => {
			const index = order.indexOf(value);
			return index < 0 ? order.length : index;
		};
		return values.map((value, index) => ({
			value,
			index
		})).sort((a, b) => rank(a.value) - rank(b.value) || a.index - b.index).map((entry) => entry.value);
	}
	/**
	* Moves a column value one position to the left (-1) or right (+1) within the currently displayed values.
	*/
	function moveColumn(view, dimension, displayedValues, value, direction) {
		const values = displayedValues.slice();
		const index = values.indexOf(value);
		const target = index + direction;
		if (index < 0 || target < 0 || target >= values.length) return;
		values[index] = values[target];
		values[target] = value;
		const previous = view.columnOrders[dimension] || [];
		for (const known of previous) if (values.indexOf(known) < 0) values.push(known);
		view.columnOrders[dimension] = values;
	}
	/**
	* '/a//b/' -> '/a/b', '' -> '/'
	*/
	function normalizeArea(area) {
		return "/" + (area || "").split("/").filter((segment) => segment.length > 0).join("/");
	}
	/**
	* True if 'area' equals 'path' or is located below it.
	*/
	function isAreaWithin(area, path) {
		const normalized = normalizeArea(area);
		if (path === "/") return true;
		return normalized === path || normalized.indexOf(path + "/") === 0;
	}
	function getDimensionValue(card, dimension) {
		if (isFieldDimension(dimension)) return formatFieldValue(readCardField(card, dimension.substring(6)));
		switch (dimension) {
			case "status": return card.progressState || "New";
			case "statusCategory": return getRootState(card.progressState);
			case "workItemType": return getClassLabel(card.class) || "(none)";
			case "areaRoot": return getAreaRoot(card.concernArea);
			case "area": return normalizeArea(card.concernArea);
			case "assignedTo": return card.assignedTo || "(unassigned)";
			case "origin": return card.origin || "(none)";
			default: return "";
		}
	}
	function getDistinctValues(cards, dimension) {
		const values = /* @__PURE__ */ new Set();
		for (const card of cards) values.add(getDimensionValue(card, dimension));
		const result = Array.from(values);
		if (dimension === "statusCategory") return result.sort((a, b) => getStateOrder(a) - getStateOrder(b));
		if (dimension === "status") return result.sort((a, b) => getStateOrder(getRootState(a)) - getStateOrder(getRootState(b)) || a.localeCompare(b));
		const field = getFieldDefinition(dimension);
		if (field !== void 0 && field.allowedValues && field.allowedValues.length > 0) {
			const order = field.allowedValues;
			const rank = (value) => {
				const index = order.indexOf(value);
				return index < 0 ? order.length : index;
			};
			return result.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
		}
		return result.sort((a, b) => a.localeCompare(b));
	}
	/**
	* All allowed values of a field dimension (also empty ones, so cards can be dropped there) plus the values in use.
	* Only writable fields show empty columns - read-only fields just show the values in use.
	*/
	function getAllFieldValues(cards, dimension) {
		const field = getFieldDefinition(dimension);
		const inUse = getDistinctValues(cards, dimension);
		if (field === void 0 || !field.isWritable || !field.allowedValues || field.allowedValues.length === 0) return inUse;
		const result = field.allowedValues.slice();
		for (const value of inUse) if (result.indexOf(value) < 0) result.push(value);
		return result;
	}
	/**
	* All well-known root states (also empty ones, so cards can be dropped there) plus unknown ones.
	*/
	function getAllStateValues(cards) {
		const states = RootStates.slice();
		for (const value of getDistinctValues(cards, "statusCategory")) if (states.indexOf(value) < 0) states.push(value);
		return states;
	}
	function getStateOrder(state) {
		const index = RootStates.indexOf(state);
		if (index < 0) return RootStates.length;
		return index;
	}
	function toggle(set, key) {
		if (set.has(key)) set.delete(key);
		else set.add(key);
	}
	// src/catalog.ts
	/**
	* The palette of the fallback colors (identical to BoardColors.Palette on the server).
	*/
	var palette = [
		"#009CCC",
		"#CC293D",
		"#339947",
		"#773B93",
		"#F2CB1D",
		"#E87025",
		"#0078D4",
		"#B4009E",
		"#5C7E2F",
		"#8A6D3B",
		"#00A2AD",
		"#D13438",
		"#6B69D6",
		"#498205",
		"#CA5010",
		"#4F6BED"
	];
	var emptyCatalog = {
		areas: [],
		persons: [],
		tags: [],
		workItemClasses: [],
		cardColorRules: []
	};
	var currentCatalog = emptyCatalog;
	var tagColors = /* @__PURE__ */ new Map();
	/**
	* Sets the catalog of the current board (null = empty catalog, colors fall back to the stable palette).
	*/
	function setCatalog(catalog) {
		currentCatalog = catalog || emptyCatalog;
		tagColors.clear();
		for (const entry of currentCatalog.tags || []) if (entry && entry.value && entry.color) tagColors.set(entry.value.toLowerCase(), entry.color);
	}
	/**
	* Stable palette color of a value (FNV-1a over the lower-case UTF-16 code units - same as the server).
	*/
	function getStableColor(value) {
		if (!value) return palette[0];
		const normalized = value.trim().toLowerCase();
		let hash = 0x811c9dc5;
		for (let index = 0; index < normalized.length; index++) {
			hash = (hash ^ normalized.charCodeAt(index)) >>> 0;
			hash = Math.imul(hash, 16777619) >>> 0;
		}
		return palette[hash % palette.length];
	}
	/**
	* Returns black or white (whichever is better readable on the given background).
	*/
	function getContrastTextColor(background) {
		const hex = background.replace("#", "");
		if (hex.length !== 6) return "#ffffff";
		const red = parseInt(hex.substring(0, 2), 16);
		const green = parseInt(hex.substring(2, 4), 16);
		const blue = parseInt(hex.substring(4, 6), 16);
		return (.299 * red + .587 * green + .114 * blue) / 255 > .62 ? "#1f2937" : "#ffffff";
	}
	function getTagColor(tag) {
		const color = tagColors.get(tag.toLowerCase());
		if (color !== void 0) return color;
		return getStableColor(tag);
	}
	function readRuleValues(card, fieldName) {
		const value = readCardField(card, fieldName);
		if (Array.isArray(value)) return value.map((element) => String(element));
		if (value === null || value === void 0) return [""];
		return [formatFieldValue(value)];
	}
	function matchesRule(card, rule) {
		const expected = (rule.value || "").toLowerCase();
		const actualValues = readRuleValues(card, rule.fieldName).map((value) => value.toLowerCase());
		switch (rule.operator) {
			case "contains": return actualValues.some((actual) => actual.indexOf(expected) >= 0);
			case "startsWith": return actualValues.some((actual) => actual.indexOf(expected) === 0);
			default: return actualValues.some((actual) => actual === expected);
		}
	}
	/**
	* Resolves the card color by the rules of the backend (first matching rule wins; default: per work item type).
	* Cards without a matching rule get a stable color of their work item type.
	*/
	function getCardColor(card) {
		for (const rule of currentCatalog.cardColorRules || []) if (rule && rule.fieldName && rule.color && matchesRule(card, rule)) return rule.color;
		return getStableColor(card.class || "");
	}
	/**
	* Display label of a work item type ('AzureDevOps.Bug' -> 'Bug').
	*/
	function getClassLabel(workItemClass) {
		if (!workItemClass) return "";
		for (const entry of currentCatalog.workItemClasses || []) if (entry && entry.value === workItemClass && entry.label) return entry.label;
		const separatorIndex = workItemClass.lastIndexOf(".");
		if (separatorIndex < 0) return workItemClass;
		return workItemClass.substring(separatorIndex + 1);
	}
	function getValues(entries) {
		return (entries || []).filter((entry) => entry && entry.value).map((entry) => entry.value);
	}
	/**
	* The known values of a universal field (for dropdowns); empty = no catalog for this field.
	*/
	function getKnownValues(fieldName) {
		switch (fieldName) {
			case "ConcernArea": return getValues(currentCatalog.areas);
			case "AssignedTo": return getValues(currentCatalog.persons);
			case "Tags": return getValues(currentCatalog.tags);
			case "Class": return getValues(currentCatalog.workItemClasses);
			default: return [];
		}
	}
	/**
	* The known persons (also used for promoted identity fields).
	*/
	function getKnownPersons() {
		return getValues(currentCatalog.persons);
	}
	// src/contextMenu.ts
	var openMenu = null;
	var closeHandlers = null;
	/**
	* Closes the currently open context menu (if any).
	*/
	function closeContextMenu() {
		if (openMenu !== null && openMenu.parentElement !== null) openMenu.parentElement.removeChild(openMenu);
		openMenu = null;
		if (closeHandlers !== null) {
			const handlers = closeHandlers;
			closeHandlers = null;
			handlers();
		}
	}
	function createMenuElement(items, refresh) {
		const menu = document.createElement("div");
		menu.className = "context-menu";
		menu.setAttribute("role", "menu");
		for (const item of items) {
			const entry = document.createElement("button");
			entry.type = "button";
			entry.className = "context-menu-item";
			entry.setAttribute("role", item.checked === void 0 ? "menuitem" : "menuitemcheckbox");
			entry.disabled = item.disabled === true;
			const check = document.createElement("span");
			check.className = "context-menu-check";
			check.textContent = item.checked === true ? "✓" : "";
			entry.appendChild(check);
			const label = document.createElement("span");
			label.className = "context-menu-label";
			label.textContent = item.label;
			entry.appendChild(label);
			if (item.checked !== void 0) entry.setAttribute("aria-checked", item.checked ? "true" : "false");
			if (item.children !== void 0) {
				const arrow = document.createElement("span");
				arrow.className = "context-menu-arrow";
				arrow.textContent = "▸";
				entry.appendChild(arrow);
				entry.classList.add("has-submenu");
				const childItems = item.children;
				let submenu = null;
				const openSubmenu = () => {
					if (submenu !== null) return;
					for (const sibling of Array.from(menu.querySelectorAll(":scope > .context-menu-item > .context-menu"))) sibling.parentElement?.removeChild(sibling);
					submenu = createMenuElement(childItems, refresh);
					submenu.classList.add("context-submenu");
					entry.appendChild(submenu);
					const entryRect = entry.getBoundingClientRect();
					const rect = submenu.getBoundingClientRect();
					let left = entryRect.right;
					if (left + rect.width > window.innerWidth) left = Math.max(0, entryRect.left - rect.width);
					let top = entryRect.top - 5;
					if (top + rect.height > window.innerHeight) top = Math.max(0, window.innerHeight - rect.height - 4);
					submenu.style.left = left + "px";
					submenu.style.top = top + "px";
				};
				entry.addEventListener("mouseenter", openSubmenu);
				entry.addEventListener("click", (event) => {
					event.stopPropagation();
					openSubmenu();
				});
				entry.addEventListener("mouseleave", () => {
					if (submenu !== null && submenu.parentElement !== null) submenu.parentElement.removeChild(submenu);
					submenu = null;
				});
			} else entry.addEventListener("click", (event) => {
				event.stopPropagation();
				if (item.disabled === true || item.onClick === void 0) return;
				item.onClick();
				if (item.keepOpen === true) {
					if (item.checked !== void 0) {
						item.checked = !item.checked;
						check.textContent = item.checked ? "✓" : "";
						entry.setAttribute("aria-checked", item.checked ? "true" : "false");
					}
				} else closeContextMenu();
			});
			menu.appendChild(entry);
		}
		return menu;
	}
	/**
	* Opens a context menu at the given viewport position. 'getItems' is called again after every
	* 'keepOpen' click, so check marks reflect the current state.
	*/
	function showContextMenu(clientX, clientY, getItems) {
		closeContextMenu();
		const render = () => {
			const previous = openMenu;
			const menu = createMenuElement(getItems(), render);
			menu.classList.add("context-menu-root");
			menu.style.left = clientX + "px";
			menu.style.top = clientY + "px";
			if (previous !== null && previous.parentElement !== null) previous.parentElement.replaceChild(menu, previous);
			else document.body.appendChild(menu);
			openMenu = menu;
			const rect = menu.getBoundingClientRect();
			if (rect.right > window.innerWidth) menu.style.left = Math.max(0, window.innerWidth - rect.width - 4) + "px";
			if (rect.bottom > window.innerHeight) menu.style.top = Math.max(0, window.innerHeight - rect.height - 4) + "px";
		};
		render();
		const onPointerDown = (event) => {
			if (openMenu !== null && event.target instanceof Node && openMenu.contains(event.target)) return;
			closeContextMenu();
		};
		const onKeyDown = (event) => {
			if (event.key === "Escape") closeContextMenu();
		};
		const onScroll = () => closeContextMenu();
		window.setTimeout(() => {
			document.addEventListener("mousedown", onPointerDown, true);
			document.addEventListener("keydown", onKeyDown, true);
			window.addEventListener("blur", onScroll);
			window.addEventListener("resize", onScroll);
		}, 0);
		closeHandlers = () => {
			document.removeEventListener("mousedown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("blur", onScroll);
			window.removeEventListener("resize", onScroll);
		};
	}
	// src/columns.ts
	function createNode(context, dimensionIndex, parent, key, label, assignment, cards, depth, buildSubAreas) {
		const view = context.view;
		const assignments = [];
		let path = label;
		if (parent !== null) {
			assignments.push(...parent.assignments);
			path = parent.path + " / " + label;
		}
		assignments.push(assignment);
		const node = {
			key,
			value: assignment.value,
			label,
			path,
			dimension: assignment.dimension,
			depth,
			cards,
			assignments,
			children: [],
			siblingValues: null,
			collapsed: view.collapsedColumns.has(key),
			merged: null,
			areaExpanded: null
		};
		if (node.collapsed) return node;
		if (buildSubAreas !== null) {
			node.areaExpanded = view.expandedAreas.has(key);
			if (node.areaExpanded) {
				node.children = buildSubAreas(node);
				return node;
			}
		}
		const nextIndex = dimensionIndex + 1;
		if (nextIndex < context.dimensions.length && cards.length > 0) {
			const split = context.dimensions[nextIndex] !== "area" !== view.toggledSplits.has(key);
			node.merged = !split;
			if (split) node.children = buildLevel(context, nextIndex, node, cards, depth + 1);
		}
		return node;
	}
	function buildAreaLevel(context, dimensionIndex, parent, cards, parentPath, depth) {
		const keyPrefix = parent === null ? "" : parent.key + "|";
		const direct = [];
		const childCards = /* @__PURE__ */ new Map();
		for (const card of cards) {
			const area = normalizeArea(card.concernArea);
			if (area === parentPath) {
				direct.push(card);
				continue;
			}
			const segment = (parentPath === "/" ? area.substring(1) : area.substring(parentPath.length + 1)).split("/")[0];
			const childPath = (parentPath === "/" ? "" : parentPath) + "/" + segment;
			let list = childCards.get(childPath);
			if (list === void 0) {
				list = [];
				childCards.set(childPath, list);
			}
			list.push(card);
		}
		const result = [];
		if (direct.length > 0) {
			const label = parentPath === "/" ? "/" : "(direct)";
			result.push(createNode(context, dimensionIndex, parent, keyPrefix + "area=" + parentPath + "!", label, {
				dimension: "area",
				value: parentPath,
				subtree: false
			}, direct, depth, null));
		}
		for (const childPath of Array.from(childCards.keys()).sort((a, b) => a.localeCompare(b))) {
			const nodeCards = childCards.get(childPath);
			const hasSubAreas = nodeCards.some((card) => normalizeArea(card.concernArea) !== childPath);
			const label = parentPath === "/" ? childPath : childPath.substring(childPath.lastIndexOf("/") + 1);
			const key = keyPrefix + "area=" + childPath;
			let buildSubAreas = null;
			if (hasSubAreas) buildSubAreas = (self) => buildAreaLevel(context, dimensionIndex, self, nodeCards, childPath, depth + 1);
			result.push(createNode(context, dimensionIndex, parent, key, label, {
				dimension: "area",
				value: childPath,
				subtree: true
			}, nodeCards, depth, buildSubAreas));
		}
		return result;
	}
	function buildLevel(context, dimensionIndex, parent, cards, depth) {
		const dimension = context.dimensions[dimensionIndex];
		if (dimension === "area") return buildAreaLevel(context, dimensionIndex, parent, cards, "/", depth);
		let values;
		if (dimension === "statusCategory" && dimensionIndex === 0) values = getAllStateValues(cards);
		else if (isFieldDimension(dimension) && dimensionIndex === 0) values = getAllFieldValues(cards, dimension);
		else values = getDistinctValues(cards, dimension);
		values = applyColumnOrder(context.view, dimension, values);
		const keyPrefix = parent === null ? "" : parent.key + "|";
		return values.map((value) => {
			const node = createNode(context, dimensionIndex, parent, keyPrefix + dimension + "=" + value, formatDimensionValue(dimension, value), {
				dimension,
				value,
				subtree: false
			}, cards.filter((card) => getDimensionValue(card, dimension) === value), depth, null);
			node.siblingValues = values;
			return node;
		});
	}
	/**
	* Builds the column tree for the column dimensions of the view (first level + optional second level).
	*/
	function buildColumnTree(cards, view) {
		const dimensions = [view.columns];
		if (view.secondLevel !== "none" && view.secondLevel !== view.columns) dimensions.push(view.secondLevel);
		return buildLevel({
			dimensions,
			view
		}, 0, null, cards, 0);
	}
	function collectLeaves(nodes, result) {
		for (const node of nodes) if (node.children.length === 0) result.push(node);
		else collectLeaves(node.children, result);
		return result;
	}
	function countLeaves(node) {
		if (node.children.length === 0) return 1;
		let count = 0;
		for (const child of node.children) count += countLeaves(child);
		return count;
	}
	function getMaxDepth(nodes) {
		let max = 0;
		for (const node of nodes) {
			let depth = node.depth + 1;
			if (node.children.length > 0) depth = getMaxDepth(node.children);
			if (depth > max) max = depth;
		}
		return max;
	}
	/**
	* Assignment of a group value (groups are flat, so an area group stands for exactly that area).
	*/
	function createGroupAssignment(dimension, value) {
		return {
			dimension,
			value,
			subtree: false
		};
	}
	// src/boardRenderer.ts
	/**
	* Creates a colored tag element; clickable if 'onClick' is given (the click does not open the card).
	*/
	function createTagElement(tag, onClick) {
		const color = getTagColor(tag);
		const element = createElement$2(onClick === void 0 ? "span" : "button", "tag", tag);
		element.style.background = color;
		element.style.color = getContrastTextColor(color);
		if (onClick !== void 0) {
			element.type = "button";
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
	var collapsedColumnWidth = "44px";
	var expandedColumnWidth = "minmax(220px, 280px)";
	var headerRowHeight = 36;
	var svgNamespace = "http://www.w3.org/2000/svg";
	var draggedCard = null;
	var draggedElement = null;
	var dropIndicator = createElement$2("div", "drop-indicator");
	function createElement$2(tagName, className, text) {
		const element = document.createElement(tagName);
		element.className = className;
		if (text !== void 0) element.textContent = text;
		return element;
	}
	/**
	* Small line icons (16x16, stroke = currentColor).
	* 'merge': two columns pushed together, 'split': two columns pushed apart, 'drill': tree branch.
	*/
	function createIcon(kind) {
		const svg = document.createElementNS(svgNamespace, "svg");
		svg.setAttribute("viewBox", "0 0 16 16");
		svg.setAttribute("width", "16");
		svg.setAttribute("height", "16");
		svg.setAttribute("aria-hidden", "true");
		svg.setAttribute("class", "icon");
		const paths = [];
		switch (kind) {
			case "merge":
				paths.push("M2 3v10", "M14 3v10", "M4.5 8h2.5", "M5.5 6l2 2-2 2", "M11.5 8H9", "M10.5 6l-2 2 2 2");
				break;
			case "split":
				paths.push("M8 3v10", "M2 8h4", "M4 6L2 8l2 2", "M14 8h-4", "M12 6l2 2-2 2");
				break;
			case "drillIn":
				paths.push("M4 3v10", "M4 7h5", "M4 12h5", "M11 7h3", "M11 12h3");
				break;
			case "drillOut": paths.push("M4 3v10", "M4 8h8");
		}
		for (const definition of paths) {
			const path = document.createElementNS(svgNamespace, "path");
			path.setAttribute("d", definition);
			svg.appendChild(path);
		}
		return svg;
	}
	function createIconButton(className, icon, title, onClick) {
		const button = createElement$2("button", className);
		button.type = "button";
		button.title = title;
		button.setAttribute("aria-label", title);
		button.appendChild(icon);
		button.addEventListener("click", (event) => {
			event.stopPropagation();
			onClick();
		});
		return button;
	}
	function removeDropIndicator() {
		if (dropIndicator.parentElement !== null) dropIndicator.parentElement.removeChild(dropIndicator);
	}
	function clearDropHighlights() {
		removeDropIndicator();
		for (const element of Array.from(document.querySelectorAll(".drop-target"))) element.classList.remove("drop-target");
	}
	function getCardElements(container) {
		const result = [];
		for (const child of Array.from(container.children)) if (child.classList.contains("card") && child !== draggedElement) result.push(child);
		return result;
	}
	/**
	* Places the drop indicator at the insert position (based on the mouse position) and returns the insert index.
	*/
	function placeDropIndicator(container, clientY) {
		const cardElements = getCardElements(container);
		let index = 0;
		for (const cardElement of cardElements) {
			const rect = cardElement.getBoundingClientRect();
			if (clientY < rect.top + rect.height / 2) {
				if (dropIndicator.nextSibling !== cardElement) container.insertBefore(dropIndicator, cardElement);
				return index;
			}
			index++;
		}
		if (cardElements.length > 0) {
			const lastCard = cardElements[cardElements.length - 1];
			if (lastCard.nextSibling !== dropIndicator) lastCard.after(dropIndicator);
		} else if (dropIndicator.parentElement !== container) container.appendChild(dropIndicator);
		return index;
	}
	/**
	* Turns 'zone' into a drop target. Cards are expected as direct children of 'cardContainer'.
	*/
	function makeDropZone(zone, cardContainer, context, callbacks) {
		const onCardDropped = callbacks.onCardDropped;
		if (onCardDropped === null) return;
		zone.addEventListener("dragover", (event) => {
			if (draggedCard === null) return;
			event.preventDefault();
			event.stopPropagation();
			if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "move";
			if (!zone.classList.contains("drop-target")) {
				clearDropHighlights();
				zone.classList.add("drop-target");
			}
			if (context.cards !== null) placeDropIndicator(cardContainer, event.clientY);
		});
		zone.addEventListener("dragleave", (event) => {
			const related = event.relatedTarget;
			if (related === null || !zone.contains(related)) {
				zone.classList.remove("drop-target");
				if (dropIndicator.parentElement === cardContainer) removeDropIndicator();
			}
		});
		zone.addEventListener("drop", (event) => {
			if (draggedCard === null) return;
			event.preventDefault();
			event.stopPropagation();
			const card = draggedCard;
			let orderedCards = null;
			let insertIndex = 0;
			if (context.cards !== null) {
				insertIndex = placeDropIndicator(cardContainer, event.clientY);
				orderedCards = context.cards.filter((candidate) => candidate !== card);
			}
			clearDropHighlights();
			onCardDropped(card, {
				assignments: context.assignments,
				orderedCards,
				insertIndex
			});
		});
	}
	/**
	* Creates the identity line of a card, e.g. 'BUG #123' (the id shows the origin as tooltip).
	*/
	function createCardIdentity(card, className) {
		const identity = createElement$2("div", className);
		const classLabel = getClassLabel(card.class);
		if (classLabel) identity.appendChild(createElement$2("span", "card-class", classLabel.toUpperCase() + " "));
		const id = createElement$2("span", "card-id", "#" + card.originRelatedId);
		id.title = "Origin: " + card.origin + " #" + card.originRelatedId;
		identity.appendChild(id);
		return identity;
	}
	function createCard(card, callbacks) {
		const rootState = getRootState(card.progressState);
		const element = createElement$2("article", "card");
		element.style.borderLeftColor = getCardColor(card);
		element.title = "Priority: " + String(card.manualReorderedPriority);
		element.appendChild(createCardIdentity(card, "card-identity"));
		const title = createElement$2("div", "card-title", card.title);
		element.appendChild(title);
		let startTitleEdit = null;
		const onTitleChanged = callbacks.onTitleChanged;
		if (onTitleChanged !== void 0) {
			startTitleEdit = () => beginInlineTitleEdit(card, element, title, onTitleChanged, callbacks.onCardDropped !== null);
			const begin = startTitleEdit;
			title.classList.add("card-title-editable");
			title.title = "Click to edit the title";
			title.addEventListener("click", (event) => {
				event.stopPropagation();
				begin();
			});
		}
		const meta = createElement$2("div", "card-meta");
		meta.appendChild(createElement$2("span", "state-badge state-" + rootState.toLowerCase(), getSubStateLabel(card.progressState)));
		element.appendChild(meta);
		element.appendChild(createElement$2("div", "card-area", card.concernArea || "/"));
		if (card.assignedTo) element.appendChild(createElement$2("div", "card-assignee", card.assignedTo));
		if (card.tags && card.tags.length > 0) {
			const tags = createElement$2("div", "card-tags");
			for (const tag of card.tags) tags.appendChild(createTagElement(tag, callbacks.onTagClicked));
			element.appendChild(tags);
		}
		element.tabIndex = 0;
		element.addEventListener("click", () => callbacks.onCardOpened(card));
		element.addEventListener("keydown", (event) => {
			if (event.target !== element) return;
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				callbacks.onCardOpened(card);
			} else if (event.key === "F2" && startTitleEdit !== null) {
				event.preventDefault();
				startTitleEdit();
			}
		});
		const onCardContextMenu = callbacks.onCardContextMenu;
		if (onCardContextMenu !== void 0) element.addEventListener("contextmenu", (event) => {
			if (element.classList.contains("editing")) return;
			event.preventDefault();
			event.stopPropagation();
			onCardContextMenu(card, event, startTitleEdit);
		});
		if (callbacks.onCardDropped !== null) {
			element.draggable = true;
			element.addEventListener("dragstart", (event) => {
				draggedCard = card;
				draggedElement = element;
				if (event.dataTransfer !== null) {
					event.dataTransfer.effectAllowed = "move";
					event.dataTransfer.setData("text/plain", card.origin + "#" + card.originRelatedId);
				}
				window.setTimeout(() => element.classList.add("dragging"), 0);
			});
			element.addEventListener("dragend", () => {
				element.classList.remove("dragging");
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
	function beginInlineTitleEdit(card, cardElement, titleElement, onTitleChanged, draggable) {
		if (cardElement.classList.contains("editing")) return;
		const input = document.createElement("textarea");
		input.className = "card-title-input";
		input.value = card.title || "";
		input.rows = 1;
		input.setAttribute("aria-label", "Title");
		const autoSize = () => {
			input.style.height = "auto";
			input.style.height = input.scrollHeight + "px";
		};
		let finished = false;
		const finish = (commit) => {
			if (finished) return;
			finished = true;
			cardElement.classList.remove("editing");
			cardElement.draggable = draggable;
			const newTitle = input.value.replace(/\s*[\r\n]+\s*/g, " ").trim();
			if (input.parentElement !== null) input.parentElement.replaceChild(titleElement, input);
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
		cardElement.draggable = false;
		titleElement.parentElement?.replaceChild(input, titleElement);
		autoSize();
		input.focus();
		input.select();
	}
	function appendCards(container, cards, callbacks) {
		for (const card of cards) container.appendChild(createCard(card, callbacks));
	}
	function createCell(leaf, column, row) {
		const cell = createElement$2("div", leaf.collapsed ? "cell collapsed" : "cell");
		cell.style.gridColumn = String(column);
		cell.style.gridRow = String(row);
		return cell;
	}
	function renderWithinColumnGroups(cell, leaf, view, callbacks) {
		for (const group of getDistinctValues(leaf.cards, view.groupBy)) {
			const groupKey = "within|" + leaf.key + "|" + group;
			const groupCards = leaf.cards.filter((card) => getDimensionValue(card, view.groupBy) === group);
			const collapsed = view.collapsedGroups.has(groupKey);
			const section = createElement$2("section", "group-section");
			const header = createElement$2("div", collapsed ? "group-header within collapsed" : "group-header within");
			header.appendChild(createElement$2("span", "group-chevron", collapsed ? "▸" : "▾"));
			header.appendChild(createElement$2("span", "group-title", formatDimensionValue(view.groupBy, group)));
			header.appendChild(createElement$2("span", "count-pill", String(groupCards.length)));
			header.addEventListener("click", () => {
				toggle(view.collapsedGroups, groupKey);
				callbacks.onViewChanged();
			});
			section.appendChild(header);
			const body = createElement$2("div", "group-body");
			if (!collapsed) appendCards(body, groupCards, callbacks);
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
	function createColumnHeader(node, column, maxDepth, view, callbacks) {
		const header = createElement$2("div", node.depth === 0 ? "column-header level-0" : "column-header level-n");
		const stateKey = getStateColorKey(node.dimension, node.value);
		if (stateKey !== null) header.classList.add("state-header-" + stateKey);
		if (node.collapsed) header.classList.add("collapsed");
		let rowSpan = 1;
		if (node.children.length === 0) rowSpan = maxDepth - node.depth;
		header.style.gridColumn = column + " / span " + countLeaves(node);
		header.style.gridRow = node.depth + 1 + " / span " + rowSpan;
		header.style.top = node.depth * headerRowHeight + "px";
		header.title = node.path;
		const title = createElement$2("button", "header-toggle");
		title.type = "button";
		title.title = (node.collapsed ? "Expand " : "Collapse ") + node.path;
		if (!node.collapsed) title.appendChild(createElement$2("span", "header-title", node.label));
		title.appendChild(createElement$2("span", "count-pill", String(node.cards.length)));
		title.addEventListener("click", () => {
			toggle(view.collapsedColumns, node.key);
			callbacks.onViewChanged();
		});
		header.appendChild(title);
		const siblings = node.siblingValues;
		if (siblings !== null && siblings.length > 1) header.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			event.stopPropagation();
			const index = siblings.indexOf(node.value);
			showContextMenu(event.clientX, event.clientY, () => [{
				label: "Move column to the left",
				disabled: index <= 0,
				onClick: () => {
					moveColumn(view, node.dimension, siblings, node.value, -1);
					callbacks.onViewChanged();
				}
			}, {
				label: "Move column to the right",
				disabled: index < 0 || index >= siblings.length - 1,
				onClick: () => {
					moveColumn(view, node.dimension, siblings, node.value, 1);
					callbacks.onViewChanged();
				}
			}]);
		});
		if (node.areaExpanded !== null) {
			let drillTitle = "Show the sub-areas of '" + node.label + "' as separate columns";
			if (node.areaExpanded) drillTitle = "Condense the sub-areas of '" + node.label + "' into one column";
			header.appendChild(createIconButton(node.areaExpanded ? "header-icon-button active" : "header-icon-button", createIcon(node.areaExpanded ? "drillOut" : "drillIn"), drillTitle, () => {
				toggle(view.expandedAreas, node.key);
				callbacks.onViewChanged();
			}));
		}
		if (node.merged !== null) {
			let mergeTitle = "Merge the sub-columns of '" + node.label + "' into one column";
			if (node.merged) mergeTitle = "Split '" + node.label + "' into its sub-columns";
			header.appendChild(createIconButton(node.merged ? "header-icon-button active" : "header-icon-button", createIcon(node.merged ? "split" : "merge"), mergeTitle, () => {
				toggle(view.toggledSplits, node.key);
				callbacks.onViewChanged();
			}));
		}
		return header;
	}
	function appendHeaders(grid, nodes, firstColumn, maxDepth, view, callbacks) {
		let column = firstColumn;
		for (const node of nodes) {
			grid.appendChild(createColumnHeader(node, column, maxDepth, view, callbacks));
			if (node.children.length > 0) appendHeaders(grid, node.children, column, maxDepth, view, callbacks);
			column += countLeaves(node);
		}
	}
	/**
	* Renders the board as one CSS grid: one header row per column level,
	* followed by either one card row or (cross-column grouping) one header row + card row per group.
	* All columns start at the same vertical position; cards are ordered by the global priority (DESC).
	*/
	function renderBoard(host, cards, view, callbacks) {
		const sortedCards = cards.slice().sort((a, b) => (Number(b.manualReorderedPriority) || 0) - (Number(a.manualReorderedPriority) || 0));
		const columns = buildColumnTree(sortedCards, view);
		const leaves = collectLeaves(columns, []);
		const maxDepth = Math.max(1, getMaxDepth(columns));
		const grid = createElement$2("div", "board-grid");
		grid.style.gridTemplateColumns = leaves.map((leaf) => leaf.collapsed ? collapsedColumnWidth : expandedColumnWidth).join(" ");
		if (callbacks.onCardDropped === null) grid.classList.add("read-only");
		const headerBackdrop = createElement$2("div", "header-backdrop");
		headerBackdrop.style.gridColumn = "1 / -1";
		headerBackdrop.style.gridRow = "1 / span " + maxDepth;
		grid.appendChild(headerBackdrop);
		appendHeaders(grid, columns, 1, maxDepth, view, callbacks);
		let row = maxDepth + 1;
		if (view.groupBy !== "none" && view.groupingMode === "crossColumn") for (const group of getDistinctValues(sortedCards, view.groupBy)) {
			const groupKey = "cross|" + view.groupBy + "|" + group;
			const groupCards = sortedCards.filter((card) => getDimensionValue(card, view.groupBy) === group);
			const groupAssignment = createGroupAssignment(view.groupBy, group);
			const collapsed = view.collapsedGroups.has(groupKey);
			const groupHeader = createElement$2("div", collapsed ? "group-header cross collapsed" : "group-header cross");
			const groupStateKey = getStateColorKey(view.groupBy, group);
			if (groupStateKey !== null) groupHeader.classList.add("state-header-" + groupStateKey);
			groupHeader.appendChild(createElement$2("span", "group-chevron", collapsed ? "▸" : "▾"));
			groupHeader.appendChild(createElement$2("span", "group-title", formatDimensionValue(view.groupBy, group)));
			groupHeader.appendChild(createElement$2("span", "count-pill", String(groupCards.length)));
			groupHeader.style.gridColumn = "1 / -1";
			groupHeader.style.gridRow = String(row);
			groupHeader.addEventListener("click", () => {
				toggle(view.collapsedGroups, groupKey);
				callbacks.onViewChanged();
			});
			makeDropZone(groupHeader, groupHeader, {
				assignments: [groupAssignment],
				cards: null
			}, callbacks);
			grid.appendChild(groupHeader);
			row++;
			if (!collapsed) {
				leaves.forEach((leaf, index) => {
					const cell = createCell(leaf, index + 1, row);
					const cellCards = leaf.cards.filter((card) => getDimensionValue(card, view.groupBy) === group);
					if (leaf.collapsed) cell.appendChild(createElement$2("div", cellCards.length > 0 ? "collapsed-count" : "collapsed-count empty", String(cellCards.length)));
					else appendCards(cell, cellCards, callbacks);
					makeDropZone(cell, cell, {
						assignments: leaf.assignments.concat([groupAssignment]),
						cards: leaf.collapsed ? null : cellCards
					}, callbacks);
					grid.appendChild(cell);
				});
				row++;
			}
		}
		else leaves.forEach((leaf, index) => {
			const cell = createCell(leaf, index + 1, row);
			const grouped = view.groupBy !== "none";
			if (leaf.collapsed) {
				cell.appendChild(createElement$2("div", "collapsed-count", String(leaf.cards.length)));
				cell.appendChild(createElement$2("div", "collapsed-label", leaf.path));
			} else if (grouped) renderWithinColumnGroups(cell, leaf, view, callbacks);
			else appendCards(cell, leaf.cards, callbacks);
			makeDropZone(cell, cell, {
				assignments: leaf.assignments,
				cards: leaf.collapsed || grouped ? null : leaf.cards
			}, callbacks);
			grid.appendChild(cell);
		});
		host.replaceChildren(grid);
	}
	/**
	* Mobile layout (Trello-like): exactly one (leaf) column per screen width, the columns are changed by a
	* horizontal swipe (native scroll snapping). Cards are opened by a tap; moving is done in the card editor.
	* Returns the number of columns.
	*/
	function renderMobileBoard(host, cards, view, callbacks, activeIndex, onActiveIndexChanged) {
		const leaves = collectLeaves(buildColumnTree(cards.slice().sort((a, b) => (Number(b.manualReorderedPriority) || 0) - (Number(a.manualReorderedPriority) || 0)), view), []);
		const pageIndex = Math.max(0, Math.min(activeIndex, leaves.length - 1));
		const container = createElement$2("div", "mobile-board");
		const tabs = createElement$2("nav", "mobile-tabs");
		const pages = createElement$2("div", "mobile-pages");
		const tabElements = [];
		leaves.forEach((leaf, index) => {
			const tab = createElement$2("button", "mobile-tab");
			tab.type = "button";
			const leafStateKey = getStateColorKey(leaf.dimension, leaf.value);
			if (leafStateKey !== null) tab.classList.add("state-header-" + leafStateKey);
			tab.appendChild(createElement$2("span", "mobile-tab-title", leaf.path));
			tab.appendChild(createElement$2("span", "count-pill", String(leaf.cards.length)));
			tab.addEventListener("click", () => {
				pages.scrollTo({
					left: index * pages.clientWidth,
					behavior: "smooth"
				});
			});
			tabs.appendChild(tab);
			tabElements.push(tab);
			const page = createElement$2("section", "mobile-page");
			const header = createElement$2("div", "column-header level-0 mobile-page-header");
			if (leafStateKey !== null) header.classList.add("state-header-" + leafStateKey);
			header.appendChild(createElement$2("span", "header-title", leaf.path));
			header.appendChild(createElement$2("span", "count-pill", String(leaf.cards.length)));
			page.appendChild(header);
			const cell = createElement$2("div", "cell mobile-cell");
			if (view.groupBy !== "none") renderWithinColumnGroups(cell, leaf, view, callbacks);
			else appendCards(cell, leaf.cards, callbacks);
			if (leaf.cards.length === 0) cell.appendChild(createElement$2("div", "mobile-empty", "No cards"));
			page.appendChild(cell);
			pages.appendChild(page);
		});
		let currentIndex = pageIndex;
		const markActiveTab = (index) => {
			tabElements.forEach((tab, tabIndex) => tab.classList.toggle("active", tabIndex === index));
			const activeTab = tabElements[index];
			if (activeTab !== void 0) tabs.scrollTo({
				left: activeTab.offsetLeft - (tabs.clientWidth - activeTab.offsetWidth) / 2,
				behavior: "smooth"
			});
		};
		pages.addEventListener("scroll", () => {
			if (pages.clientWidth === 0) return;
			const index = Math.round(pages.scrollLeft / pages.clientWidth);
			if (index !== currentIndex) {
				currentIndex = index;
				markActiveTab(index);
				onActiveIndexChanged(index);
			}
		}, { passive: true });
		container.appendChild(tabs);
		container.appendChild(pages);
		host.replaceChildren(container);
		pages.scrollLeft = pageIndex * pages.clientWidth;
		markActiveTab(pageIndex);
		return leaves.length;
	}
	// src/richTextEditor.ts
	var MimeTypes = {
		html: "text/html",
		markdown: "text/markdown",
		plain: "text/plain"
	};
	var allowedHtmlTags = /* @__PURE__ */ new Set([
		"a",
		"b",
		"blockquote",
		"br",
		"code",
		"del",
		"div",
		"em",
		"h1",
		"h2",
		"h3",
		"h4",
		"h5",
		"h6",
		"hr",
		"i",
		"img",
		"li",
		"ol",
		"p",
		"pre",
		"s",
		"span",
		"strike",
		"strong",
		"sub",
		"sup",
		"table",
		"tbody",
		"td",
		"th",
		"thead",
		"tr",
		"u",
		"ul"
	]);
	var droppedHtmlTags = /* @__PURE__ */ new Set([
		"script",
		"style",
		"iframe",
		"object",
		"embed",
		"link",
		"meta",
		"form",
		"input",
		"button",
		"textarea",
		"select"
	]);
	var allowedHtmlAttributes = /* @__PURE__ */ new Set([
		"href",
		"src",
		"alt",
		"title",
		"colspan",
		"rowspan",
		"target"
	]);
	/**
	* Detects the kind of the text: by the delivered MIME type, otherwise by a heuristic on the content.
	*/
	function detectMimeKind(mimeType, content) {
		const normalized = (mimeType || "").trim().toLowerCase();
		if (normalized.indexOf("html") >= 0) return "html";
		if (normalized.indexOf("markdown") >= 0 || normalized === "text/md") return "markdown";
		if (normalized === "text/plain") return "plain";
		const text = content || "";
		if (/<(p|div|br|ul|ol|li|b|strong|i|em|a|span|table|h[1-6])(\s[^>]*)?\/?>/i.test(text)) return "html";
		if (/(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+\.\s|```|>\s)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/.test(text)) return "markdown";
		return "plain";
	}
	function isSafeUrl(url) {
		const trimmed = url.trim().toLowerCase();
		return !(trimmed.indexOf("javascript:") === 0 || trimmed.indexOf("vbscript:") === 0 || trimmed.indexOf("data:text") === 0);
	}
	function sanitizeNode(node, document) {
		if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent || "");
		if (node.nodeType !== Node.ELEMENT_NODE) return null;
		const element = node;
		const tagName = element.tagName.toLowerCase();
		if (droppedHtmlTags.has(tagName)) return null;
		let target;
		if (allowedHtmlTags.has(tagName)) {
			const copy = document.createElement(tagName);
			for (const attribute of Array.from(element.attributes)) {
				const name = attribute.name.toLowerCase();
				if (!allowedHtmlAttributes.has(name)) continue;
				if ((name === "href" || name === "src") && !isSafeUrl(attribute.value)) continue;
				copy.setAttribute(name, attribute.value);
			}
			if (tagName === "a") {
				copy.setAttribute("target", "_blank");
				copy.setAttribute("rel", "noopener noreferrer");
			}
			target = copy;
		} else target = document.createDocumentFragment();
		for (const child of Array.from(element.childNodes)) {
			const sanitizedChild = sanitizeNode(child, document);
			if (sanitizedChild !== null) target.appendChild(sanitizedChild);
		}
		return target;
	}
	/**
	* Removes scripts, event handlers and unsafe urls (whitelist based).
	*/
	function sanitizeHtml(html) {
		const parsed = new DOMParser().parseFromString("<body>" + (html || "") + "</body>", "text/html");
		const container = document.createElement("div");
		for (const child of Array.from(parsed.body.childNodes)) {
			const sanitized = sanitizeNode(child, document);
			if (sanitized !== null) container.appendChild(sanitized);
		}
		return container.innerHTML;
	}
	function escapeHtml(text) {
		return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
	}
	function renderInlineMarkdown(text) {
		let html = escapeHtml(text);
		html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
		html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
		html = html.replace(/__([^_]+)__/g, "<strong>$1</strong>");
		html = html.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
		html = html.replace(/~~([^~]+)~~/g, "<del>$1</del>");
		html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, url) => {
			if (!isSafeUrl(url)) return label;
			return "<a href=\"" + url + "\">" + label + "</a>";
		});
		return html;
	}
	/**
	* Minimal Markdown renderer for the preview (headings, lists, quotes, code blocks, inline formats, links).
	* The result is sanitized - the Markdown source itself is never modified.
	*/
	function renderMarkdown(markdown) {
		const lines = (markdown || "").replace(/\r\n/g, "\n").split("\n");
		const output = [];
		let listTag = "";
		let inCode = false;
		let paragraph = [];
		const flushParagraph = () => {
			if (paragraph.length > 0) {
				output.push("<p>" + paragraph.map(renderInlineMarkdown).join("<br>") + "</p>");
				paragraph = [];
			}
		};
		const closeList = () => {
			if (listTag) {
				output.push("</" + listTag + ">");
				listTag = "";
			}
		};
		for (const line of lines) {
			if (/^\s*```/.test(line)) {
				flushParagraph();
				closeList();
				output.push(inCode ? "</code></pre>" : "<pre><code>");
				inCode = !inCode;
				continue;
			}
			if (inCode) {
				output.push(escapeHtml(line) + "\n");
				continue;
			}
			const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
			const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
			const numbered = /^\s*\d+\.\s+(.*)$/.exec(line);
			const quote = /^\s*>\s?(.*)$/.exec(line);
			if (heading !== null) {
				flushParagraph();
				closeList();
				const level = heading[1].length;
				output.push("<h" + level + ">" + renderInlineMarkdown(heading[2]) + "</h" + level + ">");
			} else if (bullet !== null || numbered !== null) {
				flushParagraph();
				const tag = bullet !== null ? "ul" : "ol";
				if (listTag !== tag) {
					closeList();
					output.push("<" + tag + ">");
					listTag = tag;
				}
				const itemText = bullet !== null ? bullet[1] : numbered[1];
				output.push("<li>" + renderInlineMarkdown(itemText) + "</li>");
			} else if (quote !== null) {
				flushParagraph();
				closeList();
				output.push("<blockquote>" + renderInlineMarkdown(quote[1]) + "</blockquote>");
			} else if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
				flushParagraph();
				closeList();
				output.push("<hr>");
			} else if (line.trim().length === 0) {
				flushParagraph();
				closeList();
			} else {
				closeList();
				paragraph.push(line);
			}
		}
		flushParagraph();
		closeList();
		if (inCode) output.push("</code></pre>");
		return sanitizeHtml(output.join(""));
	}
	/**
	* Converts plain text into simple HTML (used when a text is switched to rich text explicitly).
	*/
	function plainTextToHtml(text) {
		return text.split(/\n{2,}/).map((block) => "<p>" + escapeHtml(block).replace(/\n/g, "<br>") + "</p>").join("");
	}
	function createToolbarButton(text, title, onClick) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "rte-button";
		button.textContent = text;
		button.title = title;
		button.addEventListener("mousedown", (event) => event.preventDefault());
		button.addEventListener("click", onClick);
		return button;
	}
	/**
	* Wraps the selection of a text area with the given markers (Markdown toolbar).
	*/
	function wrapSelection(textArea, prefix, suffix) {
		const start = textArea.selectionStart;
		const end = textArea.selectionEnd;
		const value = textArea.value;
		const selected = value.substring(start, end);
		textArea.value = value.substring(0, start) + prefix + selected + suffix + value.substring(end);
		textArea.selectionStart = start + prefix.length;
		textArea.selectionEnd = end + prefix.length;
		textArea.focus();
		textArea.dispatchEvent(new Event("input"));
	}
	/**
	* Creates the editor for the given content. The MIME type delivered by the provider decides the editor kind;
	* missing MIME types are detected heuristically.
	*/
	function createRichTextEditor(content, mimeType, readOnly) {
		const originalContent = content || "";
		const kind = detectMimeKind(mimeType, originalContent);
		const originalMimeType = (mimeType || "").trim() || MimeTypes[kind];
		const element = document.createElement("div");
		element.className = "rte rte-" + kind;
		const toolbar = document.createElement("div");
		toolbar.className = "rte-toolbar";
		const badge = document.createElement("span");
		badge.className = "rte-mime";
		badge.textContent = originalMimeType;
		badge.title = "Content type delivered by the connector";
		let isDirty = false;
		if (kind === "html") {
			const sanitizedOriginal = sanitizeHtml(originalContent);
			const editable = document.createElement("div");
			editable.className = "rte-content editor-input";
			editable.innerHTML = sanitizedOriginal;
			editable.contentEditable = readOnly ? "false" : "true";
			const source = document.createElement("textarea");
			source.className = "rte-source editor-input";
			source.rows = 10;
			source.hidden = true;
			source.readOnly = readOnly;
			editable.addEventListener("input", () => {
				isDirty = true;
			});
			source.addEventListener("input", () => {
				isDirty = true;
			});
			editable.addEventListener("paste", (event) => {
				if (event.clipboardData === null) return;
				event.preventDefault();
				document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
			});
			if (!readOnly) {
				const command = (name, value) => {
					editable.focus();
					document.execCommand(name, false, value);
					isDirty = true;
				};
				toolbar.appendChild(createToolbarButton("B", "Bold", () => command("bold")));
				toolbar.appendChild(createToolbarButton("I", "Italic", () => command("italic")));
				toolbar.appendChild(createToolbarButton("U", "Underline", () => command("underline")));
				toolbar.appendChild(createToolbarButton("•", "Bulleted list", () => command("insertUnorderedList")));
				toolbar.appendChild(createToolbarButton("1.", "Numbered list", () => command("insertOrderedList")));
				toolbar.appendChild(createToolbarButton("H", "Heading", () => command("formatBlock", "h3")));
				toolbar.appendChild(createToolbarButton("🔗", "Link", () => {
					const url = window.prompt("Link URL", "https://");
					if (url && isSafeUrl(url)) command("createLink", url);
				}));
				toolbar.appendChild(createToolbarButton("</>", "Toggle HTML source", () => {
					if (source.hidden) {
						source.value = editable.innerHTML;
						source.hidden = false;
						editable.hidden = true;
					} else {
						editable.innerHTML = sanitizeHtml(source.value);
						source.hidden = true;
						editable.hidden = false;
					}
				}));
			}
			toolbar.appendChild(badge);
			element.appendChild(toolbar);
			element.appendChild(editable);
			element.appendChild(source);
			return {
				element,
				isChanged: () => isDirty && sanitizeHtml(source.hidden ? editable.innerHTML : source.value) !== sanitizedOriginal,
				getContent: () => sanitizeHtml(source.hidden ? editable.innerHTML : source.value),
				getMimeType: () => originalMimeType,
				focus: () => editable.focus()
			};
		}
		const textArea = document.createElement("textarea");
		textArea.className = "rte-source editor-input";
		textArea.rows = 10;
		textArea.value = originalContent;
		textArea.readOnly = readOnly;
		textArea.addEventListener("input", () => {
			isDirty = true;
		});
		if (kind === "markdown") {
			const preview = document.createElement("div");
			preview.className = "rte-content rte-preview editor-input";
			const showPreview = (visible) => {
				if (visible) preview.innerHTML = renderMarkdown(textArea.value);
				preview.hidden = !visible;
				textArea.hidden = visible;
			};
			if (!readOnly) {
				toolbar.appendChild(createToolbarButton("B", "Bold", () => wrapSelection(textArea, "**", "**")));
				toolbar.appendChild(createToolbarButton("I", "Italic", () => wrapSelection(textArea, "*", "*")));
				toolbar.appendChild(createToolbarButton("•", "Bulleted list", () => wrapSelection(textArea, "\n- ", "")));
				toolbar.appendChild(createToolbarButton("H", "Heading", () => wrapSelection(textArea, "\n### ", "")));
				toolbar.appendChild(createToolbarButton("`", "Code", () => wrapSelection(textArea, "`", "`")));
				toolbar.appendChild(createToolbarButton("🔗", "Link", () => wrapSelection(textArea, "[", "](https://)")));
			}
			toolbar.appendChild(createToolbarButton("👁", "Toggle preview / source", () => showPreview(preview.hidden)));
			preview.addEventListener("dblclick", () => {
				if (!readOnly) {
					showPreview(false);
					textArea.focus();
				}
			});
			toolbar.appendChild(badge);
			element.appendChild(toolbar);
			element.appendChild(preview);
			element.appendChild(textArea);
			showPreview(originalContent.length > 0);
			return {
				element,
				isChanged: () => isDirty && textArea.value !== originalContent,
				getContent: () => textArea.value,
				getMimeType: () => originalMimeType,
				focus: () => {
					if (!textArea.hidden) textArea.focus();
				}
			};
		}
		let effectiveMimeType = originalMimeType;
		const editable = document.createElement("div");
		editable.className = "rte-content editor-input";
		editable.hidden = true;
		if (!readOnly) toolbar.appendChild(createToolbarButton("Aa", "Convert into rich text (HTML)", () => {
			if (!editable.hidden) return;
			editable.innerHTML = plainTextToHtml(textArea.value);
			editable.contentEditable = "true";
			editable.hidden = false;
			textArea.hidden = true;
			effectiveMimeType = MimeTypes.html;
			badge.textContent = effectiveMimeType;
			isDirty = true;
		}));
		editable.addEventListener("input", () => {
			isDirty = true;
		});
		toolbar.appendChild(badge);
		element.appendChild(toolbar);
		element.appendChild(textArea);
		element.appendChild(editable);
		return {
			element,
			isChanged: () => {
				if (!isDirty) return false;
				if (effectiveMimeType !== originalMimeType) return true;
				return textArea.value !== originalContent;
			},
			getContent: () => {
				if (effectiveMimeType === MimeTypes.html && !editable.hidden) return sanitizeHtml(editable.innerHTML);
				return textArea.value;
			},
			getMimeType: () => effectiveMimeType,
			focus: () => textArea.focus()
		};
	}
	// src/cardEditor.ts
	var otherValueOption = "\0other";
	var datalistSequence = 0;
	function asText(value) {
		if (value === null || value === void 0) return "";
		return String(value);
	}
	function parseTags(text) {
		return text.split(",").map((tag) => tag.trim()).filter((tag) => tag.length > 0);
	}
	function formatTags(tags) {
		return (tags || []).join(", ");
	}
	var editorFields = [
		{
			fieldName: "Title",
			label: "Title",
			kind: "text",
			suggestions: null,
			getValue: (card) => asText(card.title)
		},
		{
			fieldName: "ProgressState",
			label: "State",
			kind: "choice",
			suggestions: [],
			getValue: (card) => asText(card.progressState)
		},
		{
			fieldName: "ConcernArea",
			label: "Area",
			kind: "choice",
			suggestions: [],
			getValue: (card) => asText(card.concernArea)
		},
		{
			fieldName: "AssignedTo",
			label: "Assigned to",
			kind: "choice",
			suggestions: [],
			getValue: (card) => asText(card.assignedTo)
		},
		{
			fieldName: "Tags",
			label: "Tags",
			kind: "tags",
			suggestions: null,
			getValue: (card) => formatTags(card.tags)
		},
		{
			fieldName: "ProgressNote",
			label: "Progress note",
			kind: "text",
			suggestions: null,
			getValue: (card) => asText(card["progressNote"])
		},
		{
			fieldName: "BodyContent",
			label: "Description",
			kind: "richText",
			suggestions: null,
			getValue: (card) => asText(card.bodyContent)
		}
	];
	/**
	* Creates the editor field of a promoted additional field.
	*/
	function createDynamicField(definition) {
		let kind = "text";
		let suggestions = null;
		if (definition.fieldType === "html" || definition.fieldType === "plainText") kind = "multiline";
		else if (definition.allowedValues && definition.allowedValues.length > 0) {
			kind = "choice";
			suggestions = definition.allowedValues;
		} else if (definition.fieldType === "identity") {
			kind = "choice";
			suggestions = getKnownPersons();
		}
		return {
			fieldName: definition.fieldName,
			label: (definition.label || definition.fieldName) + (definition.isWritable ? "" : " (read-only)"),
			kind,
			suggestions,
			getValue: (card) => {
				const text = formatFieldValue(readCardField(card, definition.fieldName));
				if (text === "(empty)") return "";
				return text;
			},
			definition
		};
	}
	function getSuggestions(field, options) {
		switch (field.fieldName) {
			case "ProgressState": return options.states;
			case "ConcernArea": return options.areas;
			case "AssignedTo": return options.assignees;
			case "Tags": return options.tags;
			default: return field.suggestions || [];
		}
	}
	function createTextControl(value, readOnly, suggestions, container) {
		const input = document.createElement("input");
		input.type = "text";
		input.className = "editor-input";
		input.value = value;
		input.readOnly = readOnly;
		if (suggestions.length > 0) {
			const datalist = document.createElement("datalist");
			datalist.id = "card-editor-suggestions-" + ++datalistSequence;
			for (const suggestion of suggestions) {
				const option = document.createElement("option");
				option.value = suggestion;
				datalist.appendChild(option);
			}
			container.appendChild(datalist);
			input.setAttribute("list", datalist.id);
		}
		return {
			element: input,
			read: () => input.value.trim(),
			focus: () => input.focus()
		};
	}
	function createMultilineControl(value, readOnly) {
		const textArea = document.createElement("textarea");
		textArea.className = "editor-input";
		textArea.rows = 6;
		textArea.value = value;
		textArea.readOnly = readOnly;
		return {
			element: textArea,
			read: () => textArea.value,
			focus: () => textArea.focus()
		};
	}
	/**
	* Dropdown of the known values; '(other value...)' switches to a free text input (nothing gets lost
	* if the current value is not part of the catalog - it is always offered).
	*/
	function createChoiceControl(value, readOnly, knownValues, allowEmpty) {
		const wrapper = document.createElement("span");
		wrapper.className = "editor-choice";
		const select = document.createElement("select");
		select.className = "editor-input";
		select.disabled = readOnly;
		const input = document.createElement("input");
		input.type = "text";
		input.className = "editor-input";
		input.hidden = true;
		input.readOnly = readOnly;
		const values = [];
		if (allowEmpty) values.push("");
		for (const knownValue of knownValues) if (values.indexOf(knownValue) < 0) values.push(knownValue);
		if (values.indexOf(value) < 0) values.push(value);
		for (const optionValue of values) {
			const option = document.createElement("option");
			option.value = optionValue;
			option.textContent = optionValue.length === 0 ? "(none)" : optionValue;
			select.appendChild(option);
		}
		const otherOption = document.createElement("option");
		otherOption.value = otherValueOption;
		otherOption.textContent = "(other value...)";
		select.appendChild(otherOption);
		select.value = value;
		select.addEventListener("change", () => {
			if (select.value === otherValueOption) {
				select.hidden = true;
				input.hidden = false;
				input.value = "";
				input.focus();
			}
		});
		wrapper.appendChild(select);
		wrapper.appendChild(input);
		return {
			element: wrapper,
			read: () => input.hidden ? select.value : input.value.trim(),
			focus: () => input.hidden ? select.focus() : input.focus()
		};
	}
	/**
	* Tag input: colored tag bubbles (x = remove) plus an input with the known tags as suggestions
	* (Enter / comma = add; new tags are allowed).
	*/
	function createTagControl(value, readOnly, knownTags, container) {
		const wrapper = document.createElement("div");
		wrapper.className = "editor-input editor-tags";
		const tags = parseTags(value);
		const input = document.createElement("input");
		input.type = "text";
		input.className = "editor-tag-input";
		input.placeholder = readOnly ? "" : "Add tag...";
		input.hidden = readOnly;
		const datalist = document.createElement("datalist");
		datalist.id = "card-editor-tags-" + ++datalistSequence;
		for (const knownTag of knownTags) {
			const option = document.createElement("option");
			option.value = knownTag;
			datalist.appendChild(option);
		}
		container.appendChild(datalist);
		input.setAttribute("list", datalist.id);
		const render = () => {
			wrapper.replaceChildren();
			tags.forEach((tag, index) => {
				const bubble = createTagElement(tag, void 0);
				if (!readOnly) {
					const remove = document.createElement("button");
					remove.type = "button";
					remove.className = "tag-remove";
					remove.textContent = "×";
					remove.title = "Remove tag '" + tag + "'";
					remove.addEventListener("click", () => {
						tags.splice(index, 1);
						render();
						input.focus();
					});
					bubble.appendChild(remove);
				}
				wrapper.appendChild(bubble);
			});
			wrapper.appendChild(input);
		};
		const commit = () => {
			for (const tag of parseTags(input.value)) {
				const known = knownTags.find((candidate) => candidate.toLowerCase() === tag.toLowerCase());
				const effective = known === void 0 ? tag : known;
				if (!tags.some((existing) => existing.toLowerCase() === effective.toLowerCase())) tags.push(effective);
			}
			input.value = "";
			render();
			input.focus();
		};
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter" || event.key === ",") {
				event.preventDefault();
				commit();
			} else if (event.key === "Backspace" && input.value.length === 0 && tags.length > 0) {
				tags.pop();
				render();
				input.focus();
			}
		});
		input.addEventListener("change", () => {
			if (knownTags.some((candidate) => candidate.toLowerCase() === input.value.trim().toLowerCase())) commit();
		});
		wrapper.addEventListener("click", () => input.focus());
		render();
		return {
			element: wrapper,
			read: () => {
				const pending = parseTags(input.value);
				return formatTags(tags.concat(pending));
			},
			focus: () => input.focus()
		};
	}
	function createControl(field, card, options, container) {
		const value = field.getValue(card);
		const readOnly = options.readOnly || field.definition !== void 0 && !field.definition.isWritable;
		const suggestions = getSuggestions(field, options);
		switch (field.kind) {
			case "multiline": return createMultilineControl(value, readOnly);
			case "tags": return createTagControl(value, readOnly, suggestions, container);
			case "choice": return createChoiceControl(value, readOnly, suggestions, field.fieldName !== "ProgressState");
			default: return createTextControl(value, readOnly, suggestions, container);
		}
	}
	/**
	* Opens a modal editor for the given card.
	* Resolves the CHANGED fields (PascalCase field names, ready for 'TryUpdateEntityFields')
	* or null if the editor was cancelled / nothing was changed.
	*/
	function openCardEditor(card, options) {
		return new Promise((resolve) => {
			const dialog = document.createElement("dialog");
			dialog.className = "editor-dialog";
			dialog.style.borderLeftColor = getCardColor(card);
			const form = document.createElement("form");
			form.method = "dialog";
			form.className = "editor-form";
			const header = document.createElement("div");
			header.className = "editor-header";
			const heading = document.createElement("h2");
			heading.className = "editor-title";
			heading.appendChild(createCardIdentity(card, "editor-identity"));
			header.appendChild(heading);
			form.appendChild(header);
			const body = document.createElement("div");
			body.className = "editor-body";
			const controls = /* @__PURE__ */ new Map();
			let richTextEditor = null;
			const allFields = editorFields.slice();
			for (const definition of options.fields) allFields.push(createDynamicField(definition));
			let isSectionTitleAdded = false;
			for (const field of allFields) {
				if (field.definition !== void 0 && !isSectionTitleAdded) {
					const sectionTitle = document.createElement("div");
					sectionTitle.className = "editor-section-title editor-row-wide";
					sectionTitle.textContent = "Fields";
					body.appendChild(sectionTitle);
					isSectionTitleAdded = true;
				}
				const isWide = field.kind === "multiline" || field.kind === "richText" || field.kind === "tags";
				const row = document.createElement(field.kind === "richText" || field.kind === "tags" ? "div" : "label");
				row.className = isWide ? "editor-row editor-row-wide" : "editor-row";
				const caption = document.createElement("span");
				caption.className = "editor-caption";
				caption.textContent = field.label;
				row.appendChild(caption);
				if (field.kind === "richText") {
					richTextEditor = createRichTextEditor(field.getValue(card), card.bodyContentMimetype, options.readOnly);
					row.appendChild(richTextEditor.element);
				} else {
					const control = createControl(field, card, options, row);
					row.appendChild(control.element);
					controls.set(field, control);
				}
				body.appendChild(row);
			}
			form.appendChild(body);
			const buttons = document.createElement("div");
			buttons.className = "confirm-buttons";
			const cancelButton = document.createElement("button");
			cancelButton.type = "button";
			cancelButton.className = "button button-secondary";
			cancelButton.textContent = options.readOnly ? "Close" : "Cancel";
			buttons.appendChild(cancelButton);
			if (!options.readOnly) {
				const saveButton = document.createElement("button");
				saveButton.type = "submit";
				saveButton.className = "button";
				saveButton.textContent = "Save";
				buttons.appendChild(saveButton);
			}
			form.appendChild(buttons);
			dialog.appendChild(form);
			document.body.appendChild(dialog);
			let result = null;
			cancelButton.addEventListener("click", () => dialog.close());
			form.addEventListener("keydown", (event) => {
				const target = event.target;
				if (event.key === "Enter" && target.classList.contains("editor-tag-input")) event.preventDefault();
			});
			form.addEventListener("submit", () => {
				if (options.readOnly) return;
				const changes = {};
				for (const [field, control] of controls) {
					const newText = control.read();
					if (newText === field.getValue(card)) continue;
					if (field.definition !== void 0) {
						if (!field.definition.isWritable) continue;
						if (newText.length === 0) changes[field.fieldName] = null;
						else changes[field.fieldName] = parseFieldValue(field.definition, newText);
					} else if (field.kind === "tags") {
						const newTags = parseTags(newText);
						if (formatTags(newTags) !== field.getValue(card)) changes[field.fieldName] = newTags;
					} else changes[field.fieldName] = newText;
				}
				if (richTextEditor !== null && richTextEditor.isChanged()) {
					changes["BodyContent"] = richTextEditor.getContent();
					if (richTextEditor.getMimeType() !== asText(card.bodyContentMimetype)) changes["BodyContentMimetype"] = richTextEditor.getMimeType();
				}
				if (Object.keys(changes).length > 0) result = changes;
			});
			dialog.addEventListener("close", () => {
				dialog.remove();
				resolve(result);
			});
			dialog.showModal();
			const firstControl = controls.get(editorFields[0]);
			if (firstControl !== void 0 && !options.readOnly) firstControl.focus();
			else cancelButton.focus();
		});
	}
	// src/configurationDialog.ts
	var connectorTypeInfos = [
		{
			type: "GitHubIssues",
			label: "GitHub Issues",
			systemName: "GitHub"
		},
		{
			type: "AzureDevOps",
			label: "Azure DevOps",
			systemName: "Azure DevOps"
		},
		{
			type: "Trello",
			label: "Trello",
			systemName: "Trello"
		},
		{
			type: "FileSystem",
			label: "File system (JSON files)",
			systemName: "the file system"
		}
	];
	function getConnectorTypeInfo(type) {
		for (const info of connectorTypeInfos) if (info.type === type) return info;
		return connectorTypeInfos[0];
	}
	function createNewConfiguration(connectorType) {
		return {
			boardId: "",
			title: "",
			connectorType,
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
			tagSemantics: []
		};
	}
	function createElement$1(tagName, className, text) {
		const element = document.createElement(tagName);
		element.className = className;
		if (text !== void 0) element.textContent = text;
		return element;
	}
	function createButton$1(text, className, onClick) {
		const button = createElement$1("button", className, text);
		button.type = "button";
		button.addEventListener("click", onClick);
		return button;
	}
	function createRow(caption, input, hint, wide) {
		const row = createElement$1("label", wide ? "editor-row editor-row-wide" : "editor-row");
		row.appendChild(createElement$1("span", "editor-caption", caption));
		row.appendChild(input);
		if (hint !== void 0) row.appendChild(createElement$1("span", "config-hint", hint));
		return row;
	}
	function createTextInput(value, type = "text") {
		const input = createElement$1("input", "editor-input");
		input.type = type;
		input.value = value;
		return input;
	}
	function createSecretInput(isStored, emptyPlaceholder) {
		const input = createTextInput("", "password");
		input.autocomplete = "off";
		input.placeholder = isStored ? "•••••• stored - leave empty to keep" : emptyPlaceholder;
		return input;
	}
	function createCheckbox(checked, text) {
		const input = createElement$1("input", "");
		input.type = "checkbox";
		input.checked = checked;
		const row = createElement$1("label", "config-checkbox");
		row.appendChild(input);
		row.appendChild(document.createTextNode(" " + text));
		return {
			row,
			input
		};
	}
	/**
	* Returns a short description of the connected source (for the list of boards).
	*/
	function describeSource(configuration) {
		switch (configuration.connectorType) {
			case "AzureDevOps": return configuration.serverUrl + "/" + configuration.projectName;
			case "Trello": return "board " + configuration.externalBoardId;
			case "FileSystem": return configuration.directoryPath;
			default: return configuration.owner + "/" + configuration.repositoryName;
		}
	}
	/**
	* Opens the connector configuration (list of connector boards + editor).
	* 'selectBoardId' preselects a board (e.g. to edit its board properties), 'knownWorkItemClasses' are offered
	* as checkboxes for the hidden work item types.
	* Resolves the id of the last saved board (null, if nothing was changed).
	*/
	function openConfigurationDialog(selectBoardId = null, knownWorkItemClasses = []) {
		return new Promise((resolve) => {
			let changedBoardId = null;
			let changed = false;
			const dialog = createElement$1("dialog", "editor-dialog config-dialog");
			const form = createElement$1("form", "editor-form");
			form.method = "dialog";
			const header = createElement$1("div", "editor-header");
			header.appendChild(createElement$1("h2", "editor-title", "⚙ Connector configuration"));
			const body = createElement$1("div", "config-body");
			const list = createElement$1("div", "config-list");
			const editor = createElement$1("div", "editor-body config-editor");
			const status = createElement$1("div", "config-status");
			body.appendChild(list);
			body.appendChild(editor);
			const buttons = createElement$1("div", "confirm-buttons");
			const closeButton = createButton$1("Close", "button button-secondary", () => dialog.close());
			buttons.appendChild(closeButton);
			form.appendChild(header);
			form.appendChild(body);
			form.appendChild(status);
			form.appendChild(buttons);
			dialog.appendChild(form);
			document.body.appendChild(dialog);
			const setStatus = (text, isError) => {
				status.textContent = text;
				status.classList.toggle("error", isError);
				status.classList.toggle("success", !isError && text.length > 0);
			};
			const renderEditor = (configuration) => {
				const isNew = configuration.boardId === "";
				const info = getConnectorTypeInfo(configuration.connectorType);
				const typeSelect = createElement$1("select", "editor-input");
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
					renderEditor(createNewConfiguration(typeSelect.value));
				});
				const titleInput = createTextInput(configuration.title);
				const readOnly = createCheckbox(configuration.isReadOnly, "read-only board (no changes are written to " + info.systemName + ")");
				const removeToken = createCheckbox(false, "remove the stored token");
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
				const teamSelect = createElement$1("select", "editor-input");
				const setTeamOptions = (teams, selected) => {
					teamSelect.replaceChildren();
					const noneOption = document.createElement("option");
					noneOption.value = "";
					noneOption.textContent = "(no team - state categories only)";
					teamSelect.appendChild(noneOption);
					const names = teams.slice();
					if (selected && names.indexOf(selected) < 0) names.unshift(selected);
					for (const name of names) {
						const option = document.createElement("option");
						option.value = name;
						option.textContent = name;
						teamSelect.appendChild(option);
					}
					teamSelect.value = selected || "";
				};
				setTeamOptions([], configuration.teamName || "");
				const teamField = createElement$1("div", "config-inline");
				teamField.appendChild(teamSelect);
				teamField.appendChild(createButton$1("Load teams", "button button-secondary", async () => {
					if (!validate()) return;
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
				let requiredInputs = [];
				const rows = [];
				rows.push(createElement$1("div", "config-section-title editor-row-wide", isNew ? "New " + info.label + " board" : "Board '" + configuration.boardId + "'"));
				rows.push(createRow("Connector type", typeSelect, void 0, true));
				switch (info.type) {
					case "AzureDevOps":
						titleInput.placeholder = "default: Azure DevOps: project";
						tokenPlaceholder = "Azure DevOps PAT (required)";
						requiredInputs = [serverUrlInput, projectInput];
						rows.push(createRow("Organization url", serverUrlInput, void 0, true));
						rows.push(createRow("Project", projectInput));
						rows.push(createRow("Type of new work items", workItemTypeInput));
						rows.push(createRow("Team", teamField, "Optional. The columns of the Kanban board of this team (e.g. 'Signed-Off') are offered as field 'TeamBoard.Column' - promote it below to use it as Columns / Group by. Moving a card into a column also sets the mapped state.", true));
						break;
					case "Trello":
						titleInput.placeholder = "default: Trello: board";
						tokenPlaceholder = "Trello token (required)";
						requiredInputs = [trelloBoardInput];
						rows.push(createRow("Trello board", trelloBoardInput, "Board url, short link or id.", true));
						rows.push(createRow("API key", apiKeyInput, "From https://trello.com/power-ups/admin (API key of your Power-Up). Stored encrypted, never sent back to the browser.", true));
						break;
					case "FileSystem":
						titleInput.placeholder = "default: Files: directory name";
						requiredInputs = [directoryInput];
						rows.push(createRow("Directory (on the server)", directoryInput, "Every card is stored as JSON file in this directory; it is created if it does not exist.", true));
						break;
					default:
						titleInput.placeholder = "default: GitHub: owner/repository";
						tokenPlaceholder = "ghp_... / github_pat_... (empty = anonymous, public repos only)";
						requiredInputs = [ownerInput, repositoryInput];
						rows.push(createRow("Owner (user / organization)", ownerInput));
						rows.push(createRow("Repository", repositoryInput));
				}
				for (const input of requiredInputs) input.required = true;
				const tokenInput = createSecretInput(configuration.hasAccessToken, tokenPlaceholder);
				rows.push(createRow("Title", titleInput, void 0, true));
				if (info.type === "GitHubIssues") {
					rows.push(createRow("Personal access token", tokenInput, "Fine-grained PAT with 'Issues: Read' (or 'Read and write' for editing). Stored encrypted on the server, never sent back to the browser.", true));
					rows.push(createRow("Max. issues", maxIssuesInput));
				} else if (info.type === "AzureDevOps") rows.push(createRow("Personal access token", tokenInput, "PAT with scope 'Work Items: Read' (or 'Read & write' for editing). Stored encrypted on the server, never sent back to the browser.", true));
				else if (info.type === "Trello") rows.push(createRow("Token", tokenInput, "User token authorized for the API key (scope 'read' or 'read,write'). Stored encrypted on the server.", true));
				rows.push(readOnly.row);
				if (configuration.hasAccessToken && info.type === "GitHubIssues") rows.push(removeToken.row);
				const fullText = createCheckbox(configuration.allowFullTextApproximation === true, "approximate 'contains' filters on long texts via full-text search ('CONTAINS WORDS', word/prefix matching)");
				const clearableInput = createTextInput((configuration.clearableFieldNames || []).join(", "));
				clearableInput.placeholder = "e.g. Tags, AssignedTo, Custom.Severity (empty = nothing is cleared)";
				if (info.type === "AzureDevOps") {
					rows.push(createElement$1("div", "config-section-title editor-row-wide", "Advanced"));
					rows.push(fullText.row);
					rows.push(createRow("Clearable fields", clearableInput, "Fields which may be CLEARED when a whole card is saved with an empty value. By default empty values keep the current value, so no data gets lost. Editing single fields can always clear them.", true));
				}
				const schemaInput = createElement$1("textarea", "editor-input config-schema");
				schemaInput.rows = 8;
				schemaInput.spellcheck = false;
				schemaInput.value = configuration.fieldSchemaJson || "";
				schemaInput.placeholder = "{\n  \"includeDiscoveredFields\": true,\n  \"fields\": [\n    { \"fieldName\": \"Custom.Severity\", \"label\": \"Severity\", \"allowedValues\": [\"1 - Critical\", \"2 - High\"] },\n    { \"fieldName\": \"System.Reason\", \"hidden\": true }\n  ]\n}";
				let schemaHint = "Optional. Declares/overrides the additional fields which can be chosen as Columns, Sub-columns and Group by (label, type, allowed values, hidden, writable=false). Empty = only the fields discovered from " + info.systemName + ".";
				if (info.type !== "AzureDevOps") schemaHint = "Optional. Declares the additional fields of the cards which can be chosen as Columns, Sub-columns and Group by (fieldName, label, type, allowedValues, writable).";
				rows.push(createElement$1("div", "config-section-title editor-row-wide", "Field schema"));
				rows.push(createRow("Field schema (JSON)", schemaInput, schemaHint, true));
				const formatSchema = () => {
					const text = schemaInput.value.trim();
					if (text.length === 0) return true;
					try {
						schemaInput.value = JSON.stringify(JSON.parse(text), null, 2);
						return true;
					} catch (error) {
						setStatus("The field schema is no valid JSON: " + (error instanceof Error ? error.message : String(error)), true);
						schemaInput.focus();
						return false;
					}
				};
				const schemaActions = createElement$1("div", "config-actions editor-row-wide");
				schemaActions.appendChild(createButton$1("Format", "button button-secondary", () => {
					if (formatSchema()) setStatus("", false);
				}));
				if (info.type === "AzureDevOps") schemaActions.appendChild(createButton$1("Load fields from " + info.systemName, "button button-secondary", async () => {
					if (!validate()) return;
					if (schemaInput.value.trim().length > 0 && !window.confirm("Replace the current field schema with the fields discovered from " + info.systemName + "?")) return;
					setStatus("Loading the fields of " + info.systemName + "...", false);
					try {
						schemaInput.value = await discoverFieldSchema(collect());
						setStatus("✔ Fields loaded - adjust (rename, hide, restrict) and save.", false);
					} catch (error) {
						setStatus(error instanceof Error ? error.message : String(error), true);
					}
				}));
				rows.push(schemaActions);
				const promotedNames = new Set((configuration.promotedFieldNames || []).map((name) => name.toLowerCase()));
				const promotedOriginalNames = /* @__PURE__ */ new Map();
				for (const name of configuration.promotedFieldNames || []) promotedOriginalNames.set(name.toLowerCase(), name);
				const promotedList = createElement$1("div", "config-promoted-list editor-row-wide");
				const renderPromotedSummary = () => {
					promotedList.replaceChildren();
					if (promotedOriginalNames.size === 0) {
						promotedList.appendChild(createElement$1("span", "config-hint", "No field is promoted yet - load the fields and tick the ones you need."));
						return;
					}
					for (const name of promotedOriginalNames.values()) promotedList.appendChild(createElement$1("span", "config-promoted-chip", name));
				};
				const renderPromotedFields = (fields) => {
					promotedList.replaceChildren();
					if (fields.length === 0) {
						promotedList.appendChild(createElement$1("span", "config-hint", "No additional fields found - declare them via the field schema (JSON) above."));
						return;
					}
					const sorted = fields.slice().sort((a, b) => (a.label || a.fieldName).localeCompare(b.label || b.fieldName));
					for (const field of sorted) {
						const key = field.fieldName.toLowerCase();
						const checkbox = createCheckbox(promotedNames.has(key), field.label || field.fieldName);
						checkbox.row.classList.add("config-promoted-item");
						checkbox.row.title = field.fieldName + " (" + field.fieldType + (field.isWritable ? "" : ", read-only") + ")";
						checkbox.row.appendChild(createElement$1("span", "config-promoted-detail", field.fieldName + " · " + field.fieldType));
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
				const loadPromotableFields = async () => {
					if (!validate()) return;
					setStatus("Loading the fields of " + info.systemName + "...", false);
					try {
						renderPromotedFields(await getFieldDefinitions(collect()));
						setStatus("Tick the fields which should be offered as columns, groups, filters and in the card details - then save.", false);
					} catch (error) {
						setStatus(error instanceof Error ? error.message : String(error), true);
					}
				};
				rows.push(createElement$1("div", "config-section-title editor-row-wide", "Promoted fields"));
				rows.push(createElement$1("span", "config-hint editor-row-wide", "Promoted fields appear in the Columns / Sub-columns / Group by selectors, in the filter bar and in the card details."));
				rows.push(promotedList);
				const promotedActions = createElement$1("div", "config-actions editor-row-wide");
				promotedActions.appendChild(createButton$1("Load fields", "button button-secondary", () => {
					loadPromotableFields();
				}));
				rows.push(promotedActions);
				renderPromotedSummary();
				const hiddenClasses = new Set(configuration.hiddenWorkItemClasses || []);
				const hiddenList = createElement$1("div", "config-promoted-list editor-row-wide");
				const hiddenInput = createTextInput("");
				hiddenInput.placeholder = "e.g. AzureDevOps.Epic";
				const renderHiddenClasses = () => {
					hiddenList.replaceChildren();
					const candidates = new Set(knownWorkItemClasses);
					for (const value of hiddenClasses) candidates.add(value);
					if (candidates.size === 0) {
						hiddenList.appendChild(createElement$1("span", "config-hint", "No work item types known yet - add them by name."));
						return;
					}
					for (const value of Array.from(candidates).sort((a, b) => a.localeCompare(b))) {
						const checkbox = createCheckbox(hiddenClasses.has(value), value);
						checkbox.row.classList.add("config-promoted-item");
						checkbox.input.addEventListener("change", () => {
							if (checkbox.input.checked) hiddenClasses.add(value);
							else hiddenClasses.delete(value);
						});
						hiddenList.appendChild(checkbox.row);
					}
				};
				rows.push(createElement$1("div", "config-section-title editor-row-wide", "Board properties"));
				rows.push(createElement$1("span", "config-hint editor-row-wide", "Ticked work item types are never shown on this board (mandatory default filter)."));
				rows.push(hiddenList);
				const hiddenActions = createElement$1("div", "config-inline editor-row-wide");
				hiddenActions.appendChild(hiddenInput);
				hiddenActions.appendChild(createButton$1("Hide type", "button button-secondary", () => {
					const value = hiddenInput.value.trim();
					if (value.length > 0) {
						hiddenClasses.add(value);
						hiddenInput.value = "";
						renderHiddenClasses();
					}
				}));
				rows.push(hiddenActions);
				renderHiddenClasses();
				const tagSemantics = (configuration.tagSemantics || []).map((entry) => ({
					tag: entry.tag,
					semantic: entry.semantic,
					value: entry.value
				}));
				const tagTable = createElement$1("div", "config-tag-semantics editor-row-wide");
				const renderTagSemantics = () => {
					tagTable.replaceChildren();
					if (tagSemantics.length === 0) tagTable.appendChild(createElement$1("span", "config-hint", "All tags are plain tags."));
					tagSemantics.forEach((entry, index) => {
						const line = createElement$1("div", "config-inline");
						const tagInput = createTextInput(entry.tag);
						tagInput.placeholder = "tag";
						tagInput.addEventListener("input", () => {
							entry.tag = tagInput.value;
						});
						const semanticSelect = createElement$1("select", "editor-input");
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
						line.appendChild(createButton$1("✖", "button button-secondary", () => {
							tagSemantics.splice(index, 1);
							renderTagSemantics();
						}));
						tagTable.appendChild(line);
					});
				};
				rows.push(createElement$1("div", "config-section-title editor-row-wide", "Tag meanings"));
				rows.push(createElement$1("span", "config-hint editor-row-wide", "Gives tags a meaning: ConcernArea (value: area path), State (value: root state), SubState (value: e.g. 'Working.Review'), High/LowPriorityIndicator (priority marker)."));
				rows.push(tagTable);
				const tagActions = createElement$1("div", "config-actions editor-row-wide");
				tagActions.appendChild(createButton$1("+ Add tag meaning", "button button-secondary", () => {
					tagSemantics.push({
						tag: "",
						semantic: "SubState",
						value: ""
					});
					renderTagSemantics();
				}));
				rows.push(tagActions);
				renderTagSemantics();
				const collect = () => ({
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
					tagSemantics: tagSemantics.filter((entry) => entry.tag.trim().length > 0).map((entry) => ({
						tag: entry.tag.trim(),
						semantic: entry.semantic,
						value: entry.value.trim()
					}))
				});
				const validate = () => {
					for (const input of requiredInputs) if (!input.reportValidity()) return false;
					return formatSchema();
				};
				const actions = createElement$1("div", "config-actions editor-row-wide");
				const testButton = createButton$1("Test connection", "button button-secondary", async () => {
					if (!validate()) return;
					setStatus("Connecting to " + info.systemName + "...", false);
					try {
						const message = await testConnectorConfiguration(collect());
						if (message === "") setStatus("✔ Connection successful.", false);
						else setStatus("✖ " + message, true);
					} catch (error) {
						setStatus(error instanceof Error ? error.message : String(error), true);
					}
				});
				const saveButton = createButton$1(isNew ? "Add board" : "Save", "button", async () => {
					if (!validate()) return;
					setStatus("Saving...", false);
					try {
						const boardId = await saveConnectorConfiguration(collect());
						changedBoardId = boardId;
						changed = true;
						setStatus("✔ Saved - the board '" + boardId + "' is available now.", false);
						await reloadList(boardId);
					} catch (error) {
						setStatus(error instanceof Error ? error.message : String(error), true);
					}
				});
				actions.appendChild(testButton);
				actions.appendChild(saveButton);
				if (!isNew) actions.appendChild(createButton$1("Delete", "button button-danger", async () => {
					if (!window.confirm("Remove the board '" + configuration.boardId + "' (" + info.systemName + " is not affected)?")) return;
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
				rows.push(actions);
				editor.replaceChildren(...rows);
			};
			const reloadList = async (selectBoardId) => {
				const configurations = await getConnectorConfigurations();
				list.replaceChildren();
				let selected = null;
				for (const configuration of configurations) {
					const item = createButton$1("", "config-list-item", () => {
						list.querySelectorAll(".config-list-item").forEach((element) => element.classList.remove("active"));
						item.classList.add("active");
						setStatus("", false);
						renderEditor(configuration);
					});
					const info = getConnectorTypeInfo(configuration.connectorType);
					item.appendChild(createElement$1("span", "config-list-title", configuration.title));
					item.appendChild(createElement$1("span", "config-list-detail", info.label + " · " + describeSource(configuration) + (configuration.hasAccessToken ? " · 🔑" : "")));
					if (configuration.boardId === selectBoardId) {
						item.classList.add("active");
						selected = configuration;
					}
					list.appendChild(item);
				}
				const addItem = createButton$1("+ Add board", "config-list-item config-list-add", () => {
					list.querySelectorAll(".config-list-item").forEach((element) => element.classList.remove("active"));
					addItem.classList.add("active");
					setStatus("", false);
					renderEditor(createNewConfiguration("GitHubIssues"));
				});
				list.appendChild(addItem);
				if (selected !== null) renderEditor(selected);
				else {
					addItem.classList.add("active");
					renderEditor(createNewConfiguration("GitHubIssues"));
				}
			};
			dialog.addEventListener("close", () => {
				dialog.remove();
				if (changed) resolve(changedBoardId === null ? "" : changedBoardId);
				else resolve(null);
			});
			dialog.showModal();
			reloadList(selectBoardId).catch((error) => {
				setStatus(error instanceof Error ? error.message : String(error), true);
			});
		});
	}
	// src/filters.ts
	var FilterOperatorLabels = {
		contains: "contains",
		equal: "=",
		notEqual: "≠",
		greater: ">",
		less: "<",
		in: "is one of"
	};
	/** Fallback if the server does not provide the full-text fields. */
	var DefaultFullTextFieldNames = ["Title", "Tags"];
	/**
	* The universal fields which can always be filtered (the connectors map them onto their native fields).
	*/
	var builtInFilterableFields = [
		{
			fieldName: "Title",
			label: "Title",
			fieldType: "string",
			operators: [
				"contains",
				"equal",
				"notEqual"
			],
			allowedValues: []
		},
		{
			fieldName: "Tags",
			label: "Tag",
			fieldType: "tags",
			operators: ["contains", "in"],
			allowedValues: []
		},
		{
			fieldName: "AssignedTo",
			label: "Assigned to",
			fieldType: "string",
			operators: [
				"equal",
				"notEqual",
				"in"
			],
			allowedValues: []
		},
		{
			fieldName: "ProgressState",
			label: "State",
			fieldType: "string",
			operators: [
				"equal",
				"notEqual",
				"in"
			],
			allowedValues: []
		},
		{
			fieldName: "ConcernArea",
			label: "Area",
			fieldType: "string",
			operators: ["equal", "notEqual"],
			allowedValues: []
		}
	];
	function getOperatorsForType(fieldType) {
		switch (fieldType) {
			case "integer":
			case "double":
			case "dateTime": return [
				"equal",
				"notEqual",
				"greater",
				"less"
			];
			case "boolean": return ["equal"];
			case "html":
			case "plainText": return ["contains"];
			case "string": return [
				"contains",
				"equal",
				"notEqual",
				"in"
			];
			default: return ["equal", "notEqual"];
		}
	}
	/**
	* Returns the built-in fields plus the PROMOTED additional fields of the board.
	* 'getKnownValues' provides the known values (catalog) of the built-in fields for the value dropdown.
	*/
	function getFilterableFields(fields, getKnownValues = null) {
		const result = builtInFilterableFields.map((field) => {
			if (getKnownValues === null) return field;
			return Object.assign({}, field, { allowedValues: getKnownValues(field.fieldName) });
		});
		for (const field of fields || []) {
			if (!field || !field.fieldName || !field.isPromoted) continue;
			let allowedValues = field.allowedValues || [];
			if (allowedValues.length === 0 && field.fieldType === "identity" && getKnownValues !== null) allowedValues = getKnownValues("AssignedTo");
			result.push({
				fieldName: field.fieldName,
				label: field.label || field.fieldName,
				fieldType: field.fieldType,
				operators: getOperatorsForType(field.fieldType),
				allowedValues
			});
		}
		return result;
	}
	/**
	* Human readable text of a bubble (e.g. 'Severity = 2 - High' or '"login"').
	*/
	function describeChip(chip) {
		if (chip.kind === "fullText") return "“" + chip.text + "”";
		return chip.fieldLabel + " " + FilterOperatorLabels[chip.operator] + " " + chip.text;
	}
	function toTypedValue(fieldType, text, fieldLabel) {
		switch (fieldType) {
			case "integer":
			case "double": {
				const numeric = Number(text);
				if (text.trim().length === 0 || isNaN(numeric)) throw new Error("'" + text + "' is not a valid number for the filter on '" + fieldLabel + "'.");
				return numeric;
			}
			case "boolean": return text.trim().toLowerCase() === "true" || text.trim() === "1" || text.trim().toLowerCase() === "yes";
			default: return text;
		}
	}
	function createPredicate(fieldName, operator, value) {
		return {
			fieldName,
			operator,
			value,
			valueSerialized: JSON.stringify(value)
		};
	}
	function createTree(matchAll) {
		return {
			matchAll,
			negate: false,
			predicates: [],
			subTree: []
		};
	}
	/**
	* Converts one bubble into a FUSE sub tree.
	*/
	function buildChipTree(chip, fullTextFieldNames) {
		if (chip.kind === "fullText") {
			const anyField = createTree(false);
			for (const fieldName of fullTextFieldNames) anyField.predicates.push(createPredicate(fieldName, FuseOperators.contains, chip.text));
			return anyField;
		}
		const tree = createTree(true);
		switch (chip.operator) {
			case "contains":
				tree.predicates.push(createPredicate(chip.fieldName, FuseOperators.contains, chip.text));
				break;
			case "in": {
				const values = chip.text.split(",").map((value) => value.trim()).filter((value) => value.length > 0).map((value) => toTypedValue(chip.fieldType, value, chip.fieldLabel));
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
			case "less": tree.predicates.push(createPredicate(chip.fieldName, FuseOperators.less, toTypedValue(chip.fieldType, chip.text, chip.fieldLabel)));
		}
		return tree;
	}
	/**
	* Builds the FUSE expression tree of the (enabled) bubbles: 'and' binds stronger than 'or', so
	* 'A and B or C' becomes '(A and B) or C'. Returns null if no bubble is active (= all cards).
	*/
	function buildFilterTree(chips, fullTextFieldNames) {
		const activeChips = chips.filter((chip) => chip.isEnabled);
		if (activeChips.length === 0) return null;
		let effectiveFullTextFields = DefaultFullTextFieldNames;
		if (fullTextFieldNames && fullTextFieldNames.length > 0) effectiveFullTextFields = fullTextFieldNames;
		const orGroups = [];
		let currentGroup = createTree(true);
		activeChips.forEach((chip, index) => {
			if (index > 0 && chip.link === "or") {
				orGroups.push(currentGroup);
				currentGroup = createTree(true);
			}
			currentGroup.subTree.push(buildChipTree(chip, effectiveFullTextFields));
		});
		orGroups.push(currentGroup);
		if (orGroups.length === 1) return orGroups[0];
		const root = createTree(false);
		root.subTree = orGroups;
		return root;
	}
	// src/filterBar.ts
	var filterDatalistSequence = 0;
	function createElement(tagName, className, text) {
		const element = document.createElement(tagName);
		element.className = className;
		if (text !== void 0) element.textContent = text;
		return element;
	}
	function createButton(text, className, title, onClick) {
		const button = createElement("button", className, text);
		button.type = "button";
		button.title = title;
		button.addEventListener("click", onClick);
		return button;
	}
	/**
	* A button with a funnel icon (16x16, stroke = currentColor).
	*/
	function createFunnelButton(className, title, onClick) {
		const button = createButton("", className, title, onClick);
		button.setAttribute("aria-label", title);
		const svgNamespace = "http://www.w3.org/2000/svg";
		const svg = document.createElementNS(svgNamespace, "svg");
		svg.setAttribute("viewBox", "0 0 16 16");
		svg.setAttribute("width", "16");
		svg.setAttribute("height", "16");
		svg.setAttribute("aria-hidden", "true");
		svg.setAttribute("class", "icon");
		const path = document.createElementNS(svgNamespace, "path");
		path.setAttribute("d", "M2 3h12l-4.5 5.5V13l-3 1.5V8.5z");
		svg.appendChild(path);
		button.appendChild(svg);
		return button;
	}
	/**
	* The filter bar below the toolbar: a full-text input (Enter = new bubble), the filter bubbles
	* (linked with AND / OR, click = enable/disable, x = remove) and a funnel button to add field conditions.
	*/
	var FilterBar = class {
		constructor(onChanged) {
			this.element = createElement("div", "filter-bar");
			this.chips = [];
			this.fields = [];
			this.searchInput = createElement("input", "filter-search");
			this.chipContainer = createElement("div", "filter-chips");
			this.addButton = createFunnelButton("filter-add", "Add a field filter", () => this.toggleAddForm());
			this.clearButton = createButton("Clear", "filter-clear", "Remove all filters", () => this.setChips([], true));
			this.addForm = createElement("div", "filter-add-form");
			this.onChanged = onChanged;
			const icon = createElement("span", "filter-icon", "🔍");
			this.searchInput.type = "search";
			this.searchInput.placeholder = "Full-text search (Enter)";
			this.searchInput.title = "Searches the title, tags and the promoted text fields - evaluated by the connector (e.g. WIQL for Azure DevOps).";
			this.searchInput.addEventListener("keydown", (event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					this.addFullTextChip();
				} else if (event.key === "Backspace" && this.searchInput.value.length === 0 && this.chips.length > 0) this.removeChip(this.chips.length - 1);
			});
			this.addForm.hidden = true;
			this.element.appendChild(icon);
			this.element.appendChild(this.chipContainer);
			this.element.appendChild(this.searchInput);
			this.element.appendChild(this.addButton);
			this.element.appendChild(this.clearButton);
			this.element.appendChild(this.addForm);
			this.render();
		}
		/**
		* Sets the fields offered by the '+' form (built-in fields plus the promoted fields of the board).
		*/
		setFields(fields) {
			this.fields = fields;
			if (!this.addForm.hidden) this.renderAddForm();
		}
		/**
		* Replaces the bubbles (e.g. when the board changes). 'notify' = true raises the change callback.
		*/
		setChips(chips, notify) {
			this.chips = chips.slice();
			this.render();
			if (notify) this.notify();
		}
		getChips() {
			return this.chips.slice();
		}
		/**
		* Adds an AND condition 'Tag contains <tag>' (e.g. after a click on a tag of a card); duplicates are ignored.
		*/
		addTagFilter(tag) {
			if (this.chips.some((chip) => {
				return chip.kind === "field" && chip.fieldName === "Tags" && chip.operator === "in" && chip.text.toLowerCase() === tag.toLowerCase();
			})) return;
			this.addChip({
				kind: "field",
				link: "and",
				fieldName: "Tags",
				fieldLabel: "Tag",
				fieldType: "tags",
				operator: "in",
				text: tag,
				isEnabled: true
			});
		}
		notify() {
			this.onChanged(this.chips.slice());
		}
		addFullTextChip() {
			const text = this.searchInput.value.trim();
			if (text.length === 0) return;
			this.searchInput.value = "";
			this.addChip({
				kind: "fullText",
				link: "and",
				fieldName: "",
				fieldLabel: "",
				fieldType: "string",
				operator: "contains",
				text,
				isEnabled: true
			});
		}
		addChip(chip) {
			this.chips.push(chip);
			this.render();
			this.notify();
		}
		removeChip(index) {
			this.chips.splice(index, 1);
			this.render();
			this.notify();
		}
		render() {
			this.chipContainer.replaceChildren();
			this.chips.forEach((chip, index) => {
				if (index > 0) {
					const linkButton = createButton(chip.link === "and" ? "AND" : "OR", "filter-link filter-link-" + chip.link, "Click to switch between AND / OR ('AND' binds stronger than 'OR')", () => {
						chip.link = chip.link === "and" ? "or" : "and";
						this.render();
						this.notify();
					});
					this.chipContainer.appendChild(linkButton);
				}
				const bubble = createElement("span", "filter-chip filter-chip-" + chip.kind);
				bubble.classList.toggle("disabled", !chip.isEnabled);
				const label = createButton(describeChip(chip), "filter-chip-label", chip.isEnabled ? "Click to disable this filter temporarily" : "Click to enable this filter", () => {
					chip.isEnabled = !chip.isEnabled;
					this.render();
					this.notify();
				});
				const remove = createButton("×", "filter-chip-remove", "Remove this filter", () => this.removeChip(index));
				bubble.appendChild(label);
				bubble.appendChild(remove);
				this.chipContainer.appendChild(bubble);
			});
			this.clearButton.hidden = this.chips.length === 0;
		}
		toggleAddForm() {
			this.addForm.hidden = !this.addForm.hidden;
			this.addButton.classList.toggle("active", !this.addForm.hidden);
			if (!this.addForm.hidden) this.renderAddForm();
		}
		renderAddForm() {
			const linkSelect = createElement("select", "filter-input");
			for (const link of ["and", "or"]) {
				const option = document.createElement("option");
				option.value = link;
				option.textContent = link.toUpperCase();
				linkSelect.appendChild(option);
			}
			linkSelect.disabled = this.chips.length === 0;
			const fieldSelect = createElement("select", "filter-input");
			for (const field of this.fields) {
				const option = document.createElement("option");
				option.value = field.fieldName;
				option.textContent = field.label;
				option.title = field.fieldName;
				fieldSelect.appendChild(option);
			}
			const operatorSelect = createElement("select", "filter-input");
			const valueInput = createElement("input", "filter-input filter-value");
			valueInput.type = "text";
			const datalist = document.createElement("datalist");
			datalist.id = "filter-values-" + ++filterDatalistSequence;
			valueInput.setAttribute("list", datalist.id);
			const valueSelect = createElement("select", "filter-input filter-value-select");
			const freeTextValue = "\0free";
			const getSelectedField = () => {
				return this.fields.find((field) => field.fieldName === fieldSelect.value);
			};
			const isUsingSelect = () => {
				const field = getSelectedField();
				return field !== void 0 && field.allowedValues.length > 0 && operatorSelect.value !== "contains" && !valueSelect.hidden;
			};
			const syncValueControl = () => {
				const field = getSelectedField();
				const hasValues = field !== void 0 && field.allowedValues.length > 0 && operatorSelect.value !== "contains";
				valueSelect.replaceChildren();
				valueSelect.multiple = operatorSelect.value === "in";
				valueSelect.size = valueSelect.multiple ? Math.min(6, (field === void 0 ? 0 : field.allowedValues.length) + 1) : 0;
				if (hasValues && field !== void 0) {
					for (const allowedValue of field.allowedValues) {
						const option = document.createElement("option");
						option.value = allowedValue;
						option.textContent = allowedValue;
						valueSelect.appendChild(option);
					}
					const freeOption = document.createElement("option");
					freeOption.value = freeTextValue;
					freeOption.textContent = "(other value...)";
					valueSelect.appendChild(freeOption);
				}
				valueSelect.hidden = !hasValues;
				valueInput.hidden = hasValues;
			};
			valueSelect.addEventListener("change", () => {
				if (Array.from(valueSelect.selectedOptions).some((option) => option.value === freeTextValue)) {
					valueSelect.hidden = true;
					valueInput.hidden = false;
					valueInput.focus();
				}
			});
			const readValueText = () => {
				if (isUsingSelect()) return Array.from(valueSelect.selectedOptions).map((option) => option.value).filter((value) => value !== freeTextValue).join(", ");
				return valueInput.value.trim();
			};
			const syncField = () => {
				const field = getSelectedField();
				operatorSelect.replaceChildren();
				datalist.replaceChildren();
				if (field === void 0) return;
				for (const operator of field.operators) {
					const option = document.createElement("option");
					option.value = operator;
					option.textContent = FilterOperatorLabels[operator];
					operatorSelect.appendChild(option);
				}
				for (const allowedValue of field.allowedValues) {
					const option = document.createElement("option");
					option.value = allowedValue;
					datalist.appendChild(option);
				}
				valueInput.placeholder = "value";
			};
			const syncOperator = () => {
				if (operatorSelect.value === "in") valueInput.placeholder = "value 1, value 2, ...";
				else valueInput.placeholder = "value";
				syncValueControl();
			};
			fieldSelect.addEventListener("change", () => {
				syncField();
				syncOperator();
			});
			operatorSelect.addEventListener("change", syncOperator);
			const submit = () => {
				const field = getSelectedField();
				const text = readValueText();
				if (field === void 0) return;
				if (text.length === 0) {
					if (isUsingSelect()) valueSelect.focus();
					else valueInput.focus();
					return;
				}
				this.addChip({
					kind: "field",
					link: linkSelect.value,
					fieldName: field.fieldName,
					fieldLabel: field.label,
					fieldType: field.fieldType,
					operator: operatorSelect.value,
					text,
					isEnabled: true
				});
				valueInput.value = "";
				this.toggleAddForm();
			};
			valueInput.addEventListener("keydown", (event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					submit();
				} else if (event.key === "Escape") this.toggleAddForm();
			});
			valueSelect.addEventListener("keydown", (event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					submit();
				} else if (event.key === "Escape") this.toggleAddForm();
			});
			const okButton = createButton("Add", "button", "Add the filter", submit);
			const cancelButton = createButton("Cancel", "button button-secondary", "Close", () => this.toggleAddForm());
			this.addForm.replaceChildren(linkSelect, fieldSelect, operatorSelect, valueSelect, valueInput, datalist, okButton, cancelButton);
			syncField();
			syncOperator();
			if (valueSelect.hidden) valueInput.focus();
			else valueSelect.focus();
		}
	};
	// src/main.ts
	var priorityStep = 1e3;
	/** The offered maximum numbers of loaded cards (Azure DevOps cannot return more than 20000 per query). */
	var CardLimitOptions = [
		100,
		500,
		1e3,
		2e3,
		5e3,
		1e4,
		2e4
	];
	/**
	* Fills a dimension selector with the built-in dimensions plus the groupable additional fields of the board.
	*/
	function populateDimensionSelect(select, labels) {
		select.replaceChildren();
		for (const value of Object.keys(labels)) {
			const option = document.createElement("option");
			option.value = value;
			option.textContent = labels[value] || value;
			select.appendChild(option);
		}
		const fields = getGroupableFields();
		if (fields.length === 0) return;
		const fieldGroup = document.createElement("optgroup");
		fieldGroup.label = "Fields";
		for (const field of fields) {
			const option = document.createElement("option");
			option.value = toFieldDimension(field.fieldName);
			option.textContent = (field.label || field.fieldName) + (field.isWritable ? "" : " (read-only)");
			option.title = field.fieldName;
			fieldGroup.appendChild(option);
		}
		select.appendChild(fieldGroup);
	}
	function createSelect(labels) {
		const select = document.createElement("select");
		populateDimensionSelect(select, labels);
		return select;
	}
	/**
	* Wraps a native select into a web-style combobox (custom border, chevron, focus ring).
	*/
	function createCombo(labelText, select) {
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
	function createSwitch(input, offText, onText) {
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
	function replaceAreaRoot(area, targetRoot) {
		const currentArea = normalizeArea(area);
		const currentRoot = getAreaRoot(currentArea);
		let rest = "";
		if (currentRoot !== "/") rest = currentArea.substring(currentRoot.length);
		if (targetRoot === "/") return rest || "/";
		return targetRoot + rest;
	}
	/**
	* Applies one assignment of the drop target to the field changes (working on 'pending', the card as it will be).
	* Throws if the dimension cannot be edited or two assignments contradict each other.
	*/
	function applyAssignment(pending, assignment, board, fieldChanges) {
		const value = assignment.value;
		if (isFieldDimension(assignment.dimension)) {
			const field = getFieldDefinition(assignment.dimension);
			if (field === void 0) throw new Error("The field '" + getDimensionLabel(assignment.dimension) + "' is not known for this board.");
			if (getDimensionValue(pending, assignment.dimension) === value) return;
			if (!field.isWritable) throw new Error("The field '" + (field.label || field.fieldName) + "' is read-only - the card cannot be moved there.");
			const parsed = parseFieldValue(field, value);
			let cardKey = field.fieldName;
			for (const key of Object.keys(pending)) if (key.toLowerCase() === field.fieldName.toLowerCase()) cardKey = key;
			pending[cardKey] = parsed;
			fieldChanges[field.fieldName] = parsed;
			return;
		}
		switch (assignment.dimension) {
			case "none": return;
			case "statusCategory":
				if (getRootState(pending.progressState) !== value) pending.progressState = value;
				return;
			case "status":
				if ((pending.progressState || "New") !== value) pending.progressState = value;
				return;
			case "area":
				if (assignment.subtree) {
					if (!isAreaWithin(pending.concernArea, value)) pending.concernArea = value;
				} else if (normalizeArea(pending.concernArea) !== value) pending.concernArea = value;
				return;
			case "areaRoot":
				if (getAreaRoot(pending.concernArea) !== value) pending.concernArea = replaceAreaRoot(pending.concernArea, value);
				return;
			case "assignedTo":
				pending.assignedTo = value === "(unassigned)" ? "" : value;
				return;
			case "workItemType":
				if (getDimensionValue(pending, "workItemType") !== value) throw new Error("The work item type cannot be changed via drag and drop (the card is no '" + value + "').");
				return;
			case "origin": {
				if (pending.origin === value) return;
				const source = board === void 0 ? void 0 : (board.sources || []).find((candidate) => candidate.origin === value);
				if (source === void 0) throw new Error("The origin '" + value + "' is not a source of this board - the card cannot be moved there.");
				pending.concernArea = replaceAreaRoot(pending.concernArea, source.areaRoot);
				return;
			}
			default: throw new Error("The dimension '" + getDimensionLabel(assignment.dimension) + "' cannot be changed via drag and drop.");
		}
	}
	/**
	* Returns the source (origin) which owns the given board area (null = not a composed board / unknown root).
	*/
	function findSourceOrigin(board, area) {
		if (board === void 0 || !board.sources) return null;
		const root = getAreaRoot(area);
		const source = board.sources.find((candidate) => candidate.areaRoot.toLowerCase() === root.toLowerCase());
		return source === void 0 ? null : source.origin;
	}
	function isTransitionAllowed(board, sourceOrigin, targetOrigin) {
		return (board.allowedOriginTransitions || []).some((transition) => transition.sourceOrigin.toLowerCase() === sourceOrigin.toLowerCase() && transition.targetOrigin.toLowerCase() === targetOrigin.toLowerCase());
	}
	/**
	* Modal warning dialog. Resolves true if the user confirmed.
	*/
	function confirmDialog(title, message, confirmText) {
		return new Promise((resolve) => {
			const dialog = document.createElement("dialog");
			dialog.className = "confirm-dialog";
			const heading = document.createElement("h2");
			heading.className = "confirm-title";
			heading.textContent = "⚠ " + title;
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
	* Calculates a priority which places the card between its new neighbours (priority is ordered DESC).
	*/
	function calculatePriority(target) {
		if (target.orderedCards === null || target.orderedCards.length === 0) return null;
		const above = target.insertIndex > 0 ? target.orderedCards[target.insertIndex - 1] : null;
		const below = target.insertIndex < target.orderedCards.length ? target.orderedCards[target.insertIndex] : null;
		if (above !== null && below !== null) {
			const upper = Number(above.manualReorderedPriority) || 0;
			const lower = Number(below.manualReorderedPriority) || 0;
			const middle = Math.floor((upper + lower) / 2);
			if (middle <= lower) return lower + 1;
			return middle;
		}
		if (above !== null) return (Number(above.manualReorderedPriority) || 0) - priorityStep;
		if (below !== null) return (Number(below.manualReorderedPriority) || 0) + priorityStep;
		return null;
	}
	var BoardApp = class {
		constructor(root) {
			this.boards = [];
			this.cards = [];
			this.viewStates = /* @__PURE__ */ new Map();
			this.filterStates = /* @__PURE__ */ new Map();
			this.filterBar = new FilterBar((chips) => this.onFiltersChanged(chips));
			this.filteredBoardId = "";
			this.catalogBoardId = "";
			this.loadSequence = 0;
			this.pendingUpdate = Promise.resolve();
			this.boardSelector = document.createElement("select");
			this.readOnlyBadge = document.createElement("span");
			this.columnsSelector = createSelect(ColumnDimensionLabels);
			this.secondLevelSelector = createSelect(DimensionLabels);
			this.groupBySelector = createSelect(DimensionLabels);
			this.crossColumnSwitch = document.createElement("input");
			this.crossColumnField = createSwitch(this.crossColumnSwitch, "Within column", "Cross-column rows");
			this.reloadButton = document.createElement("button");
			this.settingsButton = document.createElement("button");
			this.boardPropertiesButton = document.createElement("button");
			this.cardLimitSelector = document.createElement("select");
			this.cardOrderSelector = document.createElement("select");
			this.statusElement = document.createElement("span");
			this.boardElement = document.createElement("main");
			this.mobileQuery = window.matchMedia("(max-width: 700px)");
			this.mobileColumnIndex = 0;
			const toolbar = document.createElement("header");
			toolbar.className = "toolbar";
			const brand = document.createElement("span");
			brand.className = "brand";
			brand.textContent = "UWI Board";
			this.readOnlyBadge.className = "readonly-badge";
			this.readOnlyBadge.textContent = "read-only";
			this.readOnlyBadge.hidden = true;
			this.reloadButton.type = "button";
			this.reloadButton.className = "button";
			this.reloadButton.textContent = "↻ Reload";
			this.statusElement.className = "status";
			this.boardElement.className = "board";
			const boardCombo = document.createElement("span");
			boardCombo.className = "combo combo-board";
			boardCombo.appendChild(this.boardSelector);
			toolbar.appendChild(brand);
			toolbar.appendChild(boardCombo);
			toolbar.appendChild(this.readOnlyBadge);
			toolbar.appendChild(createCombo("Columns", this.columnsSelector));
			toolbar.appendChild(createCombo("Sub-columns", this.secondLevelSelector));
			toolbar.appendChild(createCombo("Group by", this.groupBySelector));
			toolbar.appendChild(this.crossColumnField);
			toolbar.appendChild(createCombo("Cards", this.cardLimitSelector));
			toolbar.appendChild(createCombo("Load", this.cardOrderSelector));
			toolbar.appendChild(this.reloadButton);
			toolbar.appendChild(this.boardPropertiesButton);
			toolbar.appendChild(this.settingsButton);
			toolbar.appendChild(this.statusElement);
			root.replaceChildren(toolbar, this.filterBar.element, this.boardElement);
			this.boardSelector.addEventListener("change", () => this.loadCards());
			for (const limit of CardLimitOptions) {
				const option = document.createElement("option");
				option.value = String(limit);
				option.textContent = String(limit);
				this.cardLimitSelector.appendChild(option);
			}
			this.cardLimitSelector.title = "Maximum number of cards which are loaded";
			this.cardLimitSelector.addEventListener("change", () => {
				this.currentView.cardLimit = Number(this.cardLimitSelector.value) || 1e4;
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
			this.reloadButton.addEventListener("click", () => {
				this.catalogBoardId = "";
				this.loadCards(true);
			});
			this.settingsButton.type = "button";
			this.settingsButton.className = "button button-secondary";
			this.settingsButton.textContent = "⚙ Connectors";
			this.settingsButton.title = "Configure the connectors (e.g. GitHub repository and access token)";
			this.settingsButton.addEventListener("click", async () => {
				const savedBoardId = await openConfigurationDialog();
				if (savedBoardId !== null) await this.loadBoards(savedBoardId);
			});
			this.boardPropertiesButton.type = "button";
			this.boardPropertiesButton.className = "button button-secondary";
			this.boardPropertiesButton.textContent = "☰ Board";
			this.boardPropertiesButton.title = "Edit the properties of this board (team, visible work item types, tag meanings, fields)";
			this.boardPropertiesButton.addEventListener("click", async () => {
				const knownClasses = Array.from(new Set(this.cards.map((card) => card.class || "").filter((value) => value.length > 0)));
				const savedBoardId = await openConfigurationDialog(this.currentBoardId || null, knownClasses);
				if (savedBoardId !== null) {
					this.catalogBoardId = "";
					await this.loadBoards(savedBoardId);
				}
			});
			this.columnsSelector.addEventListener("change", () => {
				const view = this.currentView;
				view.columns = this.columnsSelector.value;
				if (view.secondLevel === view.columns) view.secondLevel = "none";
				if (view.groupBy === view.columns) view.groupBy = "none";
				view.collapsedColumns.clear();
				view.toggledSplits.clear();
				view.expandedAreas.clear();
				this.syncViewControls();
				this.render();
			});
			this.secondLevelSelector.addEventListener("change", () => {
				this.currentView.secondLevel = this.secondLevelSelector.value;
				this.currentView.toggledSplits.clear();
				this.render();
			});
			this.groupBySelector.addEventListener("change", () => {
				this.currentView.groupBy = this.groupBySelector.value;
				this.syncViewControls();
				this.render();
			});
			this.crossColumnSwitch.addEventListener("change", () => {
				this.currentView.groupingMode = this.crossColumnSwitch.checked ? "crossColumn" : "withinColumn";
				this.render();
			});
			this.mobileQuery.addEventListener("change", () => this.render());
		}
		get currentBoardId() {
			return this.boardSelector.value;
		}
		get currentBoard() {
			return this.boards.find((candidate) => candidate.boardId === this.currentBoardId);
		}
		get currentView() {
			let view = this.viewStates.get(this.currentBoardId);
			if (view === void 0) {
				view = loadViewState(this.currentBoardId);
				this.viewStates.set(this.currentBoardId, view);
			}
			return view;
		}
		start() {
			this.loadBoards();
		}
		/**
		* Remembers the bubbles of the current board and reloads the cards (the filter is evaluated by the connector).
		*/
		onFiltersChanged(chips) {
			this.filterStates.set(this.currentBoardId, chips);
			this.loadCards();
		}
		async loadBoards(preferredBoardId = "") {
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
				if (selection && this.boards.some((board) => board.boardId === selection)) this.boardSelector.value = selection;
				await this.loadCards();
			} catch (error) {
				this.reportError(error);
			}
		}
		async loadCards(refreshCatalog = false) {
			const boardId = this.currentBoardId;
			const sequence = ++this.loadSequence;
			if (boardId && this.catalogBoardId !== boardId) {
				await this.loadCatalog(boardId, refreshCatalog);
				if (sequence !== this.loadSequence) return;
			}
			this.syncViewControls();
			if (!boardId) {
				this.cards = [];
				this.render();
				this.setStatus("No board available.");
				return;
			}
			try {
				this.setStatus("Loading...");
				const board = this.currentBoard;
				const filter = buildFilterTree(this.filterBar.getChips(), board === void 0 ? null : board.fullTextFieldNames);
				const view = this.currentView;
				const cards = await getCards(boardId, filter, view.cardLimit, view.newestFirst);
				if (sequence !== this.loadSequence) return;
				this.cards = cards;
				this.render();
				let statusText = cards.length + " cards";
				if (cards.length >= view.cardLimit) statusText += view.newestFirst ? " (limit reached - newest shown)" : " (limit reached - oldest shown)";
				if (filter !== null) statusText += " (filtered)";
				this.setStatus(statusText);
			} catch (error) {
				if (sequence === this.loadSequence) this.reportError(error);
			}
		}
		/**
		* Loads the catalogs (known areas / persons / tags / types) and the color rules of the board.
		* The catalog is optional - if it cannot be loaded the board works with the values of its cards.
		*/
		async loadCatalog(boardId, refresh) {
			try {
				setCatalog(await getBoardCatalog(boardId, refresh));
			} catch (error) {
				console.warn("Loading the catalog of board '" + boardId + "' failed.", error);
				setCatalog(null);
			}
			this.catalogBoardId = boardId;
		}
		syncViewControls() {
			const board = this.currentBoard;
			this.readOnlyBadge.hidden = !(board && board.isReadOnly);
			const view = this.currentView;
			setFieldDefinitions(board === void 0 ? [] : board.fields);
			this.filterBar.setFields(getFilterableFields(board === void 0 ? [] : board.fields, (fieldName) => this.getKnownValues(fieldName)));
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
			if (!isDimensionAvailable(view.secondLevel)) view.secondLevel = "none";
			if (!isDimensionAvailable(view.groupBy)) view.groupBy = "none";
			this.columnsSelector.value = view.columns;
			this.secondLevelSelector.value = view.secondLevel;
			this.groupBySelector.value = view.groupBy;
			this.crossColumnSwitch.checked = view.groupingMode === "crossColumn";
			this.crossColumnSwitch.disabled = view.groupBy === "none";
			this.crossColumnField.classList.toggle("disabled", view.groupBy === "none");
			const limitText = String(view.cardLimit);
			let limitKnown = false;
			for (const option of Array.from(this.cardLimitSelector.options)) if (option.value === limitText) limitKnown = true;
			if (!limitKnown) {
				const option = document.createElement("option");
				option.value = limitText;
				option.textContent = limitText;
				this.cardLimitSelector.appendChild(option);
			}
			this.cardLimitSelector.value = limitText;
			this.cardOrderSelector.value = view.newestFirst ? "newest" : "oldest";
		}
		render() {
			const board = this.currentBoard;
			const isReadOnly = board === void 0 || board.isReadOnly;
			if (this.currentBoardId) saveViewState(this.currentBoardId, this.currentView);
			if (this.mobileQuery.matches) {
				this.boardElement.classList.add("mobile");
				renderMobileBoard(this.boardElement, this.cards, this.currentView, {
					onViewChanged: () => this.render(),
					onCardDropped: null,
					onCardOpened: (card) => this.editCard(card),
					onTagClicked: (tag) => this.filterBar.addTagFilter(tag)
				}, this.mobileColumnIndex, (index) => {
					this.mobileColumnIndex = index;
				});
				return;
			}
			this.boardElement.classList.remove("mobile");
			renderBoard(this.boardElement, this.cards, this.currentView, {
				onViewChanged: () => this.render(),
				onCardDropped: isReadOnly ? null : (card, target) => this.moveCard(card, target),
				onCardOpened: (card) => this.editCard(card),
				onTagClicked: (tag) => this.filterBar.addTagFilter(tag),
				onTitleChanged: isReadOnly ? void 0 : (card, title) => this.updateCard(card, { Title: title }),
				onCardContextMenu: (card, event, startTitleEdit) => this.showCardMenu(card, event, startTitleEdit, isReadOnly)
			});
		}
		/**
		* Right-click menu of a card: edit title, open the editor and toggle tags (sub-menu with check marks).
		*/
		showCardMenu(card, event, startTitleEdit, isReadOnly) {
			const currentTags = new Set(card.tags || []);
			showContextMenu(event.clientX, event.clientY, () => {
				const items = [];
				items.push({
					label: "Edit title",
					disabled: isReadOnly || startTitleEdit === null,
					onClick: () => {
						if (startTitleEdit !== null) startTitleEdit();
					}
				});
				items.push({
					label: "Open...",
					onClick: () => this.editCard(card)
				});
				const knownTags = new Set(this.getKnownValues("Tags"));
				for (const tag of currentTags) knownTags.add(tag);
				const tagItems = Array.from(knownTags).sort((a, b) => a.localeCompare(b)).map((tag) => ({
					label: tag,
					checked: currentTags.has(tag),
					disabled: isReadOnly,
					keepOpen: true,
					onClick: () => {
						if (currentTags.has(tag)) currentTags.delete(tag);
						else currentTags.add(tag);
						this.updateCard(card, { Tags: Array.from(currentTags) });
					}
				}));
				if (tagItems.length === 0) tagItems.push({
					label: "(no tags known)",
					disabled: true
				});
				items.push({
					label: "Tags",
					children: tagItems
				});
				return items;
			});
		}
		/**
		* Saves a few fields of a card (inline edits) and reloads the board. Concurrent saves are serialized.
		*/
		updateCard(card, changedFields) {
			this.pendingUpdate = this.pendingUpdate.then(async () => {
				try {
					this.setStatus("Saving...");
					if (await tryUpdateCardFields(this.currentBoardId, card, changedFields) === null) throw new Error("The card '" + card.origin + " #" + card.originRelatedId + "' was not found (anymore).");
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
		getKnownValues(fieldName) {
			switch (fieldName) {
				case "ConcernArea": return this.collectDistinct((card) => normalizeArea(card.concernArea), getKnownValues(fieldName));
				case "AssignedTo": return this.collectDistinct((card) => card.assignedTo, getKnownPersons());
				case "ProgressState": return this.collectDistinct((card) => card.progressState, RootStates);
				case "Tags": {
					const values = new Set(getKnownValues(fieldName));
					for (const card of this.cards) for (const tag of card.tags || []) values.add(tag);
					return Array.from(values).sort((a, b) => a.localeCompare(b));
				}
				default: return getKnownValues(fieldName);
			}
		}
		collectDistinct(selector, initial) {
			const values = new Set(initial);
			for (const card of this.cards) {
				const value = selector(card);
				if (value) values.add(value);
			}
			return Array.from(values).sort((a, b) => a.localeCompare(b));
		}
		/**
		* Ensures that an area change which moves the card into another origin (composed boards) is enabled
		* and confirmed. Returns false if the user cancelled.
		*/
		async confirmOriginChange(card, newArea) {
			const board = this.currentBoard;
			if (board === void 0) return true;
			const sourceOrigin = findSourceOrigin(board, card.concernArea);
			const targetOrigin = findSourceOrigin(board, newArea);
			if (sourceOrigin === null || targetOrigin === null || sourceOrigin === targetOrigin) return true;
			if (!isTransitionAllowed(board, sourceOrigin, targetOrigin)) throw new Error("Moving cards from '" + sourceOrigin + "' to '" + targetOrigin + "' is not enabled for this board (the directed origin transition must be allowed in the backend).");
			return confirmDialog("Move card to another origin?", "The card '" + card.title + "' (" + card.origin + " #" + card.originRelatedId + ") will be MOVED from '" + sourceOrigin + "' to '" + targetOrigin + "'. It is created as a new item in the target and DELETED in the original source - its identity (Origin/Id) changes and links to the original item may break.", "Move card");
		}
		/**
		* Opens the card editor and saves the changed fields via 'TryUpdateEntityFields'.
		*/
		async editCard(card) {
			const board = this.currentBoard;
			const isReadOnly = board === void 0 || board.isReadOnly;
			try {
				const changedFields = await openCardEditor(card, {
					readOnly: isReadOnly,
					states: this.getKnownValues("ProgressState"),
					areas: this.getKnownValues("ConcernArea"),
					assignees: this.getKnownValues("AssignedTo"),
					tags: this.getKnownValues("Tags"),
					fields: getPromotedFields()
				});
				if (changedFields === null) return;
				if ("ConcernArea" in changedFields) {
					if (!await this.confirmOriginChange(card, String(changedFields["ConcernArea"]))) {
						this.setStatus("Change cancelled.");
						return;
					}
				}
				this.setStatus("Saving...");
				if (await tryUpdateCardFields(this.currentBoardId, card, changedFields) === null) throw new Error("The card '" + card.origin + " #" + card.originRelatedId + "' was not found (anymore).");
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
		async moveCard(card, target) {
			const board = this.currentBoard;
			const changedFields = {};
			const pending = Object.assign({}, card);
			const fieldChanges = {};
			try {
				for (const assignment of target.assignments) applyAssignment(pending, assignment, board, fieldChanges);
				for (const assignment of target.assignments) if (assignment.dimension !== "none" && assignment.dimension !== "origin" && !assignment.subtree && getDimensionValue(pending, assignment.dimension) !== assignment.value) throw new Error("The target contradicts itself: '" + getDimensionLabel(assignment.dimension) + "' cannot be '" + assignment.value + "' here.");
				for (const fieldName of Object.keys(fieldChanges)) changedFields[fieldName] = fieldChanges[fieldName];
				if (pending.progressState !== card.progressState) changedFields["ProgressState"] = pending.progressState;
				if (normalizeArea(pending.concernArea) !== normalizeArea(card.concernArea)) changedFields["ConcernArea"] = pending.concernArea;
				if (pending.assignedTo !== card.assignedTo) changedFields["AssignedTo"] = pending.assignedTo;
				if ("ConcernArea" in changedFields) {
					if (!await this.confirmOriginChange(card, pending.concernArea)) {
						this.render();
						this.setStatus("Move cancelled.");
						return;
					}
				}
				const priority = calculatePriority(target);
				if (priority !== null && priority !== Number(card.manualReorderedPriority)) changedFields["ManualReorderedPriority"] = priority;
				if (Object.keys(changedFields).length === 0) return;
				this.setStatus("Saving...");
				if (await tryUpdateCardFields(this.currentBoardId, card, changedFields) === null) throw new Error("The card '" + card.origin + " #" + card.originRelatedId + "' was not found (anymore).");
				await this.loadCards();
				this.setStatus("Updated: " + Object.keys(changedFields).join(", "));
			} catch (error) {
				this.reportError(error);
				this.render();
			}
		}
		setStatus(text) {
			this.statusElement.textContent = text;
			this.statusElement.classList.remove("error");
		}
		reportError(error) {
			const message = error instanceof Error ? error.message : String(error);
			this.statusElement.textContent = "Error: " + message;
			this.statusElement.classList.add("error");
		}
	};
	var appRoot = document.getElementById("app");
	if (appRoot === null) {
		appRoot = document.createElement("div");
		appRoot.id = "app";
		document.body.appendChild(appRoot);
	}
	new BoardApp(appRoot).start();
})();
