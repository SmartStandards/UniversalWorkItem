import {
  FilterChip,
  FilterLink,
  FilterOperator,
  FilterOperatorLabels,
  FilterableField,
  describeChip
} from "./filters";

// Rendering only - the owner builds the FUSE filter from the chips and reloads the cards.

let filterDatalistSequence = 0;

function createElement<TElement extends HTMLElement>(tagName: string, className: string, text?: string): TElement {
  const element = document.createElement(tagName) as TElement;
  element.className = className;
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}

function createButton(text: string, className: string, title: string, onClick: () => void): HTMLButtonElement {
  const button = createElement<HTMLButtonElement>("button", className, text);
  button.type = "button";
  button.title = title;
  button.addEventListener("click", onClick);
  return button;
}

/**
 * The filter bar below the toolbar: a full-text input (Enter = new bubble), the filter bubbles
 * (linked with AND / OR, click = enable/disable, x = remove) and a '+' button to add field conditions.
 */
export class FilterBar {
  public readonly element = createElement<HTMLElement>("div", "filter-bar");

  private chips: FilterChip[] = [];
  private fields: FilterableField[] = [];
  private readonly onChanged: (chips: FilterChip[]) => void;

  private readonly searchInput = createElement<HTMLInputElement>("input", "filter-search");
  private readonly chipContainer = createElement<HTMLElement>("div", "filter-chips");
  private readonly addButton = createButton("+", "filter-add", "Add a field filter", () => this.toggleAddForm());
  private readonly clearButton = createButton("Clear", "filter-clear", "Remove all filters", () => this.setChips([], true));
  private readonly addForm = createElement<HTMLElement>("div", "filter-add-form");

  constructor(onChanged: (chips: FilterChip[]) => void) {
    this.onChanged = onChanged;

    const icon = createElement<HTMLElement>("span", "filter-icon", "\uD83D\uDD0D");
    this.searchInput.type = "search";
    this.searchInput.placeholder = "Full-text search (Enter)";
    this.searchInput.title = "Searches the title, tags and the promoted text fields - evaluated by the connector (e.g. WIQL for Azure DevOps).";
    this.searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.addFullTextChip();
      } else if (event.key === "Backspace" && this.searchInput.value.length === 0 && this.chips.length > 0) {
        this.removeChip(this.chips.length - 1);
      }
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
  public setFields(fields: FilterableField[]): void {
    this.fields = fields;
    if (!this.addForm.hidden) {
      this.renderAddForm();
    }
  }

  /**
   * Replaces the bubbles (e.g. when the board changes). 'notify' = true raises the change callback.
   */
  public setChips(chips: FilterChip[], notify: boolean): void {
    this.chips = chips.slice();
    this.render();
    if (notify) {
      this.notify();
    }
  }

  public getChips(): FilterChip[] {
    return this.chips.slice();
  }

  private notify(): void {
    this.onChanged(this.chips.slice());
  }

  private addFullTextChip(): void {
    const text = this.searchInput.value.trim();
    if (text.length === 0) {
      return;
    }
    this.searchInput.value = "";
    this.addChip({
      kind: "fullText",
      link: "and",
      fieldName: "",
      fieldLabel: "",
      fieldType: "string",
      operator: "contains",
      text: text,
      isEnabled: true
    });
  }

  private addChip(chip: FilterChip): void {
    this.chips.push(chip);
    this.render();
    this.notify();
  }

  private removeChip(index: number): void {
    this.chips.splice(index, 1);
    this.render();
    this.notify();
  }

