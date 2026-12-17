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
	/**
	* Creates the layout entry of a newly promoted field: shown in the details, but not on the card.
	*/
	function createFieldLayoutEntry(fieldName) {
		return {
			fieldName,
			showInColumns: true,
			showInDetails: true,
			showOnCard: false,
			autoHide: false
		};
	}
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
	/**
	* GitHub: the repositories visible to the token of the given (unsaved) settings (incl. private ones).
	*/
	async function getGitHubRepositories(configuration) {
		return await invokeUjmw(configurationServiceUrl, "GetGitHubRepositories", { configuration }) || [];
	}
	/**
	* Trello: the url of the authorization page for the API key of the given (unsaved) settings. Without 'returnUrl'
	* Trello shows the token to be copied; with 'returnUrl' (needs an 'Allowed origin') it redirects to it with '#token=...'.
	*/
	async function getTrelloAuthorizeUrl(configuration, returnUrl) {
		return await invokeUjmw(configurationServiceUrl, "GetTrelloAuthorizeUrl", {
			configuration,
			returnUrl
		});
	}
	/**
	* Trello: verifies API key and token of the given (unsaved) settings (no board required).
	*/
	async function checkTrelloCredentials(configuration) {
		const result = await invokeUjmw(configurationServiceUrl, "CheckTrelloCredentials", { configuration });
		result.hints = result.hints || [];
		result.boards = result.boards || [];
		return result;
	}
	/**
	* The available work item classes of the given (unsaved) settings - stable per board; multi-source boards: the union
	* of the selected source boards without the classes hidden there.
	*/
	async function getWorkItemClasses(configuration) {
		return await invokeUjmw(configurationServiceUrl, "GetWorkItemClasses", { configuration }) || [];
	}
	async function getConnectorConfigurations() {
		return await invokeUjmw(configurationServiceUrl, "GetConnectorConfigurations", {}) || [];
	}
	/**
	* Validates an unsaved routing table on the server (nothing is saved).
	*/
	async function validateRoutingDefinition(routingDefinition, sourceBoardIds) {
		const result = await invokeUjmw(configurationServiceUrl, "ValidateRoutingDefinition", {
			routingDefinition,
			sourceBoardIds
		});
		if (!result) return {
			errors: [],
			warnings: []
		};
		return {
			errors: result.errors || [],
			warnings: result.warnings || []
		};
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
	async function moveConnectorConfiguration(boardId, direction) {
		return await invokeUjmw(configurationServiceUrl, "MoveConnectorConfiguration", {
			boardId,
			direction
		}) === true;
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
	/** The virtual board field whose values (board columns) are stored by the board itself (BoardMetadataStore). */
	var BoardRoutingFieldName = "Board.RoutingKey";
	/**
	* IBoardManagementService.AddRoutingKey(): adds an (empty) board column. Returns false if it already exists.
	*/
	async function addRoutingKey(boardId, routingKey) {
		return await invokeUjmw(managementServiceUrl, "AddRoutingKey", {
			boardId,
			routingKey
		}) === true;
	}
	/**
	* IBoardManagementService.RemoveRoutingKey(): removes the placeholder of a board column (it disappears once it is empty).
	*/
	async function removeRoutingKey(boardId, routingKey) {
		return await invokeUjmw(managementServiceUrl, "RemoveRoutingKey", {
			boardId,
			routingKey
		}) === true;
	}
	/**
	* IBoardManagementService.RenameRoutingKey(): renames a board column (including the assignments of its cards).
	*/
	async function renameRoutingKey(boardId, oldRoutingKey, newRoutingKey) {
		return await invokeUjmw(managementServiceUrl, "RenameRoutingKey", {
			boardId,
			oldRoutingKey,
			newRoutingKey
		}) || 0;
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
	* IWorkItemRepository.TryAddEntity() of the given board. The connector assigns the key of the new card.
	* Returns the key of the new card (null, if the card could not be added).
	*/
	async function addCard(boardId, card) {
		return await invokeUjmw(getWorkItemServiceUrl(boardId), "TryAddEntity", { entity: card });
	}
	async function validateCard(boardId, card, isNew) {
		const result = await invokeUjmw(getWorkItemServiceUrl(boardId), "Validate", {
			item: card,
			isNew
		});
		if (result === null || !result.messages) return [];
		return result.messages.filter((message) => message.severity === "Error").map((message) => ({
			fieldName: message.fieldName,
			message: message.message
		}));
	}
	/**
	* IWorkItemRepository.GetDiscussionCapabilities() of the given board.
	*/
	async function getDiscussionCapabilities(boardId) {
		const capabilities = await invokeUjmw(getWorkItemServiceUrl(boardId), "GetDiscussionCapabilities", {});
		if (capabilities === null) return {
			canReadComments: false,
			canAddComments: false,
			preferredTextMimetype: "text/plain",
			acceptedTextMimetypes: ["text/plain"],
			maxCommentLength: 0
		};
		return capabilities;
	}
	/**
	* IWorkItemRepository.GetComments(): the discussion of the card (oldest first). Errors are thrown - an empty
	* array always means 'no comments'.
	*/
	async function getComments(boardId, card) {
		const comments = await invokeUjmw(getWorkItemServiceUrl(boardId), "GetComments", { key: {
			origin: card.origin,
			originRelatedId: card.originRelatedId
		} });
		if (comments === null) throw new Error("The discussion of '" + card.origin + " #" + card.originRelatedId + "' could not be loaded (no result).");
		return comments;
	}
	/**
	* IWorkItemRepository.AddComment(): appends a comment (never retried automatically - see the epic, DS-5).
	*/
	async function addComment(boardId, card, text, textMimetype) {
		return await invokeUjmw(getWorkItemServiceUrl(boardId), "AddComment", {
			key: {
				origin: card.origin,
				originRelatedId: card.originRelatedId
			},
			text,
			textMimetype
		});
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
	/**
	* The universal (standard) fields of every card within the field layout (reserved names, see BoardStandardFields).
	*/
	var StandardFields = {
		state: "$State",
		workItemType: "$WorkItemType",
		area: "$Area",
		assignedTo: "$AssignedTo",
		origin: "$Origin",
		tags: "$Tags"
	};
	var StandardFieldNames = [
		StandardFields.state,
		StandardFields.workItemType,
		StandardFields.area,
		StandardFields.assignedTo,
		StandardFields.origin,
		StandardFields.tags
	];
	var StandardFieldLabels = {
		"$State": "State",
		"$WorkItemType": "Work item type",
		"$Area": "Area",
		"$AssignedTo": "Assigned to",
		"$Origin": "Origin",
		"$Tags": "Tags"
	};
	function isStandardFieldName(fieldName) {
		return fieldName.indexOf("$") === 0;
	}
	/** True, if the standard field can be used as column / group dimension (all except the tags). */
	function isStandardFieldGroupable(fieldName) {
		return fieldName.toLowerCase() !== StandardFields.tags.toLowerCase();
	}
	/**
	* The default layout entry of a standard field (the state is not shown on the card by default - the column shows it).
	*/
	function createStandardFieldLayoutEntry(fieldName) {
		const onCard = fieldName === StandardFields.workItemType || fieldName === StandardFields.area || fieldName === StandardFields.assignedTo || fieldName === StandardFields.tags;
		return {
			fieldName,
			showInColumns: isStandardFieldGroupable(fieldName),
			showInDetails: true,
			showOnCard: onCard,
			autoHide: false
		};
	}
	/**
	* Completes a layout with the (fixed) standard fields: missing ones are inserted at the top, the fixed flags are enforced.
	*/
	function completeFieldLayout(layout) {
		const result = [];
		const seen = /* @__PURE__ */ new Set();
		for (const entry of layout || []) {
			if (!entry || !entry.fieldName) continue;
			let fieldName = entry.fieldName.trim();
			if (isStandardFieldName(fieldName)) {
				const known = StandardFieldNames.find((candidate) => candidate.toLowerCase() === fieldName.toLowerCase());
				if (known === void 0) continue;
				fieldName = known;
			}
			if (seen.has(fieldName.toLowerCase())) continue;
			seen.add(fieldName.toLowerCase());
			const copy = {
				...entry,
				fieldName
			};
			if (isStandardFieldName(fieldName)) {
				copy.showInColumns = isStandardFieldGroupable(fieldName);
				copy.showInDetails = true;
			}
			if (!copy.showInColumns || !copy.showOnCard) copy.autoHide = false;
			result.push(copy);
		}
		const missing = [];
		for (const fieldName of StandardFieldNames) if (!seen.has(fieldName.toLowerCase())) missing.push(createStandardFieldLayoutEntry(fieldName));
		return missing.concat(result);
	}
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
	/**
	* The key of a hidden column: per dimension (field) and value - independent of the position within the column tree.
	*/
	function getHiddenColumnKey(dimension, value) {
		return dimension + "=" + value;
	}
	var UnassignedLabel = "(unassigned)";
	var DimensionLabels = {
		none: "(none)",
		status: "State (incl. sub-states)",
		statusCategory: "State",
		workItemType: "Work item type",
		areaRoot: "Area root (source)",
		area: "Area (tree)",
		assignedTo: "Assigned to",
		origin: "Origin"
	};
	/** The first column level always needs a dimension ('none' is not offered). */
	var ColumnDimensionLabels = {
		status: "State (incl. sub-states)",
		statusCategory: "State",
		workItemType: "Work item type",
		areaRoot: "Area root (source)",
		area: "Area (tree)",
		assignedTo: "Assigned to",
		origin: "Origin"
	};
	/** The additional fields of the current board (set when the board changes). */
	var currentFields = [];
	/** The complete field layout of the current board (standard fields + promoted fields, ordered). */
	var currentLayout = completeFieldLayout([]);
	function setFieldDefinitions(fields) {
		currentFields = (fields || []).filter((field) => field && field.fieldName);
	}
	function setFieldLayout(layout) {
		currentLayout = completeFieldLayout(layout);
	}
	/** The built-in dimensions which represent a standard field. */
	var StandardFieldDimensions = {
		"$State": ["status", "statusCategory"],
		"$WorkItemType": ["workItemType"],
		"$Area": ["areaRoot", "area"],
		"$AssignedTo": ["assignedTo"],
		"$Origin": ["origin"],
		"$Tags": []
	};
	/**
	* The selectable dimensions in layout order: built-in dimensions of the standard fields and groupable promoted fields
	* (promoted fields without layout entry follow at the end).
	*/
	function getOrderedDimensions() {
		const result = [];
		const usedFields = /* @__PURE__ */ new Set();
		const groupable = getGroupableFields();
		for (const entry of currentLayout) {
			if (isStandardFieldName(entry.fieldName)) {
				for (const dimension of StandardFieldDimensions[entry.fieldName] || []) result.push(dimension);
				continue;
			}
			const field = groupable.find((candidate) => candidate.fieldName.toLowerCase() === entry.fieldName.toLowerCase());
			if (field !== void 0) {
				usedFields.add(field.fieldName.toLowerCase());
				result.push(toFieldDimension(field.fieldName));
			}
		}
		for (const field of groupable) if (!usedFields.has(field.fieldName.toLowerCase())) result.push(toFieldDimension(field.fieldName));
		return result;
	}
	/** The standard fields (reserved layout names) which are shown on the cards of the view, in layout order. */
	function getCardStandardFields(view) {
		return currentLayout.filter((entry) => isStandardFieldName(entry.fieldName) && isStandardFieldOnCard(entry.fieldName, view)).map((entry) => entry.fieldName);
	}
	/**
	* True, if the standard field is shown on the cards of the view
	* while one of their dimensions is used as column / sub-column / group dimension).
	*/
	function isStandardFieldOnCard(fieldName, view) {
		const entry = currentLayout.find((candidate) => candidate.fieldName === fieldName);
		if (entry === void 0 || !entry.showOnCard) return false;
		if (entry.autoHide && entry.showInColumns) {
			for (const dimension of StandardFieldDimensions[fieldName] || []) if (view.columns === dimension || view.secondLevel === dimension || view.groupBy === dimension) return false;
		}
		return true;
	}
	/** The additional fields of the current board which were promoted to "real" UI fields (per connector configuration). */
	function getPromotedFields() {
		return currentFields.filter((field) => field.isPromoted).sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
	}
	/** The promoted additional fields of the current board which can be used as dimension. */
	function getGroupableFields() {
		return getPromotedFields().filter((field) => field.isGroupable && field.showInColumns !== false);
	}
	/** The promoted fields which are shown in the card details (missing flag = shown, the default of new fields). */
	function getDetailFields() {
		return getPromotedFields().filter((field) => field.showInDetails !== false);
	}
	/**
	* The promoted fields which are shown on the cards (missing flag = not shown, the default of new fields).
	* Auto-hide fields are omitted while they are used as column / sub-column / group dimension of the view.
	*/
	function getCardFields(view) {
		return getPromotedFields().filter((field) => {
			if (field.showOnCard !== true) return false;
			if (field.autoHide === true && field.showInColumns !== false) {
				const dimension = toFieldDimension(field.fieldName);
				if (view.columns === dimension || view.secondLevel === dimension || view.groupBy === dimension) return false;
			}
			return true;
		});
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
		return field !== void 0 && field.isPromoted && field.isGroupable && field.showInColumns !== false;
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
			newestFirst: true,
			hiddenColumns: /* @__PURE__ */ new Set(),
			showHiddenColumns: false,
			emptyValueLabels: {}
		};
	}
	/**
	* True when a dimension value represents an empty, unknown, or unassigned value.
	*/
	function isEmptyDimensionValue(dimension, value) {
		if (isFieldDimension(dimension)) return value === EmptyFieldLabel;
		if (dimension === "assignedTo") return value === UnassignedLabel;
		if (dimension === "area" || dimension === "areaRoot") return value === "/";
		return (dimension === "workItemType" || dimension === "origin") && value === "(none)";
	}
	/**
	* The text which is displayed for a column / group value (e.g. 'Working.Signed-Off' -> 'Signed-Off').
	*/
	function formatDimensionValue(dimension, value, view) {
		if (isEmptyDimensionValue(dimension, value)) {
			const customLabel = view === void 0 ? void 0 : view.emptyValueLabels[dimension];
			if (customLabel !== void 0 && customLabel.trim().length > 0) return customLabel;
		}
		if (dimension === "status") return getSubStateLabel(value);
		if (dimension === "area" || dimension === "areaRoot") {
			const trimmed = value.replace(/^\/+/, "");
			return trimmed.length > 0 ? trimmed : "(no area)";
		}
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
				version: 3,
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
				columnOrders: view.columnOrders,
				hiddenColumns: Array.from(view.hiddenColumns),
				showHiddenColumns: view.showHiddenColumns,
				emptyValueLabels: view.emptyValueLabels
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
			view.hiddenColumns = readSet(stored["hiddenColumns"]);
			view.showHiddenColumns = stored["showHiddenColumns"] === true;
			const emptyValueLabels = stored["emptyValueLabels"];
			if (emptyValueLabels !== null && typeof emptyValueLabels === "object" && !Array.isArray(emptyValueLabels)) {
				for (const [dimension, label] of Object.entries(emptyValueLabels)) if (typeof label === "string" && label.trim().length > 0) view.emptyValueLabels[migrateDimension(dimension, version)] = label.trim();
			}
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
	* Moves a displayed column value to the requested index and preserves previously ordered hidden values.
	*/
	function moveColumnTo(view, dimension, displayedValues, value, targetIndex) {
		const values = displayedValues.slice();
		const currentIndex = values.indexOf(value);
		if (currentIndex < 0 || targetIndex < 0 || targetIndex >= values.length || currentIndex === targetIndex) return;
		values.splice(currentIndex, 1);
		values.splice(targetIndex, 0, value);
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
	/**
	* The color of tags without a configured color (identical to BoardCatalogBuilder.DefaultTagColor on the server).
	*/
	var DefaultTagColor = "#94a3b8";
	function getTagColor(tag) {
		const color = tagColors.get(tag.toLowerCase());
		if (color !== void 0) return color;
		return DefaultTagColor;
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
			areaExpanded: null,
			hidden: view.hiddenColumns.has(getHiddenColumnKey(assignment.dimension, assignment.value)),
			isEmptyValue: isEmptyDimensionValue(assignment.dimension, assignment.value)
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
			const label = parentPath === "/" ? formatDimensionValue("area", parentPath, context.view) : "(direct)";
			result.push(createNode(context, dimensionIndex, parent, keyPrefix + "area=" + parentPath + "!", label, {
				dimension: "area",
				value: parentPath,
				subtree: false
			}, direct, depth, null));
		}
		for (const childPath of Array.from(childCards.keys()).sort((a, b) => a.localeCompare(b))) {
			const nodeCards = childCards.get(childPath);
			const hasSubAreas = nodeCards.some((card) => normalizeArea(card.concernArea) !== childPath);
			const label = childPath.substring(childPath.lastIndexOf("/") + 1);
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
			const node = createNode(context, dimensionIndex, parent, keyPrefix + dimension + "=" + value, formatDimensionValue(dimension, value, context.view), {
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
		const nodes = buildLevel({
			dimensions,
			view
		}, 0, null, cards, 0);
		if (view.showHiddenColumns) return nodes;
		return removeHiddenNodes(nodes);
	}
	/**
	* Removes the permanently hidden columns (a parent whose children are all hidden disappears as well).
	*/
	function removeHiddenNodes(nodes) {
		const result = [];
		for (const node of nodes) {
			if (node.hidden) continue;
			if (node.children.length > 0) {
				node.children = removeHiddenNodes(node.children);
				if (node.children.length === 0) continue;
			}
			result.push(node);
		}
		return result;
	}
	/**
	* Counts the permanently hidden columns within the (unfiltered) tree of the view.
	*/
	function countHiddenColumns(cards, view) {
		const dimensions = [view.columns];
		if (view.secondLevel !== "none" && view.secondLevel !== view.columns) dimensions.push(view.secondLevel);
		const count = (nodes) => {
			let total = 0;
			for (const node of nodes) {
				if (node.hidden) total++;
				total += count(node.children);
			}
			return total;
		};
		return count(buildLevel({
			dimensions,
			view
		}, 0, null, cards, 0));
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
		} else if (dropIndicator.parentElement !== container) {
			const bottomStrip = container.querySelector(":scope > .new-card-strip.bottom");
			if (bottomStrip !== null) container.insertBefore(dropIndicator, bottomStrip);
			else container.appendChild(dropIndicator);
		}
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
	var PendingStateTexts = {
		sending: "Creating the card...",
		syncing: "Created - waiting for the synchronization...",
		offline: "Not reachable - the card is sent again automatically (click: try now)",
		failed: "The card could not be created (click: try again / discard)"
	};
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
	/**
	* Appends one standard field (reserved layout name) to a card.
	*/
	function appendStandardField(element, card, standardField, callbacks, showEmptyFields) {
		switch (standardField) {
			case StandardFields.state: {
				const meta = createElement$2("div", "card-meta");
				const rootState = getRootState(card.progressState);
				meta.appendChild(createElement$2("span", "state-badge state-" + rootState.toLowerCase(), getSubStateLabel(card.progressState)));
				element.appendChild(meta);
				return;
			}
			case StandardFields.workItemType: return;
			case StandardFields.area:
				element.appendChild(createElement$2("div", "card-area", card.concernArea || "/"));
				return;
			case StandardFields.assignedTo: {
				if (!card.assignedTo && !showEmptyFields) return;
				const assignee = createElement$2("div", "card-assignee", card.assignedTo || "(empty)");
				if (!card.assignedTo) assignee.classList.add("card-field-empty");
				makeStandardFieldEditable(assignee, card, standardField, card.assignedTo || "", "Assigned to", true, callbacks);
				element.appendChild(assignee);
				return;
			}
			case StandardFields.origin:
				if (card.origin) element.appendChild(createElement$2("div", "card-origin", card.origin));
				return;
			case StandardFields.tags:
				if (card.tags && card.tags.length > 0) {
					const tags = createElement$2("div", "card-tags");
					for (const tag of card.tags) tags.appendChild(createTagElement(tag, callbacks.onTagClicked));
					element.appendChild(tags);
				}
				return;
		}
	}
	/** Inline editing on the card: allowed values, booleans and simple text / number fields. */
	function isInlineEditable(field) {
		if (field.allowedValues && field.allowedValues.length > 0) return true;
		const type = (field.fieldType || "").toLowerCase();
		return type === "string" || type === "integer" || type === "double" || type === "boolean";
	}
	/**
	* Makes a standard field on a card editable (click opens a menu of the known values), if the board offers
	* values for it. 'allowEmpty' adds an entry which clears the field (e.g. unassign).
	*/
	function makeStandardFieldEditable(valueElement, card, standardField, currentText, label, allowEmpty, callbacks) {
		const getOptions = callbacks.getStandardFieldOptions;
		const onChanged = callbacks.onStandardFieldChanged;
		if (getOptions === void 0 || onChanged === void 0) return;
		const options = getOptions(card, standardField);
		if (options === null) return;
		attachValueMenu(valueElement, label, currentText, options, allowEmpty, true, (value) => onChanged(card, standardField, value));
	}
	/**
	* Makes a value on a card clickable: the click opens a menu with the given values (current value checked),
	* optionally an entry clearing the value and an entry for entering another value. The click does not open the card.
	*/
	function attachValueMenu(valueElement, label, currentText, values, allowEmpty, allowOther, onSelected) {
		valueElement.classList.add("card-inline-editable");
		valueElement.title = "Change '" + label + "'";
		valueElement.addEventListener("mousedown", (event) => event.stopPropagation());
		valueElement.addEventListener("click", (event) => {
			event.stopPropagation();
			const select = (value) => {
				if (value !== currentText) onSelected(value);
			};
			const rect = valueElement.getBoundingClientRect();
			showContextMenu(rect.left, rect.bottom, () => {
				const items = [];
				if (allowEmpty) items.push({
					label: EmptyFieldLabel,
					checked: currentText.length === 0,
					onClick: () => select("")
				});
				const offered = values.slice();
				if (currentText.length > 0 && offered.indexOf(currentText) < 0) offered.unshift(currentText);
				for (const value of offered) items.push({
					label: value,
					checked: value === currentText,
					onClick: () => select(value)
				});
				if (allowOther) items.push({
					label: "Other...",
					onClick: () => {
						const entered = window.prompt(label, currentText);
						if (entered !== null) select(entered.trim());
					}
				});
				return items;
			});
		});
	}
	/**
	* Makes a free text / number value on a card editable: the click replaces it with an input
	* (Enter / leaving commits, Escape cancels). The card is not draggable while editing, otherwise the mouse
	* could not place the cursor or select text within the input.
	*/
	function attachTextEditor(cardElement, valueElement, label, currentText, inputType, draggable, onCommit) {
		valueElement.classList.add("card-inline-editable");
		valueElement.title = "Edit '" + label + "'";
		valueElement.addEventListener("mousedown", (event) => event.stopPropagation());
		valueElement.addEventListener("click", (event) => {
			event.stopPropagation();
			if (cardElement.classList.contains("editing")) return;
			const input = document.createElement("input");
			input.className = "card-field-input";
			input.type = inputType;
			if (inputType === "number") input.step = "any";
			input.value = currentText;
			input.setAttribute("aria-label", label);
			let finished = false;
			const finish = (commit) => {
				if (finished) return;
				finished = true;
				const newText = input.value.trim();
				cardElement.classList.remove("editing");
				cardElement.draggable = draggable;
				if (input.parentElement !== null) input.parentElement.replaceChild(valueElement, input);
				if (commit && newText !== currentText) onCommit(newText);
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
	function createInlineFieldValue(cardElement, card, field, value, text, callbacks) {
		const valueElement = createElement$2("span", "card-field-value", text);
		const onFieldChanged = callbacks.onFieldChanged;
		if (onFieldChanged === void 0 || !field.isWritable || !isInlineEditable(field)) return valueElement;
		let currentText = "";
		if (value !== null && value !== void 0) currentText = String(value);
		const label = field.label || field.fieldName;
		const commit = (newValue) => onFieldChanged(card, field, newValue);
		const type = (field.fieldType || "").toLowerCase();
		if (field.allowedValues && field.allowedValues.length > 0) attachValueMenu(valueElement, label, currentText, field.allowedValues, true, false, commit);
		else if (type === "boolean") attachValueMenu(valueElement, label, currentText, ["true", "false"], false, false, commit);
		else {
			let inputType = "text";
			if (type === "integer" || type === "double") inputType = "number";
			attachTextEditor(cardElement, valueElement, label, currentText, inputType, callbacks.onCardDropped !== null, commit);
		}
		return valueElement;
	}
	/**
	* Cards whose empty on-card fields are currently revealed (temporary UI state, survives re-renders of the board).
	*/
	var expandedCardKeys = /* @__PURE__ */ new Set();
	/**
	* The key of a card within the expansion state.
	*/
	function getCardExpansionKey(card) {
		return (card.origin || "") + "|" + (card.originRelatedId || "");
	}
	/**
	* Appends the '...' toggle at the bottom edge of a card which temporarily reveals the empty on-card fields
	* (e.g. to fill them inline). Only rendered if the card has empty on-card fields.
	*/
	function appendEmptyFieldsToggle(element, card, standardFields, callbacks) {
		const cardFields = callbacks.cardFields || [];
		let emptyFieldCount = 0;
		if (standardFields.indexOf(StandardFields.assignedTo) >= 0 && !card.assignedTo) emptyFieldCount++;
		for (const field of cardFields) {
			const text = formatFieldValue(readCardField(card, field.fieldName));
			if (text === "(empty)" || text.length === 0) emptyFieldCount++;
		}
		if (emptyFieldCount === 0) return;
		const cardKey = getCardExpansionKey(card);
		const toggle = createElement$2("button", "card-more-fields");
		toggle.setAttribute("type", "button");
		if (expandedCardKeys.has(cardKey)) {
			toggle.textContent = "▴";
			toggle.title = "Hide the empty fields";
		} else {
			toggle.textContent = "…";
			toggle.title = "Show the empty fields (" + String(emptyFieldCount) + ")";
		}
		toggle.addEventListener("mousedown", (event) => event.stopPropagation());
		toggle.addEventListener("click", (event) => {
			event.stopPropagation();
			if (expandedCardKeys.has(cardKey)) expandedCardKeys.delete(cardKey);
			else expandedCardKeys.add(cardKey);
			element.replaceWith(createCard(card, callbacks));
		});
		element.appendChild(toggle);
	}
	function createCard(card, originalCallbacks) {
		const element = createElement$2("article", "card");
		element.style.borderLeftColor = getCardColor(card);
		element.title = "Priority: " + String(card.manualReorderedPriority);
		let callbacks = originalCallbacks;
		if (card.clientSyncState) {
			element.classList.add("card-sync", "card-sync-" + card.clientSyncState);
			element.title = PendingStateTexts[card.clientSyncState] + (card.clientSyncError ? "\n" + card.clientSyncError : "");
			callbacks = {
				...originalCallbacks,
				onCardDropped: null,
				onTitleChanged: originalCallbacks.onPendingTitleChanged,
				onCardContextMenu: void 0,
				onFieldChanged: void 0,
				onStandardFieldChanged: void 0
			};
		}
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
		const standardFields = callbacks.cardStandardFields || [
			StandardFields.state,
			StandardFields.workItemType,
			StandardFields.area,
			StandardFields.assignedTo,
			StandardFields.tags
		];
		if (standardFields.indexOf(StandardFields.workItemType) < 0) for (const classElement of Array.from(element.querySelectorAll(".card-class"))) classElement.remove();
		const showEmptyFields = expandedCardKeys.has(getCardExpansionKey(card));
		for (const standardField of standardFields) appendStandardField(element, card, standardField, callbacks, showEmptyFields);
		const cardFields = callbacks.cardFields || [];
		if (cardFields.length > 0) {
			const fieldList = createElement$2("div", "card-fields");
			for (const field of cardFields) {
				const value = readCardField(card, field.fieldName);
				let text = formatFieldValue(value);
				const isEmpty = text === "(empty)" || text.length === 0;
				if (isEmpty && !showEmptyFields) continue;
				const line = createElement$2("div", "card-field");
				if (isEmpty) {
					line.classList.add("card-field-empty");
					text = EmptyFieldLabel;
				}
				line.appendChild(createElement$2("span", "card-field-label", (field.label || field.fieldName) + ": "));
				line.appendChild(createInlineFieldValue(element, card, field, value, text, callbacks));
				line.title = field.fieldName;
				fieldList.appendChild(line);
			}
			if (fieldList.childElementCount > 0) element.appendChild(fieldList);
		}
		appendEmptyFieldsToggle(element, card, standardFields, callbacks);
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
				const boardGrid = element.closest(".board-grid, .mobile-board");
				if (boardGrid !== null) boardGrid.classList.add("dragging-card");
				window.setTimeout(() => element.classList.add("dragging"), 0);
			});
			element.addEventListener("dragend", () => {
				element.classList.remove("dragging");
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
	/**
	* Surrounds the content of a column cell with the 'new card' strips (top and bottom); does nothing for read-only boards.
	* An empty column only gets one strip (top and bottom would be the same position).
	*/
	function addNewCardStrips(cell, assignments, zoneCards, callbacks) {
		const onCreateCard = callbacks.onCreateCard;
		if (onCreateCard === void 0) return;
		if (zoneCards.length === 0) {
			cell.prepend(createNewCardStrip("single", () => onCreateCard(assignments, zoneCards, true)));
			return;
		}
		cell.prepend(createNewCardStrip("top", () => onCreateCard(assignments, zoneCards, true)));
		cell.appendChild(createNewCardStrip("bottom", () => onCreateCard(assignments, zoneCards, false)));
	}
	function createNewCardStrip(position, onClick) {
		const strip = createElement$2("button", "new-card-strip " + position, "+ New card");
		strip.type = "button";
		if (position === "top") strip.title = "Create a new card at the top of this column";
		else if (position === "bottom") strip.title = "Create a new card at the bottom of this column";
		else strip.title = "Create a new card in this column";
		strip.addEventListener("click", (event) => {
			event.stopPropagation();
			onClick();
		});
		return strip;
	}
	function createCell(leaf, column, row) {
		const cell = createElement$2("div", leaf.collapsed ? "cell collapsed" : "cell");
		if (isHiddenLeaf(leaf)) cell.classList.add("hidden-column");
		cell.style.gridColumn = String(column);
		cell.style.gridRow = String(row);
		return cell;
	}
	/** True, if the leaf (or one of its parents) is a permanently hidden column (only rendered with 'show hidden columns'). */
	function isHiddenLeaf(leaf) {
		return leaf.hidden || hiddenAncestorKeys.has(leaf.key);
	}
	/** Keys of the leaves below a hidden parent column (filled while rendering the headers). */
	var hiddenAncestorKeys = /* @__PURE__ */ new Set();
	function markHiddenDescendants(node) {
		for (const child of node.children) {
			hiddenAncestorKeys.add(child.key);
			markHiddenDescendants(child);
		}
	}
	function getGroupValues(cards, dimension, callbacks) {
		const values = getDistinctValues(cards, dimension);
		if (callbacks.getGroupValues !== void 0) {
			for (const value of callbacks.getGroupValues(dimension)) if (values.indexOf(value) < 0) values.push(value);
		}
		return values;
	}
	function renderWithinColumnGroups(cell, leaf, view, callbacks) {
		for (const group of getGroupValues(leaf.cards, view.groupBy, callbacks)) {
			const groupKey = "within|" + leaf.key + "|" + group;
			const groupCards = leaf.cards.filter((card) => getDimensionValue(card, view.groupBy) === group);
			const collapsed = view.collapsedGroups.has(groupKey);
			const section = createElement$2("section", groupCards.length === 0 ? "group-section drop-only-group" : "group-section");
			const header = createElement$2("div", collapsed ? "group-header within collapsed" : "group-header within");
			if (isEmptyDimensionValue(view.groupBy, group)) header.classList.add("empty-value");
			header.appendChild(createElement$2("span", "group-chevron", collapsed ? "▸" : "▾"));
			header.appendChild(createElement$2("span", "group-title", formatDimensionValue(view.groupBy, group, view)));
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
		if (node.hidden || hiddenAncestorKeys.has(node.key)) header.classList.add("hidden-column");
		if (node.isEmptyValue) header.classList.add("empty-value");
		if (node.hidden) markHiddenDescendants(node);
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
		const isReorderable = siblings !== null && siblings.length > 1;
		header.addEventListener("contextmenu", (event) => {
			const items = [];
			if (siblings !== null && isReorderable) {
				const index = siblings.indexOf(node.value);
				items.push({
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
				}, {
					label: "Move column to first",
					disabled: index <= 0,
					onClick: () => {
						moveColumnTo(view, node.dimension, siblings, node.value, 0);
						callbacks.onViewChanged();
					}
				}, {
					label: "Move column to last",
					disabled: index < 0 || index >= siblings.length - 1,
					onClick: () => {
						moveColumnTo(view, node.dimension, siblings, node.value, siblings.length - 1);
						callbacks.onViewChanged();
					}
				});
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
				if (view.emptyValueLabels[node.dimension] !== void 0) items.push({
					label: "Reset unknown / unassigned label",
					onClick: () => {
						delete view.emptyValueLabels[node.dimension];
						callbacks.onViewChanged();
					}
				});
			}
			items.push({
				label: "Hide column",
				checked: node.hidden,
				onClick: () => {
					toggle(view.hiddenColumns, getHiddenColumnKey(node.dimension, node.value));
					callbacks.onViewChanged();
				}
			});
			if (callbacks.getColumnMenuItems !== void 0) for (const item of callbacks.getColumnMenuItems(node)) items.push(item);
			event.preventDefault();
			event.stopPropagation();
			showContextMenu(event.clientX, event.clientY, () => items);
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
		hiddenAncestorKeys.clear();
		appendHeaders(grid, columns, 1, maxDepth, view, callbacks);
		const onAddColumn = callbacks.onAddColumn;
		if (onAddColumn !== void 0) {
			grid.style.gridTemplateColumns += " auto";
			const addColumnButton = createElement$2("button", "add-column-button", "+");
			addColumnButton.type = "button";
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
				const groupHeader = createElement$2("div", "group-header cross");
				if (isDropOnly) groupHeader.classList.add("drop-only-group");
				if (collapsed) groupHeader.classList.add("collapsed");
				if (isEmptyDimensionValue(view.groupBy, group)) groupHeader.classList.add("empty-value");
				const groupStateKey = getStateColorKey(view.groupBy, group);
				if (groupStateKey !== null) groupHeader.classList.add("state-header-" + groupStateKey);
				groupHeader.appendChild(createElement$2("span", "group-chevron", collapsed ? "▸" : "▾"));
				groupHeader.appendChild(createElement$2("span", "group-title", formatDimensionValue(view.groupBy, group, view)));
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
						if (isDropOnly) cell.classList.add("drop-only-group");
						if (leaf.collapsed) cell.appendChild(createElement$2("div", cellCards.length > 0 ? "collapsed-count" : "collapsed-count empty", String(cellCards.length)));
						else {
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
					cell.appendChild(createElement$2("div", "collapsed-count", String(leaf.cards.length)));
					cell.appendChild(createElement$2("div", "collapsed-label", leaf.path));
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
		grid.style.gridTemplateRows = "repeat(" + (row - 2) + ", auto) 1fr";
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
			const grouped = view.groupBy !== "none";
			if (grouped) renderWithinColumnGroups(cell, leaf, view, callbacks);
			else appendCards(cell, leaf.cards, callbacks);
			if (leaf.cards.length === 0) cell.appendChild(createElement$2("div", "mobile-empty", "No cards"));
			addNewCardStrips(cell, leaf.assignments, leaf.cards, callbacks);
			makeDropZone(cell, cell, {
				assignments: leaf.assignments,
				cards: grouped ? null : leaf.cards
			}, callbacks);
			page.appendChild(cell);
			pages.appendChild(page);
			makeDropZone(tab, tab, {
				assignments: leaf.assignments,
				cards: null
			}, callbacks);
		});
		let edgeTimer = 0;
		let edgeDirection = 0;
		const clearEdgeTimer = () => {
			if (edgeTimer !== 0) window.clearTimeout(edgeTimer);
			edgeTimer = 0;
			edgeDirection = 0;
		};
		const pageArea = createElement$2("div", "mobile-page-area");
		const acceptDrag = (event) => {
			if (draggedCard === null || callbacks.onCardDropped === null) return;
			event.preventDefault();
			if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "move";
		};
		container.addEventListener("dragover", acceptDrag);
		container.addEventListener("dragenter", acceptDrag);
		pageArea.addEventListener("drop", (event) => {
			const onCardDropped = callbacks.onCardDropped;
			if (draggedCard === null || onCardDropped === null || pages.clientWidth === 0) return;
			event.preventDefault();
			const card = draggedCard;
			const leaf = leaves[Math.round(pages.scrollLeft / pages.clientWidth)];
			clearDropHighlights();
			if (leaf !== void 0) onCardDropped(card, {
				assignments: leaf.assignments,
				orderedCards: null,
				insertIndex: 0
			});
		});
		pageArea.addEventListener("dragover", (event) => {
			if (draggedCard === null || pages.clientWidth === 0) return;
			acceptDrag(event);
			const rect = pages.getBoundingClientRect();
			let direction = 0;
			if (event.clientX < rect.left + mobileEdgeWidth) direction = -1;
			else if (event.clientX > rect.right - mobileEdgeWidth) direction = 1;
			pages.classList.toggle("edge-left", direction === -1);
			pages.classList.toggle("edge-right", direction === 1);
			if (direction === edgeDirection) return;
			clearEdgeTimer();
			if (direction === 0) return;
			edgeDirection = direction;
			edgeTimer = window.setTimeout(() => {
				edgeTimer = 0;
				edgeDirection = 0;
				const target = Math.round(pages.scrollLeft / pages.clientWidth) + direction;
				if (target >= 0 && target < leaves.length) pages.scrollTo({
					left: target * pages.clientWidth,
					behavior: "smooth"
				});
			}, mobileEdgeDelay);
		}, true);
		const endEdgeScrolling = () => {
			clearEdgeTimer();
			pages.classList.remove("edge-left", "edge-right");
		};
		pageArea.addEventListener("drop", endEdgeScrolling, true);
		pageArea.addEventListener("dragend", endEdgeScrolling, true);
		pageArea.addEventListener("dragleave", (event) => {
			const related = event.relatedTarget;
			if (related === null || !pageArea.contains(related)) endEdgeScrolling();
		});
		const scrollIndicator = createMobileScrollIndicator(() => {
			const page = pages.children[Math.round(pages.scrollLeft / Math.max(1, pages.clientWidth))];
			if (page === void 0) return null;
			return page;
		});
		for (const page of Array.from(pages.children)) page.addEventListener("scroll", () => scrollIndicator.update(), { passive: true });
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
				scrollIndicator.update();
			}
		}, { passive: true });
		pageArea.appendChild(pages);
		pageArea.appendChild(scrollIndicator.element);
		container.appendChild(pageArea);
		container.appendChild(tabs);
		host.replaceChildren(container);
		pages.scrollLeft = pageIndex * pages.clientWidth;
		markActiveTab(pageIndex);
		scrollIndicator.update();
		return leaves.length;
	}
	var mobileEdgeWidth = 36;
	var mobileEdgeDelay = 600;
	var mobileIndicatorIdleDelay = 2500;
	/**
	* Thin vertical scroll indicator (right edge). Touching it expands it to a bar with a 'to top' and a
	* 'to bottom' button; dragging along the track scrolls the current column proportionally.
	*/
	function createMobileScrollIndicator(getScroller) {
		const element = createElement$2("div", "mobile-scroll");
		const topButton = createElement$2("button", "mobile-scroll-button", "▲");
		const track = createElement$2("div", "mobile-scroll-track");
		const thumb = createElement$2("div", "mobile-scroll-thumb");
		const bottomButton = createElement$2("button", "mobile-scroll-button", "▼");
		topButton.type = "button";
		bottomButton.type = "button";
		topButton.title = "To the top of the column";
		bottomButton.title = "To the bottom of the column";
		track.appendChild(thumb);
		element.appendChild(topButton);
		element.appendChild(track);
		element.appendChild(bottomButton);
		let idleTimer = 0;
		const collapseLater = () => {
			if (idleTimer !== 0) window.clearTimeout(idleTimer);
			idleTimer = window.setTimeout(() => {
				idleTimer = 0;
				element.classList.remove("expanded");
			}, mobileIndicatorIdleDelay);
		};
		const update = () => {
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
			thumb.style.top = position * (100 - thumbPercent) + "%";
		};
		const scrollToTrackPosition = (clientY) => {
			const scroller = getScroller();
			if (scroller === null) return;
			const rect = track.getBoundingClientRect();
			scroller.scrollTop = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height))) * (scroller.scrollHeight - scroller.clientHeight);
		};
		element.addEventListener("pointerdown", (event) => {
			if (!element.classList.contains("expanded")) {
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
			if (scroller !== null && element.classList.contains("expanded")) scroller.scrollTo({
				top: 0,
				behavior: "smooth"
			});
			collapseLater();
		});
		bottomButton.addEventListener("click", () => {
			const scroller = getScroller();
			if (scroller !== null && element.classList.contains("expanded")) scroller.scrollTo({
				top: scroller.scrollHeight,
				behavior: "smooth"
			});
			collapseLater();
		});
		return {
			element,
			update
		};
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
		"link",
		"meta",
		"noscript",
		"template"
	]);
	var linkedSourceTags = /* @__PURE__ */ new Set([
		"iframe",
		"object",
		"embed",
		"video",
		"audio",
		"source",
		"track",
		"frame"
	]);
	var allowedHtmlAttributes = /* @__PURE__ */ new Set([
		"href",
		"src",
		"alt",
		"title",
		"colspan",
		"rowspan",
		"target",
		"width",
		"height"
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
		if (tagName === "svg") {
			const image = document.createElement("img");
			image.setAttribute("src", "data:image/svg+xml;charset=utf-8," + encodeURIComponent(element.outerHTML));
			image.setAttribute("alt", "svg");
			return image;
		}
		if (tagName === "input") {
			const value = element.getAttribute("value") || element.getAttribute("placeholder") || "";
			if (value.length === 0) return null;
			return document.createTextNode(" " + value + " ");
		}
		if (tagName === "source" && element.parentElement !== null && element.parentElement.tagName.toLowerCase() === "picture" && element.parentElement.querySelector("img") !== null) return null;
		let target;
		if (linkedSourceTags.has(tagName)) {
			const fragment = document.createDocumentFragment();
			const url = (element.getAttribute("src") || element.getAttribute("data") || element.getAttribute("srcset") || "").trim();
			if (url.length > 0 && isSafeUrl(url)) {
				const link = document.createElement("a");
				link.setAttribute("href", url);
				link.setAttribute("target", "_blank");
				link.setAttribute("rel", "noopener noreferrer");
				link.textContent = "[" + tagName + ": " + (element.getAttribute("title") || url) + "]";
				fragment.appendChild(link);
			}
			target = fragment;
			for (const child of Array.from(element.childNodes)) {
				const sanitizedChild = sanitizeNode(child, document);
				if (sanitizedChild !== null) target.appendChild(sanitizedChild);
			}
			return target;
		}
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
		const placeholders = [];
		const hold = (html) => {
			placeholders.push(html);
			return "\0" + (placeholders.length - 1) + "\0";
		};
		let html = escapeHtml(text.replace(/\u0000/g, ""));
		html = html.replace(/`([^`]+)`/g, (match, code) => hold("<code>" + code + "</code>"));
		html = html.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (match, alt, url, title) => {
			if (!isSafeUrl(url)) return alt;
			return hold("<img src=\"" + url + "\" alt=\"" + alt + "\"" + (title ? " title=\"" + title + "\"" : "") + ">");
		});
		html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, url) => {
			if (!isSafeUrl(url)) return label;
			return "<a href=\"" + hold(url) + "\">" + label + "</a>";
		});
		html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
		html = html.replace(/__([^_]+)__/g, "<strong>$1</strong>");
		html = html.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
		html = html.replace(/~~([^~]+)~~/g, "<del>$1</del>");
		html = html.replace(/\u0000(\d+)\u0000/g, (match, index) => placeholders[Number(index)]);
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
	/**
	* Renders a text of the given MIME type as sanitized HTML (comments and read-only display; same policy as the editor).
	*/
	function renderRichText(text, mimeType) {
		const content = text || "";
		const kind = detectMimeKind(mimeType, content);
		if (kind === "html") return sanitizeHtml(content);
		if (kind === "markdown") return renderMarkdown(content);
		return escapeHtml(content).replace(/\r?\n/g, "<br>");
	}
	/**
	* Display only (never within an editable area - the content would be changed): images which cannot be loaded
	* (e.g. attachments requiring authentication) are replaced by a link to their (untouched) source.
	*/
	function replaceBrokenImagesWithLinks(container) {
		for (const image of Array.from(container.querySelectorAll("img"))) image.addEventListener("error", () => {
			const source = image.getAttribute("src") || "";
			const link = document.createElement("a");
			link.href = source;
			link.target = "_blank";
			link.rel = "noopener noreferrer";
			link.className = "rte-image-link";
			link.textContent = "[image: " + (image.getAttribute("alt") || image.getAttribute("title") || "open") + "]";
			link.title = source.indexOf("data:") === 0 ? "embedded image" : source;
			image.replaceWith(link);
		}, { once: true });
	}
	/**
	* Returns true if the text contains visible content (HTML: text or images).
	*/
	function hasVisibleContent(text, mimeType) {
		if (detectMimeKind(mimeType, text) !== "html") return text.trim().length > 0;
		const parsed = new DOMParser().parseFromString("<body>" + text + "</body>", "text/html");
		return (parsed.body.textContent || "").trim().length > 0 || parsed.body.querySelector("img") !== null;
	}
	function containsBinaryImage(transfer) {
		if (transfer === null) return false;
		if (transfer.getData("text/plain").length > 0) return false;
		for (const item of Array.from(transfer.items || [])) if (item.kind === "file") return true;
		return transfer.files !== void 0 && transfer.files.length > 0;
	}
	/**
	* No image upload in v1: pasting / dropping files (e.g. screenshots) is blocked with a hint instead of silently
	* creating huge 'data:' urls or silently dropping them.
	*/
	function blockBinaryPaste(element) {
		const block = (event, transfer) => {
			if (!containsBinaryImage(transfer)) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			let hint = element.querySelector(".rte-hint");
			if (hint === null) {
				hint = document.createElement("div");
				hint.className = "rte-hint";
				element.appendChild(hint);
			}
			hint.textContent = "Images / files cannot be pasted here (no upload support yet) - nothing was inserted. Insert a link to the image instead.";
			const shownHint = hint;
			window.setTimeout(() => shownHint.remove(), 8e3);
		};
		element.addEventListener("paste", (event) => block(event, event.clipboardData), true);
		element.addEventListener("drop", (event) => block(event, event.dataTransfer), true);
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
		if (!readOnly) blockBinaryPaste(element);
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
			toolbar.appendChild(createToolbarButton("👁", "Toggle preview / source", () => showPreview(preview.hidden !== false)));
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
	* Collects all non-empty values of a new card (PascalCase field names, typed values for promoted fields).
	*/
	function collectNewCardValues(controls, richTextEditor) {
		const values = {};
		for (const [field, control] of controls) {
			const text = control.read();
			if (text.trim().length === 0) continue;
			if (field.definition !== void 0) {
				if (field.definition.isWritable) values[field.fieldName] = parseFieldValue(field.definition, text);
			} else if (field.kind === "tags") values[field.fieldName] = parseTags(text);
			else values[field.fieldName] = text.trim();
		}
		if (richTextEditor !== null) {
			const content = richTextEditor.getContent();
			if (content.trim().length > 0) {
				values["BodyContent"] = content;
				values["BodyContentMimetype"] = richTextEditor.getMimeType();
			}
		}
		return values;
	}
	/**
	* The discussion section of the card editor (only reads and appends comments - never edits or deletes).
	* Returns a function which tells whether an unsent draft exists.
	*/
	function createDiscussionSection(discussion, container) {
		const section = document.createElement("details");
		section.className = "editor-discussion editor-row-wide";
		section.open = true;
		const summary = document.createElement("summary");
		summary.className = "editor-section-title";
		summary.textContent = "Discussion";
		section.appendChild(summary);
		const list = document.createElement("div");
		list.className = "discussion-list";
		const composer = document.createElement("div");
		composer.className = "discussion-composer";
		composer.hidden = true;
		section.appendChild(composer);
		section.appendChild(list);
		container.appendChild(section);
		let capabilities = null;
		let commentEditor = null;
		let commentMimeType = MimeTypes.plain;
		let isSending = false;
		const addButton = document.createElement("button");
		const message = document.createElement("div");
		message.className = "discussion-message";
		message.hidden = true;
		const showMessage = (text, isError) => {
			message.textContent = text;
			message.classList.toggle("discussion-error", isError);
			message.hidden = text.length === 0;
		};
		const readDraft = () => commentEditor === null ? "" : commentEditor.getContent();
		const readDraftMimeType = () => commentEditor === null ? commentMimeType : commentEditor.getMimeType();
		const hasDraft = () => {
			const draft = readDraft();
			return draft.length > 0 && hasVisibleContent(draft, readDraftMimeType());
		};
		const createCommentEditor = () => {
			if (commentEditor !== null) commentEditor.element.remove();
			commentEditor = createRichTextEditor("", commentMimeType, false);
			commentEditor.element.classList.add("discussion-editor");
			composer.insertBefore(commentEditor.element, composer.firstChild);
		};
		const renderComments = (comments) => {
			list.replaceChildren();
			if (comments.length === 0) {
				const empty = document.createElement("div");
				empty.className = "discussion-empty";
				empty.textContent = "No comments yet.";
				list.appendChild(empty);
				return;
			}
			for (const comment of comments.slice().reverse()) {
				const item = document.createElement("div");
				item.className = "discussion-comment";
				const header = document.createElement("div");
				header.className = "discussion-comment-header";
				const author = document.createElement("span");
				author.className = "discussion-author";
				author.textContent = comment.createdBy || "(unknown)";
				header.appendChild(author);
				const timestamp = document.createElement("span");
				timestamp.className = "discussion-timestamp";
				timestamp.textContent = formatTimestamp(comment.createdTimestamp);
				if (comment.modifiedTimestamp) timestamp.textContent += " (edited " + formatTimestamp(comment.modifiedTimestamp) + ")";
				header.appendChild(timestamp);
				item.appendChild(header);
				const text = document.createElement("div");
				text.className = "discussion-text rte-content-static";
				text.innerHTML = renderRichText(comment.text, comment.textMimetype);
				replaceBrokenImagesWithLinks(text);
				item.appendChild(text);
				list.appendChild(item);
			}
			list.scrollTop = 0;
		};
		const load = async () => {
			list.replaceChildren();
			const loading = document.createElement("div");
			loading.className = "discussion-empty";
			loading.textContent = "Loading comments...";
			list.appendChild(loading);
			try {
				if (capabilities === null) capabilities = await discussion.getCapabilities();
				if (!capabilities.canReadComments) {
					loading.textContent = "The source of this board does not support comments.";
					return true;
				}
				renderComments(await discussion.getComments());
				if (discussion.canAdd && capabilities.canAddComments && commentEditor === null) {
					commentMimeType = capabilities.preferredTextMimetype || MimeTypes.plain;
					createCommentEditor();
					composer.hidden = false;
				}
				return true;
			} catch (error) {
				list.replaceChildren();
				const failure = document.createElement("div");
				failure.className = "discussion-message discussion-error";
				failure.textContent = "The comments could not be loaded: " + (error instanceof Error ? error.message : String(error)) + " ";
				const retry = document.createElement("button");
				retry.type = "button";
				retry.className = "button button-secondary";
				retry.textContent = "Retry";
				retry.addEventListener("click", () => void load());
				failure.appendChild(retry);
				list.appendChild(failure);
				return false;
			}
		};
		const send = async () => {
			if (isSending || commentEditor === null || capabilities === null) return;
			const text = readDraft();
			const textMimeType = readDraftMimeType();
			if (!hasVisibleContent(text, textMimeType)) {
				showMessage("The comment is empty.", true);
				return;
			}
			const accepted = (capabilities.acceptedTextMimetypes || [MimeTypes.plain]).map((mimeType) => mimeType.toLowerCase());
			if (accepted.indexOf(textMimeType.toLowerCase()) < 0) {
				showMessage("The source does not accept comments of the type '" + textMimeType + "' (accepted: " + accepted.join(", ") + ").", true);
				return;
			}
			if (capabilities.maxCommentLength > 0 && text.length > capabilities.maxCommentLength) {
				showMessage("The comment is too long (" + text.length + " of max. " + capabilities.maxCommentLength + " characters).", true);
				return;
			}
			isSending = true;
			addButton.disabled = true;
			showMessage("Sending...", false);
			try {
				await discussion.addComment(text, textMimeType);
				createCommentEditor();
				showMessage("", false);
				await load();
			} catch (error) {
				await load();
				showMessage("The comment could not be added: " + (error instanceof Error ? error.message : String(error)) + " - your draft was kept. Please check the list below before sending it again.", true);
			} finally {
				isSending = false;
				addButton.disabled = false;
			}
		};
		const actions = document.createElement("div");
		actions.className = "discussion-actions";
		actions.appendChild(message);
		addButton.type = "button";
		addButton.className = "button";
		addButton.textContent = "Add comment";
		addButton.addEventListener("click", () => void send());
		actions.appendChild(addButton);
		composer.appendChild(actions);
		let hasLoadStarted = false;
		const loadOnce = () => {
			if (section.open && !hasLoadStarted) {
				hasLoadStarted = true;
				load();
			}
		};
		section.addEventListener("toggle", loadOnce);
		loadOnce();
		return hasDraft;
	}
	function formatTimestamp(value) {
		if (!value) return "";
		const date = new Date(value);
		if (isNaN(date.getTime())) return value;
		return date.toLocaleString();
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
			const isNew = options.isNew === true;
			if (isNew) heading.textContent = "New card";
			else heading.appendChild(createCardIdentity(card, "editor-identity"));
			header.appendChild(heading);
			form.appendChild(header);
			const body = document.createElement("div");
			body.className = "editor-body";
			const validationSummary = document.createElement("div");
			validationSummary.className = "editor-validation-summary";
			validationSummary.hidden = true;
			body.appendChild(validationSummary);
			const validationRows = /* @__PURE__ */ new Map();
			const controls = /* @__PURE__ */ new Map();
			let richTextEditor = null;
			const allFields = editorFields.slice();
			for (const definition of options.fields) allFields.push(createDynamicField(definition));
			const routingFieldNames = (options.routingFieldNames || []).map((name) => name.toLowerCase());
			const isRoutingField = (field) => routingFieldNames.indexOf(field.fieldName.toLowerCase()) >= 0;
			if (routingFieldNames.length > 0) {
				const routingFields = allFields.filter(isRoutingField);
				routingFields.sort((a, b) => routingFieldNames.indexOf(a.fieldName.toLowerCase()) - routingFieldNames.indexOf(b.fieldName.toLowerCase()));
				const otherFields = allFields.filter((field) => !isRoutingField(field));
				allFields.length = 0;
				allFields.push(...routingFields, ...otherFields);
			}
			let typeSelect = null;
			const workItemClasses = options.workItemClasses || [];
			let typeRow = null;
			if (isNew && workItemClasses.length > 1) {
				typeRow = document.createElement("label");
				typeRow.className = "editor-row editor-row-wide editor-row-type";
				typeRow.dataset.fieldName = "Class";
				validationRows.set("class", typeRow);
				const typeCaption = document.createElement("span");
				typeCaption.className = "editor-caption";
				typeCaption.textContent = "Type";
				typeRow.appendChild(typeCaption);
				const select = document.createElement("select");
				select.className = "editor-input";
				for (const workItemClass of workItemClasses) {
					const option = document.createElement("option");
					option.value = workItemClass;
					option.textContent = workItemClass;
					select.appendChild(option);
				}
				select.value = options.workItemClass && workItemClasses.indexOf(options.workItemClass) >= 0 ? options.workItemClass : workItemClasses[0];
				const applyType = () => {
					card.class = select.value;
					dialog.style.borderLeftColor = getCardColor(card);
				};
				select.addEventListener("change", applyType);
				applyType();
				typeRow.appendChild(select);
				body.appendChild(typeRow);
				typeSelect = select;
			}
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
				row.dataset.fieldName = field.fieldName;
				validationRows.set(field.fieldName.toLowerCase(), row);
				if (isRoutingField(field)) row.classList.add("editor-row-routing", "editor-row-wide");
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
			if (typeRow !== null) for (const routingFieldName of routingFieldNames) {
				const routingRow = validationRows.get(routingFieldName);
				if (routingRow !== void 0) body.insertBefore(routingRow, typeRow);
			}
			let hasCommentDraft = () => false;
			if (!isNew && options.discussion !== void 0) hasCommentDraft = createDiscussionSection(options.discussion, body);
			form.appendChild(body);
			const confirmDiscardCommentDraft = () => {
				if (!hasCommentDraft()) return true;
				return window.confirm("The comment you started has not been added yet. Close anyway and discard the comment draft?");
			};
			let result = null;
			let saveButton = null;
			let isSubmitting = false;
			const buttons = document.createElement("div");
			buttons.className = "confirm-buttons";
			const cancelButton = document.createElement("button");
			cancelButton.type = "button";
			cancelButton.className = "button button-secondary";
			cancelButton.textContent = options.readOnly ? "Close" : "Cancel";
			buttons.appendChild(cancelButton);
			if (!options.readOnly) {
				saveButton = document.createElement("button");
				saveButton.type = "submit";
				saveButton.className = "button";
				saveButton.textContent = isNew ? "Create card" : "Save";
				buttons.appendChild(saveButton);
			}
			form.appendChild(buttons);
			dialog.appendChild(form);
			document.body.appendChild(dialog);
			const clearValidationErrors = () => {
				validationSummary.hidden = true;
				validationSummary.textContent = "";
				for (const row of validationRows.values()) {
					row.classList.remove("invalid");
					const error = row.querySelector(".editor-field-error");
					if (error !== null) error.remove();
				}
			};
			const showValidationErrors = (messages) => {
				clearValidationErrors();
				const unassignedMessages = [];
				let firstInvalidRow = null;
				for (const validationMessage of messages) {
					const fieldName = validationMessage.fieldName;
					const row = fieldName ? validationRows.get(fieldName.toLowerCase()) : void 0;
					if (row === void 0) {
						unassignedMessages.push(validationMessage.message);
						continue;
					}
					row.classList.add("invalid");
					if (firstInvalidRow === null) firstInvalidRow = row;
					const errorElement = document.createElement("span");
					errorElement.className = "editor-field-error";
					errorElement.textContent = validationMessage.message;
					row.appendChild(errorElement);
				}
				if (unassignedMessages.length > 0) {
					validationSummary.textContent = unassignedMessages.join(" ");
					validationSummary.hidden = false;
				}
				if (firstInvalidRow !== null) {
					const fieldName = firstInvalidRow.dataset.fieldName;
					if (fieldName === "Class" && typeSelect !== null) typeSelect.focus();
					else {
						const field = allFields.find((candidate) => candidate.fieldName.toLowerCase() === (fieldName || "").toLowerCase());
						if (field !== void 0) {
							const control = controls.get(field);
							if (control !== void 0) control.focus();
						}
					}
				}
			};
			cancelButton.addEventListener("click", () => {
				if (confirmDiscardCommentDraft()) dialog.close();
			});
			dialog.addEventListener("cancel", (event) => {
				if (!confirmDiscardCommentDraft()) event.preventDefault();
			});
			form.addEventListener("keydown", (event) => {
				const target = event.target;
				if (event.key === "Enter" && target.classList.contains("editor-tag-input")) event.preventDefault();
			});
			form.addEventListener("submit", async (event) => {
				event.preventDefault();
				if (options.readOnly || isSubmitting) return;
				isSubmitting = true;
				if (saveButton !== null) saveButton.disabled = true;
				try {
					if (isNew) {
						const values = collectNewCardValues(controls, richTextEditor);
						if (typeSelect !== null) values["Class"] = typeSelect.value;
						if (!values["Title"]) {
							showValidationErrors([{
								fieldName: "Title",
								message: "Title is required."
							}]);
							return;
						}
						clearValidationErrors();
						if (options.validateNewCard !== void 0) {
							const errors = await options.validateNewCard(values);
							if (errors.length > 0) {
								showValidationErrors(errors);
								return;
							}
						}
						result = values;
						dialog.close();
						return;
					}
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
					if (!confirmDiscardCommentDraft()) return;
					if (Object.keys(changes).length > 0) result = changes;
					dialog.close();
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					showValidationErrors([{ message }]);
				} finally {
					isSubmitting = false;
					if (saveButton !== null) saveButton.disabled = false;
				}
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
	// src/boardIcons.ts
	/** Cog wheel (teeth + hub). */
	var CogPath = "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z";
	var BoardIcons = [
		{
			name: "kanban",
			label: "Board",
			path: "M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z"
		},
		{
			name: "bug",
			label: "Bug",
			path: "M8 8h8v8a4 4 0 0 1-8 0zM9 5l1.5 3M15 5l-1.5 3M4 12h4M16 12h4M5 18l3-2M19 18l-3-2M12 10v10"
		},
		{
			name: "rocket",
			label: "Rocket",
			path: "M12 3c3 2 5 6 4 11h-8C7 9 9 5 12 3zM8 14l-3 4h4M16 14l3 4h-4M12 9v.5"
		},
		{
			name: "code",
			label: "Code",
			path: "M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"
		},
		{
			name: "people",
			label: "Team",
			path: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M16 5a3 3 0 0 1 0 6M18 14c2 .8 3 3 3 6"
		},
		{
			name: "star",
			label: "Star",
			path: "M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.4 6.5 20.3l1-6.2L3 9.7l6.2-.9z"
		},
		{
			name: "flag",
			label: "Flag",
			path: "M5 21V4M5 4h11l-2 4 2 4H5"
		},
		{
			name: "book",
			label: "Book",
			path: "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 5v16M8 7h7"
		},
		{
			name: "gear",
			label: "Gear",
			path: CogPath
		},
		{
			name: "heart",
			label: "Heart",
			path: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"
		},
		{
			name: "home",
			label: "Home",
			path: "M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6"
		},
		{
			name: "box",
			label: "Box",
			path: "M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10"
		},
		{
			name: "lightning",
			label: "Lightning",
			path: "M13 2L4 14h7l-1 8 9-12h-7z"
		},
		{
			name: "chat",
			label: "Chat",
			path: "M4 5h16v11H9l-5 4z"
		},
		{
			name: "github",
			label: "GitHub",
			filled: true,
			path: "M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57L9 21.07c-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.08-.74.09-.73.09-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.8 1.3 3.49 1 .1-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.64 1.66.24 2.88.12 3.18a4.65 4.65 0 0 1 1.23 3.22c0 4.61-2.8 5.63-5.48 5.92.42.36.81 1.1.81 2.22l-.01 3.29c0 .32.21.7.82.58A12 12 0 0 0 12 .3"
		},
		{
			name: "azuredevops",
			label: "Azure DevOps",
			filled: true,
			path: "M0 8.88l2.25-2.97 8.4-3.42V.02l7.37 5.4L2.97 8.34v8.22L0 15.71zM24 4.43v14.65l-5.75 4.9-9.3-3.06v3.06l-5.98-7.42 15.06 1.8V5.42z"
		},
		{
			name: "trello",
			label: "Trello",
			filled: true,
			path: "M5 1h14a4 4 0 0 1 4 4v14a4 4 0 0 1-4 4H5a4 4 0 0 1-4-4V5a4 4 0 0 1 4-4zm.5 4A.5.5 0 0 0 5 5.5v12a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5v-12a.5.5 0 0 0-.5-.5zm9 0a.5.5 0 0 0-.5.5v7a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5v-7a.5.5 0 0 0-.5-.5z"
		}
	];
	/** Background colors offered by the board options (any CSS color is accepted). */
	var BoardColors = [
		"#2563eb",
		"#0891b2",
		"#059669",
		"#65a30d",
		"#d97706",
		"#dc2626",
		"#db2777",
		"#7c3aed",
		"#475569"
	];
	/**
	* Returns the icon with the given name (unknown / empty names fall back to the default icon).
	*/
	function getBoardIcon(name) {
		for (const icon of BoardIcons) if (icon.name === name) return icon;
		return BoardIcons[0];
	}
	/**
	* Returns the background color of a board: the configured one or a stable color derived from the board id.
	*/
	function getBoardColor(color, boardId) {
		if (color && color.trim().length > 0) return color.trim();
		let hash = 0;
		for (let index = 0; index < boardId.length; index++) hash = hash * 31 + boardId.charCodeAt(index) | 0;
		return BoardColors[Math.abs(hash) % BoardColors.length];
	}
	/**
	* Creates an SVG element of the given icon (stroke = currentColor).
	*/
	function createIconSvg(path, size = 18, filled = false) {
		const svgNamespace = "http://www.w3.org/2000/svg";
		const svg = document.createElementNS(svgNamespace, "svg");
		svg.setAttribute("viewBox", "0 0 24 24");
		svg.setAttribute("width", String(size));
		svg.setAttribute("height", String(size));
		svg.setAttribute("aria-hidden", "true");
		if (filled) {
			svg.setAttribute("fill", "currentColor");
			svg.setAttribute("fill-rule", "evenodd");
		} else {
			svg.setAttribute("fill", "none");
			svg.setAttribute("stroke", "currentColor");
			svg.setAttribute("stroke-width", "2");
			svg.setAttribute("stroke-linecap", "round");
			svg.setAttribute("stroke-linejoin", "round");
		}
		const element = document.createElementNS(svgNamespace, "path");
		element.setAttribute("d", path);
		svg.appendChild(element);
		return svg;
	}
	/**
	* Creates an SVG element of the given board icon (stroked symbols or filled logos).
	*/
	function createBoardIconSvg(icon, size = 18) {
		return createIconSvg(icon.path, size, icon.filled === true);
	}
	/**
	* Creates the colored badge (white icon on the board color) of a board.
	*/
	function createBoardBadge(iconName, color, boardId) {
		const badge = document.createElement("span");
		badge.className = "board-badge";
		badge.style.backgroundColor = getBoardColor(color, boardId);
		badge.appendChild(createBoardIconSvg(getBoardIcon(iconName)));
		return badge;
	}
	/** Icon paths of the UI chrome. */
	var ChromeIcons = {
		gear: CogPath,
		expand: "M6 7l5 5-5 5M13 7l5 5-5 5",
		collapse: "M18 7l-5 5 5 5M11 7l-5 5 5 5",
		reload: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
		sliders: "M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M10 16v4",
		eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
		plus: "M12 5v14M5 12h14"
	};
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
		},
		{
			type: "Composite",
			label: "Multi-source board (combines boards)",
			systemName: "the source boards"
		}
	];
	var configTabOrder = [
		"General",
		"Routing",
		"Connection",
		"Schema",
		"Fields",
		"Tags"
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
	var WildcardRoutingKey = "*";
	var DefaultTrelloApiKey = "f618b23d8baca2498bc6a44035a32390";
	/**
	* Converts a routing definition into the per-source structure of the routing editor (key = lower case source board id).
	* The wildcard row becomes a key mapping with the magic routing key '*'.
	*/
	function createSourceRoutings(definition) {
		const result = /* @__PURE__ */ new Map();
		if (definition === null) return result;
		const getEntry = (sourceBoardId) => {
			const key = sourceBoardId.toLowerCase();
			let entry = result.get(key);
			if (entry === void 0) {
				entry = {
					lines: [],
					displayOverride: ""
				};
				result.set(key, entry);
			}
			return entry;
		};
		for (const row of definition.rows || []) {
			const entry = getEntry(row.sourceBoardId);
			entry.lines.push({
				routingKey: row.routingKey,
				bindingFilter: row.bindingFilter
			});
			if (entry.displayOverride.length === 0 && row.displayOverride) entry.displayOverride = row.displayOverride;
		}
		const wildcard = definition.wildcardRow;
		if (wildcard !== null && wildcard.isEnabled) {
			const entry = getEntry(wildcard.sourceBoardId);
			entry.lines.push({
				routingKey: WildcardRoutingKey,
				bindingFilter: wildcard.bindingFilter
			});
			if (entry.displayOverride.length === 0 && wildcard.displayOverride) entry.displayOverride = wildcard.displayOverride;
		}
		return result;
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
			case "Composite": return (configuration.sourceBoardIds || []).length + " source boards";
			default: {
				const repositories = configuration.gitHubRepositories || [];
				if (repositories.length > 1 || configuration.gitHubAutoIncludeRepositories) return repositories.length + " repositories" + (configuration.gitHubAutoIncludeRepositories ? " (+ new ones)" : "");
				return configuration.owner + "/" + configuration.repositoryName;
			}
		}
	}
	function formatRepositoryLabel(fullName) {
		const parts = fullName.split("/");
		return parts.length === 2 ? parts[1] + " (" + parts[0] + ")" : fullName;
	}
	function createGitHubRepositorySelection(configuration, collect, setStatus, onChanged) {
		const selected = /* @__PURE__ */ new Map();
		for (const name of configuration.gitHubRepositories || []) selected.set(name.toLowerCase(), name);
		if (selected.size === 0 && configuration.owner && configuration.repositoryName) {
			const legacy = configuration.owner + "/" + configuration.repositoryName;
			selected.set(legacy.toLowerCase(), legacy);
		}
		const excluded = /* @__PURE__ */ new Map();
		for (const name of configuration.gitHubExcludedRepositories || []) excluded.set(name.toLowerCase(), name);
		const areaMappings = /* @__PURE__ */ new Map();
		for (const mapping of configuration.gitHubRepositoryAreaMappings || []) areaMappings.set(mapping.repository.toLowerCase(), mapping);
		let loaded = null;
		const autoInclude = createCheckbox(configuration.gitHubAutoIncludeRepositories === true, "include new repositories automatically (of the owners of the ticked repositories; no forks, not archived)");
		const mappingSelect = createElement$1("select", "editor-input");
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
		const moves = createCheckbox(configuration.gitHubAllowRepositoryMoves === true, "allow moving issues between the repositories (GitHub issue transfer - same owner only, not private -> public)");
		const filterInput = createTextInput("");
		filterInput.placeholder = "filter...";
		const table = createElement$1("div", "config-source-table config-repository-table editor-row-wide");
		const getOwners = () => new Set(Array.from(selected.values()).map((name) => name.split("/")[0].toLowerCase()));
		const isAutoIncluded = (info) => autoInclude.input.checked && !info.isFork && !info.isArchived && getOwners().has(info.owner.toLowerCase()) && !excluded.has(info.fullName.toLowerCase());
		const render = () => {
			table.replaceChildren();
			const filter = filterInput.value.trim().toLowerCase();
			const entries = (loaded || []).slice();
			for (const name of selected.values()) if (!entries.some((info) => info.fullName.toLowerCase() === name.toLowerCase())) {
				const parts = name.split("/");
				entries.push({
					fullName: name,
					owner: parts[0],
					name: parts[1],
					label: formatRepositoryLabel(name),
					isPrivate: false,
					isArchived: false,
					isFork: false
				});
			}
			if (entries.length === 0) {
				table.appendChild(createElement$1("span", "config-hint", "Enter the token and click 'Load repositories' (or add a public repository by name below)."));
				return;
			}
			const tableElement = createElement$1("table", "config-table");
			const body = createElement$1("tbody", "");
			for (const info of entries) {
				if (filter && info.fullName.toLowerCase().indexOf(filter) < 0) continue;
				const key = info.fullName.toLowerCase();
				const isSelected = selected.has(key);
				const isAuto = !isSelected && isAutoIncluded(info);
				const line = createElement$1("tr", isSelected || isAuto ? "selected" : "");
				const checkbox = createElement$1("input", "");
				checkbox.type = "checkbox";
				checkbox.checked = isSelected || isAuto;
				const checkCell = createElement$1("td", "config-table-check");
				checkCell.appendChild(checkbox);
				line.appendChild(checkCell);
				const nameCell = createElement$1("td", "");
				nameCell.appendChild(createElement$1("span", "", formatRepositoryLabel(info.fullName)));
				const badges = [];
				if (info.isPrivate) badges.push("private");
				if (info.isArchived) badges.push("archived");
				if (info.isFork) badges.push("fork");
				if (isAuto) badges.push("included automatically");
				if (loaded !== null && !loaded.some((candidate) => candidate.fullName.toLowerCase() === key)) badges.push("not visible to the token");
				if (badges.length > 0) nameCell.appendChild(createElement$1("span", "config-promoted-detail", badges.join(", ")));
				line.appendChild(nameCell);
				const areaCell = createElement$1("td", "config-repository-area");
				if (mappingSelect.value === "Area" && isSelected) {
					const areaInput = createTextInput(areaMappings.get(key)?.areaRoot || "");
					areaInput.placeholder = "default: " + info.fullName;
					areaInput.title = "Area-root override; leave empty to use " + info.fullName;
					areaInput.addEventListener("change", () => {
						const areaRoot = areaInput.value.trim();
						if (areaRoot.length === 0) areaMappings.delete(key);
						else areaMappings.set(key, {
							repository: info.fullName,
							areaRoot
						});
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
						if (autoInclude.input.checked && getOwners().has(info.owner.toLowerCase())) excluded.set(key, info.fullName);
					}
					render();
					onChanged();
				});
				body.appendChild(line);
			}
			tableElement.appendChild(body);
			table.appendChild(tableElement);
		};
		const loadButton = createButton$1("Load repositories", "button button-secondary", async () => {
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
		const manualField = createElement$1("div", "config-inline");
		manualField.appendChild(manualInput);
		manualField.appendChild(createButton$1("Add", "button button-secondary", () => {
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
		const listHeader = createElement$1("div", "config-inline editor-row-wide");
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
		return {
			rows: [
				createElement$1("div", "config-section-title editor-row-wide", "Repositories"),
				listHeader,
				table,
				createRow("Add repository by name", manualField, void 0, true),
				autoInclude.row,
				createRow("Repository on the board as", mappingSelect, "Only for more than one repository: every card shows its repository this way, and new cards need a valid value (there is no default repository). With exactly one repository the cards are simply created there.", true),
				moves.row
			],
			getRepositories: () => Array.from(selected.values()),
			getExcluded: () => Array.from(excluded.values()),
			isAutoInclude: () => autoInclude.input.checked,
			getMapping: () => mappingSelect.value,
			getAreaMappings: () => Array.from(areaMappings.values()).filter((mapping) => selected.has(mapping.repository.toLowerCase())),
			isMovesAllowed: () => moves.input.checked,
			isMultiRepository: () => autoInclude.input.checked || selected.size > 1
		};
	}
	var TrelloPowerUpAdminUrl = "https://trello.com/power-ups/admin";
	function createExternalLink(text, url) {
		const link = createElement$1("a", "", text);
		link.href = url;
		link.target = "_blank";
		link.rel = "noopener noreferrer";
		return link;
	}
	function appendParts(target, parts) {
		for (const part of parts) target.appendChild(typeof part === "string" ? document.createTextNode(part) : part);
		return target;
	}
	/**
	* Trello: the rows of the 'Connection' tab - a step-by-step setup guide, API key, token (with 'Authorize at Trello'),
	* the credential check and the board selection (filled with the boards of the authorized account).
	* Trello always needs BOTH: the API key of a Power-Up and a token which was authorized FOR THIS KEY.
	*/
	function createTrelloSetupRows(context) {
		const rows = [];
		const isConfigured = context.configuration.hasApiKey && context.configuration.hasAccessToken;
		const canTransferAutomatically = window.location.protocol === "http:" || window.location.protocol === "https:";
		const origin = window.location.origin;
		const guide = createElement$1("details", "config-guide editor-row-wide");
		guide.open = !isConfigured;
		guide.appendChild(createElement$1("summary", "", "Setup guide (one-time, about 3 minutes)"));
		guide.appendChild(createElement$1("p", "", "Trello needs two values: the API key of a Power-Up (identifies this application) and a token (your consent that this application may access your boards). The token is bound to the API key - the 'Secret' of the Power-Up, an Atlassian API token (id.atlassian.com) or a token of another key do NOT work ('invalid app token')."));
		const steps = createElement$1("ol", "");
		steps.appendChild(appendParts(createElement$1("li", ""), [
			createElement$1("b", "", "Create a Power-Up"),
			" (only once - it can be reused for all your boards): open ",
			createExternalLink("trello.com/power-ups/admin", TrelloPowerUpAdminUrl),
			", click 'New', enter a name (e.g. 'UWI Board'), choose one of your workspaces and fill in the required contact fields (e-mail, support contact, author). The 'Iframe connector URL' stays empty. Click 'Create'."
		]));
		const keyStep = appendParts(createElement$1("li", ""), [createElement$1("b", "", "Copy the API key"), ": open the Power-Up, tab 'API key' ('API-Schlüssel'), click 'Generate a new API key' if none is shown yet, and copy the value 'API key' (32 characters) into the field 'API key' below. The value 'Secret' is not needed. "]);
		if (canTransferAutomatically) {
			const copyOriginButton = createButton$1("Copy", "button button-secondary config-inline-button", async () => {
				try {
					await navigator.clipboard.writeText(origin);
					context.setStatus("'" + origin + "' copied - paste it into 'Allowed origins' of the Power-Up and save there.", false);
				} catch {
					context.setStatus("Copy failed - please copy '" + origin + "' manually.", true);
				}
			});
			appendParts(keyStep, [
				"Optional, for the automatic token transfer: add ",
				createElement$1("code", "", origin),
				" ",
				copyOriginButton,
				" to 'Allowed origins' and save. Otherwise 'Allowed origins' can stay empty."
			]);
		} else keyStep.appendChild(document.createTextNode("'Allowed origins' can stay empty."));
		steps.appendChild(keyStep);
		steps.appendChild(appendParts(createElement$1("li", ""), [createElement$1("b", "", "Authorize"), ": click 'Authorize at Trello'. Trello opens " + (canTransferAutomatically ? "in a new window" : "in your default browser") + " - check the account shown at the top, then click 'Allow'. Trello shows the token (usually starting with 'ATTA'): copy it into the field 'Token'." + (canTransferAutomatically ? " With 'Authorize + transfer' (requires the allowed origin of step 2) the token is filled in automatically." : "")]));
		steps.appendChild(appendParts(createElement$1("li", ""), [createElement$1("b", "", "Check"), ": click 'Check credentials' - the boards of your account are loaded; choose the board."]));
		steps.appendChild(appendParts(createElement$1("li", ""), [createElement$1("b", "", "Save"), ". Access can be revoked at any time in Trello: profile > Settings > Applications."]));
		guide.appendChild(steps);
		rows.push(guide);
		rows.push(createRow("API key", context.apiKeyInput, "32 characters from the tab 'API key' of your Power-Up (NOT the 'Secret'). Stored encrypted, never sent back to the browser.", true));
		const authorizeHint = createElement$1("span", "config-hint editor-row-wide");
		authorizeHint.hidden = true;
		const authorize = async (transferAutomatically) => {
			context.setStatus("Opening the Trello authorization page...", false);
			try {
				const returnUrl = transferAutomatically ? new URL("trelloAuthCallback.html", window.location.href).href : "";
				const url = await getTrelloAuthorizeUrl(context.collect(), returnUrl);
				window.open(url, "_blank", transferAutomatically ? "" : "noopener");
				authorizeHint.replaceChildren();
				appendParts(authorizeHint, ["No Trello page opened? ", createExternalLink("Open the authorization page", url)]);
				authorizeHint.hidden = false;
				context.setStatus(transferAutomatically ? "Confirm with 'Allow' at Trello - the token is transferred automatically." : "Confirm with 'Allow' at Trello, then paste the shown token into the field 'Token'.", false);
			} catch (error) {
				context.setStatus(error instanceof Error ? error.message : String(error), true);
			}
		};
		const tokenField = createElement$1("div", "config-inline");
		tokenField.appendChild(context.tokenInput);
		tokenField.appendChild(createButton$1("Authorize at Trello", "button button-secondary", () => {
			authorize(false);
		}));
		if (canTransferAutomatically) tokenField.appendChild(createButton$1("Authorize + transfer", "button button-secondary", () => {
			authorize(true);
		}));
		rows.push(createRow("Token", tokenField, "Requested with scope 'read,write' ('read' for read-only boards) and without expiration. Stored encrypted on the server.", true));
		rows.push(authorizeHint);
		const result = createElement$1("div", "config-trello-result editor-row-wide");
		result.hidden = true;
		const boardSelect = createElement$1("select", "editor-input");
		boardSelect.hidden = true;
		const fillBoards = (boards) => {
			boardSelect.replaceChildren();
			const placeholder = document.createElement("option");
			placeholder.value = "";
			placeholder.textContent = "(choose a board - " + boards.length + " available)";
			boardSelect.appendChild(placeholder);
			const current = context.boardInput.value.trim();
			const groups = /* @__PURE__ */ new Map();
			for (const board of boards) {
				const groupName = board.workspaceName || "Other boards";
				let group = groups.get(groupName);
				if (group === void 0) {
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
		const runCheck = async () => {
			context.setStatus("Checking the Trello credentials...", false);
			try {
				const check = await checkTrelloCredentials(context.collect());
				result.replaceChildren();
				result.classList.toggle("error", !check.success);
				result.appendChild(createElement$1("div", "", (check.success ? "✔ " : "✖ ") + check.message));
				if (check.hints.length > 0) {
					const hintList = createElement$1("ul", "");
					for (const hint of check.hints) hintList.appendChild(createElement$1("li", "", hint));
					result.appendChild(hintList);
				}
				result.hidden = false;
				if (check.success) {
					fillBoards(check.boards);
					context.setStatus(context.boardInput.value.trim() === "" ? "✔ Credentials are valid - choose the board." : "✔ Credentials are valid.", false);
				} else context.setStatus("✖ The Trello credentials do not work - see the hints above.", true);
			} catch (error) {
				context.setStatus(error instanceof Error ? error.message : String(error), true);
			}
		};
		const checkActions = createElement$1("div", "config-actions");
		checkActions.appendChild(createButton$1("Check credentials", "button button-secondary", () => {
			runCheck();
		}));
		rows.push(createRow("", checkActions, void 0, true));
		rows.push(result);
		const boardField = createElement$1("div", "config-inline");
		boardField.appendChild(context.boardInput);
		boardField.appendChild(boardSelect);
		rows.push(createRow("Trello board", boardField, "Choose a board after 'Check credentials' or enter the board url / short link (https://trello.com/b/AbCdEf12/...).", true));
		rows.push(createRow("Trello lists as", context.listMappingSelect, "The list of a card is always available as field 'Trello list' (promote it below to use it as Columns / Group by; moving a card into a column moves it into the list). 'Area' / 'Trello list only': the state is Done when the card is marked complete. Custom fields of the board are offered as 'Trello.Custom.<name>' in the promoted fields.", true));
		context.setTokenReceiver((token) => {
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
	function openConfigurationDialog(selectBoardId = null) {
		return new Promise((resolve) => {
			let changedBoardId = null;
			let changed = false;
			let allConfigurations = [];
			let selectedBoardId = null;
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
			const closeButton = createButton$1("Close", "button button-secondary", () => {
				if (confirmDiscard()) dialog.close();
			});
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
			let activeTab = "General";
			let selectTab = (tab) => {
				activeTab = tab;
			};
			let routingValidationTimer = 0;
			let routingValidationRequest = 0;
			let receiveTrelloToken = null;
			const onTrelloTokenMessage = (data) => {
				const message = data;
				if (message && message.kind === "uwi-trello-token" && typeof message.token === "string" && receiveTrelloToken !== null) receiveTrelloToken(message.token);
			};
			const onWindowMessage = (event) => {
				if (event.origin === window.location.origin) onTrelloTokenMessage(event.data);
			};
			window.addEventListener("message", onWindowMessage);
			const trelloChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel("uwi-trello-auth") : null;
			if (trelloChannel !== null) trelloChannel.onmessage = (event) => onTrelloTokenMessage(event.data);
			let isDirty = false;
			let dirtyListItem = null;
			const setDirty = (dirty) => {
				isDirty = dirty;
				if (dirtyListItem !== null) dirtyListItem.classList.toggle("dirty", dirty);
			};
			const confirmDiscard = () => {
				if (!isDirty) return true;
				return window.confirm("The board has unsaved changes. Discard them?");
			};
			const renderEditor = (configuration) => {
				const isNew = configuration.boardId === "";
				const info = getConnectorTypeInfo(configuration.connectorType);
				receiveTrelloToken = null;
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
				const listMappingSelect = createElement$1("select", "editor-input");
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
				if (info.type === "Trello" && !configuration.hasApiKey && !configuration.apiKey) apiKeyInput.value = DefaultTrelloApiKey;
				const closedDaysInput = createTextInput(String(configuration.gitHubClosedIssueDays ?? 90), "number");
				closedDaysInput.min = "0";
				closedDaysInput.max = "3650";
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
				const tabRows = /* @__PURE__ */ new Map();
				let rows = [];
				const useTab = (tab) => {
					let tabList = tabRows.get(tab);
					if (tabList === void 0) {
						tabList = [];
						tabRows.set(tab, tabList);
					}
					rows = tabList;
				};
				const selectedSources = (configuration.sourceBoardIds || []).slice();
				const sourceTable = createElement$1("div", "config-source-table editor-row-wide");
				const defaultSourceSelect = createElement$1("select", "editor-input");
				const crossMoves = createCheckbox(configuration.allowCrossSourceMoves === true, "allow moving cards between the source boards (changing the root area = copy into the other system + delete)");
				const getSourceTitle = (boardId) => {
					const source = allConfigurations.find((candidate) => candidate.boardId === boardId);
					if (source === void 0) return boardId;
					return source.title;
				};
				const getOrderedSources = () => {
					const ordered = selectedSources.slice();
					const index = ordered.indexOf(defaultSourceSelect.value);
					if (index > 0) {
						ordered.splice(index, 1);
						ordered.unshift(defaultSourceSelect.value);
					}
					return ordered;
				};
				const renderDefaultSourceOptions = (selected) => {
					defaultSourceSelect.replaceChildren();
					for (const boardId of selectedSources) {
						const option = document.createElement("option");
						option.value = boardId;
						option.textContent = getSourceTitle(boardId) + " (" + boardId + ")";
						defaultSourceSelect.appendChild(option);
					}
					if (selectedSources.indexOf(selected) >= 0) defaultSourceSelect.value = selected;
				};
				const renderSourceList = () => {
					sourceTable.replaceChildren();
					const candidates = allConfigurations.filter((candidate) => candidate.connectorType !== "Composite" && candidate.boardId !== configuration.boardId);
					if (candidates.length === 0) {
						sourceTable.appendChild(createElement$1("span", "config-hint", "Configure the single-source boards (GitHub, Azure DevOps, Trello, ...) first."));
						return;
					}
					const table = createElement$1("table", "config-table");
					const head = createElement$1("thead", "");
					const headRow = createElement$1("tr", "");
					for (const caption of [
						"",
						"Source board",
						"Connector",
						"Area root"
					]) headRow.appendChild(createElement$1("th", "", caption));
					head.appendChild(headRow);
					table.appendChild(head);
					const tableBody = createElement$1("tbody", "");
					for (const candidate of candidates) {
						const line = createElement$1("tr", "");
						const checkbox = createElement$1("input", "");
						checkbox.type = "checkbox";
						checkbox.checked = selectedSources.indexOf(candidate.boardId) >= 0;
						const checkCell = createElement$1("td", "config-table-check");
						checkCell.appendChild(checkbox);
						line.appendChild(checkCell);
						line.appendChild(createElement$1("td", "", candidate.title));
						line.appendChild(createElement$1("td", "config-table-muted", getConnectorTypeInfo(candidate.connectorType).label));
						line.appendChild(createElement$1("td", "config-table-muted", "/" + candidate.boardId));
						line.classList.toggle("selected", checkbox.checked);
						line.addEventListener("click", (event) => {
							if (event.target !== checkbox) {
								checkbox.checked = !checkbox.checked;
								checkbox.dispatchEvent(new Event("change", { bubbles: true }));
							}
						});
						checkbox.addEventListener("change", () => {
							const index = selectedSources.indexOf(candidate.boardId);
							if (checkbox.checked && index < 0) selectedSources.push(candidate.boardId);
							else if (!checkbox.checked && index >= 0) selectedSources.splice(index, 1);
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
				let routingActive = info.type === "Composite";
				let routingFieldName = "BoardColumn";
				let routingVersion = 1;
				if (configuration.routingDefinition) {
					routingFieldName = configuration.routingDefinition.fieldName || "BoardColumn";
					routingVersion = configuration.routingDefinition.configurationVersion || 1;
				}
				const sourceRoutings = createSourceRoutings(configuration.routingDefinition || null);
				const sourceColors = /* @__PURE__ */ new Map();
				for (const mapping of configuration.sourceColors || []) if (mapping && mapping.key && mapping.color) sourceColors.set(mapping.key.toLowerCase(), mapping.color);
				const sourceBasedColors = createCheckbox(configuration.sourceBasedCardColors === true, "Source-based card colors - the cards are colored by their source board (not by their work item type)");
				const getSourceColor = (sourceBoardId) => {
					const configured = sourceColors.get(sourceBoardId.toLowerCase());
					if (configured !== void 0) return configured;
					const source = allConfigurations.find((candidate) => candidate.boardId === sourceBoardId);
					if (source === void 0) return getBoardColor("", sourceBoardId);
					return getBoardColor(source.color, source.boardId);
				};
				const getSourceRouting = (sourceBoardId) => {
					const key = sourceBoardId.toLowerCase();
					let entry = sourceRoutings.get(key);
					if (entry === void 0) {
						entry = {
							lines: [],
							displayOverride: ""
						};
						sourceRoutings.set(key, entry);
					}
					if (entry.lines.length === 0) entry.lines.push({
						routingKey: sourceBoardId,
						bindingFilter: ""
					});
					return entry;
				};
				const routingContainer = createElement$1("div", "config-routing editor-row-wide");
				const routingValidationBox = createElement$1("div", "config-routing-validation");
				const routingCards = createElement$1("div", "config-routing-cards");
				const fieldNameInput = createTextInput(routingFieldName);
				fieldNameInput.placeholder = "default: BoardColumn";
				fieldNameInput.addEventListener("input", () => {
					routingFieldName = fieldNameInput.value.trim();
				});
				routingContainer.appendChild(createRow("Routing field", fieldNameInput, "The name of the virtual field (use it as Columns / Group by). It does not have to exist in the sources.", true));
				routingContainer.appendChild(routingValidationBox);
				routingContainer.appendChild(routingCards);
				routingContainer.addEventListener("input", () => {
					scheduleRoutingValidation();
				});
				const createRoutingCard = (sourceBoardId) => {
					const entry = getSourceRouting(sourceBoardId);
					const card = createElement$1("div", "config-routing-card");
					const title = createElement$1("div", "config-routing-card-title");
					title.appendChild(document.createTextNode("Route to '"));
					title.appendChild(createElement$1("strong", "", getSourceTitle(sourceBoardId)));
					title.appendChild(document.createTextNode("' is represented by key-value:"));
					if (sourceBoardId === defaultSourceSelect.value) title.appendChild(createElement$1("span", "config-routing-card-badge", "default target for new cards"));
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
					const header = createElement$1("div", "config-routing-line config-routing-header");
					header.appendChild(createElement$1("span", "", "Routing key"));
					header.appendChild(createElement$1("span", "", "Binding filter"));
					header.appendChild(createElement$1("span", "", ""));
					card.appendChild(header);
					entry.lines.forEach((line, index) => {
						const lineElement = createElement$1("div", "config-routing-line");
						const keyInput = createTextInput(line.routingKey);
						keyInput.placeholder = "e.g. Customer A (or *)";
						const filterInput = createTextInput(line.bindingFilter);
						const updateFilterPlaceholder = () => {
							if (keyInput.value.trim() === WildcardRoutingKey) filterInput.placeholder = "e.g. TAG=Concern:* (empty = the key is kept on the board)";
							else filterInput.placeholder = "e.g. TAG=customer-a (empty = all cards)";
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
						if (index === 0) lineElement.appendChild(createElement$1("span", "config-routing-spacer", ""));
						else {
							const removeButton = createButton$1("✖", "button button-secondary", () => {
								entry.lines.splice(index, 1);
								renderRouting();
								scheduleRoutingValidation();
							});
							removeButton.title = "Remove this key mapping";
							lineElement.appendChild(removeButton);
						}
						card.appendChild(lineElement);
					});
					const cardActions = createElement$1("div", "config-actions");
					cardActions.appendChild(createButton$1("+ Add key mapping", "button button-secondary", () => {
						entry.lines.push({
							routingKey: "",
							bindingFilter: ""
						});
						renderRouting();
						scheduleRoutingValidation();
					}));
					card.appendChild(cardActions);
					const overrideInput = createTextInput(entry.displayOverride);
					overrideInput.placeholder = "e.g. TAG-=customer-a (applies to all cards of this source board)";
					overrideInput.addEventListener("input", () => {
						entry.displayOverride = overrideInput.value;
					});
					card.appendChild(createRow("Display override", overrideInput, void 0, true));
					return card;
				};
				const renderRouting = () => {
					routingContainer.hidden = !routingActive;
					routingCards.replaceChildren();
					if (!routingActive) return;
					const orderedSources = getOrderedSources();
					if (orderedSources.length === 0) {
						routingCards.appendChild(createElement$1("span", "config-hint", "Select the source boards above - every source board gets its own routing card."));
						return;
					}
					for (const sourceBoardId of orderedSources) routingCards.appendChild(createRoutingCard(sourceBoardId));
				};
				const collectRouting = () => {
					if (info.type !== "Composite" || !routingActive) return null;
					const rowsOfTable = [];
					let wildcardRow = {
						isEnabled: false,
						sourceBoardId: "",
						bindingFilter: "",
						displayOverride: ""
					};
					for (const sourceBoardId of selectedSources) {
						const entry = getSourceRouting(sourceBoardId);
						const displayOverride = entry.displayOverride.trim();
						for (const line of entry.lines) {
							const routingKey = line.routingKey.trim();
							const bindingFilter = line.bindingFilter.trim();
							if (routingKey === WildcardRoutingKey && !wildcardRow.isEnabled) wildcardRow = {
								isEnabled: true,
								sourceBoardId,
								bindingFilter,
								displayOverride
							};
							else rowsOfTable.push({
								routingKey,
								sourceBoardId,
								bindingFilter,
								displayOverride
							});
						}
					}
					return {
						fieldName: routingFieldName.trim(),
						mode: "Advanced",
						rows: rowsOfTable,
						wildcardRow,
						configurationVersion: routingVersion
					};
				};
				const getClientRoutingErrors = () => {
					const errors = [];
					if (selectedSources.length === 0) errors.push("Select at least one source board.");
					if (!routingActive) return errors;
					let wildcardCount = 0;
					for (const sourceBoardId of selectedSources) for (const line of getSourceRouting(sourceBoardId).lines) if (line.routingKey.trim() === WildcardRoutingKey) wildcardCount++;
					if (wildcardCount > 1) errors.push("The magic routing key '*' may only be used once in the whole routing table.");
					return errors;
				};
				const showRoutingValidation = (errors, warnings) => {
					routingValidationBox.replaceChildren();
					routingValidationBox.classList.remove("pending");
					routingValidationBox.classList.toggle("error", errors.length > 0);
					routingValidationBox.classList.toggle("warning", errors.length === 0 && warnings.length > 0);
					routingValidationBox.classList.toggle("success", errors.length === 0 && warnings.length === 0);
					if (errors.length === 0 && warnings.length === 0) {
						routingValidationBox.appendChild(createElement$1("span", "", "✔ The routing table is valid."));
						return;
					}
					const messages = createElement$1("ul", "config-routing-messages");
					for (const message of errors) messages.appendChild(createElement$1("li", "error", "✖ " + message));
					for (const message of warnings) messages.appendChild(createElement$1("li", "warning", "⚠ " + message));
					routingValidationBox.appendChild(messages);
				};
				const runRoutingValidation = async () => {
					const routingToValidate = collectRouting();
					if (routingToValidate === null) return;
					routingValidationRequest++;
					const requestNumber = routingValidationRequest;
					const clientErrors = getClientRoutingErrors();
					let result;
					try {
						result = await validateRoutingDefinition(routingToValidate, selectedSources.slice());
					} catch (error) {
						result = {
							errors: ["The routing table could not be validated: " + (error instanceof Error ? error.message : String(error))],
							warnings: []
						};
					}
					if (requestNumber !== routingValidationRequest) return;
					showRoutingValidation(clientErrors.concat(result.errors), result.warnings);
				};
				const scheduleRoutingValidation = () => {
					window.clearTimeout(routingValidationTimer);
					if (info.type !== "Composite" || !routingActive) return;
					routingValidationBox.classList.add("pending");
					routingValidationTimer = window.setTimeout(() => {
						runRoutingValidation();
					}, 2e3);
				};
				defaultSourceSelect.addEventListener("change", () => {
					renderRouting();
				});
				renderSourceList();
				renderDefaultSourceOptions(configuration.defaultSourceBoardId || "");
				renderRouting();
				if (info.type === "Composite" && routingActive) runRoutingValidation();
				const hiddenInNavigation = createCheckbox(configuration.isHiddenInNavigation === true, "hide this board in the board navigation (e.g. when it is only used as source of a multi-source board)");
				useTab("General");
				const boardHeading = createElement$1("div", "config-section-title config-board-heading editor-row-wide");
				boardHeading.appendChild(createElement$1("span", "", isNew ? "New " + info.label + " board" : "Board '" + configuration.boardId + "'"));
				rows.push(boardHeading);
				rows.push(createRow("Connector type", typeSelect, void 0, true));
				if (info.type === "Composite") useTab("Routing");
				else useTab("Connection");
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
						tokenPlaceholder = "Trello token, usually starting with 'ATTA' (required)";
						requiredInputs = [trelloBoardInput];
						break;
					case "FileSystem":
						titleInput.placeholder = "default: Files: directory name";
						requiredInputs = [directoryInput];
						rows.push(createRow("Directory (on the server)", directoryInput, "Every card is stored as JSON file in this directory; it is created if it does not exist.", true));
						break;
					case "Composite":
						titleInput.placeholder = "e.g. My personal board";
						titleInput.required = true;
						requiredInputs = [titleInput];
						rows.push(createElement$1("span", "config-hint editor-row-wide", "Combines the cards of several configured boards (any connector types) on one board. The credentials stay with the source boards. The area of every card starts with the id of its source board - new cards go to the selected target unless their area starts with another source board id."));
						rows.push(createElement$1("div", "config-section-title editor-row-wide", "Source boards"));
						rows.push(sourceTable);
						rows.push(createRow("Default target for new cards", defaultSourceSelect, "Only preselects the routing key in the create dialog; its routing card is always shown first.", true));
						rows.push(crossMoves.row);
						rows.push(sourceBasedColors.row);
						sourceBasedColors.input.addEventListener("change", () => {
							renderRouting();
							renderShownTypes();
						});
						rows.push(createElement$1("div", "config-section-title editor-row-wide", "Routing table"));
						rows.push(createElement$1("span", "config-hint editor-row-wide", "Every selected source board has its own card with at least one key mapping: the routing key (the value of the routing field on this board) and an optional binding filter (e.g. TAG=customer-a); new cards and moves write the binding values into the source. The display override (e.g. TAG-=customer-a) applies to all cards of the source board. The magic routing key '*' catches all other cards of its source board and may only be used once in the whole table (binding filter TAG=Concern:* keeps the key in the source, without filter the key is kept on the board)."));
						rows.push(routingContainer);
						break;
					default:
						titleInput.placeholder = "default: GitHub: owner/repository";
						tokenPlaceholder = "ghp_... / github_pat_... (empty = anonymous, public repos only)";
				}
				for (const input of requiredInputs) input.required = true;
				const tokenInput = createSecretInput(configuration.hasAccessToken, tokenPlaceholder);
				const gitHubSelection = createGitHubRepositorySelection(configuration, () => collect(), setStatus, () => {
					ensureMandatoryFields();
					renderFieldLayout();
				});
				useTab("General");
				rows.push(createRow("Title", titleInput, void 0, true));
				useTab("Connection");
				if (info.type === "GitHubIssues") {
					rows.push(createRow("Personal access token", tokenInput, "Fine-grained PAT with 'Issues: Read' (or 'Read and write' for editing) and 'Metadata: Read' to list the repositories. Stored encrypted on the server, never sent back to the browser.", true));
					rows.push(...gitHubSelection.rows);
					rows.push(createRow("Max. issues (per repository)", maxIssuesInput, "Open issues are loaded first (most recently updated first), recently closed ones fill the rest."));
					rows.push(createRow("Closed issues of the last ... days", closedDaysInput, "Only closed issues updated within this number of days are loaded (0 = no closed issues). Keeps the loading fast."));
				} else if (info.type === "AzureDevOps") rows.push(createRow("Personal access token", tokenInput, "PAT with scope 'Work Items: Read' (or 'Read & write' for editing). Stored encrypted on the server, never sent back to the browser.", true));
				else if (info.type === "Trello") rows.push(...createTrelloSetupRows({
					configuration,
					apiKeyInput,
					tokenInput,
					boardInput: trelloBoardInput,
					listMappingSelect,
					collect: () => collect(),
					setStatus,
					setTokenReceiver: (receiver) => {
						receiveTrelloToken = receiver;
					}
				}));
				if (info.type === "Composite") readOnly.input.nextSibling.textContent = " read-only board (no changes are written to the source boards)";
				useTab("General");
				rows.push(readOnly.row);
				rows.push(hiddenInNavigation.row);
				useTab("Connection");
				if (configuration.hasAccessToken && info.type === "GitHubIssues") rows.push(removeToken.row);
				const fullText = createCheckbox(configuration.allowFullTextApproximation === true, "approximate 'contains' filters on long texts via full-text search ('CONTAINS WORDS', word/prefix matching)");
				const clearableInput = createTextInput((configuration.clearableFieldNames || []).join(", "));
				clearableInput.placeholder = "e.g. Tags, AssignedTo, Custom.Severity (empty = nothing is cleared)";
				if (info.type === "AzureDevOps") {
					rows.push(createElement$1("div", "config-section-title editor-row-wide", "Advanced"));
					rows.push(fullText.row);
					rows.push(createRow("Clearable fields", clearableInput, "Fields which may be CLEARED when a whole card is saved with an empty value. By default empty values keep the current value, so no data gets lost. Editing single fields can always clear them.", true));
				}
				const fieldLayout = /* @__PURE__ */ new Map();
				const initialLayout = (configuration.fieldLayout || []).slice();
				for (const name of configuration.promotedFieldNames || []) initialLayout.push(createFieldLayoutEntry(name));
				for (const entry of completeFieldLayout(initialLayout)) fieldLayout.set(entry.fieldName.toLowerCase(), { ...entry });
				const fieldLabels = /* @__PURE__ */ new Map();
				const fieldTypes = /* @__PURE__ */ new Map();
				fieldLabels.set("trello.list", "Trello list");
				fieldLabels.set("github.repo", "Repo");
				const getMandatoryFieldNames = () => {
					const names = [];
					if (info.type === "Trello" && listMappingSelect.value === "TrelloList") names.push("Trello.List");
					if (info.type === "GitHubIssues" && gitHubSelection.isMultiRepository() && gitHubSelection.getMapping() === "Field") names.push("GitHub.Repo");
					return names;
				};
				const isMandatoryField = (key) => getMandatoryFieldNames().some((name) => name.toLowerCase() === key);
				const ensureMandatoryFields = () => {
					for (const fieldName of getMandatoryFieldNames()) {
						const key = fieldName.toLowerCase();
						let entry = fieldLayout.get(key);
						if (entry === void 0) {
							entry = {
								...createFieldLayoutEntry(fieldName),
								showOnCard: true,
								autoHide: true
							};
							fieldLayout.set(key, entry);
						}
						entry.showInColumns = true;
						entry.showInDetails = true;
					}
				};
				ensureMandatoryFields();
				let loadedFields = null;
				let loadingFields = null;
				const fieldLayoutTable = createElement$1("div", "config-source-table config-field-table editor-row-wide");
				const moveLayoutEntry = (key, targetKey, after) => {
					if (key === targetKey) return;
					const entries = Array.from(fieldLayout.entries());
					const index = entries.findIndex((candidate) => candidate[0] === key);
					if (index < 0) return;
					const moved = entries.splice(index, 1)[0];
					let target = entries.findIndex((candidate) => candidate[0] === targetKey);
					if (target < 0) return;
					if (after) target++;
					entries.splice(target, 0, moved);
					fieldLayout.clear();
					for (const entry of entries) fieldLayout.set(entry[0], entry[1]);
					renderFieldLayout();
					scheduleDirtyCheck();
				};
				const ensureFieldsLoaded = () => {
					if (loadedFields !== null) return Promise.resolve();
					if (loadingFields !== null) return loadingFields;
					if (!validate()) return Promise.resolve();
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
				let draggedKey = null;
				const renderFieldLayout = () => {
					fieldLayoutTable.replaceChildren();
					const table = createElement$1("table", "config-table config-field-layout-table");
					const head = createElement$1("thead", "");
					const headRow = createElement$1("tr", "");
					for (const caption of [
						"",
						"Field",
						"Columns / Groups",
						"In details",
						"On card",
						"Auto-hide",
						""
					]) headRow.appendChild(createElement$1("th", "", caption));
					head.appendChild(headRow);
					table.appendChild(head);
					const tableBody = createElement$1("tbody", "");
					for (const key of Array.from(fieldLayout.keys())) {
						const entry = fieldLayout.get(key);
						const isStandard = isStandardFieldName(entry.fieldName);
						const isMandatory = isMandatoryField(key);
						const line = createElement$1("tr", isStandard || isMandatory ? "config-field-standard" : "");
						const handleCell = createElement$1("td", "config-table-drag");
						const handle = createElement$1("span", "config-drag-handle", "☰");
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
							for (const element of Array.from(tableBody.querySelectorAll(".drop-before, .drop-after"))) element.classList.remove("drop-before", "drop-after");
						});
						line.addEventListener("dragover", (event) => {
							if (draggedKey === null || draggedKey === key) return;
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
							if (draggedKey === null) return;
							event.preventDefault();
							const after = line.classList.contains("drop-after");
							moveLayoutEntry(draggedKey, key, after);
						});
						const nameCell = createElement$1("td", "");
						let label = fieldLabels.get(key);
						if (isStandard) label = StandardFieldLabels[entry.fieldName] || entry.fieldName;
						if (label !== void 0 && label !== entry.fieldName) {
							nameCell.appendChild(createElement$1("span", "", label));
							if (!isStandard) nameCell.appendChild(createElement$1("span", "config-promoted-detail", entry.fieldName));
						} else nameCell.appendChild(createElement$1("span", "", entry.fieldName));
						if (isStandard) nameCell.appendChild(createElement$1("span", "config-promoted-detail", "standard field"));
						else if (isMandatory) nameCell.appendChild(createElement$1("span", "config-promoted-detail", "required by the connection settings"));
						else {
							const typeText = fieldTypes.get(key);
							if (typeText !== void 0) nameCell.title = entry.fieldName + " (" + typeText + ")";
						}
						line.appendChild(nameCell);
						const createSwitch = (checked, title) => {
							const input = createElement$1("input", "");
							input.type = "checkbox";
							input.checked = checked;
							input.title = title;
							const cell = createElement$1("td", "config-table-check");
							cell.appendChild(input);
							line.appendChild(cell);
							return input;
						};
						const columns = createSwitch(entry.showInColumns, "Offered in the Columns / Sub-columns / Group by selectors");
						const details = createSwitch(entry.showInDetails, "Shown in the card details");
						const onCard = createSwitch(entry.showOnCard, "Shown on the card itself (editable there, if the field is writable)");
						const autoHide = createSwitch(entry.autoHide, "Only shown on the card while the field is NEITHER used as column NOR as group (saves space)");
						if (isStandard || isMandatory) {
							columns.disabled = true;
							details.disabled = true;
						}
						const updateAutoHide = () => {
							autoHide.disabled = !(columns.checked && onCard.checked);
							if (autoHide.disabled) autoHide.checked = false;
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
						const removeCell = createElement$1("td", "config-table-remove");
						if (!isStandard && !isMandatory) {
							const removeButton = createButton$1("✕", "button button-secondary config-remove-button", () => {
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
					const addLine = createElement$1("tr", "config-field-add");
					addLine.appendChild(createElement$1("td", "config-table-drag", "+"));
					const addCell = createElement$1("td", "");
					addCell.colSpan = 6;
					const addSelect = createElement$1("select", "editor-input config-field-add-select");
					const placeholder = document.createElement("option");
					placeholder.value = "";
					placeholder.textContent = "Add field of " + info.systemName + "...";
					addSelect.appendChild(placeholder);
					if (loadedFields !== null) {
						const candidates = loadedFields.filter((field) => !fieldLayout.has(field.fieldName.toLowerCase())).sort((a, b) => (a.label || a.fieldName).localeCompare(b.label || b.fieldName));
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
							option.textContent = (field.label || field.fieldName) + " · " + field.fieldName + " · " + field.fieldType + (field.isWritable ? "" : " (read-only)");
							addSelect.appendChild(option);
						}
					}
					addSelect.value = "";
					const loadOnOpen = () => {
						if (loadedFields !== null) return;
						ensureFieldsLoaded().then(() => {
							const select = fieldLayoutTable.querySelector(".config-field-add-select");
							if (select !== null) select.focus();
						});
					};
					addSelect.addEventListener("mousedown", loadOnOpen);
					addSelect.addEventListener("keydown", loadOnOpen);
					addSelect.addEventListener("change", () => {
						const fieldName = addSelect.value;
						if (fieldName.length === 0 || fieldLayout.has(fieldName.toLowerCase())) return;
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
				rows.push(createElement$1("div", "config-section-title editor-row-wide", "Fields"));
				rows.push(createElement$1("span", "config-hint editor-row-wide", "Standard fields are always part of the board. Add further fields of " + info.systemName + " via the last line (newly added fields are shown in the details, but not on the card). Columns / Groups: offered in the Columns / Sub-columns / Group by selectors. On card: shown (and editable, if writable) on the card. Auto-hide: not shown on the card while the field is used as column or group. Drag the lines to change the order."));
				rows.push(fieldLayoutTable);
				const schemaInput = createElement$1("textarea", "editor-input config-schema");
				schemaInput.rows = 8;
				schemaInput.spellcheck = false;
				schemaInput.value = configuration.fieldSchemaJson || "";
				schemaInput.placeholder = "{\n  \"includeDiscoveredFields\": true,\n  \"fields\": [\n    { \"fieldName\": \"Custom.Severity\", \"label\": \"Severity\", \"allowedValues\": [\"1 - Critical\", \"2 - High\"] },\n    { \"fieldName\": \"System.Reason\", \"hidden\": true }\n  ]\n}";
				let schemaHint = "Optional. Declares/overrides the additional fields (label, type, allowed values, hidden, writable=false). Empty = only the fields discovered from " + info.systemName + ".";
				if (info.type !== "AzureDevOps" && info.type !== "Trello") schemaHint = "Optional. Declares the additional fields of the cards (fieldName, label, type, allowedValues, writable).";
				const schemaDetails = createElement$1("details", "config-schema-details editor-row-wide");
				schemaDetails.open = schemaInput.value.trim().length > 0;
				schemaDetails.appendChild(createElement$1("summary", "config-section-title", "Advanced: field schema (JSON)"));
				schemaDetails.appendChild(createRow("Field schema (JSON)", schemaInput, schemaHint, true));
				schemaInput.addEventListener("change", () => {
					loadedFields = null;
				});
				const formatSchema = () => {
					const text = schemaInput.value.trim();
					if (text.length === 0) return true;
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
				const schemaActions = createElement$1("div", "config-actions editor-row-wide");
				schemaActions.appendChild(createButton$1("Format", "button button-secondary", () => {
					if (formatSchema()) setStatus("", false);
				}));
				if (info.type === "AzureDevOps" || info.type === "Trello") schemaActions.appendChild(createButton$1("Load schema from " + info.systemName, "button button-secondary", async () => {
					if (!validate()) return;
					if (schemaInput.value.trim().length > 0 && !window.confirm("Replace the current field schema with the fields discovered from " + info.systemName + "?")) return;
					setStatus("Loading the fields of " + info.systemName + "...", false);
					try {
						schemaInput.value = await discoverFieldSchema(collect());
						loadedFields = null;
						setStatus("✔ Fields loaded - adjust (rename, hide, restrict) and save.", false);
					} catch (error) {
						setStatus(error instanceof Error ? error.message : String(error), true);
					}
				}));
				schemaDetails.appendChild(schemaActions);
				rows.push(schemaDetails);
				renderFieldLayout();
				const hiddenClasses = new Set(configuration.hiddenWorkItemClasses || []);
				const addedClasses = /* @__PURE__ */ new Set();
				const classColors = /* @__PURE__ */ new Map();
				for (const mapping of configuration.workItemClassColors || []) if (mapping && mapping.key && mapping.color) classColors.set(mapping.key.toLowerCase(), mapping.color);
				const shownTypesTable = createElement$1("div", "config-source-table editor-row-wide");
				const addTypeInput = createTextInput("");
				addTypeInput.placeholder = "e.g. AzureDevOps.Epic";
				const getInitialWorkItemClasses = () => {
					if (configuration.connectorType !== "Composite") return (configuration.knownWorkItemClasses || []).slice();
					const union = /* @__PURE__ */ new Set();
					for (const sourceBoardId of selectedSources) {
						const source = allConfigurations.find((candidate) => candidate.boardId === sourceBoardId);
						if (source === void 0) continue;
						const sourceHidden = new Set((source.hiddenWorkItemClasses || []).map((value) => value.toLowerCase()));
						for (const value of source.knownWorkItemClasses || []) if (!sourceHidden.has(value.toLowerCase())) union.add(value);
					}
					return Array.from(union);
				};
				let availableClasses = getInitialWorkItemClasses();
				const GitHubDefaultClass = "GitHub.Issue";
				const classLabels = /* @__PURE__ */ new Map();
				const initialClassLabelMappings = configuration.classLabelMappings || (info.type === "GitHubIssues" ? [{
					workItemClass: "GitHub.Bug",
					labels: ["bug"]
				}, {
					workItemClass: "GitHub.FeatureRequest",
					labels: ["enhancement"]
				}] : []);
				for (const mapping of initialClassLabelMappings) if (mapping && mapping.workItemClass) classLabels.set(mapping.workItemClass.toLowerCase(), {
					workItemClass: mapping.workItemClass,
					labels: (mapping.labels || []).join(", ")
				});
				const collectClassLabelMappings = () => Array.from(classLabels.values()).map((entry) => ({
					workItemClass: entry.workItemClass,
					labels: entry.labels.split(",").map((label) => label.trim()).filter((label) => label.length > 0)
				})).filter((mapping) => mapping.labels.length > 0);
				const getClassesWithoutLabels = () => {
					if (info.type !== "GitHubIssues") return [];
					return Array.from(classLabels.values()).filter((entry) => entry.labels.trim().length === 0 && addedClasses.has(entry.workItemClass)).map((entry) => entry.workItemClass);
				};
				const renderShownTypes = () => {
					shownTypesTable.replaceChildren();
					const candidates = new Set(availableClasses);
					if (info.type === "GitHubIssues") {
						candidates.add(GitHubDefaultClass);
						for (const entry of classLabels.values()) candidates.add(entry.workItemClass);
					}
					for (const value of hiddenClasses) candidates.add(value);
					for (const value of addedClasses) candidates.add(value);
					if (candidates.size === 0) {
						shownTypesTable.appendChild(createElement$1("span", "config-hint", "No work item types known yet - all types are shown (add a type by name to hide it)."));
						return;
					}
					const typeColorsActive = !(info.type === "Composite" && sourceBasedColors.input.checked);
					const table = createElement$1("table", "config-table");
					const head = createElement$1("thead", "");
					const headRow = createElement$1("tr", "");
					const captions = [
						"",
						"Work item type",
						typeColorsActive ? "Card color" : ""
					];
					if (info.type === "GitHubIssues") captions.push("Derived from labels");
					for (const caption of captions) headRow.appendChild(createElement$1("th", "", caption));
					head.appendChild(headRow);
					table.appendChild(head);
					const tableBody = createElement$1("tbody", "");
					for (const value of Array.from(candidates).sort((a, b) => a.localeCompare(b))) {
						const line = createElement$1("tr", "");
						const checkbox = createElement$1("input", "");
						checkbox.type = "checkbox";
						checkbox.checked = !hiddenClasses.has(value);
						const checkCell = createElement$1("td", "config-table-check");
						checkCell.appendChild(checkbox);
						line.appendChild(checkCell);
						line.appendChild(createElement$1("td", "", value));
						const colorCell = createElement$1("td", "config-table-color");
						if (typeColorsActive) {
							const configuredColor = classColors.get(value.toLowerCase());
							let shownColor = getStableColor(value);
							if (configuredColor !== void 0) shownColor = configuredColor;
							const colorPicker = createTextInput(shownColor, "color");
							colorPicker.className = "config-color-input";
							colorPicker.title = "Card color of '" + value + "'";
							colorPicker.addEventListener("click", (event) => event.stopPropagation());
							colorPicker.addEventListener("input", () => {
								classColors.set(value.toLowerCase(), colorPicker.value);
								resetButton.hidden = false;
							});
							const resetButton = createButton$1("↺", "button button-secondary config-color-reset", () => {
								classColors.delete(value.toLowerCase());
								colorPicker.value = getStableColor(value);
								resetButton.hidden = true;
							});
							resetButton.title = "Use the default color";
							resetButton.hidden = configuredColor === void 0;
							resetButton.addEventListener("click", (event) => event.stopPropagation());
							colorCell.appendChild(colorPicker);
							colorCell.appendChild(resetButton);
						}
						line.appendChild(colorCell);
						if (info.type === "GitHubIssues") {
							const labelCell = createElement$1("td", "");
							if (value.toLowerCase() === GitHubDefaultClass.toLowerCase()) labelCell.appendChild(createElement$1("span", "config-hint", "default - all issues without a type label"));
							else {
								const key = value.toLowerCase();
								const labelInput = createTextInput(classLabels.has(key) ? classLabels.get(key).labels : "");
								labelInput.placeholder = addedClasses.has(value) ? "label(s), e.g. EPIC (required)" : "no labels = type is not derived";
								labelInput.title = "Issues with one of these labels (comma separated) get the type '" + value + "'. The first label is set when a card gets this type; the labels are not shown as tags.";
								labelInput.addEventListener("click", (event) => event.stopPropagation());
								labelInput.addEventListener("input", () => {
									classLabels.set(key, {
										workItemClass: value,
										labels: labelInput.value
									});
								});
								labelCell.appendChild(labelInput);
							}
							line.appendChild(labelCell);
						}
						line.classList.toggle("selected", checkbox.checked);
						line.addEventListener("click", (event) => {
							if (event.target !== checkbox) {
								checkbox.checked = !checkbox.checked;
								checkbox.dispatchEvent(new Event("change", { bubbles: true }));
							}
						});
						checkbox.addEventListener("change", () => {
							if (checkbox.checked) hiddenClasses.delete(value);
							else hiddenClasses.add(value);
							line.classList.toggle("selected", checkbox.checked);
						});
						tableBody.appendChild(line);
					}
					table.appendChild(tableBody);
					shownTypesTable.appendChild(table);
				};
				useTab("General");
				rows.push(createElement$1("div", "config-section-title editor-row-wide", "Appearance"));
				let selectedIcon = configuration.iconName || "kanban";
				let selectedColor = getBoardColor(configuration.color, configuration.boardId || titleInput.value || "new");
				const appearance = createElement$1("div", "config-appearance editor-row-wide");
				const iconList = createElement$1("div", "config-icon-list");
				const colorList = createElement$1("div", "config-color-list");
				const colorInput = createTextInput(selectedColor, "color");
				colorInput.className = "config-color-input";
				colorInput.title = "Custom color";
				const swatchList = createElement$1("div", "config-color-swatches");
				colorList.appendChild(swatchList);
				colorList.appendChild(colorInput);
				const renderAppearance = () => {
					iconList.replaceChildren();
					for (const icon of BoardIcons) {
						const button = createButton$1("", "config-icon-choice", () => {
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
						const swatch = createButton$1("", "config-color-choice", () => {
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
				appearance.appendChild(createElement$1("span", "editor-caption", "Icon and color (board navigation)"));
				appearance.appendChild(iconList);
				appearance.appendChild(colorList);
				rows.push(appearance);
				renderAppearance();
				rows.push(createElement$1("div", "config-section-title editor-row-wide", "Shown work item types"));
				rows.push(createElement$1("span", "config-hint editor-row-wide", "Only ticked work item types are shown on this board. Newly discovered types are shown by default."));
				rows.push(shownTypesTable);
				const addTypeActions = createElement$1("div", "config-inline editor-row-wide");
				addTypeActions.appendChild(addTypeInput);
				addTypeActions.appendChild(createButton$1("Add type", "button button-secondary", () => {
					const value = addTypeInput.value.trim();
					if (value.length > 0) {
						addedClasses.add(value);
						if (info.type === "GitHubIssues" && value.toLowerCase() !== GitHubDefaultClass.toLowerCase() && !classLabels.has(value.toLowerCase())) classLabels.set(value.toLowerCase(), {
							workItemClass: value,
							labels: ""
						});
						addTypeInput.value = "";
						renderShownTypes();
					}
				}));
				rows.push(addTypeActions);
				renderShownTypes();
				const tagRows = [];
				const findTagRow = (tag) => {
					const key = tag.trim().toLowerCase();
					return tagRows.find((row) => row.tag.trim().toLowerCase() === key);
				};
				const getOrAddTagRow = (tag) => {
					let row = findTagRow(tag);
					if (row === void 0) {
						row = {
							tag: tag.trim(),
							semantic: "Tag",
							value: "",
							color: "",
							isManual: false
						};
						tagRows.push(row);
					}
					return row;
				};
				for (const entry of configuration.tagSemantics || []) if (entry && entry.tag) {
					const row = getOrAddTagRow(entry.tag);
					row.semantic = entry.semantic || "Tag";
					row.value = entry.value || "";
				}
				for (const mapping of configuration.tagColors || []) if (mapping && mapping.key && mapping.color) getOrAddTagRow(mapping.key).color = mapping.color;
				const tagTable = createElement$1("div", "config-source-table config-tag-table editor-row-wide");
				const renderTags = () => {
					tagTable.replaceChildren();
					if (tagRows.length === 0) {
						tagTable.appendChild(createElement$1("span", "config-hint", "No tags known yet - add a tag manually below."));
						return;
					}
					const table = createElement$1("table", "config-table");
					const head = createElement$1("thead", "");
					const headRow = createElement$1("tr", "");
					for (const caption of [
						"Tag",
						"Color",
						"Semantic Representation",
						"Value",
						""
					]) headRow.appendChild(createElement$1("th", "", caption));
					head.appendChild(headRow);
					table.appendChild(head);
					const tableBody = createElement$1("tbody", "");
					const sortedRows = tagRows.slice().sort((a, b) => a.tag.localeCompare(b.tag));
					for (const row of sortedRows) {
						const line = createElement$1("tr", "");
						const tagCell = createElement$1("td", "");
						if (row.isManual) {
							const tagInput = createTextInput(row.tag);
							tagInput.placeholder = "tag";
							tagInput.addEventListener("input", () => {
								row.tag = tagInput.value;
							});
							tagCell.appendChild(tagInput);
						} else tagCell.textContent = row.tag;
						line.appendChild(tagCell);
						const colorCell = createElement$1("td", "config-table-color");
						let shownColor = DefaultTagColor;
						if (row.color.length > 0) shownColor = row.color;
						const colorPicker = createTextInput(shownColor, "color");
						colorPicker.className = "config-color-input";
						colorPicker.title = "Color of the tag '" + row.tag + "'";
						const resetButton = createButton$1("↺", "button button-secondary config-color-reset", () => {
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
						const semanticCell = createElement$1("td", "");
						const semanticSelect = createElement$1("select", "editor-input");
						for (const kind of TagSemanticKinds) {
							const option = document.createElement("option");
							option.value = kind;
							if (kind === "Tag") option.textContent = "(plain tag)";
							else option.textContent = kind;
							semanticSelect.appendChild(option);
						}
						semanticSelect.value = row.semantic || "Tag";
						semanticCell.appendChild(semanticSelect);
						line.appendChild(semanticCell);
						const valueCell = createElement$1("td", "");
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
						const removeCell = createElement$1("td", "config-table-remove");
						const removeButton = createButton$1("✖", "button button-secondary config-remove-button", () => {
							row.color = "";
							row.semantic = "Tag";
							row.value = "";
							if (row.isManual || !knownTags.has(row.tag.trim().toLowerCase())) tagRows.splice(tagRows.indexOf(row), 1);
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
				const knownTags = /* @__PURE__ */ new Set();
				const loadKnownTags = () => {
					const boardIds = [];
					if (!isNew) boardIds.push(configuration.boardId);
					if (info.type === "Composite") for (const sourceBoardId of selectedSources) boardIds.push(sourceBoardId);
					for (const boardId of boardIds) getBoardCatalog(boardId).then((catalog) => {
						if (catalog === null) return;
						let added = false;
						for (const entry of catalog.tags || []) if (entry && entry.value) {
							knownTags.add(entry.value.trim().toLowerCase());
							if (findTagRow(entry.value) === void 0) {
								getOrAddTagRow(entry.value);
								added = true;
							}
						}
						if (added) renderTags();
					}).catch(() => {});
				};
				useTab("Tags");
				rows.push(createElement$1("div", "config-section-title editor-row-wide", "Tags"));
				rows.push(createElement$1("span", "config-hint editor-row-wide", "The tags of this board and its source boards are always listed. Every tag can get its own color on this board (default: gray) and a semantic representation: ConcernArea (value: area path), State (value: root state), SubState (value: e.g. 'Working.Review'), High/LowPriorityIndicator (priority marker). Only tags with explicit settings are stored in the board configuration."));
				rows.push(tagTable);
				const addTagInput = createTextInput("");
				addTagInput.placeholder = "new tag";
				const addTagActions = createElement$1("div", "config-inline editor-row-wide");
				addTagActions.appendChild(addTagInput);
				addTagActions.appendChild(createButton$1("Add tag", "button button-secondary", () => {
					const value = addTagInput.value.trim();
					if (value.length === 0) return;
					const isNewRow = findTagRow(value) === void 0;
					const row = getOrAddTagRow(value);
					if (isNewRow) row.isManual = true;
					if (row.color.length === 0) row.color = DefaultTagColor;
					addTagInput.value = "";
					renderTags();
				}));
				rows.push(addTagActions);
				renderTags();
				loadKnownTags();
				const findClassName = (key) => {
					const found = availableClasses.concat(Array.from(hiddenClasses), Array.from(addedClasses)).find((candidate) => candidate.toLowerCase() === key);
					if (found === void 0) return key;
					return found;
				};
				const findSourceBoardId = (key) => {
					const found = selectedSources.find((candidate) => candidate.toLowerCase() === key);
					if (found === void 0) return key;
					return found;
				};
				const collect = () => ({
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
					promotedFieldNames: Array.from(fieldLayout.values()).filter((entry) => !isStandardFieldName(entry.fieldName)).map((entry) => entry.fieldName),
					fieldLayout: Array.from(fieldLayout.values()).map((entry) => ({ ...entry })),
					workItemClassColors: Array.from(classColors.entries()).map((entry) => ({
						key: findClassName(entry[0]),
						color: entry[1]
					})),
					sourceBasedCardColors: info.type === "Composite" && sourceBasedColors.input.checked,
					sourceColors: Array.from(sourceColors.entries()).map((entry) => ({
						key: findSourceBoardId(entry[0]),
						color: entry[1]
					})),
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
					tagSemantics: tagRows.filter((row) => row.tag.trim().length > 0 && row.semantic !== "Tag").map((row) => ({
						tag: row.tag.trim(),
						semantic: row.semantic,
						value: row.value.trim()
					})),
					tagColors: tagRows.filter((row) => row.tag.trim().length > 0 && row.color.length > 0).map((row) => ({
						key: row.tag.trim(),
						color: row.color
					}))
				});
				let workItemClassesRequest = 0;
				const refreshWorkItemClasses = () => {
					workItemClassesRequest++;
					const request = workItemClassesRequest;
					availableClasses = getInitialWorkItemClasses();
					renderShownTypes();
					if (info.type === "Composite" && selectedSources.length === 0) return;
					if (info.type !== "Composite" && isNew) return;
					getWorkItemClasses(collect()).then((classes) => {
						if (request !== workItemClassesRequest) return;
						const merged = new Set(availableClasses);
						for (const value of classes) merged.add(value);
						availableClasses = Array.from(merged);
						renderShownTypes();
					}).catch(() => {});
				};
				refreshWorkItemClasses();
				const validate = () => {
					for (const input of requiredInputs) if (!input.checkValidity()) {
						const panel = input.closest(".config-tab-panel");
						if (panel !== null) selectTab(panel.getAttribute("data-tab"));
						input.reportValidity();
						return false;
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
						setDirty(false);
						setStatus("✔ Saved - the board '" + boardId + "' is available now.", false);
						await reloadList(boardId);
					} catch (error) {
						setStatus(error instanceof Error ? error.message : String(error), true);
					}
				});
				actions.appendChild(saveButton);
				if (info.type !== "Composite") {
					useTab("Connection");
					const connectionActions = createElement$1("div", "config-actions editor-row-wide");
					connectionActions.appendChild(testButton);
					rows.push(connectionActions);
				}
				if (!isNew) {
					const deleteButton = createButton$1("Delete board", "button button-danger config-delete-button", async () => {
						if (!window.confirm("Remove the board '" + configuration.boardId + "' (" + info.systemName + " is not affected)?")) return;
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
				const tabBar = createElement$1("div", "config-tabs editor-row-wide");
				const tabButtons = /* @__PURE__ */ new Map();
				const tabPanels = /* @__PURE__ */ new Map();
				for (const tab of configTabOrder) {
					const tabList = tabRows.get(tab);
					if (tabList === void 0 || tabList.length === 0) continue;
					const panel = createElement$1("div", "config-tab-panel editor-row-wide");
					panel.setAttribute("data-tab", tab);
					panel.replaceChildren(...tabList);
					tabPanels.set(tab, panel);
					const tabButton = createButton$1(tab, "config-tab", () => selectTab(tab));
					tabButtons.set(tab, tabButton);
					tabBar.appendChild(tabButton);
				}
				selectTab = (tab) => {
					let effectiveTab = tab;
					if (!tabPanels.has(effectiveTab)) effectiveTab = "General";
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
				const cleanSnapshot = JSON.stringify(collect());
				updateDirty = () => {
					setDirty(JSON.stringify(collect()) !== cleanSnapshot);
				};
				setDirty(false);
			};
			let updateDirty = () => {};
			const scheduleDirtyCheck = () => {
				window.setTimeout(() => updateDirty(), 0);
			};
			editor.addEventListener("input", scheduleDirtyCheck);
			editor.addEventListener("change", scheduleDirtyCheck);
			editor.addEventListener("click", scheduleDirtyCheck);
			const reloadList = async (selectBoardId) => {
				selectedBoardId = selectBoardId;
				const configurations = await getConnectorConfigurations();
				allConfigurations = configurations;
				list.replaceChildren();
				let selected = null;
				for (const configuration of configurations) {
					const item = createButton$1("", "config-list-item", () => {
						if (item === dirtyListItem || !confirmDiscard()) return;
						list.querySelectorAll(".config-list-item").forEach((element) => element.classList.remove("active", "dirty"));
						item.classList.add("active");
						dirtyListItem = item;
						selectedBoardId = configuration.boardId;
						setStatus("", false);
						renderEditor(configuration);
					});
					const info = getConnectorTypeInfo(configuration.connectorType);
					item.appendChild(createElement$1("span", "config-list-title", configuration.title));
					item.appendChild(createElement$1("span", "config-list-detail", info.label + " · " + describeSource(configuration) + (configuration.hasAccessToken ? " · 🔑" : "")));
					const marker = createElement$1("span", "config-list-dirty", "●");
					marker.title = "Unsaved changes";
					item.appendChild(marker);
					if (configuration.boardId === selectBoardId) {
						item.classList.add("active");
						selected = configuration;
						dirtyListItem = item;
					}
					const orderControls = createElement$1("span", "config-list-order");
					const moveUpButton = createButton$1("↑", "config-list-order-button", async () => {
						if (!confirmDiscard()) return;
						try {
							await moveConnectorConfiguration(configuration.boardId, -1);
							await reloadList(selectedBoardId);
						} catch (error) {
							setStatus(error instanceof Error ? error.message : String(error), true);
						}
					});
					moveUpButton.title = "Move board up";
					moveUpButton.disabled = configurations.indexOf(configuration) === 0;
					const moveDownButton = createButton$1("↓", "config-list-order-button", async () => {
						if (!confirmDiscard()) return;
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
					const entry = createElement$1("div", "config-list-entry");
					entry.appendChild(item);
					entry.appendChild(orderControls);
					list.appendChild(entry);
				}
				const addItem = createButton$1("+ Add board", "config-list-item config-list-add", () => {
					if (addItem === dirtyListItem || !confirmDiscard()) return;
					list.querySelectorAll(".config-list-item").forEach((element) => element.classList.remove("active", "dirty"));
					addItem.classList.add("active");
					dirtyListItem = addItem;
					selectedBoardId = null;
					setStatus("", false);
					renderEditor(createNewConfiguration("GitHubIssues"));
				});
				const addMarker = createElement$1("span", "config-list-dirty", "●");
				addMarker.title = "Unsaved changes";
				addItem.appendChild(addMarker);
				list.appendChild(addItem);
				if (selected !== null) renderEditor(selected);
				else {
					addItem.classList.add("active");
					dirtyListItem = addItem;
					renderEditor(createNewConfiguration("GitHubIssues"));
				}
			};
			dialog.addEventListener("cancel", (event) => {
				if (!confirmDiscard()) event.preventDefault();
			});
			dialog.addEventListener("close", () => {
				window.clearTimeout(routingValidationTimer);
				window.removeEventListener("message", onWindowMessage);
				if (trelloChannel !== null) trelloChannel.close();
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
	// src/pendingCards.ts
	var StorageKey = "uwi-board-outbox-v1";
	var TemporaryFailureMarker = "[temporarily unavailable]";
	var RetryDelays = [
		2e3,
		5e3,
		1e4,
		3e4,
		6e4
	];
	/** How long a created card is waited for within the reloaded cards (it may be filtered out by the view). */
	var SyncTimeout = 12e4;
	var SyncReloadInterval = 3e3;
	/**
	* True for errors which may disappear by themselves: no network / backend not reachable (fetch throws a TypeError),
	* gateway / server overload status codes and connection problems of the target system reported by the backend.
	*/
	function isTemporaryFailure(error) {
		if (error instanceof UjmwFaultError) return error.message.indexOf(TemporaryFailureMarker) >= 0;
		if (error instanceof TypeError) return true;
		const message = error instanceof Error ? error.message : String(error);
		return /^HTTP (0|408|429|50[234])\b/.test(message);
	}
	function createLocalId() {
		return "local-" + Date.now().toString(36) + "-" + Math.random().toString(36).substring(2, 10);
	}
	var PendingCardOutbox = class {
		constructor(options) {
			this.options = options;
			this.entries = [];
			this.timer = 0;
			this.processing = false;
			this.entries = this.load();
			for (const entry of this.entries) if (entry.state === "sending") {
				entry.state = "offline";
				entry.nextAttemptAt = 0;
			}
			this.save();
			window.addEventListener("online", () => this.retryOffline());
			this.schedule(0);
		}
		/** Queues a new card and starts sending it. */
		add(boardId, card) {
			const entry = {
				localId: createLocalId(),
				boardId,
				card,
				createdAt: Date.now(),
				state: "sending",
				attempts: 0,
				lastError: "",
				key: null,
				nextAttemptAt: 0,
				createdRemotelyAt: 0
			};
			this.entries.push(entry);
			this.changed();
			this.schedule(0);
			return entry;
		}
		getEntries(boardId) {
			return this.entries.filter((entry) => entry.boardId === boardId);
		}
		find(localId) {
			return this.entries.find((entry) => entry.localId === localId);
		}
		/**
		* The cards of the board including the pending ones (as placeholders marked with 'clientSyncState'); a pending card
		* whose key is part of the loaded cards has completed the roundtrip and is removed from the outbox.
		*/
		merge(boardId, loadedCards) {
			const loadedKeys = new Set(loadedCards.map((card) => card.origin + "#" + card.originRelatedId));
			let removed = false;
			const hiddenKeys = /* @__PURE__ */ new Set();
			const placeholders = [];
			for (const entry of this.entries.slice()) {
				if (entry.boardId !== boardId) continue;
				const keyText = entry.key !== null ? entry.key.origin + "#" + entry.key.originRelatedId : "";
				if (keyText && loadedKeys.has(keyText)) {
					if (!entry.titleUpdatePending) {
						this.entries.splice(this.entries.indexOf(entry), 1);
						removed = true;
						continue;
					}
					hiddenKeys.add(keyText);
				}
				placeholders.push(this.toPlaceholder(entry));
			}
			const result = loadedCards.filter((card) => !hiddenKeys.has(card.origin + "#" + card.originRelatedId)).concat(placeholders);
			if (removed) this.save();
			return result;
		}
		/**
		* Changes the title of a pending card (the only change which is allowed until the card is synchronized): cards which
		* were not sent yet get the new title within their payload, already sent / created cards get it as update afterwards.
		*/
		setTitle(localId, title) {
			const entry = this.find(localId);
			if (entry === void 0 || title.trim().length === 0) return;
			entry.card = {
				...entry.card,
				title: title.trim()
			};
			if (entry.state === "sending" || entry.state === "syncing") entry.titleUpdatePending = true;
			this.changed();
			this.schedule(0);
		}
		/** Sends a failed / offline card again (immediately). */
		retry(localId) {
			const entry = this.find(localId);
			if (entry === void 0 || entry.state === "sending" || entry.state === "syncing") return;
			entry.state = "offline";
			entry.nextAttemptAt = 0;
			this.changed();
			this.schedule(0);
		}
		/** Removes a card from the outbox (it is not created). */
		discard(localId) {
			const entry = this.find(localId);
			if (entry === void 0 || entry.state === "sending") return;
			this.entries.splice(this.entries.indexOf(entry), 1);
			this.changed();
		}
		retryOffline() {
			for (const entry of this.entries) if (entry.state === "offline") entry.nextAttemptAt = 0;
			this.schedule(0);
		}
		toPlaceholder(entry) {
			const card = { ...entry.card };
			card.origin = entry.key !== null ? entry.key.origin : "";
			card.originRelatedId = entry.key !== null ? entry.key.originRelatedId : "new";
			card.title = String(entry.card["title"] || "");
			card.concernArea = String(entry.card["concernArea"] || "/");
			card.progressState = String(entry.card["progressState"] || "New");
			card.manualReorderedPriority = Number(entry.card["manualReorderedPriority"]) || 0;
			card.assignedTo = String(entry.card["assignedTo"] || "");
			card.tags = entry.card["tags"] || [];
			card.clientSyncState = entry.state;
			card.clientLocalId = entry.localId;
			card.clientSyncError = entry.lastError;
			return card;
		}
		schedule(delay) {
			window.clearTimeout(this.timer);
			this.timer = window.setTimeout(() => {
				this.process();
			}, Math.max(0, delay));
		}
		async process() {
			if (this.processing) return;
			this.processing = true;
			try {
				const now = Date.now();
				for (const entry of this.entries.slice()) if ((entry.state === "sending" || entry.state === "offline") && entry.nextAttemptAt <= now) await this.send(entry);
				for (const entry of this.entries.slice()) if (entry.state === "syncing" && entry.titleUpdatePending && entry.key !== null && entry.nextAttemptAt <= Date.now()) await this.sendTitle(entry);
				let needsReload = false;
				for (const entry of this.entries.slice()) {
					if (entry.state !== "syncing") continue;
					if (Date.now() - entry.createdRemotelyAt > SyncTimeout && !entry.titleUpdatePending) {
						this.entries.splice(this.entries.indexOf(entry), 1);
						this.changed();
					} else needsReload = true;
				}
				if (needsReload) try {
					await this.options.reload();
				} catch {}
			} finally {
				this.processing = false;
			}
			this.scheduleNext();
		}
		scheduleNext() {
			let next = Number.MAX_VALUE;
			for (const entry of this.entries) if (entry.state === "syncing") next = Math.min(next, Date.now() + SyncReloadInterval);
			else if (entry.state === "sending" || entry.state === "offline") next = Math.min(next, entry.nextAttemptAt);
			if (next !== Number.MAX_VALUE) this.schedule(next - Date.now());
		}
		async send(entry) {
			if (entry.attempts > 0) try {
				await this.options.reload();
				const existing = this.options.findCreated(entry);
				if (existing !== null) {
					this.markCreated(entry, existing);
					return;
				}
			} catch (error) {
				if (isTemporaryFailure(error)) {
					this.markOffline(entry, error);
					return;
				}
			}
			entry.state = "sending";
			entry.attempts++;
			entry.titleUpdatePending = false;
			this.changed();
			try {
				const key = await this.options.send(entry.boardId, entry.card);
				if (key === null) throw new Error("The card could not be created.");
				this.markCreated(entry, key);
			} catch (error) {
				if (isTemporaryFailure(error)) this.markOffline(entry, error);
				else {
					entry.state = "failed";
					entry.lastError = error instanceof Error ? error.message : String(error);
					this.changed();
				}
			}
		}
		async sendTitle(entry) {
			try {
				await this.options.updateTitle(entry.boardId, entry.key, String(entry.card["title"] || ""));
				entry.titleUpdatePending = false;
				entry.lastError = "";
				entry.createdRemotelyAt = Date.now();
			} catch (error) {
				entry.lastError = error instanceof Error ? error.message : String(error);
				if (isTemporaryFailure(error)) entry.nextAttemptAt = Date.now() + RetryDelays[RetryDelays.length - 1];
				else entry.titleUpdatePending = false;
			}
			this.changed();
		}
		markCreated(entry, key) {
			entry.key = key;
			entry.state = "syncing";
			entry.lastError = "";
			entry.createdRemotelyAt = Date.now();
			entry.nextAttemptAt = 0;
			this.changed();
		}
		markOffline(entry, error) {
			entry.state = "offline";
			entry.lastError = error instanceof Error ? error.message : String(error);
			entry.nextAttemptAt = Date.now() + RetryDelays[Math.min(Math.max(entry.attempts - 1, 0), RetryDelays.length - 1)];
			this.changed();
		}
		changed() {
			this.save();
			this.options.onChanged();
		}
		load() {
			try {
				const text = window.localStorage.getItem(StorageKey);
				if (text) {
					const parsed = JSON.parse(text);
					if (Array.isArray(parsed)) return parsed;
				}
			} catch {}
			return [];
		}
		save() {
			try {
				window.localStorage.setItem(StorageKey, JSON.stringify(this.entries));
			} catch {}
		}
	};
	// src/toasts.ts
	var MaxToasts = 6;
	var container = null;
	function getContainer() {
		if (container === null || !container.isConnected) {
			container = document.createElement("div");
			container.className = "toast-stack";
			container.setAttribute("role", "alert");
			document.body.appendChild(container);
		}
		return container;
	}
	/**
	* Shows an error message as red toast (top right, closed by a click).
	*/
	function showErrorToast(message) {
		const stack = getContainer();
		for (const existing of Array.from(stack.children)) if (existing.dataset.message === message) {
			const count = Number(existing.dataset.count || "1") + 1;
			existing.dataset.count = String(count);
			const counter = existing.querySelector(".toast-count");
			if (counter !== null) counter.textContent = "×" + count;
			stack.prepend(existing);
			return;
		}
		const toast = document.createElement("div");
		toast.className = "toast toast-error";
		toast.dataset.message = message;
		toast.dataset.count = "1";
		toast.title = "Click to close";
		const text = document.createElement("div");
		text.className = "toast-text";
		text.textContent = message;
		toast.appendChild(text);
		const counter = document.createElement("span");
		counter.className = "toast-count";
		toast.appendChild(counter);
		const close = document.createElement("button");
		close.type = "button";
		close.className = "toast-close";
		close.textContent = "✕";
		close.setAttribute("aria-label", "Close");
		toast.appendChild(close);
		toast.addEventListener("click", () => toast.remove());
		stack.prepend(toast);
		while (stack.children.length > MaxToasts) stack.lastElementChild?.remove();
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
			this.quickTagContainer = createElement("div", "filter-quick-tags");
			this.quickTags = [];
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
			this.element.appendChild(this.quickTagContainer);
			this.element.appendChild(this.clearButton);
			this.element.appendChild(this.addForm);
			this.render();
		}
		/**
		* Sets the fields offered by the '+' form (built-in fields plus the promoted fields of the board).
		*/
		setFields(fields, rerenderOpenForm = true) {
			this.fields = fields;
			if (rerenderOpenForm && !this.addForm.hidden) this.renderAddForm();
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
		* Sets the known tags which are offered as quick filter buttons (one click = 'Tag contains <tag>').
		*/
		setQuickTags(tags) {
			this.quickTags = tags.slice();
			this.renderQuickTags();
		}
		hasTagFilter(tag) {
			return this.chips.some((chip) => {
				return chip.kind === "field" && chip.fieldName === "Tags" && chip.operator === "in" && chip.text.toLowerCase() === tag.toLowerCase();
			});
		}
		renderQuickTags() {
			this.quickTagContainer.replaceChildren();
			for (const tag of this.quickTags) {
				const isActive = this.hasTagFilter(tag);
				const button = createButton(tag, isActive ? "filter-quick-tag active" : "filter-quick-tag", isActive ? "A filter for the tag '" + tag + "' exists already" : "Filter by the tag '" + tag + "'", () => this.addTagFilter(tag));
				button.disabled = isActive;
				this.quickTagContainer.appendChild(button);
			}
			this.quickTagContainer.hidden = this.quickTags.length === 0;
			let rows = 1;
			if (this.quickTags.length > 16) rows = 3;
			else if (this.quickTags.length > 8) rows = 2;
			this.quickTagContainer.style.setProperty("--quick-tag-rows", String(rows));
		}
		/**
		* Adds an AND condition 'Tag contains <tag>' (e.g. after a click on a tag of a card); duplicates are ignored.
		*/
		addTagFilter(tag) {
			if (this.hasTagFilter(tag)) return;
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
			this.renderQuickTags();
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
	var railWideStorageKey = "uwi-board-rail-wide";
	/** Whether the board rail was pinned wide (icon + name); failures of the local storage are ignored. */
	function loadRailWide() {
		try {
			return window.localStorage.getItem(railWideStorageKey) === "true";
		} catch (error) {
			return false;
		}
	}
	function saveRailWide(wide) {
		try {
			window.localStorage.setItem(railWideStorageKey, wide ? "true" : "false");
		} catch (error) {
			console.warn("The state of the board rail could not be stored.", error);
		}
	}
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
	* The routing field of the current board: the configured routing field of a routing table, otherwise the
	* virtual 'Board.RoutingKey' field (both are stored by the board itself, not by the connected systems).
	*/
	var currentRoutingFieldName = BoardRoutingFieldName;
	function getRoutingFieldName(board) {
		if (board !== void 0 && board.routingFieldName) return board.routingFieldName;
		return BoardRoutingFieldName;
	}
	function getCreationRoutingFieldNames(board) {
		if (board.storageFieldNames !== null && board.storageFieldNames !== void 0 && board.storageFieldNames.length > 0) return board.storageFieldNames;
		if (board.routingFieldName && board.routingFieldName !== "Board.RoutingKey") return [board.routingFieldName];
		if (board.sources !== null && board.sources !== void 0 && board.sources.length > 1) return ["ConcernArea"];
		return [];
	}
	/**
	* Fills a dimension selector with the dimensions in the order of the field layout of the board (built-in dimensions
	* of the standard fields and the groupable promoted fields); the routing field is always on top.
	*/
	function populateDimensionSelect(select, labels) {
		select.replaceChildren();
		const routingFields = getGroupableFields().filter((field) => field.fieldName === currentRoutingFieldName);
		for (const field of routingFields) select.appendChild(createFieldOption(field));
		if (labels.none !== void 0) select.appendChild(createBuiltInOption("none", labels.none));
		for (const dimension of getOrderedDimensions()) {
			if (isFieldDimension(dimension)) {
				const field = getFieldDefinition(dimension);
				if (field !== void 0 && field.fieldName !== currentRoutingFieldName) select.appendChild(createFieldOption(field));
				continue;
			}
			const label = labels[dimension];
			if (label !== void 0) select.appendChild(createBuiltInOption(dimension, label));
		}
	}
	function createBuiltInOption(dimension, label) {
		const option = document.createElement("option");
		option.value = dimension;
		option.textContent = label;
		return option;
	}
	function createFieldOption(field) {
		const option = document.createElement("option");
		option.value = toFieldDimension(field.fieldName);
		option.textContent = (field.label || field.fieldName) + (field.isWritable ? "" : " (read-only)");
		option.title = field.fieldName;
		return option;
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
	* Maps the PascalCase names of the universal fields (as returned by the card editor) onto the camelCase
	* properties of a WorkItem; additional fields keep their name.
	*/
	function toWireFieldName(fieldName) {
		if ([
			"Title",
			"Class",
			"ProgressState",
			"ConcernArea",
			"AssignedTo",
			"Tags",
			"ProgressNote",
			"BodyContent",
			"BodyContentMimetype"
		].indexOf(fieldName) >= 0) return fieldName.charAt(0).toLowerCase() + fieldName.substring(1);
		return fieldName;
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
			this.backgroundRefreshTimer = 0;
			this.backgroundRefreshCount = 0;
			this.backgroundRefreshBoardId = "";
			this.cards = [];
			this.viewStates = /* @__PURE__ */ new Map();
			this.filterStates = /* @__PURE__ */ new Map();
			this.filterBar = new FilterBar((chips) => this.onFiltersChanged(chips));
			this.filteredBoardId = "";
			this.catalogBoardId = "";
			this.loadSequence = 0;
			this.outbox = new PendingCardOutbox({
				send: (boardId, card) => addCard(boardId, card),
				updateTitle: async (boardId, key, title) => {
					await tryUpdateCardFields(boardId, {
						origin: key.origin,
						originRelatedId: key.originRelatedId
					}, { Title: title });
				},
				reload: () => this.reloadForOutbox(),
				findCreated: (entry) => this.findCreatedCard(entry),
				onChanged: () => this.render()
			});
			this.loadedBoardId = "";
			this.boardLoadState = "none";
			this.pendingUpdate = Promise.resolve();
			this.boardSelector = document.createElement("select");
			this.readOnlyBadge = document.createElement("span");
			this.columnsSelector = createSelect(ColumnDimensionLabels);
			this.secondLevelSelector = createSelect(DimensionLabels);
			this.groupBySelector = createSelect(DimensionLabels);
			this.crossColumnSwitch = document.createElement("input");
			this.crossColumnField = createSwitch(this.crossColumnSwitch, "Within column", "Cross-column rows");
			this.showHiddenSwitch = document.createElement("input");
			this.showHiddenField = createSwitch(this.showHiddenSwitch, "", "Show hidden columns");
			this.reloadButton = document.createElement("button");
			this.newCardButton = document.createElement("button");
			this.settingsButton = document.createElement("button");
			this.cardLimitSelector = document.createElement("select");
			this.cardOrderSelector = document.createElement("select");
			this.statusElement = document.createElement("span");
			this.boardElement = document.createElement("main");
			this.boardRail = document.createElement("nav");
			this.boardRailList = document.createElement("div");
			this.railPinButton = document.createElement("button");
			this.mobileBoardButton = document.createElement("button");
			this.mobileBoardList = document.createElement("div");
			this.mobileQuery = window.matchMedia("(max-width: 700px)");
			this.mobileColumnIndex = 0;
			this.deferredRenderTimer = 0;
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
		* The boards offered within the navigation: hidden boards are skipped unless they are currently opened.
		*/
		get navigationBoards() {
			return this.boards.filter((board) => board.isHiddenInNavigation !== true || board.boardId === this.currentBoardId);
		}
		/**
		* Renders the board rail (left edge, wider screens): one colored icon per board, plus the name when pinned wide.
		*/
		renderBoardRail() {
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
					if (this.boardSelector.value === board.boardId) return;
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
		renderMobileBoardPicker() {
			this.mobileBoardButton.replaceChildren();
			this.mobileBoardList.replaceChildren();
			const current = this.currentBoard;
			if (current !== void 0) {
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
					if (this.boardSelector.value === board.boardId) return;
					this.boardSelector.value = board.boardId;
					this.renderBoardRail();
					this.loadCards();
				});
				this.mobileBoardList.appendChild(item);
			}
		}
		setRailWide(wide) {
			this.boardRail.classList.toggle("wide", wide);
			this.railPinButton.classList.toggle("active", wide);
			this.railPinButton.replaceChildren(createIconSvg(wide ? ChromeIcons.collapse : ChromeIcons.expand, 16));
			this.railPinButton.title = wide ? "Collapse: show only the board icons" : "Expand: show the board icons with their names";
			saveRailWide(wide);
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
				this.renderBoardRail();
				await this.loadCards();
			} catch (error) {
				this.cards = [];
				this.loadedBoardId = "";
				this.setBoardLoadState("failed");
				this.reportError(error);
			}
		}
		async loadCards(refreshCatalog = false) {
			const boardId = this.currentBoardId;
			const sequence = ++this.loadSequence;
			if (boardId !== this.loadedBoardId) {
				this.cards = [];
				this.loadedBoardId = "";
				this.setBoardLoadState("loading");
			}
			if (boardId && this.catalogBoardId !== boardId) {
				await this.loadCatalog(boardId, refreshCatalog);
				if (sequence !== this.loadSequence) return;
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
				const filter = buildFilterTree(this.filterBar.getChips(), board === void 0 ? null : board.fullTextFieldNames);
				const view = this.currentView;
				const cards = await getCards(boardId, filter, view.cardLimit, view.newestFirst);
				if (sequence !== this.loadSequence) return;
				this.cards = cards;
				this.loadedBoardId = boardId;
				this.boardLoadState = "none";
				this.refreshFilterFields(false);
				this.render();
				let statusText = cards.length + " cards";
				if (cards.length >= view.cardLimit) statusText += view.newestFirst ? " (limit reached - newest shown)" : " (limit reached - oldest shown)";
				if (filter !== null) statusText += " (filtered)";
				if (this.isBoardLoadingInBackground(boardId)) statusText += " - still loading in the background...";
				this.setStatus(statusText);
				this.scheduleBackgroundRefresh(boardId);
			} catch (error) {
				if (sequence === this.loadSequence) {
					if (this.loadedBoardId !== boardId) this.setBoardLoadState("failed");
					this.reportError(error);
				}
			}
		}
		isBoardLoadingInBackground(boardId) {
			const board = this.boards.find((candidate) => candidate.boardId === boardId);
			return board !== void 0 && board.isLoadingInBackground === true;
		}
		/**
		* While the board still loads in the background, its descriptor (field metadata) and its cards are fetched again
		* every 3 seconds (at most 20 times per board) - the UI stays usable meanwhile.
		*/
		scheduleBackgroundRefresh(boardId) {
			window.clearTimeout(this.backgroundRefreshTimer);
			if (boardId !== this.backgroundRefreshBoardId) {
				this.backgroundRefreshBoardId = boardId;
				this.backgroundRefreshCount = 0;
			}
			if (!this.isBoardLoadingInBackground(boardId) || this.backgroundRefreshCount >= 20) return;
			this.backgroundRefreshTimer = window.setTimeout(async () => {
				if (this.currentBoardId !== boardId) return;
				this.backgroundRefreshCount++;
				try {
					this.boards = await getBoards();
					this.renderBoardRail();
				} catch {}
				if (this.currentBoardId === boardId) await this.loadCards();
			}, 3e3);
		}
		/**
		* Shows the loading ring (spinning grey while loading, red and stopped after a failure) instead of the cards.
		*/
		setBoardLoadState(state) {
			this.boardLoadState = state;
			const ring = document.createElement("div");
			ring.className = "board-loading-ring";
			if (state === "failed") ring.classList.add("failed");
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
		async loadCatalog(boardId, refresh) {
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
		refreshFilterFields(rerenderOpenForm) {
			const board = this.currentBoard;
			const filterableFields = (board === void 0 ? [] : board.fields || []).filter((field) => field.fieldName !== currentRoutingFieldName);
			this.filterBar.setFields(getFilterableFields(filterableFields, (fieldName) => this.getKnownValues(fieldName)), rerenderOpenForm);
		}
		syncViewControls() {
			const board = this.currentBoard;
			this.readOnlyBadge.hidden = !(board && board.isReadOnly);
			const view = this.currentView;
			currentRoutingFieldName = getRoutingFieldName(board);
			setFieldDefinitions(board === void 0 ? [] : board.fields);
			setFieldLayout(board === void 0 ? [] : board.fieldLayout);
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
			if (!isDimensionAvailable(view.secondLevel)) view.secondLevel = "none";
			if (!isDimensionAvailable(view.groupBy)) view.groupBy = "none";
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
			window.clearTimeout(this.deferredRenderTimer);
			if (this.boardElement.querySelector(".card.editing") !== null) {
				this.deferredRenderTimer = window.setTimeout(() => this.render(), 400);
				return;
			}
			const board = this.currentBoard;
			const isReadOnly = board === void 0 || board.isReadOnly;
			const cards = this.loadedBoardId ? this.outbox.merge(this.loadedBoardId, this.cards) : this.cards;
			if (this.currentBoardId) saveViewState(this.currentBoardId, this.currentView);
			this.newCardButton.disabled = isReadOnly;
			this.updateHiddenColumnsSwitch();
			this.filterBar.setQuickTags(this.getKnownValues("Tags"));
			if (this.boardLoadState !== "none") {
				this.setBoardLoadState(this.boardLoadState);
				return;
			}
			if (this.mobileQuery.matches) {
				this.boardElement.classList.add("mobile");
				renderMobileBoard(this.boardElement, cards, this.currentView, {
					onViewChanged: () => this.render(),
					onCardDropped: isReadOnly ? null : (card, target) => this.moveCard(card, target),
					onCardOpened: (card) => this.editCard(card),
					onTagClicked: (tag) => this.filterBar.addTagFilter(tag),
					onCreateCard: isReadOnly ? void 0 : (assignments, zoneCards, atTop) => this.createCard(assignments, zoneCards, atTop),
					getGroupValues: (dimension) => this.getKnownGroupValues(dimension),
					cardFields: getCardFields(this.currentView),
					cardStandardFields: getCardStandardFields(this.currentView),
					onFieldChanged: isReadOnly ? void 0 : (card, field, value) => this.updateCardField(card, field, value),
					getStandardFieldOptions: isReadOnly ? void 0 : (card, standardField) => this.getStandardFieldOptions(standardField),
					onStandardFieldChanged: isReadOnly ? void 0 : (card, standardField, value) => this.updateStandardField(card, standardField, value)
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
				onTitleChanged: isReadOnly ? void 0 : (card, title) => this.updateCard(card, { Title: title }),
				onPendingTitleChanged: (card, title) => this.outbox.setTitle(card.clientLocalId || "", title),
				onCardContextMenu: (card, event, startTitleEdit) => this.showCardMenu(card, event, startTitleEdit, isReadOnly),
				getColumnMenuItems: isReadOnly ? void 0 : (node) => this.getRoutingColumnMenuItems(node),
				onCreateCard: isReadOnly ? void 0 : (assignments, zoneCards, atTop) => this.createCard(assignments, zoneCards, atTop),
				getGroupValues: (dimension) => this.getKnownGroupValues(dimension),
				onAddColumn: this.isRoutingColumnView(isReadOnly) ? () => this.addRoutingColumn() : void 0,
				cardFields: getCardFields(this.currentView),
				cardStandardFields: getCardStandardFields(this.currentView),
				onFieldChanged: isReadOnly ? void 0 : (card, field, value) => this.updateCardField(card, field, value),
				getStandardFieldOptions: isReadOnly ? void 0 : (card, standardField) => this.getStandardFieldOptions(standardField),
				onStandardFieldChanged: isReadOnly ? void 0 : (card, standardField, value) => this.updateStandardField(card, standardField, value)
			});
		}
		/** The 'show hidden columns' switch is only offered if columns of the current view are hidden. */
		updateHiddenColumnsSwitch() {
			const view = this.currentView;
			const hiddenCount = countHiddenColumns(this.cards, view);
			this.showHiddenField.hidden = hiddenCount === 0 && !view.showHiddenColumns;
			this.showHiddenSwitch.checked = view.showHiddenColumns;
			const onText = this.showHiddenField.querySelector(".switch-on");
			if (onText !== null) onText.textContent = "Show hidden columns (" + hiddenCount + ")";
		}
		/** The '+' button right of the last column is offered when the (first level) columns are the board columns. */
		isRoutingColumnView(isReadOnly) {
			if (isReadOnly) return false;
			return this.currentView.columns === toFieldDimension(getRoutingFieldName(this.currentBoard));
		}
		addRoutingColumn() {
			const boardId = this.currentBoardId;
			const routingKey = window.prompt("Name of the new board column", "");
			if (routingKey !== null && routingKey.trim().length > 0) this.runRoutingKeyAction(() => addRoutingKey(boardId, routingKey.trim()), "Board column added.");
		}
		/**
		* Asks for the title and creates a new card. The assignments (e.g. of the column) are applied to the new card,
		* so it appears within the column it was created in - above ('atTop') or below the given cards of that column.
		*/
		async createCard(assignments, zoneCards, atTop) {
			const board = this.currentBoard;
			if (board === void 0 || board.isReadOnly) return;
			try {
				const pending = {
					origin: "",
					originRelatedId: "",
					title: "",
					concernArea: "/",
					progressState: "New",
					manualReorderedPriority: 0,
					assignedTo: "",
					tags: []
				};
				const fieldChanges = {};
				let preselectedClass = void 0;
				for (const assignment of assignments) if (assignment.dimension === "workItemType") preselectedClass = assignment.value;
				else applyAssignment(pending, assignment, board, fieldChanges);
				const workItemClasses = this.getKnownValues("Class");
				const routingFieldNames = getCreationRoutingFieldNames(board);
				const editorFields = getDetailFields();
				for (const routingFieldName of routingFieldNames.slice().reverse()) {
					if (editorFields.some((field) => field.fieldName.toLowerCase() === routingFieldName.toLowerCase())) continue;
					const routingField = (board.fields || []).find((field) => field.fieldName.toLowerCase() === routingFieldName.toLowerCase());
					if (routingField !== void 0) editorFields.unshift(routingField);
				}
				const createCandidate = (values) => {
					const candidate = {
						concernArea: pending.concernArea,
						progressState: pending.progressState,
						assignedTo: pending.assignedTo,
						tags: pending.tags,
						manualReorderedPriority: this.getNewCardPriority(zoneCards, atTop)
					};
					for (const fieldName of Object.keys(fieldChanges)) candidate[fieldName] = fieldChanges[fieldName];
					for (const fieldName of Object.keys(values)) candidate[toWireFieldName(fieldName)] = values[fieldName];
					return candidate;
				};
				const values = await openCardEditor(pending, {
					workItemClasses,
					workItemClass: preselectedClass !== void 0 ? preselectedClass : this.getMostUsedClass(workItemClasses),
					readOnly: false,
					states: this.getKnownValues("ProgressState"),
					areas: this.getKnownValues("ConcernArea"),
					assignees: this.getKnownValues("AssignedTo"),
					tags: this.getKnownValues("Tags"),
					fields: editorFields,
					isNew: true,
					routingFieldNames,
					validateNewCard: async (candidateValues) => {
						try {
							return await validateCard(this.currentBoardId, createCandidate(candidateValues), true);
						} catch (error) {
							console.warn("Validating the new card failed" + (isTemporaryFailure(error) ? " (not reachable)" : ""), error);
							if (isTemporaryFailure(error)) return [];
							return [{ message: "The card could not be validated: " + (error instanceof Error ? error.message : String(error)) }];
						}
					}
				});
				if (values === null) return;
				const newCard = createCandidate(values);
				this.outbox.add(this.currentBoardId, newCard);
				this.setStatus("Card created - synchronizing...");
			} catch (error) {
				this.reportError(error);
			}
		}
		/** Outbox: reloads the cards of the current board (waiting for created cards / before a card is sent again). */
		async reloadForOutbox() {
			if (this.currentBoardId && this.boardLoadState === "none") await this.loadCards();
		}
		/**
		* Outbox: a card which was created by an attempt whose response got lost (same title / type, created after the
		* card was queued) - prevents duplicates when the card is sent again.
		*/
		findCreatedCard(entry) {
			if (entry.boardId !== this.loadedBoardId) return null;
			const title = String(entry.card["title"] || "");
			const workItemClass = entry.card["class"] ? String(entry.card["class"]) : "";
			const toleranceMs = 3e5;
			for (const card of this.cards) {
				if (card.title !== title || workItemClass && card.class && card.class !== workItemClass) continue;
				const created = card["createdTimestamp"] ? Date.parse(String(card["createdTimestamp"])) : NaN;
				if (!isNaN(created) && created >= entry.createdAt - toleranceMs) return {
					origin: card.origin,
					originRelatedId: card.originRelatedId
				};
			}
			return null;
		}
		/** A click on a pending card: failed cards can be sent again or discarded, the others only show their state. */
		handlePendingCard(card) {
			const localId = card.clientLocalId || "";
			switch (card.clientSyncState) {
				case "failed":
					if (window.confirm("The card could not be created:\n" + (card.clientSyncError || "") + "\n\nOK = try again, Cancel = discard the card")) this.outbox.retry(localId);
					else if (window.confirm("Discard the card '" + card.title + "'?")) this.outbox.discard(localId);
					return;
				case "offline":
					if (window.confirm("The card is not created yet - the target is not reachable (" + (card.clientSyncError || "") + "). It is sent again automatically.\n\nOK = try again now, Cancel = keep waiting")) this.outbox.retry(localId);
					return;
				default: this.setStatus("The card is being synchronized...");
			}
		}
		/**
		* The type of most of the loaded cards (preselection of the type of new cards), the first type if no card is loaded.
		*/
		getMostUsedClass(workItemClasses) {
			const counts = /* @__PURE__ */ new Map();
			for (const card of this.cards) if (card.class && workItemClasses.indexOf(card.class) >= 0) counts.set(card.class, (counts.get(card.class) || 0) + 1);
			let result = workItemClasses.length > 0 ? workItemClasses[0] : void 0;
			let maximum = 0;
			for (const [workItemClass, count] of counts) if (count > maximum) {
				result = workItemClass;
				maximum = count;
			}
			return result;
		}
		/**
		* Priority of a new card: above the first or below the last card of the column (the board sorts by priority DESC).
		* Without any cards in the column the card is placed above all loaded cards.
		*/
		getNewCardPriority(zoneCards, atTop) {
			if (zoneCards.length === 0) return this.getTopPriority();
			if (atTop) return (Number(zoneCards[0].manualReorderedPriority) || 0) + priorityStep;
			return (Number(zoneCards[zoneCards.length - 1].manualReorderedPriority) || 0) - priorityStep;
		}
		/** A priority above all loaded cards (new cards appear on top). */
		getTopPriority() {
			let top = 0;
			for (const card of this.cards) {
				const priority = Number(card.manualReorderedPriority) || 0;
				if (priority > top) top = priority;
			}
			return top + priorityStep;
		}
		/**
		* Context menu entries of the board columns (field 'Board.RoutingKey', stored by the board itself):
		* rename a column, remove an empty column (adding is done by the '+' button right of the last column).
		*/
		getRoutingColumnMenuItems(node) {
			if (node.dimension !== toFieldDimension(getRoutingFieldName(this.currentBoard))) return [];
			const boardId = this.currentBoardId;
			const isRealColumn = node.value !== EmptyFieldLabel;
			return [{
				label: "Rename board column...",
				disabled: !isRealColumn,
				onClick: () => {
					const routingKey = window.prompt("New name of the board column '" + node.value + "'", node.value);
					if (routingKey !== null && routingKey.trim().length > 0) this.runRoutingKeyAction(() => renameRoutingKey(boardId, node.value, routingKey.trim()), "Board column renamed.");
				}
			}, {
				label: "Remove board column",
				disabled: !isRealColumn || node.cards.length > 0,
				onClick: () => {
					this.runRoutingKeyAction(() => removeRoutingKey(boardId, node.value), "Board column removed.");
				}
			}];
		}
		async runRoutingKeyAction(action, successText) {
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
		* The values offered by the inline editor of a standard field on a card (null = not editable inline).
		* Only the assignee is edited inline - state and area are changed by moving the card or within the card dialog.
		*/
		getStandardFieldOptions(standardField) {
			if (standardField === StandardFields.assignedTo) return this.getKnownValues("AssignedTo");
			return null;
		}
		/**
		* Saves a standard field which was edited inline on a card.
		*/
		updateStandardField(card, standardField, value) {
			if (standardField === StandardFields.assignedTo) this.updateCard(card, { AssignedTo: value });
		}
		/**
		* Saves an additional field which was edited inline on a card (invalid values are reported, the card is re-rendered).
		*/
		updateCardField(card, field, value) {
			let parsed;
			try {
				parsed = parseFieldValue(field, value);
			} catch (error) {
				this.reportError(error);
				this.render();
				return;
			}
			const changedFields = {};
			changedFields[field.fieldName] = parsed;
			this.updateCard(card, changedFields);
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
		getKnownGroupValues(dimension) {
			if (dimension.startsWith("field:")) {
				const definition = getFieldDefinition(dimension);
				return definition !== void 0 && definition.allowedValues !== null ? definition.allowedValues.slice() : [];
			}
			switch (dimension) {
				case "statusCategory": return Array.from(new Set(this.getKnownValues("ProgressState").map((state) => getRootState(state))));
				case "status": return this.getKnownValues("ProgressState");
				case "area": return this.getKnownValues("ConcernArea");
				case "areaRoot": return Array.from(new Set(this.getKnownValues("ConcernArea").map((area) => getAreaRoot(area))));
				case "assignedTo": {
					const values = this.getKnownValues("AssignedTo");
					if (values.indexOf("(unassigned)") < 0) values.unshift(UnassignedLabel);
					return values;
				}
				case "workItemType": return this.getKnownValues("Class");
				case "origin": return this.collectDistinct((card) => card.origin || "", []);
				default: return [];
			}
		}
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
			if (card.clientSyncState) {
				this.handlePendingCard(card);
				return;
			}
			const board = this.currentBoard;
			const isReadOnly = board === void 0 || board.isReadOnly;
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
						addComment: async (text, textMimetype) => {
							isCommentAdded = true;
							return await addComment(boardId, card, text, textMimetype);
						}
					}
				});
				if (changedFields === null) {
					if (isCommentAdded) await this.loadCards();
					return;
				}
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
			showErrorToast(message);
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
