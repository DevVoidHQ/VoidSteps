// The real core for a test file: one process and one empty database, started on
// first use. setup.ts makes `app/lib/core.ts` use it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CoreProcess } from "../../dev/core-process";
import { SNAPSHOT_FORMAT, SNAPSHOT_TABLES, SNAPSHOT_VERSION } from "@/lib/snapshot";

let started: { core: CoreProcess; file: string } | undefined;
let notify: (tables: string[]) => void = () => {};

function start() {
  const dir = mkdtempSync(path.join(tmpdir(), "voidsteps-test-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  const core = new CoreProcess((_, tables) => notify(tables));
  const file = path.join(dir, "voidsteps.db");
  // A new user's first launch. Tests of the launch itself use their own file.
  const snapshot = { format: SNAPSHOT_FORMAT, version: SNAPSHOT_VERSION, data: {} };
  void core.request(file, "moveIn", { snapshot });
  return (started = { core, file });
}

export async function request(name: string, args: object) {
  const { core, file } = started ?? start();
  // The test's clock, so fake timers reach the rules.
  return core.request(file, name, args, Date.now());
}

/** Use another database from here on. */
export function switchFile(file: string) {
  started = { core: (started ?? start()).core, file };
}
export const currentFile = () => (started ?? start()).file;

globalThis.__voidstepsCore = {
  call: request,
  onOutsideChange: (listener) => {
    notify = listener;
  },
};

type Row = Record<string, unknown> & { _id: string };

/**
 * Direct access to one table, to set a test up and to look at the result. Shaped
 * like the Dexie table the tests were first written for.
 */
function table<T extends object>(name: string) {
  const put = async (rows: T[]) => void (await request("test.put", { table: name, rows }));
  const toArray = async () => (await request("rows", { table: name })).value as T[];
  const get = async (id: string) => (await toArray()).find((row) => (row as Row)._id === id);
  return {
    toArray,
    get,
    put: (row: T) => put([row]),
    add: (row: T) => put([row]),
    bulkAdd: put,
    count: async () => (await toArray()).length,
    update: async (id: string, patch: Partial<T>) => put([{ ...(await get(id))!, ...patch }]),
    clear: async () => void (await request("test.clear", { table: name })),
    where: (field: keyof T & string) => ({
      equals: (value: unknown) => {
        const matching = async () => (await toArray()).filter((row) => row[field] === value);
        return { toArray: matching, first: async () => (await matching())[0] };
      },
    }),
    /** Make the disk refuse every write to this table, until `mend`. */
    break: async () => void (await request("test.break", { table: name })),
    mend: async () => void (await request("test.mend", {})),
  };
}

type Tables = import("@/lib/snapshot").SnapshotData;
type Facade = { [K in keyof Tables]: ReturnType<typeof table<Tables[K][number]>> };

export const db = {
  ...(Object.fromEntries(SNAPSHOT_TABLES.map((name) => [name, table(name)])) as unknown as Facade),
  /** Everything to clear between tests, the undo history included. */
  tables: [
    ...SNAPSHOT_TABLES.map((name) => ({ clear: table(name).clear })),
    { clear: async () => void (await request("clearUndoHistory", {})) },
  ],
};
