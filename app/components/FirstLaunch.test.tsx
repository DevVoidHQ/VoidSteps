import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db as core, switchFile } from "@/test/core";
import { db as old } from "@/lib/db";
import FirstLaunch from "./FirstLaunch";

const newVersion = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-updater", () => ({ check: newVersion }));

let dir: string;
beforeEach(() => {
  localStorage.clear();
  dir = mkdtempSync(path.join(tmpdir(), "voidsteps-launch-"));
  switchFile(path.join(dir, "voidsteps.db"));
});
afterEach(async () => {
  await Promise.all(old.tables.map((table) => table.clear()));
  rmSync(dir, { recursive: true, force: true });
});

const step = (id: string, title: string) => ({
  _id: id,
  title,
  completed: false,
  prioritizedToday: true,
  createdAt: 1,
  updatedAt: 1,
});
const open = () => render(<FirstLaunch>The app</FirstLaunch>);

it("moves the old store once, keeps it, and then opens", async () => {
  await old.steps.bulkAdd([step("a", "Buy milk"), step("b", "Call home")]);
  await old.paths.add({ _id: "p", title: "Home", createdAt: 1, updatedAt: 1 });
  localStorage.setItem("voidsteps-postpone-deprioritizes", "false");
  const first = open();
  await screen.findByText("The app");
  expect(await core.steps.toArray()).toEqual(await old.steps.toArray());
  expect(await core.paths.count()).toBe(1);
  expect((await core.userSettings.toArray())[0].postponeDeprioritizes).toBe(false);
  expect(await old.steps.count()).toBe(2);
  const [backup] = readdirSync(path.join(dir, "backups"));
  expect(readFileSync(path.join(dir, "backups", backup), "utf8")).toContain("Buy milk");

  await core.steps.put(step("c", "Added after"));
  first.unmount();
  open();
  await screen.findByText("The app");
  expect(await core.steps.count()).toBe(3);
});

it("moves history that an older build cut in the middle of an emoji", async () => {
  await old.activityEvents.add({
    _id: "e",
    stepId: "a",
    type: "field_changed",
    field: "title",
    oldValue: `${"x".repeat(79)}😀 tail`.slice(0, 80) + "…",
    newValue: "Party 🎉",
    at: Date.now(),
    createdAt: 1,
    updatedAt: 1,
  });
  open();
  await screen.findByText("The app");
  const [event] = await core.activityEvents.toArray();
  expect(event.oldValue).toBe(`${"x".repeat(79)}\uFFFD…`);
  expect(event.newValue).toBe("Party 🎉");
});

it("opens straight away for a new user", async () => {
  open();
  await screen.findByText("The app");
  expect(await core.steps.count()).toBe(0);
});

it("stops when the backup cannot be written, and a retry finishes the move", async () => {
  await old.steps.add(step("a", "Buy milk"));
  writeFileSync(path.join(dir, "backups"), "in the way");
  open();
  expect((await screen.findByRole("alert")).textContent).toContain("Your data is not ready");
  expect(screen.queryByText("The app")).toBeNull();

  unlinkSync(path.join(dir, "backups"));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("The app");
  expect(await core.steps.count()).toBe(1);
});

it("names rows that cannot be read and only leaves them behind when told to", async () => {
  await old.steps.add(step("a", "Buy milk"));
  await old.steps.add({ ...step("bad", "Broken"), completed: "yes" as unknown as boolean });
  open();
  const stop = await screen.findByRole("alert");
  expect(stop.textContent).toContain('"bad"');
  fireEvent.click(screen.getByRole("button", { name: "Continue without it" }));
  await screen.findByText("The app");
  expect((await core.steps.toArray()).map((s) => s._id)).toEqual(["a"]);
});

it("does not quietly fall back to old data when the file goes missing", async () => {
  await old.steps.add(step("a", "Buy milk"));
  const before = open();
  await screen.findByText("The app");
  before.unmount();
  switchFile(path.join(dir, "elsewhere.db"));
  open();
  expect((await screen.findByRole("alert")).textContent).toContain("Your data file is missing");
  expect(screen.queryByText("The app")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Start from the older copy" }));
  await screen.findByText("The app");
  expect(await core.steps.count()).toBe(1);
});

it("can still be updated when the data will not open", async () => {
  await old.steps.add({ ...step("bad", "Broken"), completed: "yes" as unknown as boolean });
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
  newVersion.mockResolvedValue({ version: "9.9.9" });
  try {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    await screen.findByRole("button", { name: "Install 9.9.9 and restart" });
  } finally {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  }
});
