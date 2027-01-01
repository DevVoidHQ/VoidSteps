// Runs the real core beside the browser build and the tests, as a child process
// answering JSON lines (core/src/bin/voidsteps-core.rs). Never part of the app.
import { execFileSync, spawn } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

const ROOT = path.resolve(import.meta.dirname, "..");
export const CORE_BINARY = path.join(ROOT, "core/target/debug/voidsteps-core");

export function buildCore(): void {
  const args = ["build", "--quiet", "--manifest-path", path.join(ROOT, "core/Cargo.toml")];
  // Rust's installer puts cargo here, which a GUI or a fresh shell may not have on PATH.
  const PATH = [process.env.PATH, path.join(homedir(), ".cargo/bin")].join(path.delimiter);
  execFileSync("cargo", args, { stdio: "inherit", env: { ...process.env, PATH } });
}

export interface CoreReply {
  value: unknown;
  changed: string[];
}

interface Waiting {
  resolve: (reply: CoreReply) => void;
  reject: (error: unknown) => void;
}

export class CoreProcess {
  private readonly child = spawn(CORE_BINARY, ["rpc"], { stdio: ["pipe", "pipe", "inherit"] });
  private readonly waiting = new Map<number, Waiting>();
  private nextId = 1;

  constructor(onOutsideChange: (db: string, tables: string[]) => void = () => {}) {
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      if (message.event === "changed") return onOutsideChange(message.db, message.tables);
      const waiting = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (message.error) waiting?.reject(message.error);
      else waiting?.resolve({ value: message.value, changed: message.changed });
    });
    this.child.on("exit", () => {
      for (const { reject } of this.waiting.values()) {
        reject({ code: "storage", message: "The core stopped.", rows: [] });
      }
      this.waiting.clear();
    });
    // The process leaves when its input closes, so it must not hold Node open.
    this.child.unref();
    for (const pipe of [this.child.stdin, this.child.stdout]) {
      (pipe as unknown as { unref?: () => void }).unref?.();
    }
  }

  request(db: string, name: string, args: unknown, now?: number): Promise<CoreReply> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ id, db, name, args, now })}\n`);
    });
  }

  stop(): void {
    this.child.kill();
  }
}
