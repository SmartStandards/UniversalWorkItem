import { BoardFieldDefinition, WorkItem, WorkItemComment, WorkItemDiscussionCapabilities } from "./model";
import { EmptyFieldLabel, formatFieldValue, parseFieldValue, readCardField } from "./viewState";
import { createCardIdentity, createTagElement } from "./boardRenderer";
import { getCardColor, getKnownPersons } from "./catalog";
import { MimeTypes, RichTextEditor, createRichTextEditor, hasVisibleContent, renderRichText, replaceBrokenImagesWithLinks } from "./richTextEditor";

// Rendering only - no transport code here (the caller persists the returned changes).

/**
 * Access to the discussion of an existing card (provided by the caller - see doc/epics/epic-work-item-discussion.md).
 */
export interface CardDiscussionAccess {
	getCapabilities(): Promise<WorkItemDiscussionCapabilities>;
	getComments(): Promise<WorkItemComment[]>;
	/** Never retried automatically (DS-5). */
	addComment(text: string, textMimetype: string): Promise<unknown>;
	/** false = comments are only displayed (e.g. read-only board). */
	canAdd: boolean;
}
export interface CardEditorOptions {
	/** true = the card is only displayed (no save button). */
	readOnly: boolean;
	/** Known values of 'ProgressState' (dropdown). */
	states: string[];
	/** Known values of 'ConcernArea' (dropdown, catalog of the backend + values of the cards). */
	areas: string[];
	/** Known persons for 'AssignedTo' and identity fields (dropdown). */
	assignees: string[];
	/** Known tags (suggestions of the tag input). */
	tags: string[];
	/** The promoted additional fields of the board (shown below the universal fields). */
	fields: BoardFieldDefinition[];
	/**
	 * true = the card does not exist yet: the dialog is titled 'New card', the title is mandatory and ALL
	 * (non-empty) values are returned instead of only the changed ones.
	 */
	isNew?: boolean;
	/** New cards: the work item types which can be created (a type selection is shown if there is more than one). */
	workItemClasses?: string[];
	/** New cards: the preselected work item type. */
	workItemClass?: string;
	/** New cards: the field whose value determines the destination store. */
	routingFieldNames?: string[];
	/** New cards: validates the complete candidate and returns field-specific errors without closing the editor. */
	validateNewCard?: (values: Record<string, unknown>) => Promise<CardEditorValidationMessage[]>;
	/** Existing (persisted) cards only: the discussion (comments) of the card. */
	discussion?: CardDiscussionAccess;
}

export interface CardEditorValidationMessage {
	fieldName?: string | null;
	message: string;
}

interface EditorField {
	/** PascalCase field name (as used by 'TryUpdateEntityFields'). */
	fieldName: string;
	label: string;
	kind: "text" | "choice" | "tags" | "richText" | "multiline";
	suggestions: string[] | null;
	getValue: (card: WorkItem) => string;
	/** Set for promoted additional fields (typed values, read-only handling). */
	definition?: BoardFieldDefinition;
}

/**
 * The input of a field (abstracts text inputs, dropdowns, tag inputs and rich text editors).
 */
interface FieldControl {
	element: HTMLElement;
	/** The current value as text (tags: comma separated). */
	read(): string;
	focus(): void;
}

const otherValueOption = "\u0000other";
let datalistSequence = 0;

function asText(value: unknown): string {
	if (value === null || value === undefined) {
		return "";
	}
	return String(value);
}

function parseTags(text: string): string[] {
	return text
		.split(",")
		.map((tag) => tag.trim())
		.filter((tag) => tag.length > 0);
}

function formatTags(tags: string[] | null): string {
	return (tags || []).join(", ");
}

const editorFields: EditorField[] = [
	{ fieldName: "Title", label: "Title", kind: "text", suggestions: null, getValue: (card) => asText(card.title) },
	{ fieldName: "ProgressState", label: "State", kind: "choice", suggestions: [], getValue: (card) => asText(card.progressState) },
	{ fieldName: "ConcernArea", label: "Area", kind: "choice", suggestions: [], getValue: (card) => asText(card.concernArea) },
	{ fieldName: "AssignedTo", label: "Assigned to", kind: "choice", suggestions: [], getValue: (card) => asText(card.assignedTo) },
	{ fieldName: "Tags", label: "Tags", kind: "tags", suggestions: null, getValue: (card) => formatTags(card.tags) },
	{ fieldName: "ProgressNote", label: "Progress note", kind: "text", suggestions: null, getValue: (card) => asText(card["progressNote"]) },
	{ fieldName: "BodyContent", label: "Description", kind: "richText", suggestions: null, getValue: (card) => asText(card.bodyContent) }
];

