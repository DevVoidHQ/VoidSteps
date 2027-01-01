import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card, CardContent } from "@/components/ui/Card";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/contexts/ToastContext";
import { call, useCoreQuery } from "@/lib/core";
import { reportError } from "@/lib/error-store";
import type { CoreStatus } from "@/lib/first-launch";

const OPTIONS: { value: CoreStatus["agentAccess"]; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "read", label: "Read only" },
  { value: "write", label: "Read and change" },
];

const MEANING: Record<CoreStatus["agentAccess"], string> = {
  off: "Agents can't see or change anything.",
  read: "Agents can see your steps, paths, history and tracked time. They can't change them.",
  write:
    "Agents can also add and edit steps and paths, mark steps done or failed, and run timers. They can't delete anything.",
};

const INSTALLED = "/Applications/VoidSteps.app/Contents/MacOS/voidsteps";

/** What an agent on this computer may do here, and how to connect one. */
export default function AgentSettings() {
  const toast = useToast();
  const access = useCoreQuery<CoreStatus>("status", {}, ["agentAccess"])?.agentAccess;
  const [program, setProgram] = useState(INSTALLED);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    invoke<string>("program_path")
      .then(setProgram)
      .catch((e) => reportError("mutation", e, { action: "programPath" }));
  }, []);

  const command = `claude mcp add --scope user voidsteps -- "${program}" mcp`;
  // Opened from the disk image or a download folder, macOS runs it from a path
  // that is gone after the next restart.
  const temporary = program.startsWith("/Volumes/") || program.includes("/AppTranslocation/");

  const choose = async (next: string) => {
    try {
      await call("setAgentAccess", { access: next });
    } catch (e) {
      reportError("mutation", e, { action: "setAgentAccess" });
      toast.error("Failed to change agent access");
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy. Select the command and copy it yourself.");
    }
  };

  if (!access) return null;

  return (
    <Card>
      <CardContent className="space-y-6 p-6">
        <div className="space-y-1">
          <h2 className="type-section">Agents</h2>
          <p className="type-body text-muted-foreground">
            Let an assistant on this computer, such as Claude Code, work with your steps. VoidSteps
            itself sends nothing, but what an agent reads goes to the service that runs it. Notes,
            reminders and routines are never included.
          </p>
        </div>

        <div className="space-y-1.5">
          <Select
            label="Access"
            className="max-w-xs"
            value={access}
            onValueChange={(next) => void choose(next)}
            options={OPTIONS}
          />
          {/* Room for the longest one, so choosing does not move what is below. */}
          <p className="type-body min-h-11 text-muted-foreground">{MEANING[access]}</p>
        </div>

        <div className="space-y-1.5">
          <h3 className="type-label">Connect Claude Code</h3>
          <p className="type-body text-muted-foreground">
            {temporary
              ? "Move VoidSteps to your Applications folder and open it from there first. This copy is running from a temporary place."
              : "Run this once in a terminal. It works with VoidSteps open or closed."}
          </p>
          {!temporary && (
            <div className="flex items-center gap-2 rounded-lg bg-field py-1.5 pl-3 pr-1.5">
              <code className="min-w-0 flex-1 break-all type-meta text-foreground">{command}</code>
              <Button variant="ghost" size="sm" onClick={copy} className="w-24 shrink-0">
                {copied ? <Check className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
