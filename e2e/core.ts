// Helpers for the browser build, which talks to the real core (dev/vite-core.ts).
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "@playwright/test";
import { CORE_BINARY } from "../dev/core-process";
import { BROWSER_DATA } from "../dev/vite-core";

type Row = Record<string, unknown>;

/** Every row of a table, straight from the core. */
export function rows(page: Page, table: string): Promise<Row[]> {
  return page.evaluate(
    async (name) =>
      (await globalThis.__voidstepsCore!.call("rows", { table: name })).value as Record<
        string,
        unknown
      >[],
    table
  );
}

/** The folder holding this browser profile's database and backups. */
export async function dataFolder(page: Page): Promise<string> {
  // A page of the same origin that does not start the app.
  if (page.url() === "about:blank") await page.goto("/favicon.svg");
  const id = await page.evaluate(() => {
    const key = "voidsteps-browser-db";
    const id = localStorage.getItem(key) ?? crypto.randomUUID();
    localStorage.setItem(key, id);
    return id;
  });
  const dir = path.join(BROWSER_DATA, id);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Fill the store that builds before the core used, as if this were an upgrade. */
export async function fillOldStore(page: Page, data: Record<string, Row[]>) {
  await dataFolder(page);
  await page.evaluate(async (data) => {
    // Dexie's version 13.
    const open = indexedDB.open("voidsteps", 130);
    const keyed = {
      errorLog: "id",
      undoLog: "id",
      ...Object.fromEntries(
        "steps paths routines reminders notebooks notes userSettings timeEntries activityEvents focusMedia userFonts"
          .split(" ")
          .map((name) => [name, "_id"])
      ),
    };
    await new Promise<void>((resolve, reject) => {
      open.onupgradeneeded = () => {
        for (const [name, keyPath] of Object.entries(keyed)) {
          open.result.createObjectStore(name, { keyPath, autoIncrement: keyPath === "id" });
        }
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction(Object.keys(data), "readwrite");
        for (const [name, rows] of Object.entries(data)) {
          for (const row of rows) tx.objectStore(name).add(row);
        }
        tx.onerror = () => reject(tx.error);
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
      };
    });
  }, data);
}

/** An agent connected the way Claude Code connects: a process speaking MCP. */
export class Agent {
  private id = 0;
  private readonly answers = new Map<number, (message: Row) => void>();

  private readonly process: ChildProcess;

  private constructor(process: ChildProcess) {
    this.process = process;
    createInterface({ input: process.stdout! }).on("line", (line) => {
      const message = JSON.parse(line) as Row;
      this.answers.get(message.id as number)?.(message);
    });
  }

  static async connect(folder: string): Promise<Agent> {
    const env = { ...process.env, VOIDSTEPS_DB: path.join(folder, "voidsteps.db") };
    const child = spawn(CORE_BINARY, ["mcp"], { env, stdio: ["pipe", "pipe", "inherit"] });
    const agent = new Agent(child);
    await agent.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "claude-code", version: "1" },
    });
    agent.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return agent;
  }

  private send(message: Row) {
    this.process.stdin!.write(`${JSON.stringify(message)}\n`);
  }

  private request(method: string, params: Row): Promise<Row> {
    const id = ++this.id;
    this.send({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve) => this.answers.set(id, resolve));
  }

  /** The tool's answer as text, refusals included. */
  async tool(name: string, args: Row = {}): Promise<string> {
    const { result } = (await this.request("tools/call", { name, arguments: args })) as {
      result: { content: { text: string }[] };
    };
    return result.content[0].text;
  }

  close() {
    this.process.stdin!.end();
  }
}
