import { UjmwFaultError } from "./ujmwClient";
import { WorkItem } from "./model";

// Outbox of new cards: a created card is shown immediately (marked as pending) and sent in the background.
// The outbox is persisted in the local storage, so cards survive a reload / restart of the app; writes which fail
// because the backend or the target system is not reachable are retried (backoff + immediately when the browser
// is online again). A card stays marked until the full roundtrip (create -> sync -> reload) is completed.

/**
 * 'sending' = the request is running, 'syncing' = created, waiting until the card is delivered by a reload,
 * 'offline' = not reachable, retried automatically, 'failed' = rejected by the backend (retry / discard by the user).
 */
export type PendingSyncState = "sending" | "syncing" | "offline" | "failed";

export interface PendingCardEntry {
  localId: string;
  boardId: string;
  /** The card as sent to 'TryAddEntity' (wire field names). */
  card: Record<string, unknown>;
  /** Creation time within the UI (ms since 1970). */
  createdAt: number;
  state: PendingSyncState;
  attempts: number;
  lastError: string;
  /** The key assigned by the backend (after a successful create). */
  key: { origin: string; originRelatedId: string } | null;
  /** Earliest time of the next attempt (ms since 1970). */
  nextAttemptAt: number;
  /** Time of the successful create (ms since 1970, 0 = not created yet). */
  createdRemotelyAt: number;
  /**
   * The title was changed while the card was already sent / created: it is sent as update after the create
   * (the placeholder stays until the update is done).
   */
  titleUpdatePending?: boolean;
}

export interface PendingCardOutboxOptions {
  /** Creates the card (TryAddEntity of the board); returns the key or null. */
  send: (boardId: string, card: Record<string, unknown>) => Promise<{ origin: string; originRelatedId: string } | null>;
  /** Updates the title of an already created card (TryUpdateEntityFields of the board). */
  updateTitle: (boardId: string, key: { origin: string; originRelatedId: string }, title: string) => Promise<void>;
  /** Reloads the cards of the current board (the result is passed to 'confirm'). */
  reload: () => Promise<void>;
  /**
   * Before a card is sent AGAIN (the previous attempt may have reached the backend before the connection broke):
   * returns the key of an already existing card which matches the entry, otherwise null.
   */
  findCreated: (entry: PendingCardEntry) => { origin: string; originRelatedId: string } | null;
  /** Called after every change of the entries (re-render). */
  onChanged: () => void;
}

const StorageKey = "uwi-board-outbox-v1";
const TemporaryFailureMarker = "[temporarily unavailable]";
const RetryDelays = [2000, 5000, 10000, 30000, 60000];
/** How long a created card is waited for within the reloaded cards (it may be filtered out by the view). */
const SyncTimeout = 120000;
const SyncReloadInterval = 3000;

/**
 * True for errors which may disappear by themselves: no network / backend not reachable (fetch throws a TypeError),
 * gateway / server overload status codes and connection problems of the target system reported by the backend.
 */
export function isTemporaryFailure(error: unknown): boolean {
  if (error instanceof UjmwFaultError) {
    return error.message.indexOf(TemporaryFailureMarker) >= 0;
  }
  if (error instanceof TypeError) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /^HTTP (0|408|429|50[234])\b/.test(message);
}

function createLocalId(): string {
  return "local-" + Date.now().toString(36) + "-" + Math.random().toString(36).substring(2, 10);
}

export class PendingCardOutbox {
  private entries: PendingCardEntry[] = [];
  private timer = 0;
  private processing = false;

  constructor(private readonly options: PendingCardOutboxOptions) {
    this.entries = this.load();
    // a request which was running while the app was closed has an unknown result: it is checked before resending
    for (const entry of this.entries) {
      if (entry.state === "sending") {
        entry.state = "offline";
        entry.nextAttemptAt = 0;
      }
    }
    this.save();
    window.addEventListener("online", () => this.retryOffline());
    this.schedule(0);
  }

  /** Queues a new card and starts sending it. */
  public add(boardId: string, card: Record<string, unknown>): PendingCardEntry {
    const entry: PendingCardEntry = {
      localId: createLocalId(),
      boardId: boardId,
      card: card,
      createdAt: Date.now(),
      state: "sending",
      attempts: 0,
      lastError: "",
      key: null,
      nextAttemptAt: 0,
      createdRemotelyAt: 0
    };
    this.entries.push(entry);
    this.changed();
    this.schedule(0);
    return entry;
  }

