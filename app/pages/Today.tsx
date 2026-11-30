import { Navigate, useSearchParams } from "react-router-dom";
import TodayView from "@/components/calendar/TodayView";

/**
 * Today: the steps you are focusing on today. The day log and month grid
 * moved to their own page, Log; old links to them are sent there.
 */
export default function Today() {
  const [searchParams] = useSearchParams();
  const legacy = searchParams.get("view");
  if (legacy === "daylog" || legacy === "month") {
    const params = new URLSearchParams();
    if (legacy === "month") params.set("view", "month");
    const date = searchParams.get("date");
    if (date) params.set("date", date);
    const qs = params.toString();
    return <Navigate to={`/log${qs ? `?${qs}` : ""}`} replace />;
  }

  return (
    <>
      {/* The page names itself through the date line in TodayView; this keeps a heading for screen readers. */}
      <h1 className="sr-only">Today</h1>
      <TodayView />
    </>
  );
}
