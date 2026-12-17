// Dependency-free, MIME-aware text editor for 'BodyContent' (text/html: WYSIWYG, text/markdown: source + preview,
// text/plain: plain text area). The content is only reported as changed if the user really edited it, so untouched
// HTML / Markdown is never rewritten (nothing gets 'normalized' by just opening a card).

export type TextMimeKind = "html" | "markdown" | "plain";

export const MimeTypes: Record<TextMimeKind, string> = {
  html: "text/html",
  markdown: "text/markdown",
  plain: "text/plain"
};

const allowedHtmlTags = new Set<string>([
  "a", "b", "blockquote", "br", "code", "del", "div", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img",
  "li", "ol", "p", "pre", "s", "span", "strike", "strong", "sub", "sup", "table", "tbody", "td", "th", "thead", "tr", "u", "ul"
]);

// active content: removed together with its content (embedded frames / objects survive as link to their source)
const droppedHtmlTags = new Set<string>(["script", "style", "link", "meta", "noscript", "template"]);

// elements which cannot be represented: converted into a link to their source (the content is never dropped)
const linkedSourceTags = new Set<string>(["iframe", "object", "embed", "video", "audio", "source", "track", "frame"]);

const allowedHtmlAttributes = new Set<string>(["href", "src", "alt", "title", "colspan", "rowspan", "target", "width", "height"]);

/**
 * Detects the kind of the text: by the delivered MIME type, otherwise by a heuristic on the content.
 */
export function detectMimeKind(mimeType: string | null | undefined, content: string | null | undefined): TextMimeKind {
  const normalized = (mimeType || "").trim().toLowerCase();
  if (normalized.indexOf("html") >= 0) {
    return "html";
  }
  if (normalized.indexOf("markdown") >= 0 || normalized === "text/md") {
    return "markdown";
  }
  if (normalized === "text/plain") {
    return "plain";
  }
  const text = content || "";
  if (/<(p|div|br|ul|ol|li|b|strong|i|em|a|span|table|h[1-6])(\s[^>]*)?\/?>/i.test(text)) {
    return "html";
  }
  if (/(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+\.\s|```|>\s)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/.test(text)) {
    return "markdown";
  }
  return "plain";
}

function isSafeUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return !(trimmed.indexOf("javascript:") === 0 || trimmed.indexOf("vbscript:") === 0 || trimmed.indexOf("data:text") === 0);
}

function sanitizeNode(node: Node, document: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return document.createTextNode(node.textContent || "");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }
  const element = node as Element;
  const tagName = element.tagName.toLowerCase();
  if (droppedHtmlTags.has(tagName)) {
    return null;
  }

  // inline svg: kept as image (an svg within an 'img' never executes scripts)
  if (tagName === "svg") {
    const image = document.createElement("img");
    image.setAttribute("src", "data:image/svg+xml;charset=utf-8," + encodeURIComponent(element.outerHTML));
    image.setAttribute("alt", "svg");
    return image;
  }

  // form elements keep their text (values / options); 'textarea' / 'button' / 'select' keep their content below
  if (tagName === "input") {
    const value = element.getAttribute("value") || element.getAttribute("placeholder") || "";
    if (value.length === 0) {
      return null;
    }
    return document.createTextNode(" " + value + " ");
  }

  // 'picture': the contained 'img' is the fallback - its alternative sources are not needed
  if (tagName === "source" && element.parentElement !== null && element.parentElement.tagName.toLowerCase() === "picture"
    && element.parentElement.querySelector("img") !== null) {
    return null;
  }

  let target: Node;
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
      if (sanitizedChild !== null) {
        target.appendChild(sanitizedChild);
      }
    }
    return target;
  }

  if (allowedHtmlTags.has(tagName)) {
    const copy = document.createElement(tagName);
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (!allowedHtmlAttributes.has(name)) {
        continue;
      }
      if ((name === "href" || name === "src") && !isSafeUrl(attribute.value)) {
        continue;
      }
      copy.setAttribute(name, attribute.value);
    }
    if (tagName === "a") {
      copy.setAttribute("target", "_blank");
      copy.setAttribute("rel", "noopener noreferrer");
    }
    target = copy;
  } else {
    // unknown wrapper (e.g. 'font'): keep the content only
    target = document.createDocumentFragment();
  }

  for (const child of Array.from(element.childNodes)) {
    const sanitizedChild = sanitizeNode(child, document);
    if (sanitizedChild !== null) {
      target.appendChild(sanitizedChild);
    }
  }
  return target;
}

/**
 * Removes scripts, event handlers and unsafe urls (whitelist based).
 */
export function sanitizeHtml(html: string): string {
  const parsed = new DOMParser().parseFromString("<body>" + (html || "") + "</body>", "text/html");
  const container = document.createElement("div");
  for (const child of Array.from(parsed.body.childNodes)) {
    const sanitized = sanitizeNode(child, document);
    if (sanitized !== null) {
      container.appendChild(sanitized);
    }
  }
  return container.innerHTML;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderInlineMarkdown(text: string): string {
  // code spans, images and urls are replaced by placeholders first, so the inline formats cannot break them
  const placeholders: string[] = [];
  const hold = (html: string): string => {
    placeholders.push(html);
    return "\u0000" + (placeholders.length - 1) + "\u0000";
  };
  let html = escapeHtml(text.replace(/\u0000/g, ""));
  html = html.replace(/`([^`]+)`/g, (match: string, code: string) => hold("<code>" + code + "</code>"));
  html = html.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (match: string, alt: string, url: string, title: string | undefined) => {
    if (!isSafeUrl(url)) {
      return alt;
    }
    return hold("<img src=\"" + url + "\" alt=\"" + alt + "\"" + (title ? " title=\"" + title + "\"" : "") + ">");
  });
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match: string, label: string, url: string) => {
    if (!isSafeUrl(url)) {
      return label;
    }
    return "<a href=\"" + hold(url) + "\">" + label + "</a>";
  });
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  html = html.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  html = html.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  html = html.replace(/\u0000(\d+)\u0000/g, (match: string, index: string) => placeholders[Number(index)]);
  return html;
}

