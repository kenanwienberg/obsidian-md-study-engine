/**
 * Minimal AnkiConnect client (https://foosoft.net/projects/anki-connect/) plus the one-way push
 * (Obsidian → Anki). Requests go through Obsidian's `requestUrl`, which is not subject to CORS,
 * so AnkiConnect's `webCorsOriginList` needs no changes. Nothing is ever written back into notes:
 * a pushed note is found again by its `mse-id:<question id>` tag.
 */

import { requestUrl } from "obsidian";
import type { Question, Quiz } from "../formats";
import {
  ANKI_CARD_BACK_TEMPLATE,
  ANKI_CARD_FRONT_TEMPLATE,
  ANKI_ID_TAG_PREFIX,
  ANKI_MODEL_CSS,
  ANKI_MODEL_FIELDS,
  ANKI_MODEL_NAME,
  type AnkiCard,
  ankiIdTag,
  buildAnkiCard,
  deckNameForQuiz,
} from "./ankiFormat";

export const ANKI_CONNECT_VERSION = 6;
export const DEFAULT_ANKI_CONNECT_URL = "http://127.0.0.1:8765";

/** Sends one JSON request body to AnkiConnect and returns the parsed JSON response. */
export type AnkiTransport = (url: string, body: string) => Promise<unknown>;

export class AnkiConnectError extends Error {
  constructor(
    message: string,
    /** True when AnkiConnect could not be reached at all (Anki closed, add-on missing, wrong URL). */
    readonly unreachable = false,
  ) {
    super(message);
    this.name = "AnkiConnectError";
  }
}

const requestUrlTransport: AnkiTransport = async (url, body) => {
  const response = await requestUrl({
    url,
    method: "POST",
    contentType: "application/json",
    body,
    throw: false,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json as unknown;
};

export class AnkiConnectClient {
  readonly url: string;
  private readonly transport: AnkiTransport;

  constructor(url: string, transport: AnkiTransport = requestUrlTransport) {
    this.url = url.trim() || DEFAULT_ANKI_CONNECT_URL;
    this.transport = transport;
  }

  async invoke<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
    const body = JSON.stringify({ action, version: ANKI_CONNECT_VERSION, params });
    let raw: unknown;
    try {
      raw = await this.transport(this.url, body);
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new AnkiConnectError(`Could not reach AnkiConnect at ${this.url} (${reason}).`, true);
    }
    if (typeof raw !== "object" || raw === null || !("result" in raw) || !("error" in raw)) {
      throw new AnkiConnectError(
        `Unexpected response from ${this.url}. Is this the AnkiConnect add-on (API version ${ANKI_CONNECT_VERSION})?`,
      );
    }
    const { result, error } = raw;
    if (error !== null && error !== undefined) {
      throw new AnkiConnectError(`AnkiConnect "${action}" failed: ${typeof error === "string" ? error : JSON.stringify(error)}`);
    }
    return result as T;
  }

  version(): Promise<number> {
    return this.invoke<number>("version");
  }
}

/** Returns the AnkiConnect API version at `url`; throws `AnkiConnectError` if unreachable. */
export function testAnkiConnection(url: string): Promise<number> {
  return new AnkiConnectClient(url).version();
}

/** Help text for a failed connection, shown in notices. */
export function ankiConnectTroubleshooting(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof AnkiConnectError && err.unreachable) {
    return `${message} Make sure Anki is open and the AnkiConnect add-on (code 2055492159) is installed, then check the URL in settings.`;
  }
  return message;
}

// ---------------------------------------------------------------------------
// Push
// ---------------------------------------------------------------------------

export interface AnkiPushItem {
  readonly quiz: Pick<Quiz, "quizId" | "title" | "tags" | "path">;
  readonly question: Question;
}

export interface AnkiPushOptions {
  readonly rootDeck: string;
  readonly autoSync: boolean;
  /**
   * Mistake push: tag the pushed notes with `ANKI_MISTAKE_TAG` and make their cards due today,
   * so they show up in Anki right away instead of waiting behind the deck's new-card limit
   * or their next review date.
   */
  readonly markDueToday?: boolean;
}

/** Tag added to notes pushed from "Push mistakes to Anki" (search `tag:mse-mistake` in Anki). */
export const ANKI_MISTAKE_TAG = "mse-mistake";

export interface AnkiPushFailure {
  readonly questionId: string;
  readonly message: string;
}

export interface AnkiPushResult {
  readonly added: number;
  readonly updated: number;
  readonly unchanged: number;
  /** Existing notes whose cards were moved to another deck. */
  readonly moved: number;
  readonly failed: readonly AnkiPushFailure[];
  readonly decks: readonly string[];
  /** `null` when sync was not requested. */
  readonly synced: boolean | null;
  readonly syncError: string | null;
  /** Cards made due today (`markDueToday`); 0 otherwise. */
  readonly dueToday: number;
  /** Why making the cards due failed, e.g. an AnkiConnect version without `setDueDate`. */
  readonly dueError: string | null;
}

