// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A small XML parser for URDF and COLLADA text. A Worker has no `DOMParser`, so the parser here
// stands in for it: its nodes offer the part of the DOM that URDF parsing and three's COLLADA
// loader read (`nodeName`, `nodeType`, `childNodes`, `getAttribute`, `hasAttribute`,
// `setAttribute`, `getElementsByTagName`, `textContent`). Comments, processing instructions and the DOCTYPE are
// skipped; CDATA is text; the five predefined entities and numeric references are decoded.

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

export interface XmlNode {
  readonly nodeName: string;
  readonly nodeType: number;
  readonly childNodes: XmlNode[];
  readonly textContent: string;
}

export class XmlText implements XmlNode {
  readonly nodeName = "#text";
  readonly nodeType = TEXT_NODE;
  readonly childNodes: XmlNode[] = [];
  constructor(readonly textContent: string) {}
}

export class XmlElement implements XmlNode {
  readonly nodeType = ELEMENT_NODE;
  readonly childNodes: XmlNode[] = [];
  readonly attributes = new Map<string, string>();

  constructor(readonly nodeName: string) {}

  /** The attribute's value; the empty string when absent, as in the DOM. */
  getAttribute(name: string): string {
    return this.attributes.get(name) ?? "";
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  /** The element children. */
  get children(): XmlElement[] {
    return this.childNodes.filter((n): n is XmlElement => n.nodeType === ELEMENT_NODE);
  }

  /** The descendant elements with this name, in document order. */
  getElementsByTagName(name: string): XmlElement[] {
    const out: XmlElement[] = [];
    const walk = (e: XmlElement): void => {
      for (const c of e.childNodes) {
        if (c.nodeType !== ELEMENT_NODE) continue;
        if (c.nodeName === name) out.push(c as XmlElement);
        walk(c as XmlElement);
      }
    };
    walk(this);
    return out;
  }

  /** The text of the element and its descendants. */
  get textContent(): string {
    if (this.childNodes.length === 1) return (this.childNodes[0] as XmlNode).textContent;
    let s = "";
    for (const c of this.childNodes) s += c.textContent;
    return s;
  }
}

/** The result of `parseXml`: the root element, reachable like a DOM document. */
export class XmlDocument extends XmlElement {
  constructor() {
    super("#document");
  }

  get documentElement(): XmlElement | null {
    return this.children[0] ?? null;
  }
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decode(text: string): string {
  if (text.indexOf("&") < 0) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x")) return String.fromCodePoint(parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return String.fromCodePoint(parseInt(body.slice(1), 10));
    return ENTITIES[body] ?? whole;
  });
}

const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Parses XML text. Throws on text that is not well formed (an unclosed or mismatched element, no root). */
export function parseXml(text: string): XmlDocument {
  const doc = new XmlDocument();
  const stack: XmlElement[] = [doc];
  const n = text.length;
  let i = 0;
  const top = (): XmlElement => stack[stack.length - 1] as XmlElement;
  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      if (text.slice(i).trim() !== "") top().childNodes.push(new XmlText(decode(text.slice(i))));
      break;
    }
    if (lt > i) {
      const chunk = text.slice(i, lt);
      if (stack.length > 1 || chunk.trim() !== "") top().childNodes.push(new XmlText(decode(chunk)));
    }
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end < 0) throw new Error("XML: unterminated comment");
      i = end + 3;
    } else if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end < 0) throw new Error("XML: unterminated CDATA section");
      top().childNodes.push(new XmlText(text.slice(lt + 9, end)));
      i = end + 3;
    } else if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      if (end < 0) throw new Error("XML: unterminated processing instruction");
      i = end + 2;
    } else if (text.startsWith("<!", lt)) {
      // A DOCTYPE, possibly with an internal subset in brackets.
      let depth = 0;
      let j = lt + 2;
      for (; j < n; j++) {
        const c = text[j];
        if (c === "[") depth++;
        else if (c === "]") depth--;
        else if (c === ">" && depth <= 0) break;
      }
      i = j + 1;
    } else if (text[lt + 1] === "/") {
      const end = text.indexOf(">", lt + 2);
      if (end < 0) throw new Error("XML: unterminated closing tag");
      const name = text.slice(lt + 2, end).trim();
      const open = stack.pop();
      if (!open || open === doc || open.nodeName !== name) throw new Error(`XML: closing tag </${name}> does not match <${open?.nodeName ?? "nothing"}>`);
      i = end + 1;
    } else {
      let j = lt + 1;
      let quote = "";
      for (; j < n; j++) {
        const c = text[j] as string;
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === ">") break;
      }
      if (j >= n) throw new Error("XML: unterminated tag");
      let body = text.slice(lt + 1, j);
      const selfClosing = body.endsWith("/");
      if (selfClosing) body = body.slice(0, -1);
      const space = body.search(/\s/);
      const name = space < 0 ? body : body.slice(0, space);
      if (name === "") throw new Error("XML: a tag without a name");
      const element = new XmlElement(name);
      if (space >= 0) {
        ATTRIBUTE.lastIndex = 0;
        for (let m = ATTRIBUTE.exec(body); m; m = ATTRIBUTE.exec(body)) element.attributes.set(m[1] as string, decode((m[2] ?? m[3]) as string));
      }
      top().childNodes.push(element);
      if (!selfClosing) stack.push(element);
      i = j + 1;
    }
  }
  if (stack.length !== 1) throw new Error(`XML: <${top().nodeName}> is not closed`);
  if (!doc.documentElement) throw new Error("XML: no root element");
  return doc;
}

/** `DOMParser` for runtimes that have none (a Worker): `parseFromString` returns the parsed document. */
export class MiniDomParser {
  /** Parses XML text; `type` is ignored. */
  parseFromString(text: string, type?: string): XmlDocument {
    void type;
    return parseXml(text);
  }
}

/** Installs `MiniDomParser` as the global `DOMParser` when the runtime has none. Returns true when it did. */
export function ensureDomParser(): boolean {
  const g = globalThis as { DOMParser?: unknown };
  if (typeof g.DOMParser !== "undefined") return false;
  g.DOMParser = MiniDomParser;
  return true;
}
