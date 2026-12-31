import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

// Dependency-free host doubles keep the deterministic suite runnable without Pi.
const dataUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const tui = dataUrl(`
export const Key = { up: 'up', down: 'down', left: 'left', right: 'right', enter: 'enter', escape: 'escape', space: 'space', tab: 'tab', backspace: 'backspace', f1: 'f1' };
export const matchesKey = (data, key) => data === key;
export const isKeyRelease = () => false;
export const decodeKittyPrintable = () => undefined;
export const visibleWidth = (text) => Array.from(String(text).replace(/\x1b\[[0-9;]*m/g, '')).length;
export const truncateToWidth = (text, width) => Array.from(text).slice(0, width).join('');
export const wrapTextWithAnsi = (text, width) => {
  const chars = Array.from(text), lines = [];
  const size = Math.max(1, width);
  while (chars.length > size) {
    let end = size;
    for (let i = size; i > 0; i--) {
      if (chars[i] === ' ') { end = i; break; }
    }
    lines.push(chars.splice(0, end).join(''));
    if (chars[0] === ' ') chars.shift();
  }
  lines.push(chars.join(''));
  return lines;
};
export class Text { constructor(text) { this.text = text; } }
export class Editor {
  text = ''; focused = false;
  setText(text) { this.text = text; }
  getText() { return this.text; }
  invalidate() {}
  handleInput(data) { if (data === 'enter') this.onSubmit?.(this.text); else this.text += data; }
  render(width) { return [truncateToWidth(this.text, width)]; }
}
`);
const typebox = dataUrl(`
export const Type = {
  String: (options = {}) => ({ type: 'string', ...options }),
  Boolean: (options = {}) => ({ type: 'boolean', ...options }),
  Number: (options = {}) => ({ type: 'number', ...options }),
  Object: properties => ({ type: 'object', properties }),
  Array: (items, options = {}) => ({ type: 'array', items, ...options }),
  Optional: schema => schema,
};
`);
const modules = new Map();
async function load(url) {
  if (modules.has(url.href)) return modules.get(url.href);
  let source = stripTypeScriptTypes(await readFile(url, "utf8"));
  const imports = [...source.matchAll(/from\s+["']([^"']+)["']/g)];
  for (const [statement, specifier] of imports) {
    const resolved = specifier === "@earendil-works/pi-tui" ? tui
      : specifier === "typebox" ? typebox
      : specifier.startsWith("node:") ? specifier
      : specifier.endsWith(".ts") ? await load(new URL(specifier, url))
      : new URL(specifier, url).href;
    source = source.replace(statement, `from ${JSON.stringify(resolved)}`);
  }
  const result = dataUrl(source);
  modules.set(url.href, result);
  return result;
}
export async function loadRuntime(path) {
  return import(await load(new URL(path, new URL('../', import.meta.url))));
}
// Register the extension against a host double and return its registrations.
export async function loadExtension() {
  const module = await import(await load(new URL("../../extensions/questions/index.ts", import.meta.url)));
  const tools = new Map();
  const commands = new Map();
  const handlers = new Map();
  let active = ['ask_user_question'];
  module.default({
    registerTool(value) {
      tools.set(value.name, value);
      if (value.defaultActive !== false && (value.exposure === 'model-only' || value.exposure === undefined || value.exposure === 'direct')) {
        if (!active.includes(value.name)) active = [...active, value.name];
      }
    },
    registerCommand(name, options) { commands.set(name, options); },
    getActiveTools() { return [...active]; },
    setActiveTools(names) { active = [...names]; },
    getAllTools() { return [...tools.values()]; },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
      return () => {};
    },
  });
  return {
    tool: tools.get('ask_user_question'),
    tools,
    commands,
    handlers,
    getActiveTools: () => [...active],
  };
}
export async function loadTool() {
  return (await loadExtension()).tool;
}
export const tick = () => new Promise(resolve => setImmediate(resolve));
export function ui(mode = "tui") {
  let opens = 0, closes = 0, component;
  return {
    mode, hasUI: true,
    get opens() { return opens; },
    get closes() { return closes; },
    get component() { return component; },
    ui: { custom(factory) {
      opens++;
      return new Promise(resolve => {
        let closed = false;
        const done = value => {
          if (closed) return;
          closed = true;
          closes++;
          component?.dispose?.();
          resolve(value);
        };
        component = factory({ requestRender() {} }, { fg: (_color, text) => text, bold: text => text }, {}, done);
      });
    } },
  };
}
