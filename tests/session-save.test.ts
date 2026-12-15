import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { TFile } from "obsidian";
import { parseSession } from "../src/formats";
import { VaultService } from "../src/vaultService";

const SESSION_MD = readFileSync(new URL("./examples/session_valid.md", import.meta.url), "utf8");
const PATH = "sessions/s.md";

function setup(initial: string) {
  const disk = { content: initial };
  const file = Object.assign(new TFile(), { path: PATH, basename: "s" });
  const app = {
    vault: {
      read: async () => disk.content,
      process: async (_f: unknown, fn: (data: string) => string) => {
        disk.content = fn(disk.content);
        return disk.content;
      },
    },
  };
  const service = new VaultService(app as never, () => "", () => "central", "test");
  return { disk, file: file as never, service };
}

describe("saveSessionFile", () => {
  it("writes when the note is unchanged since it was loaded", async () => {
    const { disk, file, service } = setup(SESSION_MD);
    const { session, content } = await service.loadSessionFile(file);
    session!.durationS = 999;
    const result = await service.saveSessionFile(file, session!, { expectedContent: content });
    expect(result.saved).toBe(true);
    expect(disk.content).toContain("duration_s: 999");
    expect(result.content).toBe(disk.content);
  });

  it("does not overwrite a note that was changed elsewhere (autosave)", async () => {
    const { disk, file, service } = setup(SESSION_MD);
    const { session, content } = await service.loadSessionFile(file);
    const external = SESSION_MD.replace("unpredictable token per session", "edited on my phone");
    disk.content = external;
    session!.durationS = 999;
    const result = await service.saveSessionFile(file, session!, { expectedContent: content });
    expect(result.saved).toBe(false);
    expect(disk.content).toBe(external);
  });

  it("overwrites on an explicit save (force)", async () => {
    const { disk, file, service } = setup(SESSION_MD);
    const { session, content } = await service.loadSessionFile(file);
    disk.content = SESSION_MD.replace("unpredictable token per session", "edited on my phone");
    const result = await service.saveSessionFile(file, session!, {
      expectedContent: content,
      force: true,
    });
    expect(result.saved).toBe(true);
    expect(parseSession(disk.content, PATH).sessionId).toBe(session!.sessionId);
    expect(disk.content).not.toContain("edited on my phone");
  });
});
