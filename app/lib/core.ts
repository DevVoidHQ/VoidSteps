import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";

/**
 * The app's side of the core (core/, in Rust), which owns the database and every
 * rule that changes it. Nothing else in the app stores steps, paths or settings.
 *
 * In the desktop app calls go to Rust through Tauri. In a browser and in tests
 * `__voidstepsCore` is provided from outside (dev/, app/test/), so the same core
 * answers there too.
 */
export interface CoreTransport {
  call(name: string, args: object): Promise<{ value: unknown; changed: string[] }>;
  /** Changes made by something else, such as an agent. */
  onOutsideChange(notify: (tables: string[]) => void): void;
}

declare global {
  var __voidstepsCore: CoreTransport | undefined;
}

export type CoreErrorCode = "rule" | "invalid_rows" | "newer" | "not_ready" | "storage";

export class CoreError extends Error {
  readonly code: CoreErrorCode;
  /** The rows that could not be read, for `invalid_rows`. */
  readonly rows: string[];

  constructor(from: { code?: CoreErrorCode; message?: string; rows?: string[] }) {
    super(from.message ?? String(from));
    this.name = "CoreError";
    this.code = from.code ?? "storage";
    this.rows = from.rows ?? [];
  }
}

const desktop: CoreTransport = {
  call: (name, args) => invoke("core_call", { name, args }),
  onOutsideChange: (notify) => {
    void listen<string[]>("core-changed", (event) => notify(event.payload));
  },
};

let connected: CoreTransport | undefined;
function transport(): CoreTransport {
  if (connected) return connected;
  const found = isTauri() ? desktop : globalThis.__voidstepsCore;
  if (!found) throw new CoreError({ message: "VoidSteps could not reach its database." });
  connected = found;
  found.onOutsideChange(notify);
  return found;
}

type Listener = (tables: string[]) => void;
const listeners = new Set<Listener>();
function notify(tables: string[]) {
  if (tables.length) for (const listener of [...listeners]) listener(tables);
}

/**
 * Half an emoji, left by text cut in the middle of one, is not valid text and
 * Rust refuses it. Older builds stored such text, so it is replaced on the way.
 */
function wellFormed(args: object): object {
  const json = JSON.stringify(args);
  if (!/\\ud[89a-f]/i.test(json)) return args;
  const fix = (text: string) =>
    text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (found) =>
      found.length === 2 ? found : "\uFFFD"
    );
  return JSON.parse(json, (_, value) => (typeof value === "string" ? fix(value) : value));
}

let last: Promise<unknown> = Promise.resolve();

/**
 * Call the core. Calls run one at a time in the order they were made, so a read
 * always sees the writes before it.
 */
export function call<T = void>(name: string, args: object = {}): Promise<T> {
  const run = async () => {
    try {
      const { value, changed } = await transport().call(name, wellFormed(args));
      notify(changed);
      return value as T;
    } catch (error) {
      throw error instanceof CoreError ? error : new CoreError(error as object);
    }
  };
  const result = last.then(run);
  last = result.catch(() => {});
  return result;
}

/**
 * A call's answer, kept current while any of `tables` changes. Undefined until
 * the first answer. Pass a null name to ask nothing.
 */
export function useCoreQuery<T>(
  name: string | null,
  args: object,
  tables: readonly string[]
): T | undefined {
  const [answer, setAnswer] = useState<{ value?: T; error?: unknown }>({});
  const argsKey = JSON.stringify(args);
  const tablesKey = tables.join();

  useEffect(() => {
    if (!name) return;
    const watched = tablesKey.split(",");
    let active = true;
    let waiting = false;
    const ask = async () => {
      // One more read is enough however many changes arrive before it runs.
      if (waiting) return;
      waiting = true;
      await last;
      waiting = false;
      if (!active) return;
      try {
        const value = await call<T>(name, JSON.parse(argsKey));
        if (active) setAnswer({ value });
      } catch (error) {
        if (active) setAnswer({ error });
      }
    };
    const listener: Listener = (changed) => {
      if (changed.some((t) => watched.includes(t))) void ask();
    };
    listeners.add(listener);
    void ask();
    return () => {
      active = false;
      listeners.delete(listener);
    };
  }, [name, argsKey, tablesKey]);

  // Shown by the error boundary, rather than an app that looks empty.
  if (answer.error) throw answer.error;
  return name ? answer.value : undefined;
}

/** Every row of a table, kept current. */
export function useRows<T>(table: string): T[] | undefined {
  return useCoreQuery<T[]>("rows", { table }, [table]);
}