/**
 * Minimal Markdown renderer for the preview (headings, lists, quotes, code blocks, inline formats, links).
 * The result is sanitized - the Markdown source itself is never modified.
 */
export function renderMarkdown(markdown: string): string {
  const lines = (markdown || "").replace(/\r\n/g, "\n").split("\n");
  const output: string[] = [];
  let listTag = "";
  let inCode = false;
  let paragraph: string[] = [];

  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      output.push("<p>" + paragraph.map(renderInlineMarkdown).join("<br>") + "</p>");
      paragraph = [];
    }
  };
  const closeList = (): void => {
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
      const itemText = bullet !== null ? bullet[1] : (numbered as RegExpExecArray)[1];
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
  if (inCode) {
    output.push("</code></pre>");
  }
  return sanitizeHtml(output.join(""));
}

/**
 * Converts plain text into simple HTML (used when a text is switched to rich text explicitly).
 */
function plainTextToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => "<p>" + escapeHtml(block).replace(/\n/g, "<br>") + "</p>")
    .join("");
}

/**
 * Renders a text of the given MIME type as sanitized HTML (comments and read-only display; same policy as the editor).
 */
export function renderRichText(text: string | null | undefined, mimeType: string | null | undefined): string {
  const content = text || "";
  const kind = detectMimeKind(mimeType, content);
  if (kind === "html") {
    return sanitizeHtml(content);
  }
  if (kind === "markdown") {
    return renderMarkdown(content);
  }
  return escapeHtml(content).replace(/\r?\n/g, "<br>");
}

/**
 * Display only (never within an editable area - the content would be changed): images which cannot be loaded
 * (e.g. attachments requiring authentication) are replaced by a link to their (untouched) source.
 */