/**
 * Creates the editor field of a promoted additional field.
 */
function createDynamicField(definition: BoardFieldDefinition): EditorField {
	let kind: EditorField["kind"] = "text";
	let suggestions: string[] | null = null;
	if (definition.fieldType === "html" || definition.fieldType === "plainText") {
		kind = "multiline";
	} else if (definition.allowedValues && definition.allowedValues.length > 0) {
		kind = "choice";
		suggestions = definition.allowedValues;
	} else if (definition.fieldType === "identity") {
		kind = "choice";
		suggestions = getKnownPersons();
	}
	return {
		fieldName: definition.fieldName,
		label: (definition.label || definition.fieldName) + (definition.isWritable ? "" : " (read-only)"),
		kind: kind,
		suggestions: suggestions,
		getValue: (card) => {
			const text = formatFieldValue(readCardField(card, definition.fieldName));
			if (text === EmptyFieldLabel) {
				return "";
			}
			return text;
		},
		definition: definition
	};
}

function getSuggestions(field: EditorField, options: CardEditorOptions): string[] {
	switch (field.fieldName) {
		case "ProgressState":
			return options.states;
		case "ConcernArea":
			return options.areas;
		case "AssignedTo":
			return options.assignees;
		case "Tags":
			return options.tags;
		default:
			return field.suggestions || [];
	}
}

function createTextControl(value: string, readOnly: boolean, suggestions: string[], container: HTMLElement): FieldControl {
	const input = document.createElement("input");
	input.type = "text";
	input.className = "editor-input";
	input.value = value;
	input.readOnly = readOnly;
	if (suggestions.length > 0) {
		const datalist = document.createElement("datalist");
		datalist.id = "card-editor-suggestions-" + (++datalistSequence);
		for (const suggestion of suggestions) {
			const option = document.createElement("option");
			option.value = suggestion;
			datalist.appendChild(option);
		}
		container.appendChild(datalist);
		input.setAttribute("list", datalist.id);
	}
	return { element: input, read: () => input.value.trim(), focus: () => input.focus() };
}

function createMultilineControl(value: string, readOnly: boolean): FieldControl {
	const textArea = document.createElement("textarea");
	textArea.className = "editor-input";
	textArea.rows = 6;
	textArea.value = value;
	textArea.readOnly = readOnly;
	return { element: textArea, read: () => textArea.value, focus: () => textArea.focus() };
}

/**
 * Dropdown of the known values; '(other value...)' switches to a free text input (nothing gets lost
 * if the current value is not part of the catalog - it is always offered).
 */
function createChoiceControl(value: string, readOnly: boolean, knownValues: string[], allowEmpty: boolean): FieldControl {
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

	const values: string[] = [];
	if (allowEmpty) {
		values.push("");
	}
	for (const knownValue of knownValues) {
		if (values.indexOf(knownValue) < 0) {
			values.push(knownValue);
		}
	}
	if (values.indexOf(value) < 0) {
		values.push(value);
	}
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
		read: () => (input.hidden ? select.value : input.value.trim()),
		focus: () => (input.hidden ? select.focus() : input.focus())
	};
}

/**
 * Tag input: colored tag bubbles (x = remove) plus an input with the known tags as suggestions
 * (Enter / comma = add; new tags are allowed).
 */
