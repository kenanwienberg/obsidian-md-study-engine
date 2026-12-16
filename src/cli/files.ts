import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { detectDocumentType, documentTypeFromFrontmatter, parseFrontmatter } from "../formats";

export const read = (file: string) => readFileSync(file, "utf8");

export function* markdown(folder: string): Generator<string> {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* markdown(path);
    else if (entry.isFile() && /\.md$/i.test(path)) yield path;
  }
}

// Vaults also contain unrelated Markdown. Only surface YAML errors for study notes.
export function identify(path: string, text: string, explicit: boolean) {
  if (explicit) return documentTypeFromFrontmatter(parseFrontmatter(text, path).data);
  if (!text.trimStart().startsWith("---")) return null;
  const type = detectDocumentType(text);
  if (type) return type;
  const header = text.split(/\n---/, 1)[0]!;
  if (/^(?:exam|lernapp):[ \t]*["']?(?:quiz|session|review|sitzung|bewertung)\b/im.test(header)) {
    parseFrontmatter(text, path);
  }
  return null;
}
