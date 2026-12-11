// Minimal XML scanner for VTK files. It keeps byte positions of element contents so that large
// ASCII data arrays can be parsed in place, and it stops before <AppendedData> raw binary.

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Start / end of the element content in the scanned text (end is the start of the closing tag). */
  contentStart: number;
  contentEnd: number;
}

const ATTR_RE = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function parseXml(text: string, end = text.length): XmlNode {
  const root: XmlNode = { name: "#root", attrs: {}, children: [], contentStart: 0, contentEnd: end };
  const stack: XmlNode[] = [root];
  let pos = 0;
  while (pos < end) {
    const lt = text.indexOf("<", pos);
    if (lt < 0 || lt >= end) break;
    if (text.startsWith("<!--", lt)) {
      const close = text.indexOf("-->", lt + 4);
      pos = close < 0 ? end : close + 3;
      continue;
    }
    if (text.startsWith("<?", lt) || text.startsWith("<!", lt)) {
      const close = text.indexOf(">", lt + 2);
      pos = close < 0 ? end : close + 1;
      continue;
    }
    const gt = text.indexOf(">", lt + 1);
    if (gt < 0 || gt > end) break;
    const tag = text.slice(lt + 1, gt);
    if (tag.startsWith("/")) {
      const name = tag.slice(1).trim();
      // Pop to the matching element (tolerates unclosed elements).
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].name === name) {
          stack[i].contentEnd = lt;
          stack.length = i;
          break;
        }
      }
      pos = gt + 1;
      continue;
    }
    const selfClosing = tag.endsWith("/");
    const body = selfClosing ? tag.slice(0, -1) : tag;
    const m = /^\s*([^\s/>]+)/.exec(body);
    const name = m ? m[1] : "";
    const attrs: Record<string, string> = {};
    ATTR_RE.lastIndex = 0;
    let a: RegExpExecArray | null;
    while ((a = ATTR_RE.exec(body))) attrs[a[1]] = a[2] ?? a[3] ?? "";
    const node: XmlNode = { name, attrs, children: [], contentStart: gt + 1, contentEnd: gt + 1 };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
    pos = gt + 1;
  }
  return root;
}

export function child(node: XmlNode, name: string): XmlNode | undefined {
  return node.children.find((c) => c.name === name);
}

export function children(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((c) => c.name === name);
}

/** Depth-first search for the first element with the given name. */
export function find(node: XmlNode, name: string): XmlNode | undefined {
  for (const c of node.children) {
    if (c.name === name) return c;
    const r = find(c, name);
    if (r) return r;
  }
  return undefined;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