function createTagControl(value: string, readOnly: boolean, knownTags: string[], container: HTMLElement): FieldControl {
	const wrapper = document.createElement("div");
	wrapper.className = "editor-input editor-tags";
	const tags: string[] = parseTags(value);
	const input = document.createElement("input");
	input.type = "text";
	input.className = "editor-tag-input";
	input.placeholder = readOnly ? "" : "Add tag...";
	input.hidden = readOnly;

	const datalist = document.createElement("datalist");
	datalist.id = "card-editor-tags-" + (++datalistSequence);
	for (const knownTag of knownTags) {
		const option = document.createElement("option");
		option.value = knownTag;
		datalist.appendChild(option);
	}
	container.appendChild(datalist);
	input.setAttribute("list", datalist.id);

	const render = (): void => {
		wrapper.replaceChildren();
		tags.forEach((tag, index) => {
			const bubble = createTagElement(tag, undefined);
			if (!readOnly) {
				const remove = document.createElement("button");
				remove.type = "button";
				remove.className = "tag-remove";
				remove.textContent = "\u00D7";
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

	const commit = (): void => {
		for (const tag of parseTags(input.value)) {
			// reuse the spelling of a known tag
			const known = knownTags.find((candidate) => candidate.toLowerCase() === tag.toLowerCase());
			const effective = known === undefined ? tag : known;
			if (!tags.some((existing) => existing.toLowerCase() === effective.toLowerCase())) {
				tags.push(effective);
			}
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
	// a value picked from the suggestions is added immediately
	input.addEventListener("change", () => {
		if (knownTags.some((candidate) => candidate.toLowerCase() === input.value.trim().toLowerCase())) {
			commit();
		}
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

function createControl(field: EditorField, card: WorkItem, options: CardEditorOptions, container: HTMLElement): FieldControl {
	const value = field.getValue(card);
	const readOnly = options.readOnly || (field.definition !== undefined && !field.definition.isWritable);
	const suggestions = getSuggestions(field, options);

	switch (field.kind) {
		case "multiline":
			return createMultilineControl(value, readOnly);
		case "tags":
			return createTagControl(value, readOnly, suggestions, container);
		case "choice":
			return createChoiceControl(value, readOnly, suggestions, field.fieldName !== "ProgressState");
		default:
			return createTextControl(value, readOnly, suggestions, container);
	}
}

/**
 * Collects all non-empty values of a new card (PascalCase field names, typed values for promoted fields).
 */
function collectNewCardValues(controls: Map<EditorField, FieldControl>, richTextEditor: RichTextEditor | null): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [field, control] of controls) {
    const text = control.read();
    if (text.trim().length === 0) {
      continue;
    }
    if (field.definition !== undefined) {
      if (field.definition.isWritable) {
        values[field.fieldName] = parseFieldValue(field.definition, text);
      }
    } else if (field.kind === "tags") {
      values[field.fieldName] = parseTags(text);
    } else {
      values[field.fieldName] = text.trim();
    }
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
function createDiscussionSection(discussion: CardDiscussionAccess, container: HTMLElement): () => boolean {
  const section = document.createElement("details");
  section.className = "editor-discussion editor-row-wide";
  section.open = true;
  const summary = document.createElement("summary");
  summary.className = "editor-section-title";
  summary.textContent = "Discussion";
  section.appendChild(summary);

  const list = document.createElement("div");
  list.className = "discussion-list";

  // newest comments on top - the input is placed above them
  const composer = document.createElement("div");
  composer.className = "discussion-composer";
  composer.hidden = true;
  section.appendChild(composer);
  section.appendChild(list);
  container.appendChild(section);

  let capabilities: WorkItemDiscussionCapabilities | null = null;
  let commentEditor: RichTextEditor | null = null;
  let commentMimeType: string = MimeTypes.plain;
  let isSending = false;
  const addButton = document.createElement("button");
  const message = document.createElement("div");
  message.className = "discussion-message";
  message.hidden = true;

  const showMessage = (text: string, isError: boolean): void => {
    message.textContent = text;
    message.classList.toggle("discussion-error", isError);
    message.hidden = text.length === 0;
  };

  const readDraft = (): string => (commentEditor === null ? "" : commentEditor.getContent());
  const readDraftMimeType = (): string => (commentEditor === null ? commentMimeType : commentEditor.getMimeType());
  const hasDraft = (): boolean => {
    const draft = readDraft();
    return draft.length > 0 && hasVisibleContent(draft, readDraftMimeType());
  };

  const createCommentEditor = (): void => {
    if (commentEditor !== null) {
      commentEditor.element.remove();
    }
    commentEditor = createRichTextEditor("", commentMimeType, false);
    commentEditor.element.classList.add("discussion-editor");
    composer.insertBefore(commentEditor.element, composer.firstChild);
  };

  const renderComments = (comments: WorkItemComment[]): void => {
    list.replaceChildren();
    if (comments.length === 0) {
      const empty = document.createElement("div");
      empty.className = "discussion-empty";
      empty.textContent = "No comments yet.";
      list.appendChild(empty);
      return;
    }
    // the API delivers the oldest first - the UI shows the newest first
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
      if (comment.modifiedTimestamp) {
        timestamp.textContent += " (edited " + formatTimestamp(comment.modifiedTimestamp) + ")";
      }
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

  // errors are shown with a retry - never as an empty list (DS-3)
  const load = async (): Promise<boolean> => {
    list.replaceChildren();
    const loading = document.createElement("div");
    loading.className = "discussion-empty";
    loading.textContent = "Loading comments...";
    list.appendChild(loading);
    try {
      if (capabilities === null) {
        capabilities = await discussion.getCapabilities();
      }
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

  const send = async (): Promise<void> => {
    if (isSending || commentEditor === null || capabilities === null) {
      return;
    }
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
      // the draft is kept; the list is reloaded first, so a comment created despite the error becomes visible (DS-5)
      await load();
      showMessage(
        "The comment could not be added: " + (error instanceof Error ? error.message : String(error)) +
        " - your draft was kept. Please check the list below before sending it again.",
        true
      );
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
  const loadOnce = (): void => {
    if (section.open && !hasLoadStarted) {
      hasLoadStarted = true;
      void load();
    }
  };
  section.addEventListener("toggle", loadOnce);
  loadOnce();

  return hasDraft;
}

function formatTimestamp(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString();
}

/**
 * Opens a modal editor for the given card.
 * Resolves the CHANGED fields (PascalCase field names, ready for 'TryUpdateEntityFields')
 * or null if the editor was cancelled / nothing was changed.
 */
export function openCardEditor(card: WorkItem, options: CardEditorOptions): Promise<Record<string, unknown> | null> {
	return new Promise<Record<string, unknown> | null>((resolve) => {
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
		if (isNew) {
			heading.textContent = "New card";
		} else {
			heading.appendChild(createCardIdentity(card, "editor-identity"));
		}
		header.appendChild(heading);
		form.appendChild(header);

		const body = document.createElement("div");
		body.className = "editor-body";
		const validationSummary = document.createElement("div");
		validationSummary.className = "editor-validation-summary";
		validationSummary.hidden = true;
		body.appendChild(validationSummary);
		const validationRows = new Map<string, HTMLElement>();
		const controls = new Map<EditorField, FieldControl>();
		let richTextEditor: RichTextEditor | null = null;
		const allFields: EditorField[] = editorFields.slice();
		for (const definition of options.fields) {
			allFields.push(createDynamicField(definition));
		}
		const routingFieldNames = (options.routingFieldNames || []).map((name) => name.toLowerCase());
		const isRoutingField = (field: EditorField): boolean => routingFieldNames.indexOf(field.fieldName.toLowerCase()) >= 0;
		if (routingFieldNames.length > 0) {
			const routingFields = allFields.filter(isRoutingField);
			routingFields.sort((a, b) => routingFieldNames.indexOf(a.fieldName.toLowerCase()) - routingFieldNames.indexOf(b.fieldName.toLowerCase()));
			const otherFields = allFields.filter((field) => !isRoutingField(field));
			allFields.length = 0;
			allFields.push(...routingFields, ...otherFields);
		}

		// new cards: the type is chosen first (only if the board offers more than one type)
		let typeSelect: HTMLSelectElement | null = null;
		const workItemClasses = options.workItemClasses || [];
		let typeRow: HTMLLabelElement | null = null;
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
			const applyType = (): void => {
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
			if (field.definition !== undefined && !isSectionTitleAdded) {
				const sectionTitle = document.createElement("div");
				sectionTitle.className = "editor-section-title editor-row-wide";
				sectionTitle.textContent = "Fields";
				body.appendChild(sectionTitle);
				isSectionTitleAdded = true;
			}
			const isWide = field.kind === "multiline" || field.kind === "richText" || field.kind === "tags";
			// 'div' instead of 'label': a label would forward clicks into the first control (e.g. toolbar buttons)
			const row = document.createElement(field.kind === "richText" || field.kind === "tags" ? "div" : "label");
			row.className = isWide ? "editor-row editor-row-wide" : "editor-row";
			row.dataset.fieldName = field.fieldName;
			validationRows.set(field.fieldName.toLowerCase(), row);
			if (isRoutingField(field)) {
				row.classList.add("editor-row-routing", "editor-row-wide");
			}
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
		if (typeRow !== null) {
			for (const routingFieldName of routingFieldNames) {
				const routingRow = validationRows.get(routingFieldName);
				if (routingRow !== undefined) {
					body.insertBefore(routingRow, typeRow);
				}
			}
		}
		let hasCommentDraft: () => boolean = () => false;
		if (!isNew && options.discussion !== undefined) {
			hasCommentDraft = createDiscussionSection(options.discussion, body);
		}
		form.appendChild(body);

		// an unsent comment is never discarded silently (DS-9)
		const confirmDiscardCommentDraft = (): boolean => {
			if (!hasCommentDraft()) {
				return true;
			}
			return window.confirm("The comment you started has not been added yet. Close anyway and discard the comment draft?");
		};

		let result: Record<string, unknown> | null = null;
		let saveButton: HTMLButtonElement | null = null;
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

		const clearValidationErrors = (): void => {
			validationSummary.hidden = true;
			validationSummary.textContent = "";
			for (const row of validationRows.values()) {
				row.classList.remove("invalid");
				const error = row.querySelector(".editor-field-error");
				if (error !== null) {
					error.remove();
				}
			}
		};

		const showValidationErrors = (messages: CardEditorValidationMessage[]): void => {
			clearValidationErrors();
			const unassignedMessages: string[] = [];
			let firstInvalidRow: HTMLElement | null = null;
			for (const validationMessage of messages) {
				const fieldName = validationMessage.fieldName;
				const row = fieldName ? validationRows.get(fieldName.toLowerCase()) : undefined;
				if (row === undefined) {
					unassignedMessages.push(validationMessage.message);
					continue;
				}
				row.classList.add("invalid");
				if (firstInvalidRow === null) {
					firstInvalidRow = row;
				}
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
				if (fieldName === "Class" && typeSelect !== null) {
					typeSelect.focus();
				} else {
					const field = allFields.find((candidate) => candidate.fieldName.toLowerCase() === (fieldName || "").toLowerCase());
					if (field !== undefined) {
						const control = controls.get(field);
						if (control !== undefined) {
							control.focus();
						}
					}
				}
			}
		};

		cancelButton.addEventListener("click", () => {
			if (confirmDiscardCommentDraft()) {
				dialog.close();
			}
		});
		// Escape
		dialog.addEventListener("cancel", (event) => {
			if (!confirmDiscardCommentDraft()) {
				event.preventDefault();
			}
		});

		// Enter within single line inputs (e.g. the tag input) must not submit the form
		form.addEventListener("keydown", (event) => {
			const target = event.target as HTMLElement;
			if (event.key === "Enter" && target.classList.contains("editor-tag-input")) {
				event.preventDefault();
			}
		});

		form.addEventListener("submit", async (event) => {
			event.preventDefault();
			if (options.readOnly || isSubmitting) {
				return;
			}
			isSubmitting = true;
			if (saveButton !== null) {
				saveButton.disabled = true;
			}
			try {
				if (isNew) {
					const values = collectNewCardValues(controls, richTextEditor);
					if (typeSelect !== null) {
						values["Class"] = typeSelect.value;
					}
					if (!values["Title"]) {
						showValidationErrors([{ fieldName: "Title", message: "Title is required." }]);
						return;
					}
					clearValidationErrors();
					if (options.validateNewCard !== undefined) {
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
				const changes: Record<string, unknown> = {};
			for (const [field, control] of controls) {
				const newText = control.read();
				if (newText === field.getValue(card)) {
					continue;
				}
				if (field.definition !== undefined) {
					if (!field.definition.isWritable) {
						continue;
					}
					if (newText.length === 0) {
						changes[field.fieldName] = null;
					} else {
						changes[field.fieldName] = parseFieldValue(field.definition, newText);
					}
				} else if (field.kind === "tags") {
					const newTags = parseTags(newText);
					if (formatTags(newTags) !== field.getValue(card)) {
						changes[field.fieldName] = newTags;
					}
				} else {
					changes[field.fieldName] = newText;
				}
			}
			// the description is only written if it was really edited (untouched HTML / Markdown stays byte-identical)
			if (richTextEditor !== null && richTextEditor.isChanged()) {
				changes["BodyContent"] = richTextEditor.getContent();
				if (richTextEditor.getMimeType() !== asText(card.bodyContentMimetype)) {
					changes["BodyContentMimetype"] = richTextEditor.getMimeType();
				}
			}
			if (!confirmDiscardCommentDraft()) {
				return;
			}
			if (Object.keys(changes).length > 0) {
				result = changes;
			}
			dialog.close();
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				showValidationErrors([{ message: message }]);
			} finally {
				isSubmitting = false;
				if (saveButton !== null) {
					saveButton.disabled = false;
				}
			}
		});

		dialog.addEventListener("close", () => {
			dialog.remove();
			resolve(result);
		});

		dialog.showModal();
		const firstControl = controls.get(editorFields[0]);
		if (firstControl !== undefined && !options.readOnly) {
			firstControl.focus();
		} else {
			cancelButton.focus();
		}
	});
}
