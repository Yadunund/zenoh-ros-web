// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Design tokens as CSS custom properties: the page styles its HTML with `var(--name)` and the 3D scene with the same
// values through `tokenColor`, re-applied by `watchTheme` when the theme changes. Nothing here touches the DOM at import.

const propertyOf = (name: string): string => (name.startsWith("--") ? name : `--${name}`);

/**
 * The colour of the CSS custom property `--<name>` (the name with or without the leading `--`) as `0xRRGGBB`, the form every
 * display option takes. The property is resolved on `element` (default: the document's root element), so `var()` chains,
 * `light-dark()`, `color-mix()`, named colours and every other CSS colour syntax work. The colour should be opaque: alpha is
 * dropped, and a display's `alpha` option sets its opacity. Throws an `Error` naming the token when the property is not set or
 * is not a colour. Needs a document: a Worker has none, so read the colours on the page and pass them on.
 */
export function tokenColor(name: string, element: Element = document.documentElement): number {
  const property = propertyOf(name);
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  if (!view || !element.isConnected) throw new Error(`Cannot read the token ${property}: the element is not in a page`);
  const value = view.getComputedStyle(element).getPropertyValue(property).trim();
  if (value === "") throw new Error(`The CSS custom property ${property} is not set`);
  // `color:var(...)` with anything but a colour computes to the inherited colour.
  if (!view.CSS.supports("color", value)) throw new Error(`The CSS custom property ${property} is not a colour: ${value}`);
  const probe = doc.createElement("span");
  probe.style.cssText = `display:none;color:var(${property})`;
  element.appendChild(probe);
  let resolved: string;
  try {
    resolved = view.getComputedStyle(probe).color;
  } finally {
    probe.remove();
  }
  const context = doc.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error(`Cannot convert the token ${property}: no 2D canvas context`);
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = resolved;
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
  return (r << 16) | (g << 8) | b;
}

/**
 * Calls `listener` now and whenever the theme changes: the `prefers-color-scheme` setting, or the `data-theme`, `class` or
 * `style` attribute of the root element. Returns a function that stops watching. The listener must not change those attributes
 * of the root element itself, since each change calls it again. Needs a document, so it does not run in a Worker.
 */
export function watchTheme(listener: () => void): () => void {
  // First, so that a listener that throws here leaves nothing installed.
  listener();
  const changed = (): void => listener();
  const query = matchMedia("(prefers-color-scheme: dark)");
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
  query.addEventListener("change", changed);
  return () => {
    observer.disconnect();
    query.removeEventListener("change", changed);
  };
}
