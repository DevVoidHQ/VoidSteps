import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/contexts/ToastContext";
import { clearDockSelection, getDockState, useDock, type DockSpec } from "@/lib/dock";
import Dock from "./Dock";

function Page({ spec }: { spec: DockSpec }) {
  useDock(spec);
  return null;
}

function setup(spec: DockSpec) {
  return render(
    <ToastProvider>
      <Page spec={spec} />
      <Dock />
    </ToastProvider>
  );
}

const press = (key: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    document.body.dispatchEvent(e);
  });
  return e;
};

const items = [
  { id: "a", title: "Alpha" },
  { id: "b", title: "Bravo" },
  { id: "c", title: "Charlie" },
];

afterEach(() => act(() => clearDockSelection()));

describe("Dock", () => {
  it("selects with the arrow keys and extends with shift", () => {
    setup({ items, actions: [{ id: "x", label: "Done", key: "x", run: vi.fn() }] });
    press("ArrowDown");
    expect(getDockState().selected).toEqual(["a"]);
    press("ArrowDown");
    expect(getDockState().selected).toEqual(["b"]);
    press("ArrowUp");
    expect(getDockState().selected).toEqual(["a"]);
    press("ArrowDown", { shiftKey: true });
    expect(getDockState().selected).toEqual(["a", "b"]);
    expect(screen.getByText("2 items")).toBeInTheDocument();
  });

  it("runs an action on the selection and claims its key", async () => {
    const run = vi.fn();
    setup({ items, actions: [{ id: "x", label: "Done", key: "x", run }] });
    press("ArrowDown");
    const e = press("x");
    expect(e.defaultPrevented).toBe(true);
    expect(run).toHaveBeenCalledWith(["a"]);
  });

  it("leaves p alone when nothing is selected, claims it when something is", () => {
    setup({
      items,
      actions: [
        {
          id: "p",
          label: "Postpone",
          key: "p",
          options: () => [{ id: "t", label: "Tomorrow", run: vi.fn() }],
        },
      ],
    });
    expect(press("p").defaultPrevented).toBe(false);
    press("ArrowDown");
    expect(press("p").defaultPrevented).toBe(true);
  });

  it("opens a sub bar and picks an option by number", () => {
    const tomorrow = vi.fn();
    setup({
      items,
      actions: [
        {
          id: "p",
          label: "Postpone",
          key: "p",
          options: () => [
            { id: "t", label: "Tomorrow", run: tomorrow },
            { id: "w", label: "Next week", run: vi.fn() },
          ],
        },
      ],
    });
    press("ArrowDown");
    press("p");
    expect(screen.getByText("Tomorrow")).toBeInTheDocument();
    press("1");
    expect(tomorrow).toHaveBeenCalled();
  });

  it("asks for a second press before a confirm action runs", () => {
    const run = vi.fn();
    setup({ items, actions: [{ id: "f", label: "Fail", key: "f", confirm: true, run }] });
    press("ArrowDown");
    press("f");
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByText("Press f again")).toBeInTheDocument();
    press("f");
    expect(run).toHaveBeenCalledWith(["a"]);
  });

  it("opens search with / and Escape clears the selection", () => {
    const onChange = vi.fn();
    setup({ items, search: { value: "", onChange, placeholder: "Search steps" } });
    press("/");
    const input = screen.getByPlaceholderText("Search steps");
    fireEvent.change(input, { target: { value: "al" } });
    expect(onChange).toHaveBeenCalledWith("al");
    fireEvent.keyDown(input, { key: "Escape" });
    press("ArrowDown");
    expect(getDockState().selected).toEqual(["a"]);
    press("Escape");
    expect(getDockState().selected).toEqual([]);
  });

  it("selects an item by clicking it and clears on empty space", () => {
    render(
      <ToastProvider>
        <Page spec={{ items, actions: [{ id: "x", label: "Done", key: "x", run: vi.fn() }] }} />
        <Dock />
        <main>
          <div data-dock-id="b">Bravo row</div>
          <div data-dock-id="c">Charlie row</div>
          <p>empty</p>
        </main>
      </ToastProvider>
    );
    fireEvent.click(screen.getByText("Bravo row"));
    expect(getDockState().selected).toEqual(["b"]);
    fireEvent.click(screen.getByText("Charlie row"), { shiftKey: true });
    expect(getDockState().selected).toEqual(["b", "c"]);
    fireEvent.click(screen.getByText("empty"));
    expect(getDockState().selected).toEqual([]);
  });

  it("ignores keys typed into other inputs", () => {
    const run = vi.fn();
    render(
      <ToastProvider>
        <Page spec={{ items, actions: [{ id: "x", label: "Done", key: "x", run }] }} />
        <Dock />
        <input aria-label="other" />
      </ToastProvider>
    );
    const other = screen.getByLabelText("other");
    fireEvent.keyDown(other, { key: "ArrowDown" });
    expect(getDockState().selected).toEqual([]);
  });
});
