// SPDX-License-Identifier: Apache-2.0
// Views return plain objects; `patch` changes the page to match and keeps elements, and with them focus
// and half-typed text. Controls name the command they run; one listener per region runs it.
import type { Args } from "../commands/registry";

export interface VNode {
  tag: string;
  props: Props;
  kids: Kid[];
}
type Kid = VNode | string;
export type Child = VNode | string | number | null | false | undefined | Child[];

export interface Cmd {
  id: string;
  /** Arguments, or how to make them from the control's value or the form's fields. */
  args?: Args | ((value: never) => Args);
}
export interface Props {
  key?: string;
  cmd?: Cmd;
  /** Draws a canvas again whenever `drawKey` changes. */
  draw?: (el: HTMLCanvasElement) => void;
  drawKey?: string;
  [name: string]: unknown;
}

export function h(tag: string, props: Props | null = null, ...kids: Child[]): VNode {
  const flat = ((kids as unknown[]).flat(9) as Child[]).filter((k): k is VNode | string | number => k !== null && k !== undefined && k !== false && k !== "");
  return { tag, props: props ?? {}, kids: flat.map((k) => (typeof k === "number" ? String(k) : k)) };
}

/** Every command a view offers, for tests. */
export function commandsIn(node: VNode): Cmd[] {
  return [...(node.props.cmd ? [node.props.cmd] : []), ...node.kids.flatMap((k) => (typeof k === "string" ? [] : commandsIn(k)))];
}

/** All text of a view, for tests. */
export function textOf(node: VNode): string {
  return node.kids.map((k) => (typeof k === "string" ? k : textOf(k))).join(" ");
}

interface Live {
  props: Props;
}
const live = new WeakMap<Element, Live>();
const SVG = new Set(["svg", "g", "path", "line", "rect", "text", "circle", "polyline", "polygon", "ellipse", "title"]);
// `defaultChecked` is where a box starts: a redraw leaves it as the user set it.
const PROPERTIES = new Set(["value", "checked", "defaultChecked", "disabled", "hidden", "selected", "open", "indeterminate", "readOnly"]);
const INTERNAL = new Set(["key", "cmd", "draw", "drawKey"]);

function create(node: VNode, inSvg: boolean): Element {
  const svg = node.tag === "svg" || (inSvg && SVG.has(node.tag));
  const el = svg ? document.createElementNS("http://www.w3.org/2000/svg", node.tag) : document.createElement(node.tag);
  if (node.tag === "button") el.setAttribute("type", "button");
  live.set(el, { props: {} });
  return el;
}

function setProp(el: Element, name: string, value: unknown) {
  if (PROPERTIES.has(name) && name in el) {
    const at = el as unknown as Record<string, unknown>;
    // A field being typed in keeps its text; it is set again when it loses the focus.
    if (name === "value" && el === document.activeElement && el.tagName !== "SELECT") return;
    const next = value ?? (name === "value" ? "" : false);
    if (at[name] !== next) at[name] = next;
  } else if (name === "type" && el.tagName === "BUTTON") el.setAttribute("type", typeof value === "string" ? value : "button");
  else if (value === null || value === undefined || value === false) el.removeAttribute(name);
  else if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value === true ? "" : String(value));
}

function update(el: Element, node: VNode) {
  const state = live.get(el) ?? { props: {} };
  const old = state.props;
  const svg = el instanceof SVGElement;
  // Options first: a select's value can only be one of them.
  patch(el, node.kids, svg);
  for (const name of new Set([...Object.keys(old), ...Object.keys(node.props)])) if (!INTERNAL.has(name)) setProp(el, name, node.props[name]);
  live.set(el, { props: node.props });
  if (node.props.draw && node.props.drawKey !== old.drawKey) node.props.draw(el as HTMLCanvasElement);
}

const keyOf = (el: Element) => live.get(el)?.props.key;

/** Make the children of `parent` match. */
export function patch(parent: Element, kids: Kid[], inSvg = false) {
  const byKey = new Map<string, Element>();
  for (const c of parent.children) {
    const k = keyOf(c);
    if (k !== undefined) byKey.set(k, c);
  }
  let at: ChildNode | null = parent.firstChild;
  for (const kid of kids) {
    if (typeof kid === "string") {
      if (at instanceof Text) {
        if (at.data !== kid) at.data = kid;
        at = at.nextSibling;
      } else parent.insertBefore(document.createTextNode(kid), at);
      continue;
    }
    const key = kid.props.key;
    let el: Element | null = null;
    if (key !== undefined) el = byKey.get(key) ?? null;
    else if (at instanceof Element && keyOf(at) === undefined) el = at;
    if (el && el.tagName.toLowerCase() !== kid.tag.toLowerCase()) el = null;
    if (!el) el = create(kid, inSvg);
    if (el === at) at = at.nextSibling;
    else parent.insertBefore(el, at);
    update(el, kid);
  }
  while (at) {
    const next: ChildNode | null = at.nextSibling;
    at.remove();
    at = next;
  }
}

/** Draw a region from its view. */
export function render(root: Element, ...kids: Child[]) {
  patch(root, h("div", null, ...kids).kids);
}

function valueOf(el: Element): unknown {
  if (el instanceof HTMLInputElement) {
    if (el.type === "checkbox") return el.checked;
    if (el.type === "number" || el.type === "range") return el.value.trim() === "" ? NaN : Number(el.value);
    return el.value;
  }
  if (el instanceof HTMLFormElement) return Object.fromEntries(new FormData(el));
  return el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement ? el.value : undefined;
}

/** Put a control back to what its view says. */
function restore(el: Element) {
  const props = live.get(el)?.props;
  if (!props) return;
  if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = !!props.checked;
  else if ("value" in props && "value" in el) (el as HTMLInputElement).value = String(props.value ?? "");
}

/** Run the commands of the controls in `root`. */
export function delegate(root: Element, run: (id: string, args: Args) => Promise<boolean>) {
  const handle = (type: string, e: Event) => {
    const el = (e.target as Element | null)?.closest<Element>("button, input, select, textarea, form, [role=treeitem], [role=separator]");
    const target = type === "submit" ? (e.target as Element) : el;
    const cmd = target ? live.get(target)?.props.cmd : undefined;
    if (!target || !cmd) return;
    const isField = target.matches("input, select, textarea");
    if (type === "submit") e.preventDefault();
    else if (target instanceof HTMLFormElement) return;
    else if (isField) {
      // A slider runs its command as it moves, and so does a field marked data-live as it is typed in.
      const live = target instanceof HTMLInputElement && (target.type === "range" || target.hasAttribute("data-live"));
      if (type !== (live ? "input" : "change")) return;
    } else if (type !== "click") return;
    const args = typeof cmd.args === "function" ? (cmd.args as (v: unknown) => Args)(valueOf(target)) : (cmd.args ?? {});
    void run(cmd.id, args).then((ok) => {
      if (!ok && isField) restore(target);
      else if (ok && type === "submit" && target.hasAttribute("data-reset")) (target as HTMLFormElement).reset();
    });
  };
  for (const type of ["click", "change", "input", "submit"]) root.addEventListener(type, (e) => handle(type, e));
}
