// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Context menus that displays ask for (the menu of an interactive marker). A display runs where the viewer
// renders, possibly in a Worker without a DOM, so it describes the menu as plain data (`ContextMenuRequest`)
// and the page shows it: by default with `showContextMenu`, a DOM overlay at the pointer, or with the
// caller's own `onContextMenu`. The choice goes back through `ViewerApi.selectMenuEntry`.

/** One entry of a context menu. */
export interface ContextMenuItem {
  /** The id the display gave the entry; 0 is never used. */
  id: number;
  /** The text shown. */
  title: string;
  /** A check box: true checked, false unchecked, null none. */
  checked: boolean | null;
  /** Whether the entry can be chosen. */
  enabled: boolean;
  /** Entries of a submenu; empty for an entry that is chosen. */
  children: ContextMenuItem[];
}

/** A menu a display asks the page to show. */
export interface ContextMenuRequest {
  /** The number that `ViewerApi.selectMenuEntry` repeats. */
  menuId: number;
  /** The id the host gave the display. */
  displayId: number;
  /** Where to show it: CSS pixels from the canvas's top left. */
  x: number;
  /** Where to show it: CSS pixels from the canvas's top left. */
  y: number;
  /** A heading (the marker's name or description); empty for none. */
  title: string;
  /** The entries. */
  items: ContextMenuItem[];
}

/** What a viewer calls when a display asks for a menu; `select` reports the chosen entry's id, or null when the menu was dismissed. */
export type ContextMenuHandler = (request: ContextMenuRequest, select: (entryId: number | null) => void) => void;

/** What `showContextMenu` returns. */
export interface ContextMenuHandle {
  /** Removes the menu without a choice (reported as null). */
  close(): void;
}

const ITEM = "padding:4px 24px 4px 12px;cursor:default;white-space:nowrap;position:relative;";

/** The colours, font and corner radius of a menu: the page's design tokens when it defines `--surface` and `--ink`, else fixed values. */
function look(doc: Document): { list: string; heading: string; disabled: string; hover: string } {
  const root = doc.documentElement;
  const style = doc.defaultView?.getComputedStyle(root);
  const has = (name: string): boolean => (style?.getPropertyValue(name).trim() ?? "") !== "";
  const themed = has("--surface") && has("--ink");
  const t = (token: string, fallback: string): string => (themed ? `var(--${token},${fallback})` : fallback);
  const box = "position:fixed;z-index:2147483647;min-width:160px;max-width:320px;padding:4px 0;margin:0;list-style:none;box-shadow:0 4px 16px rgba(0,0,0,.5);user-select:none;";
  return {
    list:
      box +
      (themed ? "background:var(--surface);color:var(--ink);" : "background:#2b2b2b;color:#e8e8e8;") +
      `border:1px solid ${t("line", "#555")};border-radius:${t("radius", "4px")};font:13px/1.4 ${t("font-body", "system-ui,sans-serif")};`,
    heading: `color:${t("quiet", "#9a9a9a")};font-size:12px;border-bottom:1px solid ${t("line", "#444")};margin-bottom:2px;`,
    disabled: `color:${t("quiet", "#777")};`,
    hover: t("accent-soft", "#3d5a80"),
  };
}

/**
 * Shows `request` as a DOM menu over `canvas` at the request's position: entries with submenus open on hover or click, a chosen
 * entry or a press outside the menu (or Escape) closes it. `select` is called exactly once, with the entry's id or null.
 * Works with touch: a tap opens a submenu and a tap on an entry chooses it. When the root element defines the custom properties
 * `--surface` and `--ink`, the menu takes its colours from them and from `--line`, `--accent-soft` (hover) and `--quiet` (heading,
 * disabled entries), its font from `--font-body` and its corner radius from `--radius`; otherwise it uses fixed colours.
 */
export function showContextMenu(canvas: HTMLElement, request: ContextMenuRequest, select: (entryId: number | null) => void): ContextMenuHandle {
  const doc = canvas.ownerDocument;
  const css = look(doc);
  const rect = canvas.getBoundingClientRect();
  const open: HTMLElement[] = [];
  let done = false;
  const finish = (id: number | null): void => {
    if (done) return;
    done = true;
    for (const el of open.splice(0)) el.remove();
    doc.removeEventListener("pointerdown", outside, true);
    doc.removeEventListener("keydown", key, true);
    select(id);
  };
  const outside = (e: Event): void => {
    if (!open.some((el) => el.contains(e.target as Node))) finish(null);
  };
  const key = (e: KeyboardEvent): void => {
    if (e.key === "Escape") finish(null);
  };
  const place = (list: HTMLElement, x: number, y: number): void => {
    const w = doc.documentElement.clientWidth;
    const h = doc.documentElement.clientHeight;
    const r = list.getBoundingClientRect();
    list.style.left = `${Math.max(0, Math.min(x, w - r.width))}px`;
    list.style.top = `${Math.max(0, Math.min(y, h - r.height))}px`;
  };
  const build = (items: ContextMenuItem[], depth: number, heading: string): HTMLElement => {
    const list = doc.createElement("ul");
    list.setAttribute("role", "menu");
    list.dataset["zrwMenu"] = String(depth);
    list.style.cssText = css.list;
    if (heading) {
      const h = doc.createElement("li");
      h.textContent = heading;
      h.style.cssText = ITEM + css.heading;
      list.appendChild(h);
    }
    for (const item of items) {
      const li = doc.createElement("li");
      li.setAttribute("role", "menuitem");
      li.dataset["zrwEntry"] = String(item.id);
      const mark = item.checked === null ? "" : item.checked ? "☑ " : "☐ ";
      li.textContent = mark + item.title;
      li.style.cssText = ITEM + (item.enabled ? "" : css.disabled);
      if (item.children.length > 0) {
        const arrow = doc.createElement("span");
        arrow.textContent = "▸";
        arrow.style.cssText = "position:absolute;right:8px;";
        li.appendChild(arrow);
      }
      const openSub = (): void => {
        for (const el of open.splice(depth + 1)) el.remove();
        if (item.children.length === 0) return;
        const sub = build(item.children, depth + 1, "");
        doc.body.appendChild(sub);
        open.push(sub);
        const r = li.getBoundingClientRect();
        place(sub, r.right, r.top - 4);
      };
      li.addEventListener("pointerenter", () => {
        li.style.background = item.enabled ? css.hover : "";
        openSub();
      });
      li.addEventListener("pointerleave", () => {
        li.style.background = "";
      });
      li.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!item.enabled) return;
        if (item.children.length > 0) openSub();
        else finish(item.id);
      });
      list.appendChild(li);
    }
    list.addEventListener("contextmenu", (e) => e.preventDefault());
    return list;
  };
  const root = build(request.items, 0, request.title);
  doc.body.appendChild(root);
  open.push(root);
  place(root, rect.left + request.x, rect.top + request.y);
  // Registered after the press that opened the menu has been handled.
  setTimeout(() => {
    if (done) return;
    doc.addEventListener("pointerdown", outside, true);
    doc.addEventListener("keydown", key, true);
  }, 0);
  return { close: () => finish(null) };
}
