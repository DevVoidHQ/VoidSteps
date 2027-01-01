import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import LoadingScreen from "@/components/LoadingScreen";
import UpdateControls from "@/components/UpdateControls";
import { Button } from "@/components/ui/Button";
import { CoreError } from "@/lib/core";
import { reportError } from "@/lib/error-store";
import {
  isUnreadableRows,
  MissingFileError,
  prepare,
  type PrepareOptions,
} from "@/lib/first-launch";

type State = { phase: "opening" | "moving" | "open" | "stopped"; error?: unknown };

/**
 * Opens the app once its data is ready. When it is not, this says why instead:
 * an app that opens empty would look like everything was lost.
 */
export default function FirstLaunch({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ phase: "opening" });

  const start = useCallback(async (options?: PrepareOptions) => {
    setState({ phase: "opening" });
    try {
      await prepare({ ...options, onMove: () => setState({ phase: "moving" }) });
      setState({ phase: "open" });
    } catch (error) {
      setState({ phase: "stopped", error });
      void reportError("mutation", error, { action: "firstLaunch" });
    }
  }, []);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  if (state.phase === "open") return children;
  if (state.phase === "moving") return <LoadingScreen message="Getting your data ready..." />;
  if (state.phase === "opening") return null;
  return <Stopped error={state.error} onStart={start} />;
}

function describe(error: unknown): { title: string; text: string; detail?: string[] } {
  if (error instanceof MissingFileError) {
    const day = new Date(error.movedAt).toLocaleDateString(undefined, { dateStyle: "long" });
    return {
      title: "Your data file is missing",
      text: `VoidSteps keeps everything in one file, and it is not where it should be. If you moved it, put it back and try again. Starting from the older copy brings back your data as it was on ${day}.`,
      detail: [error.path],
    };
  }
  if (error instanceof CoreError && error.code === "newer") {
    return { title: "Update VoidSteps to open your data", text: error.message };
  }
  if (isUnreadableRows(error)) {
    const count = error.rows.length;
    return {
      title: "Some of your data could not be read",
      text: `VoidSteps is moving your data into one file, and ${count === 1 ? "1 item" : `${count} items`} could not be read. Nothing has been changed. You can continue without ${count === 1 ? "it" : "them"}: a full copy stays in the backup.`,
      detail: error.rows.slice(0, 5),
    };
  }
  return {
    title: "Your data is not ready",
    text: "VoidSteps could not open its data file, so it stopped before changing anything. Your data is still on this computer.",
    detail: [error instanceof Error ? error.message : String(error)],
  };
}

function Stopped({
  error,
  onStart,
}: {
  error: unknown;
  onStart: (options?: PrepareOptions) => void;
}) {
  const { title, text, detail } = describe(error);
  return (
    <main className="min-h-screen bg-background px-4 pt-32">
      <div role="alert" className="mx-auto w-full max-w-lg space-y-4">
        <h1 className="type-page text-foreground">{title}</h1>
        <p className="type-body text-muted-foreground">{text}</p>
        {detail && (
          <ul className="space-y-1 rounded-lg bg-field p-3 type-meta text-foreground">
            {detail.map((line) => (
              <li key={line} className="break-words">
                {line}
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => onStart()}>Try again</Button>
          {isUnreadableRows(error) && (
            <Button variant="ghost" onClick={() => onStart({ skipInvalid: true })}>
              Continue without {error.rows.length === 1 ? "it" : "them"}
            </Button>
          )}
          {error instanceof MissingFileError && (
            <Button variant="ghost" onClick={() => onStart({ useOldCopy: true })}>
              Start from the older copy
            </Button>
          )}
        </div>
        {/* The app is not open, so this is the only way to a version with a fix. */}
        <UpdateControls />
      </div>
    </main>
  );
}
