import { Button } from "@/components/ui/Button";
import { installUpdate, isDesktop, runUpdateCheck, useUpdaterStatus } from "@/lib/updater";

/** Check for a new version by hand, and install it. Nothing in a browser. */
export default function UpdateControls() {
  const status = useUpdaterStatus();
  const busy = status.phase === "checking" || status.phase === "installing";
  if (!isDesktop()) return null;

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void runUpdateCheck(true)}>
        {status.phase === "checking" ? "Checking…" : "Check for updates"}
      </Button>
      {status.phase === "current" && (
        <span className="type-body text-muted-foreground">You are up to date.</span>
      )}
      {status.phase === "available" && (
        <Button size="sm" onClick={() => void installUpdate()}>
          Install {status.update.version} and restart
        </Button>
      )}
      {status.phase === "installing" && (
        <span className="type-body text-muted-foreground">
          Installing {status.version}
          {status.percent === null ? "…" : `… ${status.percent}%`}
        </span>
      )}
      {status.phase === "error" && (
        <span className="type-body text-destructive-ink">{status.message}</span>
      )}
    </div>
  );
}
