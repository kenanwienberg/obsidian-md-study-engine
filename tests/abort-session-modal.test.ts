// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { AbortSessionModal } from "../src/views/AbortSessionModal";

function buttons(modal: AbortSessionModal): HTMLButtonElement[] {
  return Array.from(modal.contentEl.querySelectorAll("button"));
}

describe("AbortSessionModal", () => {
  it("only aborts after the explicit confirm button", () => {
    let aborted = 0;
    const modal = new AbortSessionModal({} as never, "Set A", () => aborted++);
    modal.open();

    expect(modal.contentEl.textContent).toContain("Set A");
    const [keep, abort] = buttons(modal);
    expect(keep?.textContent).toBe("Keep working");
    expect(abort?.textContent).toBe("Abort & delete");

    keep?.click();
    expect(aborted).toBe(0);

    modal.open();
    buttons(modal)[1]?.click();
    expect(aborted).toBe(1);
  });
});
