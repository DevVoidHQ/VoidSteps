import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { Agent, dataFolder, fillOldStore, rows } from "./core";

const step = (id: string, title: string, more = {}) => ({
  _id: id,
  title,
  completed: false,
  prioritizedToday: true,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  ...more,
});

async function allow(page: Page, choice: "Off" | "Read only" | "Read and change") {
  await page.goto("/settings?tab=agents");
  await page.getByRole("combobox").click();
  await page.getByRole("option", { name: choice }).click();
  await expect(page.getByRole("combobox")).toContainText(choice);
}

test("upgrading moves everything and leaves the old store as it was", async ({ page }) => {
  await fillOldStore(page, {
    steps: [step("s1", "Water the plants", { pathId: "p1" }), step("s2", "Pay rent")],
    paths: [{ _id: "p1", title: "Home", createdAt: 1, updatedAt: 1 }],
  });
  await page.goto("/");
  await expect(page.getByText("Water the plants")).toBeVisible();
  await expect(page.getByText("Pay rent")).toBeVisible();
  expect(readdirSync(path.join(await dataFolder(page), "backups"))).toHaveLength(1);
  const kept = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const open = indexedDB.open("voidsteps");
        open.onsuccess = () => {
          const count = open.result.transaction("steps").objectStore("steps").count();
          count.onsuccess = () => resolve(count.result);
        };
      })
  );
  expect(kept).toBe(2);
});

test("a move that cannot finish says so and can be tried again", async ({ page }) => {
  await fillOldStore(page, { steps: [step("s1", "Water the plants")] });
  const blocked = path.join(await dataFolder(page), "backups");
  writeFileSync(blocked, "in the way");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Your data is not ready" })).toBeVisible();
  await expect(page.getByText("Water the plants")).toHaveCount(0);
  rmSync(blocked);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Water the plants")).toBeVisible();
});

test("an agent can do nothing until allowed, and only what is allowed", async ({ page }) => {
  await page.goto("/settings?tab=agents");
  await expect(page.getByRole("combobox")).toContainText("Off");
  const agent = await Agent.connect(await dataFolder(page));
  expect(await agent.tool("list_steps")).toContain("access is off");
  const copy = page.getByRole("button", { name: "Copy", exact: true });
  await allow(page, "Read only");
  expect(await agent.tool("list_steps")).toContain('"matched":0');
  expect(await agent.tool("add_step", { title: "No" })).toContain("can only read");
  const top = async () => Math.round((await copy.boundingBox())!.y);
  const settled = await top();
  await page.getByRole("combobox").click();
  await page.getByRole("option", { name: "Read and change" }).click();
  await expect(page.getByText(/They can't delete anything/)).toBeVisible();
  expect(await top()).toBe(settled);
  expect(await agent.tool("add_step", { title: "Yes" })).toContain('"title":"Yes"');
  await allow(page, "Off");
  expect(await agent.tool("list_steps")).toContain("access is off");
  agent.close();
});

test("an agent's change appears in the open app, named and undoable", async ({ page }) => {
  await allow(page, "Read and change");
  await page.goto("/");
  const agent = await Agent.connect(await dataFolder(page));
  const made = await agent.tool("add_step", { title: "Book the dentist", starred: true });
  await expect(page.getByText("Book the dentist")).toBeVisible({ timeout: 2000 });
  await agent.tool("edit_step", { id: JSON.parse(made).id, title: "Book the dentist for May" });
  await expect(page.getByText("Book the dentist for May")).toBeVisible({ timeout: 2000 });
  const [event] = await rows(page, "activityEvents");
  expect(event.actor).toBe("Claude Code");

  await page.getByText("Book the dentist for May").click();
  const actions = page.getByRole("toolbar", { name: "Step actions" });
  await actions.getByRole("button", { name: "Time & activity" }).click();
  await expect(
    page
      .getByRole("dialog")
      .getByText(/by Claude Code/)
      .first()
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByText("Undone: Claude Code: Edit step")).toBeVisible();
  await expect(page.getByText("Book the dentist for May")).toHaveCount(0);
  // The history survives a restart.
  await page.reload();
  await expect(page.getByText("Book the dentist")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByText("Undone: Claude Code: Create step")).toBeVisible();
  await expect(page.getByText("Book the dentist")).toHaveCount(0);
  agent.close();
});

test("the connect command can be copied", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/settings?tab=agents");
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toMatch(/^claude mcp add --scope user voidsteps -- ".+voidsteps" mcp$/);
});
