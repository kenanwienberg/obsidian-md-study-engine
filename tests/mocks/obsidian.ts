/**
 * Minimal stand-in for the `obsidian` module so view code can be exercised in happy-dom.
 * Only covers what the tested views use: Modal, Notice and Obsidian's HTMLElement helpers.
 */

type ElInfo = {
  cls?: string | string[];
  text?: string;
  attr?: Record<string, string | number | boolean | null>;
  value?: string;
};

function applyInfo(el: HTMLElement, info?: ElInfo | string): void {
  if (!info) return;
  if (typeof info === "string") {
    el.className = info;
    return;
  }
  if (info.cls) el.className = Array.isArray(info.cls) ? info.cls.join(" ") : info.cls;
  if (info.text !== undefined) el.textContent = info.text;
  if (info.value !== undefined) (el as HTMLInputElement).value = info.value;
  for (const [k, v] of Object.entries(info.attr ?? {})) {
    if (v !== null && v !== false) el.setAttribute(k, String(v));
  }
}

export function installObsidianDomHelpers(): void {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (proto["createEl"]) return;
  proto["createEl"] = function (this: HTMLElement, tag: string, info?: ElInfo | string) {
    const el = document.createElement(tag);
    applyInfo(el, info);
    this.appendChild(el);
    return el;
  };
  proto["createDiv"] = function (this: HTMLElement, info?: ElInfo | string) {
    return (this as unknown as { createEl: (t: string, i?: unknown) => HTMLElement }).createEl(
      "div",
      info,
    );
  };
  proto["createSpan"] = function (this: HTMLElement, info?: ElInfo | string) {
    return (this as unknown as { createEl: (t: string, i?: unknown) => HTMLElement }).createEl(
      "span",
      info,
    );
  };
  (Node.prototype as unknown as Record<string, unknown>)["appendText"] = function (
    this: Node,
    text: string,
  ) {
    this.appendChild(document.createTextNode(text));
  };
  proto["empty"] = function (this: HTMLElement) {
    this.replaceChildren();
  };
  proto["setText"] = function (this: HTMLElement, text: string) {
    this.textContent = text;
  };
  proto["addClass"] = function (this: HTMLElement, ...cls: string[]) {
    this.classList.add(...cls);
  };
  proto["removeClass"] = function (this: HTMLElement, ...cls: string[]) {
    this.classList.remove(...cls);
  };
  proto["hasClass"] = function (this: HTMLElement, cls: string) {
    return this.classList.contains(cls);
  };
  proto["hide"] = function (this: HTMLElement) {
    this.style.display = "none";
  };
  proto["show"] = function (this: HTMLElement) {
    this.style.display = "";
  };
  proto["toggleClass"] = function (this: HTMLElement, cls: string, on: boolean) {
    this.classList.toggle(cls, on);
  };
  proto["setAttr"] = function (this: HTMLElement, k: string, v: string) {
    this.setAttribute(k, v);
  };
  // Obsidian's global element factories (detached elements).
  const globals = globalThis as unknown as Record<string, unknown>;
  globals["createEl"] = (tag: string, info?: ElInfo | string) => {
    const el = document.createElement(tag);
    applyInfo(el, info);
    return el;
  };
  globals["createDiv"] = (info?: ElInfo | string) =>
    (globals["createEl"] as (t: string, i?: ElInfo | string) => HTMLElement)("div", info);
  globals["createSpan"] = (info?: ElInfo | string) =>
    (globals["createEl"] as (t: string, i?: ElInfo | string) => HTMLElement)("span", info);
  globals["createFragment"] = () => document.createDocumentFragment();
  // Tests hide a view by setting `display: none` on it.
  proto["isShown"] = function (this: HTMLElement) {
    return this.style.display !== "none";
  };
}

