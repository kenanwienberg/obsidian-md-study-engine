// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { ExamDateModal, type ExamDateModalOptions } from "../src/views/ExamDateModal";

function open(partial: Partial<ExamDateModalOptions>): {
  modal: ExamDateModal;
  calls: (string | null)[];
} {
  const calls: (string | null)[] = [];
  const modal = new ExamDateModal({} as never, {
    subjectName: "Wirtschaftsrecht",
    overrideDate: null,
    noteDate: null,
    onSubmit: (d) => calls.push(d),
    ...partial,
  });
  modal.open();
  return { modal, calls };
}

function button(modal: ExamDateModal, text: string): HTMLButtonElement | undefined {
  return Array.from(modal.contentEl.querySelectorAll("button")).find((b) => b.textContent === text);
}

function input(modal: ExamDateModal): HTMLInputElement {
  const el = modal.contentEl.querySelector<HTMLInputElement>("input.mse-exam-date-input");
  if (!el) throw new Error("date input missing");
  return el;
}

describe("ExamDateModal", () => {
  it("starts empty without dates, disables Save, and saves a valid date", () => {
    const { modal, calls } = open({});
    expect(modal.titleEl.textContent).toBe("Set exam date");
    expect(input(modal).getAttribute("type")).toBe("date");
    expect(input(modal).value).toBe("");
    expect(button(modal, "Clear override")).toBeUndefined();
    expect(modal.contentEl.textContent).toContain("exam_date: YYYY-MM-DD");

    const save = button(modal, "Save");
    expect(save?.disabled).toBe(true);

    input(modal).value = "2027-06-17";
    input(modal).dispatchEvent(new Event("input"));
    expect(save?.disabled).toBe(false);
    save?.click();
    expect(calls).toEqual(["2027-06-17"]);
  });

  it("prefills the note date and shows where it came from", () => {
    const { modal } = open({
      noteDate: { date: "2027-06-17", path: "Wirtschaftsrecht/Klausur Wirtschaftsrecht.md" },
    });
    expect(modal.titleEl.textContent).toBe("Edit exam date");
    expect(input(modal).value).toBe("2027-06-17");
    expect(modal.contentEl.textContent).toContain('From note "Klausur Wirtschaftsrecht": 2027-06-17');
    expect(button(modal, "Clear override")).toBeUndefined();
  });

  it("offers Clear override when an override is set", () => {
    const { modal, calls } = open({
      overrideDate: "2027-05-01",
      noteDate: { date: "2027-06-17", path: "W/Klausur.md" },
    });
    expect(input(modal).value).toBe("2027-05-01");
    expect(modal.contentEl.textContent).toContain("Clearing the override uses this date again");
    button(modal, "Clear override")?.click();
    expect(calls).toEqual([null]);
  });

  it("does nothing on Cancel", () => {
    const { modal, calls } = open({ overrideDate: "2027-05-01" });
    button(modal, "Cancel")?.click();
    expect(calls).toEqual([]);
  });
});