export function replaceBrokenImagesWithLinks(container: HTMLElement): void {
  for (const image of Array.from(container.querySelectorAll("img"))) {
    image.addEventListener("error", () => {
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
}

/**
 * Returns true if the text contains visible content (HTML: text or images).
 */
export function hasVisibleContent(text: string, mimeType: string): boolean {
  if (detectMimeKind(mimeType, text) !== "html") {
    return text.trim().length > 0;
  }
  const parsed = new DOMParser().parseFromString("<body>" + text + "</body>", "text/html");
  return (parsed.body.textContent || "").trim().length > 0 || parsed.body.querySelector("img") !== null;
}

function containsBinaryImage(transfer: DataTransfer | null): boolean {
  if (transfer === null) {
    return false;
  }
  // mixed clipboard content (e.g. from Office: text + image) is pasted as text by the editors
  if (transfer.getData("text/plain").length > 0) {
    return false;
  }
  for (const item of Array.from(transfer.items || [])) {
    if (item.kind === "file") {
      return true;
    }
  }
  return transfer.files !== undefined && transfer.files.length > 0;
}

/**
 * No image upload in v1: pasting / dropping files (e.g. screenshots) is blocked with a hint instead of silently
 * creating huge 'data:' urls or silently dropping them.
 */
function blockBinaryPaste(element: HTMLElement): void {
  const block = (event: ClipboardEvent | DragEvent, transfer: DataTransfer | null): void => {
    if (!containsBinaryImage(transfer)) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    // inline (a toast would be hidden behind the modal editor dialog)
    let hint = element.querySelector<HTMLElement>(".rte-hint");
    if (hint === null) {
      hint = document.createElement("div");
      hint.className = "rte-hint";
      element.appendChild(hint);
    }
    hint.textContent = "Images / files cannot be pasted here (no upload support yet) - nothing was inserted. Insert a link to the image instead.";
    const shownHint = hint;
    window.setTimeout(() => shownHint.remove(), 8000);
  };
  element.addEventListener("paste", (event) => block(event, event.clipboardData), true);
  element.addEventListener("drop", (event) => block(event, event.dataTransfer), true);
}

export interface RichTextEditor {
  element: HTMLElement;
  /** True, if the user changed the content (or the format). */
  isChanged(): boolean;
  getContent(): string;
  getMimeType(): string;
  focus(): void;
}

function createToolbarButton(text: string, title: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "rte-button";
  button.textContent = text;
  button.title = title;
  // keep the selection within the editable area
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", onClick);
  return button;
}

/**
 * Wraps the selection of a text area with the given markers (Markdown toolbar).
 */
function wrapSelection(textArea: HTMLTextAreaElement, prefix: string, suffix: string): void {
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
export function createRichTextEditor(content: string, mimeType: string | null | undefined, readOnly: boolean): RichTextEditor {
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
  if (!readOnly) {
    blockBinaryPaste(element);
  }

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
    // pasted content is inserted as plain text (no foreign styles / scripts)
    editable.addEventListener("paste", (event) => {
      if (event.clipboardData === null) {
        return;
      }
      event.preventDefault();
      document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
    });

    if (!readOnly) {
      const command = (name: string, value?: string): void => {
        editable.focus();
        document.execCommand(name, false, value);
        isDirty = true;
      };
      toolbar.appendChild(createToolbarButton("B", "Bold", () => command("bold")));
      toolbar.appendChild(createToolbarButton("I", "Italic", () => command("italic")));
      toolbar.appendChild(createToolbarButton("U", "Underline", () => command("underline")));
      toolbar.appendChild(createToolbarButton("\u2022", "Bulleted list", () => command("insertUnorderedList")));
      toolbar.appendChild(createToolbarButton("1.", "Numbered list", () => command("insertOrderedList")));
      toolbar.appendChild(createToolbarButton("H", "Heading", () => command("formatBlock", "h3")));
      toolbar.appendChild(createToolbarButton("\uD83D\uDD17", "Link", () => {
        const url = window.prompt("Link URL", "https://");
        if (url && isSafeUrl(url)) {
          command("createLink", url);
        }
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
      element: element,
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
    const showPreview = (visible: boolean): void => {
      if (visible) {
        preview.innerHTML = renderMarkdown(textArea.value);
      }
      preview.hidden = !visible;
      textArea.hidden = visible;
    };

    if (!readOnly) {
      toolbar.appendChild(createToolbarButton("B", "Bold", () => wrapSelection(textArea, "**", "**")));
      toolbar.appendChild(createToolbarButton("I", "Italic", () => wrapSelection(textArea, "*", "*")));
      toolbar.appendChild(createToolbarButton("\u2022", "Bulleted list", () => wrapSelection(textArea, "\n- ", "")));
      toolbar.appendChild(createToolbarButton("H", "Heading", () => wrapSelection(textArea, "\n### ", "")));
      toolbar.appendChild(createToolbarButton("`", "Code", () => wrapSelection(textArea, "`", "`")));
      toolbar.appendChild(createToolbarButton("\uD83D\uDD17", "Link", () => wrapSelection(textArea, "[", "](https://)")));
    }
    toolbar.appendChild(createToolbarButton("\uD83D\uDC41", "Toggle preview / source", () => showPreview(preview.hidden !== false)));
    // double click into the preview switches to editing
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
      element: element,
      isChanged: () => isDirty && textArea.value !== originalContent,
      getContent: () => textArea.value,
      getMimeType: () => originalMimeType,
      focus: () => {
        if (!textArea.hidden) {
          textArea.focus();
        }
      }
    };
  }

  // plain text: the text stays plain text (an explicit switch to rich text converts it into HTML)
  let effectiveMimeType = originalMimeType;
  const editable = document.createElement("div");
  editable.className = "rte-content editor-input";
  editable.hidden = true;

  if (!readOnly) {
    toolbar.appendChild(createToolbarButton("Aa", "Convert into rich text (HTML)", () => {
      if (!editable.hidden) {
        return;
      }
      editable.innerHTML = plainTextToHtml(textArea.value);
      editable.contentEditable = "true";
      editable.hidden = false;
      textArea.hidden = true;
      effectiveMimeType = MimeTypes.html;
      badge.textContent = effectiveMimeType;
      isDirty = true;
    }));
  }
  editable.addEventListener("input", () => {
    isDirty = true;
  });
  toolbar.appendChild(badge);
  element.appendChild(toolbar);
  element.appendChild(textArea);
  element.appendChild(editable);

  return {
    element: element,
    isChanged: () => {
      if (!isDirty) {
        return false;
      }
      if (effectiveMimeType !== originalMimeType) {
        return true;
      }
      return textArea.value !== originalContent;
    },
    getContent: () => {
      if (effectiveMimeType === MimeTypes.html && !editable.hidden) {
        return sanitizeHtml(editable.innerHTML);
      }
      return textArea.value;
    },
    getMimeType: () => effectiveMimeType,
    focus: () => textArea.focus()
  };
}
