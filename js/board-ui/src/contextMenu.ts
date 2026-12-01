// Small generic context menu (with sub-menus and check marks). Rendering only - no transport code here.

export interface ContextMenuItem {
  label: string;
  /** undefined = no check mark column state, true/false = checkable item. */
  checked?: boolean;
  disabled?: boolean;
  /** Items of a sub-menu (opened on hover / arrow right). */
  children?: ContextMenuItem[];
  onClick?: () => void;
  /** Keeps the menu open after a click (e.g. for toggling several tags in a row). */
  keepOpen?: boolean;
}

let openMenu: HTMLElement | null = null;
let closeHandlers: (() => void) | null = null;

/**
 * Closes the currently open context menu (if any).
 */
export function closeContextMenu(): void {
  if (openMenu !== null && openMenu.parentElement !== null) {
    openMenu.parentElement.removeChild(openMenu);
  }
  openMenu = null;
  if (closeHandlers !== null) {
    const handlers = closeHandlers;
    closeHandlers = null;
    handlers();
  }
}

function createMenuElement(items: ContextMenuItem[], refresh: () => void): HTMLElement {
  const menu = document.createElement("div");
  menu.className = "context-menu";
  menu.setAttribute("role", "menu");

  for (const item of items) {
    const entry = document.createElement("button");
    entry.type = "button";
    entry.className = "context-menu-item";
    entry.setAttribute("role", item.checked === undefined ? "menuitem" : "menuitemcheckbox");
    entry.disabled = item.disabled === true;

    const check = document.createElement("span");
    check.className = "context-menu-check";
    check.textContent = item.checked === true ? "\u2713" : "";
    entry.appendChild(check);

    const label = document.createElement("span");
    label.className = "context-menu-label";
    label.textContent = item.label;
    entry.appendChild(label);

    if (item.checked !== undefined) {
      entry.setAttribute("aria-checked", item.checked ? "true" : "false");
    }

    if (item.children !== undefined) {
      const arrow = document.createElement("span");
      arrow.className = "context-menu-arrow";
      arrow.textContent = "\u25B8";
      entry.appendChild(arrow);
      entry.classList.add("has-submenu");

      const childItems = item.children;
      let submenu: HTMLElement | null = null;
      const openSubmenu = (): void => {
        if (submenu !== null) {
          return;
        }
        for (const sibling of Array.from(menu.querySelectorAll(":scope > .context-menu-item > .context-menu"))) {
          sibling.parentElement?.removeChild(sibling);
        }
        submenu = createMenuElement(childItems, refresh);
        submenu.classList.add("context-submenu");
        entry.appendChild(submenu);
        // fixed positioning: a scrolling parent menu must not clip the sub-menu
        const entryRect = entry.getBoundingClientRect();
        const rect = submenu.getBoundingClientRect();
        let left = entryRect.right;
        if (left + rect.width > window.innerWidth) {
          left = Math.max(0, entryRect.left - rect.width);
        }
        let top = entryRect.top - 5;
        if (top + rect.height > window.innerHeight) {
          top = Math.max(0, window.innerHeight - rect.height - 4);
        }
        submenu.style.left = left + "px";
        submenu.style.top = top + "px";
      };
      entry.addEventListener("mouseenter", openSubmenu);
      entry.addEventListener("click", (event) => {
        event.stopPropagation();
        openSubmenu();
      });
      entry.addEventListener("mouseleave", () => {
        if (submenu !== null && submenu.parentElement !== null) {
          submenu.parentElement.removeChild(submenu);
        }
        submenu = null;
      });
    } else {
      entry.addEventListener("click", (event) => {
        event.stopPropagation();
        if (item.disabled === true || item.onClick === undefined) {
          return;
        }
        item.onClick();
        if (item.keepOpen === true) {
          // update the check mark in place (re-rendering would close the open sub-menu)
          if (item.checked !== undefined) {
            item.checked = !item.checked;
            check.textContent = item.checked ? "\u2713" : "";
            entry.setAttribute("aria-checked", item.checked ? "true" : "false");
          }
        } else {
          closeContextMenu();
        }
      });
    }

    menu.appendChild(entry);
  }

  return menu;
}

/**
 * Opens a context menu at the given viewport position. 'getItems' is called again after every
 * 'keepOpen' click, so check marks reflect the current state.
 */
export function showContextMenu(clientX: number, clientY: number, getItems: () => ContextMenuItem[]): void {
  closeContextMenu();

  const render = (): void => {
    const previous = openMenu;
    const menu = createMenuElement(getItems(), render);
    menu.classList.add("context-menu-root");
    menu.style.left = clientX + "px";
    menu.style.top = clientY + "px";
    if (previous !== null && previous.parentElement !== null) {
      previous.parentElement.replaceChild(menu, previous);
    } else {
      document.body.appendChild(menu);
    }
    openMenu = menu;

    const rect = menu.getBoundingClientRect();
    if (rect.right > window.innerWidth) {
      menu.style.left = Math.max(0, window.innerWidth - rect.width - 4) + "px";
    }
    if (rect.bottom > window.innerHeight) {
      menu.style.top = Math.max(0, window.innerHeight - rect.height - 4) + "px";
    }
  };

  render();

  const onPointerDown = (event: Event): void => {
    if (openMenu !== null && event.target instanceof Node && openMenu.contains(event.target)) {
      return;
    }
    closeContextMenu();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      closeContextMenu();
    }
  };
  const onScroll = (): void => closeContextMenu();

  // defer, so the opening event does not close the menu immediately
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