interface NoteInfo {
  readonly noteId: number;
  readonly modelName: string;
  readonly tags: readonly string[];
  readonly fields: Readonly<Record<string, { readonly value: string }>>;
  readonly cards: readonly number[];
}

interface CardInfo {
  readonly cardId: number;
  readonly deckName: string;
}

interface PlannedCard {
  readonly card: AnkiCard;
  readonly deck: string;
}

/** AnkiConnect search for one question ID tag (quoted, so `:` and `-` are taken literally). */
export function idTagQuery(questionId: string): string {
  return `"tag:${ankiIdTag(questionId)}"`;
}

const LOOKUP_CHUNK = 50;

/** Create the `Mockdown Exams` note type if missing; it must have the Front and Back fields. */
export async function ensureAnkiModel(client: AnkiConnectClient): Promise<void> {
  const names = await client.invoke<string[]>("modelNames");
  if (!names.includes(ANKI_MODEL_NAME)) {
    await client.invoke("createModel", {
      modelName: ANKI_MODEL_NAME,
      inOrderFields: [...ANKI_MODEL_FIELDS],
      css: ANKI_MODEL_CSS,
      isCloze: false,
      cardTemplates: [
        { Name: "Card 1", Front: ANKI_CARD_FRONT_TEMPLATE, Back: ANKI_CARD_BACK_TEMPLATE },
      ],
    });
    return;
  }
  const fields = await client.invoke<string[]>("modelFieldNames", { modelName: ANKI_MODEL_NAME });
  const missing = ANKI_MODEL_FIELDS.filter((f) => !fields.includes(f));
  if (missing.length > 0) {
    throw new AnkiConnectError(
      `The Anki note type "${ANKI_MODEL_NAME}" is missing the field(s) ${missing.join(", ")}. Rename or delete it in Anki, then push again.`,
    );
  }
}

function isNoteInfo(info: NoteInfo | Record<string, never>): info is NoteInfo {
  return "noteId" in info;
}

