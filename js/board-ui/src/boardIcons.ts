// Icons of the boards (board navigation, board options). Drawn as white strokes on the board color.

export interface BoardIconInfo {
  name: string;
  label: string;
  /** SVG path data (24x24 viewBox, stroke = currentColor). */
  path: string;
  /** true = the path is filled (logos) instead of stroked. */
  filled?: boolean;
}

/** Cog wheel (teeth + hub). */
const CogPath =
  "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z";

export const BoardIcons: readonly BoardIconInfo[] = [
  { name: "kanban", label: "Board", path: "M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z" },
  { name: "bug", label: "Bug", path: "M8 8h8v8a4 4 0 0 1-8 0zM9 5l1.5 3M15 5l-1.5 3M4 12h4M16 12h4M5 18l3-2M19 18l-3-2M12 10v10" },
  { name: "rocket", label: "Rocket", path: "M12 3c3 2 5 6 4 11h-8C7 9 9 5 12 3zM8 14l-3 4h4M16 14l3 4h-4M12 9v.5" },
  { name: "code", label: "Code", path: "M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" },
  { name: "people", label: "Team", path: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M16 5a3 3 0 0 1 0 6M18 14c2 .8 3 3 3 6" },
  { name: "star", label: "Star", path: "M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.4 6.5 20.3l1-6.2L3 9.7l6.2-.9z" },
  { name: "flag", label: "Flag", path: "M5 21V4M5 4h11l-2 4 2 4H5" },
  { name: "book", label: "Book", path: "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 5v16M8 7h7" },
  { name: "gear", label: "Gear", path: CogPath },
  { name: "heart", label: "Heart", path: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" },
  { name: "home", label: "Home", path: "M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6" },
  { name: "box", label: "Box", path: "M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10" },
  { name: "lightning", label: "Lightning", path: "M13 2L4 14h7l-1 8 9-12h-7z" },
  { name: "chat", label: "Chat", path: "M4 5h16v11H9l-5 4z" },
  {
    name: "github", label: "GitHub", filled: true,
    path: "M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57L9 21.07c-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.08-.74.09-.73.09-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.8 1.3 3.49 1 .1-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.64 1.66.24 2.88.12 3.18a4.65 4.65 0 0 1 1.23 3.22c0 4.61-2.8 5.63-5.48 5.92.42.36.81 1.1.81 2.22l-.01 3.29c0 .32.21.7.82.58A12 12 0 0 0 12 .3"
  },
  {
    name: "azuredevops", label: "Azure DevOps", filled: true,
    path: "M0 8.88l2.25-2.97 8.4-3.42V.02l7.37 5.4L2.97 8.34v8.22L0 15.71zM24 4.43v14.65l-5.75 4.9-9.3-3.06v3.06l-5.98-7.42 15.06 1.8V5.42z"
  },
  {
    name: "trello", label: "Trello", filled: true,
    path: "M5 1h14a4 4 0 0 1 4 4v14a4 4 0 0 1-4 4H5a4 4 0 0 1-4-4V5a4 4 0 0 1 4-4zm.5 4A.5.5 0 0 0 5 5.5v12a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5v-12a.5.5 0 0 0-.5-.5zm9 0a.5.5 0 0 0-.5.5v7a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5v-7a.5.5 0 0 0-.5-.5z"
  }
];

export const DefaultBoardIconName = "kanban";

/** Background colors offered by the board options (any CSS color is accepted). */
export const BoardColors: readonly string[] = [
  "#2563eb", "#0891b2", "#059669", "#65a30d", "#d97706", "#dc2626", "#db2777", "#7c3aed", "#475569"
];

/**
 * Returns the icon with the given name (unknown / empty names fall back to the default icon).
 */
export function getBoardIcon(name: string | null | undefined): BoardIconInfo {
  for (const icon of BoardIcons) {
    if (icon.name === name) {
      return icon;
    }
  }
  return BoardIcons[0];
}

/**
 * Returns the background color of a board: the configured one or a stable color derived from the board id.
 */
export function getBoardColor(color: string | null | undefined, boardId: string): string {
  if (color && color.trim().length > 0) {
    return color.trim();
  }
  let hash = 0;
  for (let index = 0; index < boardId.length; index++) {
    hash = (hash * 31 + boardId.charCodeAt(index)) | 0;
  }
  return BoardColors[Math.abs(hash) % BoardColors.length];
}

/**
 * Creates an SVG element of the given icon (stroke = currentColor).
 */
export function createIconSvg(path: string, size: number = 18, filled: boolean = false): SVGSVGElement {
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
export function createBoardIconSvg(icon: BoardIconInfo, size: number = 18): SVGSVGElement {
  return createIconSvg(icon.path, size, icon.filled === true);
}

/**
 * Creates the colored badge (white icon on the board color) of a board.
 */
export function createBoardBadge(iconName: string | null | undefined, color: string | null | undefined, boardId: string): HTMLElement {
  const badge = document.createElement("span");
  badge.className = "board-badge";
  badge.style.backgroundColor = getBoardColor(color, boardId);
  badge.appendChild(createBoardIconSvg(getBoardIcon(iconName)));
  return badge;
}

/** Icon paths of the UI chrome. */
export const ChromeIcons = {
  gear: CogPath,
  expand: "M6 7l5 5-5 5M13 7l5 5-5 5",
  collapse: "M18 7l-5 5 5 5M11 7l-5 5 5 5",
  reload: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  sliders: "M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M10 16v4",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  plus: "M12 5v14M5 12h14"
};
