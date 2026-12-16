// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rendered: string[] = [];

vi.mock("obsidian", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mocks/obsidian")>();
  class Component {
    children: Component[] = [];
    cleanups: Array<() => void> = [];
    register(cb: () => void): void {
      this.cleanups.push(cb);
    }
    addChild<T extends Component>(child: T): T {
      this.children.push(child);
      return child;
    }
    removeChild<T extends Component>(child: T): T {
      this.children = this.children.filter((c) => c !== child);
      return child;
    }
  }
  const MarkdownRenderer = {
    render: async (_app: unknown, md: string, el: HTMLElement) => {
      rendered.push(md);
      el.textContent = `rendered:${md}`;
    },
  };
  return { ...actual, Component, MarkdownRenderer };
});

import { Component } from "obsidian";
import { installObsidianDomHelpers } from "./mocks/obsidian";
import { ANSWER_PREVIEW_DELAY_MS, attachAnswerPreview, containsMath } from "../src/views/answerPreview";

describe("containsMath", () => {
  it.each([
    ["$x^2$", true],
    ["Proof: $$\\sum_{i=1}^n i = \\frac{n(n+1)}{2}$$", true],
    ["Let $a$ and $b$ be integers", true],
    ["costs $5 and $10", false],
    ["no math here", false],
    ["$ x $", false],
    ["", false],
  ])("%s → %s", (text, expected) => {
    expect(containsMath(text)).toBe(expected);
  });
});

describe("attachAnswerPreview", () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    vi.useFakeTimers();
    rendered.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  function setup(initial = "") {
    const container = document.createElement("div");
    const textarea = container.createEl("textarea");
    textarea.value = initial;
    const parent = new Component() as unknown as Component & { children: unknown[]; cleanups: Array<() => void> };
    attachAnswerPreview({ app: {} as never, parent, textarea, container, sourcePath: "s.md" });
    const preview = container.querySelector<HTMLElement>(".mse-answer-preview")!;
    const type = async (value: string) => {
      textarea.value = value;
      textarea.dispatchEvent(new Event("input"));
      await vi.advanceTimersByTimeAsync(ANSWER_PREVIEW_DELAY_MS);
    };
    return { preview, parent, type };
  }

  it("stays hidden for plain text and shows rendered math after a pause", async () => {
    const { preview, parent, type } = setup();
    await vi.advanceTimersByTimeAsync(0);
    expect(preview.style.display).toBe("none");

    await type("plain answer");
    expect(preview.style.display).toBe("none");
    expect(rendered).toEqual([]);

    await type("so $a^2 + b^2 = c^2$");
    expect(preview.style.display).toBe("");
    expect(preview.textContent).toBe("rendered:so $a^2 + b^2 = c^2$");
    expect(parent.children).toHaveLength(1);

    await type("so $a^2 + b^2 = c^2$ holds");
    expect(parent.children).toHaveLength(1);

    await type("removed the math");
    expect(preview.style.display).toBe("none");
    expect(parent.children).toHaveLength(0);
  });

  it("renders a restored answer with math right away", async () => {
    const { preview } = setup("$x$");
    await vi.advanceTimersByTimeAsync(0);
    expect(preview.textContent).toBe("rendered:$x$");
  });
});