/** Existing notes by question ID (first note wins if one was duplicated by hand). */
async function findExistingNotes(
  client: AnkiConnectClient,
  questionIds: readonly string[],
): Promise<Map<string, NoteInfo>> {
  const noteIds = new Set<number>();
  for (let i = 0; i < questionIds.length; i += LOOKUP_CHUNK) {
    const chunk = questionIds.slice(i, i + LOOKUP_CHUNK);
    const query = chunk.map(idTagQuery).join(" OR ");
    for (const id of await client.invoke<number[]>("findNotes", { query })) {
      noteIds.add(id);
    }
  }
  const byQuestion = new Map<string, NoteInfo>();
  if (noteIds.size === 0) return byQuestion;

  const wanted = new Map(questionIds.map((id) => [ankiIdTag(id).toLowerCase(), id]));
  const infos = await client.invoke<Array<NoteInfo | Record<string, never>>>("notesInfo", {
    notes: [...noteIds].sort((a, b) => a - b),
  });
  for (const info of infos) {
    if (!isNoteInfo(info)) continue;
    for (const tag of info.tags) {
      const lower = tag.toLowerCase();
      if (!lower.startsWith(ANKI_ID_TAG_PREFIX)) continue;
      const questionId = wanted.get(lower);
      if (questionId && !byQuestion.has(questionId)) {
        byQuestion.set(questionId, info);
      }
    }
  }
  return byQuestion;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Idempotent upsert of the given questions: new questions become notes, already pushed ones are
 * updated in place (same note, so review and FSRS history stay intact) and moved to their deck.
 */
export async function pushToAnki(
  client: AnkiConnectClient,
  items: readonly AnkiPushItem[],
  options: AnkiPushOptions,
): Promise<AnkiPushResult> {
  // One card per question ID; the first occurrence wins.
  const planned = new Map<string, PlannedCard>();
  for (const { quiz, question } of items) {
    if (planned.has(question.questionId)) continue;
    planned.set(question.questionId, {
      card: buildAnkiCard(quiz, question),
      deck: deckNameForQuiz(options.rootDeck, quiz),
    });
  }

  const decks = [...new Set([...planned.values()].map((p) => p.deck))];
  const failed: AnkiPushFailure[] = [];
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  let moved = 0;

  await ensureAnkiModel(client);
  for (const deck of decks) {
    await client.invoke("createDeck", { deck });
  }

  const existing = await findExistingNotes(client, [...planned.keys()]);

  // Current decks of existing cards, to move only what is elsewhere.
  const cardIds = [...existing.values()].flatMap((n) => n.cards);
  const deckOfCard = new Map<number, string>();
  if (cardIds.length > 0) {
    const cards = await client.invoke<Array<CardInfo | Record<string, never>>>("cardsInfo", {
      cards: cardIds,
    });
    for (const card of cards) {
      if ("cardId" in card) deckOfCard.set(card.cardId, card.deckName);
    }
  }
  const moves = new Map<string, number[]>();
  /** Notes that were added or are up to date now, for `markDueToday`. */
  const pushedNoteIds: number[] = [];

  for (const [questionId, { card, deck }] of planned) {
    const fields = { Front: card.frontHtml, Back: card.backHtml };
    const note = existing.get(questionId);
    try {
      if (!note) {
        const noteId = await client.invoke<number | null>("addNote", {
          note: {
            deckName: deck,
            modelName: ANKI_MODEL_NAME,
            fields,
            tags: [...card.tags],
            options: { allowDuplicate: false, duplicateScope: "deck" },
          },
        });
        if (typeof noteId === "number") pushedNoteIds.push(noteId);
        added++;
        continue;
      }

      const changed =
        note.fields["Front"]?.value !== fields.Front || note.fields["Back"]?.value !== fields.Back;
      if (changed) {
        await client.invoke("updateNoteFields", { note: { id: note.noteId, fields } });
      }
      const have = new Set(note.tags.map((t) => t.toLowerCase()));
      const missingTags = card.tags.filter((t) => !have.has(t.toLowerCase()));
      if (missingTags.length > 0) {
        await client.invoke("addTags", { notes: [note.noteId], tags: missingTags.join(" ") });
      }
      const toMove = note.cards.filter((id) => {
        const current = deckOfCard.get(id);
        return current !== undefined && current !== deck;
      });
      if (toMove.length > 0) {
        moves.set(deck, [...(moves.get(deck) ?? []), ...toMove]);
        moved++;
      }
      pushedNoteIds.push(note.noteId);
      if (changed || missingTags.length > 0 || toMove.length > 0) {
        updated++;
      } else {
        unchanged++;
      }
    } catch (err: unknown) {
      failed.push({ questionId, message: errorMessage(err) });
    }
  }

  for (const [deck, cards] of moves) {
    await client.invoke("changeDeck", { cards, deck });
  }

  let dueToday = 0;
  let dueError: string | null = null;
  if (options.markDueToday && pushedNoteIds.length > 0) {
    try {
      await client.invoke("addTags", { notes: pushedNoteIds, tags: ANKI_MISTAKE_TAG });
      const cards = await client.invoke<number[]>("findCards", {
        query: `nid:${pushedNoteIds.join(",")}`,
      });
      if (cards.length > 0) {
        // "0" = due today. Works for new cards too (they become review cards due today).
        await client.invoke("setDueDate", { cards, days: "0" });
      }
      dueToday = cards.length;
    } catch (err: unknown) {
      dueError = errorMessage(err);
    }
  }

  let synced: boolean | null = null;
  let syncError: string | null = null;
  if (options.autoSync) {
    try {
      await client.invoke("sync");
      synced = true;
    } catch (err: unknown) {
      synced = false;
      syncError = errorMessage(err);
    }
  }

  return { added, updated, unchanged, moved, failed, decks, synced, syncError, dueToday, dueError };
}

/** One-line result for a notice, e.g. `Pushed "Title" to Anki: 12 added, 6 updated (synced).` */
export function formatAnkiPushSummary(label: string, result: AnkiPushResult): string {
  const counts = [`${result.added} added`, `${result.updated} updated`];
  if (result.unchanged > 0) counts.push(`${result.unchanged} unchanged`);
  if (result.failed.length > 0) counts.push(`${result.failed.length} failed`);
  let text = `Pushed ${label} to Anki: ${counts.join(", ")}`;
  if (result.dueToday > 0) {
    text += `. ${result.dueToday} card${result.dueToday === 1 ? " is" : "s are"} due today (tag ${ANKI_MISTAKE_TAG})`;
  } else if (result.dueError) {
    text += `. Could not make the cards due today (${result.dueError}); update the AnkiConnect add-on`;
  }
  if (result.synced === true) {
    text += " (synced).";
  } else if (result.synced === false) {
    text += ". AnkiWeb sync failed — open Anki and sign in to AnkiWeb, or sync manually.";
  } else {
    text += ".";
  }
  const firstFailure = result.failed[0];
  if (firstFailure) {
    text += ` First error (${firstFailure.questionId}): ${firstFailure.message}`;
  }
  return text;
}
