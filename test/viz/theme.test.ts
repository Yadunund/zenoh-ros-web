// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, test, vi } from "vitest";
import { showContextMenu, tokenColor, watchTheme, type ContextMenuRequest } from "../../src/viz/index.js";

/** Hand-written stand-ins for the parts of the DOM that the theme code touches. */
class FakeNode {
  readonly children: FakeNode[] = [];
  readonly style = { cssText: "", background: "", color: "" };
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, ((e: unknown) => void)[]>();
  parent: FakeNode | null = null;
  textContent = "";
  isConnected = true;
  clientWidth = 1000;
  clientHeight = 800;
  constructor(readonly ownerDocument: FakeDocument | null) {}
  appendChild(c: FakeNode): FakeNode {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  remove(): void {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  setAttribute(n: string, v: string): void {
    this.attributes.set(n, v);
  }
  addEventListener(t: string, f: (e: unknown) => void): void {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]);
  }
  contains(): boolean {
    return false;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 10, width: 100, height: 100 };
  }
}

/** A document whose root carries `properties`; a probe's computed colour is the property it names, resolved from `colors`. */
class FakeDocument {
  readonly documentElement = new FakeNode(this);
  readonly body = new FakeNode(this);
  readonly probesSeen: FakeNode[] = [];
  readonly defaultView = {
    CSS: { supports: (_: string, value: string) => /^(#|rgb|color-mix)/.test(value) },
    getComputedStyle: (e: FakeNode) => ({
      getPropertyValue: (name: string) => this.properties[name] ?? "",
      get color() {
        return e.style.color;
      },
    }),
  };
  readonly filled: string[] = [];
  constructor(
    readonly properties: Record<string, string>,
    private readonly colors: Record<string, string> = {},
  ) {}
  createElement(tag: string): FakeNode & { getContext?: unknown } {
    const node = new FakeNode(this) as FakeNode & { getContext?: unknown };
    if (tag === "canvas") {
      let fill = "";
      node.getContext = () => ({
        clearRect() {},
        set fillStyle(v: string) {
          fill = v;
        },
        fillRect: () => this.filled.push(fill),
        getImageData: () => ({ data: Uint8ClampedArray.from([...(/rgb\((\d+), (\d+), (\d+)\)/.exec(fill)?.slice(1).map(Number) ?? [0, 0, 0]), 255]) }),
      });
    } else {
      this.probesSeen.push(node);
      // The probe's `color:var(--x)` resolves to the colour registered for --x.
      Object.defineProperty(node.style, "color", { get: () => this.colors[/var\((--[\w-]+)\)/.exec(node.style.cssText)?.[1] ?? ""] ?? "" });
    }
    return node;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

const root = (doc: FakeDocument): Element => doc.documentElement as unknown as Element;

describe("tokenColor", () => {
  const doc = new FakeDocument({ "--canvas": "#112233", "--accent": "color-mix(in srgb, red, blue)" }, { "--canvas": "rgb(17, 34, 51)", "--accent": "rgb(128, 0, 128)" });

  test("reads a token with or without the leading dashes as 0xRRGGBB", () => {
    expect(tokenColor("canvas", root(doc))).toBe(0x112233);
    expect(tokenColor("--canvas", root(doc))).toBe(0x112233);
    expect(tokenColor("accent", root(doc))).toBe(0x800080);
  });

  test("hands the browser's resolved colour to a canvas for conversion", () => {
    tokenColor("canvas", root(doc));
    expect(doc.filled.at(-1)).toBe("rgb(17, 34, 51)");
  });

  test("throws an error naming a token that is not set", () => {
    expect(() => tokenColor("missing", root(doc))).toThrow(/--missing/);
    expect(() => tokenColor("--missing", root(doc))).toThrow(/--missing/);
  });

  test("throws for a token that is not a colour instead of returning the inherited one", () => {
    const odd = new FakeDocument({ "--radius": "10px" }, { "--radius": "rgb(1, 2, 3)" });
    expect(() => tokenColor("radius", root(odd))).toThrow(/--radius is not a colour: 10px/);
  });

  test("says so when the element is not in a page", () => {
    const detached = new FakeNode(doc);
    detached.isConnected = false;
    expect(() => tokenColor("canvas", detached as unknown as Element)).toThrow(/not in a page/);
  });

  test("removes the probe element", () => {
    tokenColor("canvas", root(doc));
    expect(doc.probesSeen.length).toBeGreaterThan(0);
    for (const p of doc.probesSeen) expect(p.parent).toBeNull();
    expect(doc.documentElement.children).toHaveLength(0);
  });
});

describe("watchTheme", () => {
  type Observed = { callback: () => void; target: unknown; options: { attributeFilter: string[] }; disconnected: boolean };
  const observers: Observed[] = [];
  const media = { listeners: new Set<() => void>() };

  function install(): void {
    observers.length = 0;
    media.listeners.clear();
    vi.stubGlobal("document", { documentElement: { tag: "root" } });
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: (_: string, f: () => void) => media.listeners.add(f),
      removeEventListener: (_: string, f: () => void) => media.listeners.delete(f),
    }));
    vi.stubGlobal(
      "MutationObserver",
      class {
        private readonly rec: Observed;
        constructor(callback: () => void) {
          this.rec = { callback, target: null, options: { attributeFilter: [] }, disconnected: false };
          observers.push(this.rec);
        }
        observe(target: unknown, options: { attributeFilter: string[] }): void {
          this.rec.target = target;
          this.rec.options = options;
        }
        disconnect(): void {
          this.rec.disconnected = true;
        }
      },
    );
  }
  afterEach(() => vi.unstubAllGlobals());

  test("calls the listener now, on a colour-scheme change and on an attribute change of the root", () => {
    install();
    const listener = vi.fn();
    watchTheme(listener);
    expect(listener).toHaveBeenCalledTimes(1);
    const [o] = observers;
    expect(o?.target).toEqual({ tag: "root" });
    expect(o?.options.attributeFilter).toEqual(expect.arrayContaining(["data-theme", "class", "style"]));
    for (const f of media.listeners) f();
    expect(listener).toHaveBeenCalledTimes(2);
    o?.callback();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  test("a listener that throws at once leaves nothing installed", () => {
    install();
    expect(() =>
      watchTheme(() => {
        throw new Error("no token");
      }),
    ).toThrow("no token");
    expect(observers).toHaveLength(0);
    expect(media.listeners.size).toBe(0);
  });

  test("the listener gets no arguments", () => {
    install();
    const listener = vi.fn();
    watchTheme(listener);
    (observers[0]?.callback as unknown as (records: unknown[]) => void)([{}]);
    for (const f of media.listeners) (f as unknown as (e: unknown) => void)({});
    expect(listener.mock.calls).toEqual([[], [], []]);
  });

  test("the returned function removes the observer and the media listener", () => {
    install();
    const stop = watchTheme(vi.fn());
    stop();
    expect(observers[0]?.disconnected).toBe(true);
    expect(media.listeners.size).toBe(0);
  });
});

describe("showContextMenu tokens", () => {
  const request: ContextMenuRequest = {
    menuId: 1,
    displayId: 1,
    x: 0,
    y: 0,
    title: "Marker",
    items: [
      { id: 1, title: "Off", checked: null, enabled: false, children: [] },
      { id: 2, title: "More", checked: null, enabled: true, children: [{ id: 3, title: "Inside", checked: null, enabled: true, children: [] }] },
    ],
  };
  const menuStyles = (properties: Record<string, string>): { list: string; heading: string; disabled: string; hover: string; submenu: string } => {
    const doc = new FakeDocument(properties);
    const canvas = new FakeNode(doc);
    const handle = showContextMenu(canvas as unknown as HTMLElement, request, () => {});
    const list = doc.body.children[0] as FakeNode;
    const more = list.children[2] as FakeNode;
    for (const f of more.listeners.get("pointerenter") ?? []) f({});
    const out = {
      list: list.style.cssText,
      heading: (list.children[0] as FakeNode).style.cssText,
      disabled: (list.children[1] as FakeNode).style.cssText,
      hover: more.style.background,
      submenu: (doc.body.children[1] as FakeNode).style.cssText,
    };
    handle.close();
    return out;
  };

  test("takes colours, font and radius from the tokens when surface and ink exist", () => {
    const s = menuStyles({ "--surface": "#fff", "--ink": "#000" });
    expect(s.list).toContain("background:var(--surface)");
    expect(s.list).toContain("color:var(--ink)");
    expect(s.list).toContain("var(--font-body,system-ui,sans-serif)");
    expect(s.list).toContain("var(--radius,4px)");
    expect(s.heading).toContain("var(--quiet,#9a9a9a)");
    expect(s.disabled).toContain("var(--quiet,#777)");
    expect(s.hover).toBe("var(--accent-soft,#3d5a80)");
    expect(s.submenu).toBe(s.list);
  });

  test("keeps the fixed look when only one of surface and ink exists, or neither", () => {
    for (const properties of [{ "--surface": "#fff", "--quiet": "#888" }, { "--ink": "#000" }, {}] as Record<string, string>[]) {
      const s = menuStyles(properties);
      expect(s.list).not.toContain("var(");
      expect(s.list).toContain("background:#2b2b2b;color:#e8e8e8;");
      expect(s.list).toContain("border:1px solid #555;border-radius:4px;font:13px/1.4 system-ui,sans-serif;");
      expect(s.heading.endsWith("color:#9a9a9a;font-size:12px;border-bottom:1px solid #444;margin-bottom:2px;")).toBe(true);
      expect(s.disabled.endsWith(";color:#777;")).toBe(true);
      expect(s.hover).toBe("#3d5a80");
      expect(s.submenu).toBe(s.list);
    }
  });
});
