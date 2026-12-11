// Error messages as a stack of red toasts at the top right; every toast stays until it is clicked away.
// Repeated messages are not stacked again: the existing toast shows a counter instead.

const MaxToasts = 6;

let container: HTMLElement | null = null;

function getContainer(): HTMLElement {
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
export function showErrorToast(message: string): void {
  const stack = getContainer();

  // the same message again: count it instead of stacking it
  for (const existing of Array.from(stack.children) as HTMLElement[]) {
    if (existing.dataset.message === message) {
      const count = Number(existing.dataset.count || "1") + 1;
      existing.dataset.count = String(count);
      const counter = existing.querySelector(".toast-count");
      if (counter !== null) {
        counter.textContent = "×" + count;
      }
      stack.prepend(existing);
      return;
    }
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
  while (stack.children.length > MaxToasts) {
    stack.lastElementChild?.remove();
  }
}
