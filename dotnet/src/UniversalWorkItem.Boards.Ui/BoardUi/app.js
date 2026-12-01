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
	* IBoardManagementService.GetBoards()
	*/
	async function getBoards() {
		return await invokeUjmw(managementServiceUrl, "GetBoards", {}) || [];
	}
	/**
	* IWorkItemRepository.GetEntities() of the given board, ordered by the global priority (DESC).
	* The filter is evaluated by the connector (e.g. translated into WIQL for Azure DevOps); null = all cards.
	*/
	async function getCards(boardId, filter = null, limit = 1e3) {
		let effectiveFilter = {
			matchAll: true,
			negate: false,
			predicates: [],
			subTree: []
		};
		if (filter !== null) effectiveFilter = filter;
		return await invokeUjmw(getWorkItemServiceUrl(boardId), "GetEntities", {
			filter: effectiveFilter,
			sortedBy: ["^ManualReorderedPriority"],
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
	var FieldDimensionPrefix = "field:";
	/** Label of the column/group of cards which have no value in a field dimension. */
	var EmptyFieldLabel = "(empty)";
	var DimensionLabels = {
		none: "(none)",
		status: "Status",
		areaRoot: "Area root (source)",
		area: "Area (tree)",
		assignedTo: "Assigned to",
		origin: "Origin"
	};
	/** The first column level always needs a dimension ('none' is not offered). */
	var ColumnDimensionLabels = {
		status: "Status",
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
			collapsedGroups: /* @__PURE__ */ new Set()
		};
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
			case "status": return getRootState(card.progressState);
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
		if (dimension === "status") return result.sort((a, b) => getStateOrder(a) - getStateOrder(b));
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
		for (const value of getDistinctValues(cards, "status")) if (states.indexOf(value) < 0) states.push(value);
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
			label,
			path,
			dimension: assignment.dimension,
			depth,
			cards,
			assignments,
			children: [],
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
		if (dimension === "status" && dimensionIndex === 0) values = getAllStateValues(cards);
		else if (isFieldDimension(dimension) && dimensionIndex === 0) values = getAllFieldValues(cards, dimension);
		else values = getDistinctValues(cards, dimension);
		const keyPrefix = parent === null ? "" : parent.key + "|";
		return values.map((value) => createNode(context, dimensionIndex, parent, keyPrefix + dimension + "=" + value, value, {
			dimension,
			value,
			subtree: false
		}, cards.filter((card) => getDimensionValue(card, dimension) === value), depth, null));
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
	function createCard(card, callbacks) {
		const rootState = getRootState(card.progressState);
		const element = createElement$2("article", "card state-border-" + rootState.toLowerCase());
		element.title = "Priority: " + String(card.manualReorderedPriority);
		element.appendChild(createElement$2("div", "card-title", card.title));
		const meta = createElement$2("div", "card-meta");
		meta.appendChild(createElement$2("span", "state-badge state-" + rootState.toLowerCase(), getSubStateLabel(card.progressState)));
		meta.appendChild(createElement$2("span", "card-id", card.origin + " #" + card.originRelatedId));
		element.appendChild(meta);
		element.appendChild(createElement$2("div", "card-area", card.concernArea || "/"));
		if (card.assignedTo) element.appendChild(createElement$2("div", "card-assignee", card.assignedTo));
		if (card.tags && card.tags.length > 0) {
			const tags = createElement$2("div", "card-tags");
			for (const tag of card.tags) tags.appendChild(createElement$2("span", "tag", tag));
			element.appendChild(tags);
		}
		element.tabIndex = 0;
		element.addEventListener("click", () => callbacks.onCardOpened(card));
		element.addEventListener("keydown", (event) => {
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				callbacks.onCardOpened(card);
			}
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
			header.appendChild(createElement$2("span", "group-title", group));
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
		if (node.dimension === "status") header.classList.add("state-header-" + node.label.toLowerCase());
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
			if (view.groupBy === "status") groupHeader.classList.add("state-header-" + group.toLowerCase());
			groupHeader.appendChild(createElement$2("span", "group-chevron", collapsed ? "▸" : "▾"));
			groupHeader.appendChild(createElement$2("span", "group-title", group));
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
			if (leaf.dimension === "status") tab.classList.add("state-header-" + leaf.label.toLowerCase());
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
			if (leaf.dimension === "status") header.classList.add("state-header-" + leaf.label.toLowerCase());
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
	// src/cardEditor.ts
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
			kind: "text",
			suggestions: [],
			getValue: (card) => asText(card.progressState)
		},
		{
			fieldName: "ConcernArea",
			label: "Area",
			kind: "text",
			suggestions: [],
			getValue: (card) => asText(card.concernArea)
		},
		{
			fieldName: "AssignedTo",
			label: "Assigned to",
			kind: "text",
			suggestions: [],
			getValue: (card) => asText(card.assignedTo)
		},
		{
			fieldName: "Tags",
			label: "Tags (comma separated)",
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
			kind: "multiline",
			suggestions: null,
			getValue: (card) => asText(card["bodyContent"])
		}
	];
	/**
	* Creates the editor field of a promoted additional field.
	*/
	function createDynamicField(definition) {
		let kind = "text";
		if (definition.fieldType === "html" || definition.fieldType === "plainText") kind = "multiline";
		let suggestions = null;
		if (definition.allowedValues && definition.allowedValues.length > 0) suggestions = definition.allowedValues;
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
			default: return field.suggestions;
		}
	}
	function createInput(field, value, options, container) {
		let input;
		if (field.kind === "multiline") {
			const textArea = document.createElement("textarea");
			textArea.rows = 8;
			input = textArea;
		} else {
			const textInput = document.createElement("input");
			textInput.type = "text";
			const suggestions = getSuggestions(field, options);
			if (suggestions !== null && suggestions.length > 0) {
				const datalist = document.createElement("datalist");
				datalist.id = "card-editor-suggestions-" + ++datalistSequence;
				for (const suggestion of suggestions) {
					const option = document.createElement("option");
					option.value = suggestion;
					datalist.appendChild(option);
				}
				container.appendChild(datalist);
				textInput.setAttribute("list", datalist.id);
			}
			input = textInput;
		}
		input.className = "editor-input";
		input.name = field.fieldName;
		input.value = value;
		input.readOnly = options.readOnly || field.definition !== void 0 && !field.definition.isWritable;
		return input;
	}
	/**
	* Opens a modal editor for the given card.
	* Resolves the CHANGED fields (PascalCase field names, ready for 'TryUpdateEntityFields')
	* or null if the editor was cancelled / nothing was changed.
	*/
	function openCardEditor(card, options) {
		return new Promise((resolve) => {
			const dialog = document.createElement("dialog");
			dialog.className = "editor-dialog state-border-" + getRootState(card.progressState).toLowerCase();
			const form = document.createElement("form");
			form.method = "dialog";
			form.className = "editor-form";
			const header = document.createElement("div");
			header.className = "editor-header";
			const heading = document.createElement("h2");
			heading.className = "editor-title";
			heading.textContent = options.readOnly ? "Card" : "Edit card";
			const identity = document.createElement("span");
			identity.className = "editor-identity";
			identity.textContent = card.origin + " #" + card.originRelatedId;
			header.appendChild(heading);
			header.appendChild(identity);
			form.appendChild(header);
			const body = document.createElement("div");
			body.className = "editor-body";
			const inputs = /* @__PURE__ */ new Map();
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
				const row = document.createElement("label");
				row.className = field.kind === "multiline" ? "editor-row editor-row-wide" : "editor-row";
				const caption = document.createElement("span");
				caption.className = "editor-caption";
				caption.textContent = field.label;
				row.appendChild(caption);
				const input = createInput(field, field.getValue(card), options, row);
				row.appendChild(input);
				body.appendChild(row);
				inputs.set(field, input);
			}
			form.appendChild(body);
			const buttons = document.createElement("div");
			buttons.className = "confirm-buttons";
			const cancelButton = document.createElement("button");
			cancelButton.type = "button";
			cancelButton.className = "button button-secondary";
			cancelButton.textContent = options.readOnly ? "Close" : "Cancel";
			buttons.appendChild(cancelButton);
			let saveButton = null;
			if (!options.readOnly) {
				saveButton = document.createElement("button");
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
			form.addEventListener("submit", () => {
				if (options.readOnly) return;
				const changes = {};
				for (const [field, input] of inputs) {
					const newText = field.kind === "multiline" ? input.value : input.value.trim();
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
				if (Object.keys(changes).length > 0) result = changes;
			});
			dialog.addEventListener("close", () => {
				dialog.remove();
				resolve(result);
			});
			dialog.showModal();
			const firstInput = inputs.get(editorFields[0]);
			if (firstInput !== void 0 && !options.readOnly) firstInput.focus();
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
			promotedFieldNames: []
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
	* Resolves the id of the last saved board (null, if nothing was changed).
	*/
	function openConfigurationDialog() {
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
					promotedFieldNames: Array.from(promotedOriginalNames.values())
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
			reloadList(null).catch((error) => {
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
	*/
	function getFilterableFields(fields) {
		const result = builtInFilterableFields.slice();
		for (const field of fields || []) {
			if (!field || !field.fieldName || !field.isPromoted) continue;
			result.push({
				fieldName: field.fieldName,
				label: field.label || field.fieldName,
				fieldType: field.fieldType,
				operators: getOperatorsForType(field.fieldType),
				allowedValues: field.allowedValues || []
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
	* The filter bar below the toolbar: a full-text input (Enter = new bubble), the filter bubbles
	* (linked with AND / OR, click = enable/disable, x = remove) and a '+' button to add field conditions.
	*/
	var FilterBar = class {
		constructor(onChanged) {
			this.element = createElement("div", "filter-bar");
			this.chips = [];
			this.fields = [];
			this.searchInput = createElement("input", "filter-search");
			this.chipContainer = createElement("div", "filter-chips");
			this.addButton = createButton("+", "filter-add", "Add a field filter", () => this.toggleAddForm());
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
			const getSelectedField = () => {
				return this.fields.find((field) => field.fieldName === fieldSelect.value);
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
			};
			fieldSelect.addEventListener("change", () => {
				syncField();
				syncOperator();
			});
			operatorSelect.addEventListener("change", syncOperator);
			const submit = () => {
				const field = getSelectedField();
				const text = valueInput.value.trim();
				if (field === void 0) return;
				if (text.length === 0) {
					valueInput.focus();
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
			const okButton = createButton("Add", "button", "Add the filter", submit);
			const cancelButton = createButton("Cancel", "button button-secondary", "Close", () => this.toggleAddForm());
			this.addForm.replaceChildren(linkSelect, fieldSelect, operatorSelect, valueInput, datalist, okButton, cancelButton);
			syncField();
			syncOperator();
			valueInput.focus();
		}
	};
	// src/main.ts
	var priorityStep = 1e3;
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
			case "status":
				if (getRootState(pending.progressState) !== value) pending.progressState = value;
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
			this.loadSequence = 0;
			this.boardSelector = document.createElement("select");
			this.readOnlyBadge = document.createElement("span");
			this.columnsSelector = createSelect(ColumnDimensionLabels);
			this.secondLevelSelector = createSelect(DimensionLabels);
			this.groupBySelector = createSelect(DimensionLabels);
			this.crossColumnSwitch = document.createElement("input");
			this.crossColumnField = createSwitch(this.crossColumnSwitch, "Within column", "Cross-column rows");
			this.reloadButton = document.createElement("button");
			this.settingsButton = document.createElement("button");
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
			toolbar.appendChild(this.reloadButton);
			toolbar.appendChild(this.settingsButton);
			toolbar.appendChild(this.statusElement);
			root.replaceChildren(toolbar, this.filterBar.element, this.boardElement);
			this.boardSelector.addEventListener("change", () => this.loadCards());
			this.reloadButton.addEventListener("click", () => this.loadCards());
			this.settingsButton.type = "button";
			this.settingsButton.className = "button button-secondary";
			this.settingsButton.textContent = "⚙ Connectors";
			this.settingsButton.title = "Configure the connectors (e.g. GitHub repository and access token)";
			this.settingsButton.addEventListener("click", async () => {
				const savedBoardId = await openConfigurationDialog();
				if (savedBoardId !== null) await this.loadBoards(savedBoardId);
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
				view = createDefaultViewState();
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
		async loadCards() {
			const boardId = this.currentBoardId;
			const sequence = ++this.loadSequence;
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
				const cards = await getCards(boardId, filter);
				if (sequence !== this.loadSequence) return;
				this.cards = cards;
				this.render();
				if (filter === null) this.setStatus(cards.length + " cards");
				else this.setStatus(cards.length + " cards (filtered)");
			} catch (error) {
				if (sequence === this.loadSequence) this.reportError(error);
			}
		}
		syncViewControls() {
			const board = this.currentBoard;
			this.readOnlyBadge.hidden = !(board && board.isReadOnly);
			const view = this.currentView;
			setFieldDefinitions(board === void 0 ? [] : board.fields);
			this.filterBar.setFields(getFilterableFields(board === void 0 ? [] : board.fields));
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
		}
		render() {
			const board = this.currentBoard;
			const isReadOnly = board === void 0 || board.isReadOnly;
			if (this.mobileQuery.matches) {
				this.boardElement.classList.add("mobile");
				renderMobileBoard(this.boardElement, this.cards, this.currentView, {
					onViewChanged: () => this.render(),
					onCardDropped: null,
					onCardOpened: (card) => this.editCard(card)
				}, this.mobileColumnIndex, (index) => {
					this.mobileColumnIndex = index;
				});
				return;
			}
			this.boardElement.classList.remove("mobile");
			renderBoard(this.boardElement, this.cards, this.currentView, {
				onViewChanged: () => this.render(),
				onCardDropped: isReadOnly ? null : (card, target) => this.moveCard(card, target),
				onCardOpened: (card) => this.editCard(card)
			});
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
					states: this.collectDistinct((candidate) => candidate.progressState, RootStates),
					areas: this.collectDistinct((candidate) => normalizeArea(candidate.concernArea), []),
					assignees: this.collectDistinct((candidate) => candidate.assignedTo, []),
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
