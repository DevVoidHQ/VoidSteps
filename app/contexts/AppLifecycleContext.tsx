import React, { useEffect } from "react";
import { startMaintenance } from "@/lib/routine-spawner";
import { useZoomShortcuts } from "@/hooks/useZoomShortcuts";

/**
 * Background housekeeping that runs for as long as the app is open. Holds no
 * state, so there is nothing to consume - mount it and forget it.
 */
export const AppLifecycleProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  useZoomShortcuts();
  useEffect(() => startMaintenance(), []);
  return <>{children}</>;
};
