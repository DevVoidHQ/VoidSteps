import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { currentFile, db } from "@/test/core";
import { CoreProcess } from "../../dev/core-process";
import { call, CoreError, useRows } from "./core";
import type { LocalStep } from "./db";
import { createPath, createStep, toggleStepCompletion, updatePath, updateStep } from "./mutations";
import { asOneAction, undo } from "./undo";

afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

function Titles() {
  return (
    <p>
      {useRows<LocalStep>("steps")
        ?.map((s) => s.title)
        .join(", ") ?? "waiting"}
    </p>
  );
}

it("keeps a screen current with the app's own changes", async () => {
  render(<Titles />);
  await createStep({ title: "One" });
  await screen.findByText("One");
});

it("keeps a screen current with changes made by something else", async () => {
  const step = await createStep({ title: "One" });
  render(<Titles />);
  await screen.findByText("One");
  const other = new CoreProcess();
  await other.request(currentFile(), "updateStep", { id: step._id, title: "From outside" });
  other.stop();
  await screen.findByText("From outside", undefined, { timeout: 2000 });
});

it("answers calls in the order they were made", async () => {
  const step = await createStep({ title: "0" });
  const writes = [1, 2, 3, 4, 5].map((n) => updateStep({ id: step._id, title: String(n) }));
  const [row] = await call<LocalStep[]>("rows", { table: "steps" });
  expect(row.title).toBe("5");
  await Promise.all(writes);
});

it("passes the core's refusals on with their message", async () => {
  const refused = await createStep({ title: "x".repeat(201) }).catch((e) => e);
  expect(refused).toBeInstanceOf(CoreError);
  expect(refused.code).toBe("rule");
  expect(refused.message).toMatch(/200 characters/);
});

it("undoes several changes made as one action together", async () => {
  const a = await createStep({ title: "A" });
  const b = await createStep({ title: "B" });
  await asOneAction("Complete", async () => {
    for (const step of [a, b]) await toggleStepCompletion({ id: step._id });
  });
  expect((await db.steps.toArray()).every((s) => s.completed)).toBe(true);
  expect(await undo()).toEqual({ status: "done", label: "Complete" });
  expect((await db.steps.toArray()).some((s) => s.completed)).toBe(false);
});

it("takes the whole action back when part of it fails", async () => {
  const a = await createStep({ title: "A" });
  const failing = asOneAction("Complete", async () => {
    await toggleStepCompletion({ id: a._id });
    await toggleStepCompletion({ id: "gone" });
  });
  await expect(failing).rejects.toThrow("Step not found");
  expect((await db.steps.get(a._id))?.completed).toBe(false);
  // Changes after it are on their own again.
  await act(() => updateStep({ id: a._id, title: "A2" }));
  expect(await undo()).toEqual({ status: "done", label: "Edit step" });
});

it("clears a path's description when the box is left empty", async () => {
  const path = await createPath({ title: "Home", description: "old text" });
  // Just what the Paths page sends.
  await updatePath({ id: path._id, title: "Home", description: undefined });
  expect((await db.paths.get(path._id))?.description).toBeUndefined();
});

it("stores what it can of text with half an emoji in it", async () => {
  const step = await createStep({ title: "Party 🎉".slice(0, 7) });
  expect(step.title).toBe("Party \uFFFD");
});