export class Modal {
  app: unknown;
  containerEl: HTMLElement;
  titleEl: HTMLElement;
  contentEl: HTMLElement;
  constructor(app: unknown) {
    installObsidianDomHelpers();
    this.app = app;
    this.containerEl = document.createElement("div");
    this.titleEl = document.createElement("div");
    this.contentEl = document.createElement("div");
    this.containerEl.append(this.titleEl, this.contentEl);
  }
  open(): void {
    // Like the real Modal (shouldRestoreSelection), remember the text selection on open.
    // This overwrites any subclass property called `selection`.
    (this as unknown as { selection: unknown }).selection = document.getSelection();
    document.body.appendChild(this.containerEl);
    (this as unknown as { onOpen?: () => void }).onOpen?.();
  }
  close(): void {
    (this as unknown as { onClose?: () => void }).onClose?.();
    this.containerEl.remove();
  }
}

export class Notice {
  hidden = false;
  constructor(
    public message: string | DocumentFragment,
    public duration?: number,
  ) {}
  hide(): void {
    this.hidden = true;
  }
}

export class TFile {}
export class TFolder {}

/** Simplified `normalizePath`: forward slashes, no duplicate/leading/trailing slashes. */
export function normalizePath(path: string): string {
  const cleaned = path
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/|\/$/g, "");
  return cleaned === "" ? "/" : cleaned;
}

export class ItemView {
  app: unknown;
  leaf: unknown;
  containerEl: HTMLElement;
  contentEl: HTMLElement;
  constructor(leaf: unknown) {
    installObsidianDomHelpers();
    this.leaf = leaf;
    this.app = (leaf as { app?: unknown } | null)?.app ?? {};
    this.containerEl = document.createElement("div");
    this.contentEl = document.createElement("div");
    this.containerEl.appendChild(this.contentEl);
  }
  /** The real one unregisters the event on unload; views under test are never unloaded. */
  registerEvent(_ref: unknown): void {}
  onPaneMenu(_menu: unknown, _source: string): void {}
}

/** No-op icon renderer; records the icon name for assertions. */
export function setIcon(el: HTMLElement, icon: string): void {
  el.setAttribute("data-icon", icon);
}

export interface MockMenuItem {
  title: string;
  icon: string;
  onClickCallback?: () => void;
  setTitle(title: string): this;
  setIcon(icon: string): this;
  setWarning(isWarning: boolean): this;
  onClick(cb: () => void): this;
}

/** Minimal Obsidian Menu mock; exposes the last opened menu so tests can inspect/invoke items. */
export class Menu {
  static lastOpened: Menu | null = null;
  static reset(): void {
    Menu.lastOpened = null;
  }
  readonly items: MockMenuItem[] = [];

  addItem(cb: (item: MockMenuItem) => void): this {
    const item: MockMenuItem = {
      title: "",
      icon: "",
      setTitle(title: string) {
        this.title = title;
        return this;
      },
      setIcon(icon: string) {
        this.icon = icon;
        return this;
      },
      setWarning() {
        return this;
      },
      onClick(fn: () => void) {
        this.onClickCallback = fn;
        return this;
      },
    };
    cb(item);
    this.items.push(item);
    return this;
  }

  addSeparator(): this {
    return this;
  }

  showAtMouseEvent(_evt: MouseEvent): this {
    Menu.lastOpened = this;
    return this;
  }

  showAtPosition(_pos: { x: number; y: number }): this {
    Menu.lastOpened = this;
    return this;
  }
}

/** Desktop by default; tests may flip these flags. */
export const Platform = { isDesktopApp: true, isMobile: false, isPhone: false };

type RequestUrlParam = { url: string; method?: string; body?: string; throw?: boolean };
type RequestUrlResponse = { status: number; text: string; json: unknown };
let requestUrlHandler: (param: RequestUrlParam) => Promise<RequestUrlResponse> = () =>
  Promise.reject(new Error("requestUrl is not mocked"));

/** Tests install their own handler; the default rejects like an unreachable host. */
export function setRequestUrlHandler(
  handler: (param: RequestUrlParam) => Promise<RequestUrlResponse>,
): void {
  requestUrlHandler = handler;
}

export function requestUrl(param: RequestUrlParam): Promise<RequestUrlResponse> {
  return requestUrlHandler(param);
}