  private render(): void {
    this.chipContainer.replaceChildren();

    this.chips.forEach((chip, index) => {
      if (index > 0) {
        const linkButton = createButton(
          chip.link === "and" ? "AND" : "OR",
          "filter-link filter-link-" + chip.link,
          "Click to switch between AND / OR ('AND' binds stronger than 'OR')",
          () => {
            const newLink: FilterLink = chip.link === "and" ? "or" : "and";
            chip.link = newLink;
            this.render();
            this.notify();
          }
        );
        this.chipContainer.appendChild(linkButton);
      }

      const bubble = createElement<HTMLElement>("span", "filter-chip filter-chip-" + chip.kind);
      bubble.classList.toggle("disabled", !chip.isEnabled);

      const label = createButton(
        describeChip(chip),
        "filter-chip-label",
        chip.isEnabled ? "Click to disable this filter temporarily" : "Click to enable this filter",
        () => {
          chip.isEnabled = !chip.isEnabled;
          this.render();
          this.notify();
        }
      );
      const remove = createButton("\u00D7", "filter-chip-remove", "Remove this filter", () => this.removeChip(index));

      bubble.appendChild(label);
      bubble.appendChild(remove);
      this.chipContainer.appendChild(bubble);
    });

    this.clearButton.hidden = this.chips.length === 0;
  }

  private toggleAddForm(): void {
    this.addForm.hidden = !this.addForm.hidden;
    this.addButton.classList.toggle("active", !this.addForm.hidden);
    if (!this.addForm.hidden) {
      this.renderAddForm();
    }
  }

  private renderAddForm(): void {
    const linkSelect = createElement<HTMLSelectElement>("select", "filter-input");
    for (const link of ["and", "or"] as FilterLink[]) {
      const option = document.createElement("option");
      option.value = link;
      option.textContent = link.toUpperCase();
      linkSelect.appendChild(option);
    }
    linkSelect.disabled = this.chips.length === 0;

    const fieldSelect = createElement<HTMLSelectElement>("select", "filter-input");
    for (const field of this.fields) {
      const option = document.createElement("option");
      option.value = field.fieldName;
      option.textContent = field.label;
      option.title = field.fieldName;
      fieldSelect.appendChild(option);
    }

    const operatorSelect = createElement<HTMLSelectElement>("select", "filter-input");
    const valueInput = createElement<HTMLInputElement>("input", "filter-input filter-value");
    valueInput.type = "text";
    const datalist = document.createElement("datalist");
    datalist.id = "filter-values-" + (++filterDatalistSequence);
    valueInput.setAttribute("list", datalist.id);

    const getSelectedField = (): FilterableField | undefined => {
      return this.fields.find((field) => field.fieldName === fieldSelect.value);
    };

    const syncField = (): void => {
      const field = getSelectedField();
      operatorSelect.replaceChildren();
      datalist.replaceChildren();
      if (field === undefined) {
        return;
      }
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

    const syncOperator = (): void => {
      if (operatorSelect.value === "in") {
        valueInput.placeholder = "value 1, value 2, ...";
      } else {
        valueInput.placeholder = "value";
      }
    };

    fieldSelect.addEventListener("change", () => {
      syncField();
      syncOperator();
    });
    operatorSelect.addEventListener("change", syncOperator);

    const submit = (): void => {
      const field = getSelectedField();
      const text = valueInput.value.trim();
      if (field === undefined) {
        return;
      }
      if (text.length === 0) {
        valueInput.focus();
        return;
      }
      this.addChip({
        kind: "field",
        link: linkSelect.value as FilterLink,
        fieldName: field.fieldName,
        fieldLabel: field.label,
        fieldType: field.fieldType,
        operator: operatorSelect.value as FilterOperator,
        text: text,
        isEnabled: true
      });
      valueInput.value = "";
      this.toggleAddForm();
    };

    valueInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        submit();
      } else if (event.key === "Escape") {
        this.toggleAddForm();
      }
    });

    const okButton = createButton("Add", "button", "Add the filter", submit);
    const cancelButton = createButton("Cancel", "button button-secondary", "Close", () => this.toggleAddForm());

    this.addForm.replaceChildren(linkSelect, fieldSelect, operatorSelect, valueInput, datalist, okButton, cancelButton);
    syncField();
    syncOperator();
    valueInput.focus();
  }
}