  public getEntries(boardId: string): PendingCardEntry[] {
    return this.entries.filter((entry) => entry.boardId === boardId);
  }

  public find(localId: string): PendingCardEntry | undefined {
    return this.entries.find((entry) => entry.localId === localId);
  }

  /**
   * The cards of the board including the pending ones (as placeholders marked with 'clientSyncState'); a pending card
   * whose key is part of the loaded cards has completed the roundtrip and is removed from the outbox.
   */
  public merge(boardId: string, loadedCards: WorkItem[]): WorkItem[] {
    const loadedKeys = new Set<string>(loadedCards.map((card) => card.origin + "#" + card.originRelatedId));
    let removed = false;
    const hiddenKeys = new Set<string>();
    const placeholders: WorkItem[] = [];

    for (const entry of this.entries.slice()) {
      if (entry.boardId !== boardId) {
        continue;
      }
      const keyText = entry.key !== null ? entry.key.origin + "#" + entry.key.originRelatedId : "";
      if (keyText && loadedKeys.has(keyText)) {
        if (!entry.titleUpdatePending) {
          this.entries.splice(this.entries.indexOf(entry), 1);
          removed = true;
          continue;
        }
        // the loaded card still has the old title: the placeholder is shown instead of it
        hiddenKeys.add(keyText);
      }
      placeholders.push(this.toPlaceholder(entry));
    }

    const result = loadedCards.filter((card) => !hiddenKeys.has(card.origin + "#" + card.originRelatedId)).concat(placeholders);

    if (removed) {
      this.save();
    }
    return result;
  }

  /**
   * Changes the title of a pending card (the only change which is allowed until the card is synchronized): cards which
   * were not sent yet get the new title within their payload, already sent / created cards get it as update afterwards.
   */
  public setTitle(localId: string, title: string): void {
    const entry = this.find(localId);
    if (entry === undefined || title.trim().length === 0) {
      return;
    }
    entry.card = { ...entry.card, title: title.trim() };
    if (entry.state === "sending" || entry.state === "syncing") {
      // the running / completed create may still carry the previous title
      entry.titleUpdatePending = true;
    }
    this.changed();
    this.schedule(0);
  }

  /** Sends a failed / offline card again (immediately). */
  public retry(localId: string): void {
    const entry = this.find(localId);
    if (entry === undefined || entry.state === "sending" || entry.state === "syncing") {
      return;
    }
    entry.state = "offline";
    entry.nextAttemptAt = 0;
    this.changed();
    this.schedule(0);
  }

  /** Removes a card from the outbox (it is not created). */
  public discard(localId: string): void {
    const entry = this.find(localId);
    if (entry === undefined || entry.state === "sending") {
      return;
    }
    this.entries.splice(this.entries.indexOf(entry), 1);
    this.changed();
  }

  private retryOffline(): void {
    for (const entry of this.entries) {
      if (entry.state === "offline") {
        entry.nextAttemptAt = 0;
      }
    }
    this.schedule(0);
  }

  private toPlaceholder(entry: PendingCardEntry): WorkItem {
    const card = { ...entry.card } as WorkItem;
    card.origin = entry.key !== null ? entry.key.origin : "";
    card.originRelatedId = entry.key !== null ? entry.key.originRelatedId : "new";
    card.title = String(entry.card["title"] || "");
    card.concernArea = String(entry.card["concernArea"] || "/");
    card.progressState = String(entry.card["progressState"] || "New");
    card.manualReorderedPriority = Number(entry.card["manualReorderedPriority"]) || 0;
    card.assignedTo = String(entry.card["assignedTo"] || "");
    card.tags = (entry.card["tags"] as string[] | null) || [];
    card.clientSyncState = entry.state;
    card.clientLocalId = entry.localId;
    card.clientSyncError = entry.lastError;
    return card;
  }

