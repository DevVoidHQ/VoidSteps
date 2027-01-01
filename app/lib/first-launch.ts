import { call, CoreError } from "./core";
import { db } from "./db";
import { SNAPSHOT_FORMAT, SNAPSHOT_TABLES, SNAPSHOT_VERSION } from "./snapshot";

/**
 * Getting the core ready before the app opens. Once per machine, that means
 * moving everything out of the browser-side store older builds used. The core
 * writes a backup first, compares every row after, and keeps all of it or none.
 * The old store is only ever read.
 */

/** When this app moved its data, so a file that goes missing later is noticed. */
const MOVED_KEY = "voidsteps-moved-at";
/** Where older builds kept this setting. The core's rules need it now. */
const POSTPONE_KEY = "voidsteps-postpone-deprioritizes";

export interface CoreStatus {
  ready: boolean;
  agentAccess: "off" | "read" | "write";
  path: string;
}

/** The data was moved before, but its file is gone. */
export class MissingFileError extends Error {
  readonly path: string;
  readonly movedAt: number;
  constructor(path: string, movedAt: number) {
    super(`There is no data file at ${path}.`);
    this.path = path;
    this.movedAt = movedAt;
  }
}

async function readOldStore() {
  const tables = SNAPSHOT_TABLES.map((name) => db.table(name));
  const rows = await db.transaction("r", tables, () =>
    Promise.all(tables.map((table) => table.toArray()))
  );
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    createdAt: Date.now(),
    source: "before the move to one file",
    data: Object.fromEntries(SNAPSHOT_TABLES.map((name, i) => [name, rows[i]])),
  };
}

export interface PrepareOptions {
  /** Leave rows that cannot be read behind. They stay in the backup. */
  skipInvalid?: boolean;
  /** Start again from the old store although the data was moved before. */
  useOldCopy?: boolean;
  /** Called when there is a move to wait for. */
  onMove?: () => void;
}

/** Resolves when the app can open. Throws when it must not. */
export async function prepare(options: PrepareOptions = {}): Promise<void> {
  const status = await call<CoreStatus>("status");
  const movedAt = Number(localStorage.getItem(MOVED_KEY));
  if (!status.ready) {
    if (movedAt && !options.useOldCopy) throw new MissingFileError(status.path, movedAt);
    options.onMove?.();
    const postpone = localStorage.getItem(POSTPONE_KEY);
    await call("moveIn", {
      snapshot: await readOldStore(),
      preferences: postpone === null ? {} : { postponeDeprioritizes: postpone === "true" },
      skipInvalid: !!options.skipInvalid,
    });
  }
  if (!status.ready || !movedAt) localStorage.setItem(MOVED_KEY, String(Date.now()));
}

export const isUnreadableRows = (error: unknown): error is CoreError =>
  error instanceof CoreError && error.code === "invalid_rows";
