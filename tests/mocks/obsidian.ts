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
  proto["toggleClass"] = function (this: HTMLElement, cls: string, on: boolean) {
    this.classList.toggle(cls, on);
  };
  proto["setAttr"] = function (this: HTMLElement, k: string, v: string) {
    this.setAttribute(k, v);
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
  constructor(public message: string) {}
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
}

/** No-op icon renderer; records the icon name for assertions. */
export function setIcon(el: HTMLElement, icon: string): void {
  el.setAttribute("data-icon", icon);
}