  private schedule(delay: number): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.process();
    }, Math.max(0, delay));
  }

  private async process(): Promise<void> {
    if (this.processing) {
      return;
    }
    this.processing = true;
    try {
      const now = Date.now();

      for (const entry of this.entries.slice()) {
        if ((entry.state === "sending" || entry.state === "offline") && entry.nextAttemptAt <= now) {
          await this.send(entry);
        }
      }

      // title changes of created cards
      for (const entry of this.entries.slice()) {
        if (entry.state === "syncing" && entry.titleUpdatePending && entry.key !== null && entry.nextAttemptAt <= Date.now()) {
          await this.sendTitle(entry);
        }
      }

      // created cards: reload until they are delivered (or the timeout is reached - e.g. filtered out by the view)
      let needsReload = false;
      for (const entry of this.entries.slice()) {
        if (entry.state !== "syncing") {
          continue;
        }
        if (Date.now() - entry.createdRemotelyAt > SyncTimeout && !entry.titleUpdatePending) {
          this.entries.splice(this.entries.indexOf(entry), 1);
          this.changed();
        } else {
          needsReload = true;
        }
      }
      if (needsReload) {
        try {
          await this.options.reload();
        } catch {
          // the next round tries again
        }
      }
    } finally {
      this.processing = false;
    }
    this.scheduleNext();
  }

  private scheduleNext(): void {
    let next = Number.MAX_VALUE;
    for (const entry of this.entries) {
      if (entry.state === "syncing") {
        next = Math.min(next, Date.now() + SyncReloadInterval);
      } else if (entry.state === "sending" || entry.state === "offline") {
        next = Math.min(next, entry.nextAttemptAt);
      }
    }
    if (next !== Number.MAX_VALUE) {
      this.schedule(next - Date.now());
    }
  }

  private async send(entry: PendingCardEntry): Promise<void> {
    // a previous attempt may have reached the backend: check for an already created card before sending again
    if (entry.attempts > 0) {
      try {
        await this.options.reload();
        const existing = this.options.findCreated(entry);
        if (existing !== null) {
          this.markCreated(entry, existing);
          return;
        }
      } catch (error) {
        if (isTemporaryFailure(error)) {
          this.markOffline(entry, error);
          return;
        }
      }
    }

    entry.state = "sending";
    entry.attempts++;
    // this request carries the current title (a later change sets the flag again)
    entry.titleUpdatePending = false;
    this.changed();

    try {
      const key = await this.options.send(entry.boardId, entry.card);
      if (key === null) {
        throw new Error("The card could not be created.");
      }
      this.markCreated(entry, key);
    } catch (error) {
      if (isTemporaryFailure(error)) {
        this.markOffline(entry, error);
      } else {
        entry.state = "failed";
        entry.lastError = error instanceof Error ? error.message : String(error);
        this.changed();
      }
    }
  }

  private async sendTitle(entry: PendingCardEntry): Promise<void> {
    try {
      await this.options.updateTitle(entry.boardId, entry.key!, String(entry.card["title"] || ""));
      entry.titleUpdatePending = false;
      entry.lastError = "";
      // the roundtrip of the update starts now
      entry.createdRemotelyAt = Date.now();
    } catch (error) {
      entry.lastError = error instanceof Error ? error.message : String(error);
      if (isTemporaryFailure(error)) {
        entry.nextAttemptAt = Date.now() + RetryDelays[RetryDelays.length - 1];
      } else {
        // the card exists - only the title change is lost
        entry.titleUpdatePending = false;
      }
    }
    this.changed();
  }

  private markCreated(entry: PendingCardEntry, key: { origin: string; originRelatedId: string }): void {
    entry.key = key;
    entry.state = "syncing";
    entry.lastError = "";
    entry.createdRemotelyAt = Date.now();
    entry.nextAttemptAt = 0;
    this.changed();
  }

  private markOffline(entry: PendingCardEntry, error: unknown): void {
    entry.state = "offline";
    entry.lastError = error instanceof Error ? error.message : String(error);
    entry.nextAttemptAt = Date.now() + RetryDelays[Math.min(Math.max(entry.attempts - 1, 0), RetryDelays.length - 1)];
    this.changed();
  }

  private changed(): void {
    this.save();
    this.options.onChanged();
  }

  private load(): PendingCardEntry[] {
    try {
      const text = window.localStorage.getItem(StorageKey);
      if (text) {
        const parsed = JSON.parse(text) as PendingCardEntry[];
        if (Array.isArray(parsed)) {
          return parsed;
        }
      }
    } catch {
      // a broken outbox is discarded
    }
    return [];
  }

  private save(): void {
    try {
      window.localStorage.setItem(StorageKey, JSON.stringify(this.entries));
    } catch {
      // storage not available (e.g. private mode): the outbox only lives in memory
    }
  }
}
