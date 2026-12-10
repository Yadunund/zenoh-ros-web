// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The element helpers of the panels: plain DOM, no framework. Every element a panel makes carries a
// `nav2-*` class, so an application styles the panels with its own CSS.

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | ((e: Event) => void)>;

/** Creates an element; a function-valued `onxxx` attribute is an event listener, `true` an empty attribute. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (typeof v === "function") e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = String(v);
    else if (v === true) e.setAttribute(k, "");
    else e.setAttribute(k, String(v));
  }
  for (const c of children) if (c) e.append(c);
  return e;
}

/** Removes every child of an element. */
export function clear(e: Element): void {
  while (e.firstChild) e.removeChild(e.firstChild);
}

/** A table of label and value rows (the status and feedback lines of the RViz panels). */
export function rowsTable(testid: string): { element: HTMLTableElement; set(rows: readonly { label: string; value: string; tone?: string }[]): void } {
  const body = el("tbody");
  const element = el("table", { class: "nav2-rows", "data-testid": testid }, body);
  let last = "";
  return {
    element,
    set(rows) {
      const key = JSON.stringify(rows);
      if (key === last) return;
      last = key;
      clear(body);
      for (const r of rows) {
        const value = el("td", { class: "nav2-value" }, r.value);
        if (r.tone) value.dataset["tone"] = r.tone;
        body.append(el("tr", { "data-label": r.label }, el("th", { scope: "row" }, r.label), value));
      }
    },
  };
}

/** A button whose label, enabled state and tooltip a panel updates. */
export function button(action: string, onClick: () => void): HTMLButtonElement & { setState(label: string, enabled: boolean, tooltip?: string): void } {
  const b = el("button", { type: "button", class: "nav2-button", "data-action": action, onclick: onClick }) as HTMLButtonElement & { setState(label: string, enabled: boolean, tooltip?: string): void };
  b.setState = (label, enabled, tooltip = "") => {
    if (b.textContent !== label) b.textContent = label;
    b.disabled = !enabled;
    b.hidden = label === "";
    if (tooltip) b.title = tooltip;
    else b.removeAttribute("title");
  };
  return b;
}

/** A labelled text field that reports its value when it changes; `set` leaves a focused field alone. */
export function field(
  label: string,
  name: string,
  onChange: (value: string) => void,
  opts: { type?: string; step?: string; placeholder?: string } = {},
): { element: HTMLLabelElement; input: HTMLInputElement; set(value: string, enabled?: boolean): void } {
  const input = el("input", { class: "nav2-field", type: opts.type ?? "text", name, "data-field": name, spellcheck: "false", autocomplete: "off", step: opts.step, placeholder: opts.placeholder, "aria-label": label });
  input.addEventListener("change", () => onChange(input.value));
  const element = el("label", { class: "nav2-labelled" }, el("span", { class: "nav2-label" }, label), input);
  return {
    element,
    input,
    set(value, enabled = true) {
      if (document.activeElement !== input && input.value !== value) input.value = value;
      input.disabled = !enabled;
    },
  };
}

/** A checkbox with a label. */
export function checkbox(label: string, name: string, onChange: (on: boolean) => void): { element: HTMLLabelElement; input: HTMLInputElement; set(on: boolean, enabled?: boolean): void } {
  const input = el("input", { type: "checkbox", class: "nav2-check", name, "data-field": name, "aria-label": label });
  input.addEventListener("change", () => onChange(input.checked));
  const element = el("label", { class: "nav2-labelled nav2-checkbox" }, input, el("span", { class: "nav2-label" }, label));
  return {
    element,
    input,
    set(on, enabled = true) {
      input.checked = on;
      input.disabled = !enabled;
    },
  };
}

/** Offers text as a file download. */
export function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = el("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A hidden file input and a button that opens it; `onFile` receives the chosen file's text and name. */
export function fileButton(label: string, action: string, accept: string, onFile: (text: string, name: string) => void): { button: HTMLButtonElement; input: HTMLInputElement } {
  const input = el("input", { type: "file", accept, hidden: true, "data-action": `${action}-file` });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.value = "";
    if (file) void file.text().then((t) => onFile(t, file.name));
  });
  const b = el("button", { type: "button", class: "nav2-button", "data-action": action, onclick: () => input.click() }, label);
  return { button: b, input };
}
