import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useClock } from "@/hooks/useClock";
import { useData } from "@/contexts/DataContext";
import { useLensedData } from "@/contexts/LensContext";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/Tabs";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { useCalendarEvents } from "@/hooks/useCalendarEvents";
import { addMonths, getMonthGrid, getStartOfDay } from "@/lib/calendar-utils";
import MonthView from "@/components/calendar/MonthView";
import DayLogView from "@/components/calendar/DayLogView";
import { useDock } from "@/lib/dock";

/**
 * Log: one place for where your days went. It opens on today's day log; zoom
 * out to the month to see the whole picture, and pick a day to read its log.
 *
 * View and date live in the URL (`?view=month&date=2026-11-03`), so back and
 * forward work. Nothing is persisted: opening Log always starts on today.
 */

type LogView = "day" | "month";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function toIso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export default function Log() {
  const now = useClock();
  const { reminders } = useData();
  const { allSteps } = useLensedData();
  const [searchParams, setSearchParams] = useSearchParams();

  const view: LogView = searchParams.get("view") === "month" ? "month" : "day";
  const dateParam = searchParams.get("date");
  // Parse YYYY-MM-DD as LOCAL midnight. A bare date string is UTC midnight by
  // spec, which lands on the previous day in UTC-negative timezones.
  const viewDate = useMemo(() => {
    const parsed = dateParam
      ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? `${dateParam}T00:00:00` : dateParam)
      : new Date(now);
    return Number.isNaN(parsed.getTime()) ? new Date(now) : parsed;
  }, [dateParam, now]);

  const go = useCallback(
    (next: { view?: LogView; date?: Date }) => {
      const params = new URLSearchParams(searchParams);
      const v = next.view ?? view;
      if (v === "month") params.set("view", "month");
      else params.delete("view");
      if (next.date) params.set("date", toIso(next.date));
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams, view]
  );
  const setViewDate = useCallback((date: Date) => go({ date }), [go]);

  // Month grid range and its events.
  const { rangeStart, rangeEnd } = useMemo(() => {
    const grid = getMonthGrid(viewDate.getFullYear(), viewDate.getMonth());
    return {
      rangeStart: getStartOfDay(grid[0]),
      rangeEnd: getStartOfDay(grid[grid.length - 1]) + 86400000 - 1,
    };
  }, [viewDate]);
  const steps = useMemo(() => allSteps ?? [], [allSteps]);
  // Routines are left out on purpose: recurring occurrences clutter the grid.
  const calendarDays = useCalendarEvents(
    steps,
    [],
    reminders ?? [],
    rangeStart,
    rangeEnd,
    view === "month" ? viewDate.getMonth() : undefined
  );

  const goToday = useCallback(() => setViewDate(new Date()), [setViewDate]);
  const goPrevMonth = useCallback(
    () => setViewDate(addMonths(viewDate, -1)),
    [viewDate, setViewDate]
  );
  const goNextMonth = useCallback(
    () => setViewDate(addMonths(viewDate, 1)),
    [viewDate, setViewDate]
  );
  const isToday = getStartOfDay(viewDate) === getStartOfDay(new Date(now));
  const shiftDay = (delta: number) => {
    if (delta > 0 && isToday) return; // the day log never runs ahead of today
    const d = new Date(viewDate);
    d.setDate(d.getDate() + delta);
    setViewDate(d);
  };

  const monthOptions = useMemo(() => MONTHS.map((label, i) => ({ value: String(i), label })), []);
  const yearOptions = useMemo(() => {
    const cur = new Date().getFullYear();
    const vy = viewDate.getFullYear();
    const arr: { value: string; label: string }[] = [];
    for (let y = Math.min(cur - 50, vy); y <= Math.max(cur + 50, vy); y++) {
      arr.push({ value: String(y), label: String(y) });
    }
    return arr;
  }, [viewDate]);

  useDock({
    buttons:
      view === "month"
        ? [
            { id: "zoom", label: "Day", key: "v", run: () => go({ view: "day" }) },
            { id: "prev", label: "Previous month", key: "[", run: goPrevMonth },
            { id: "today", label: "This month", key: "t", run: goToday },
            { id: "next", label: "Next month", key: "]", run: goNextMonth },
          ]
        : [
            { id: "zoom", label: "Month", key: "v", run: () => go({ view: "month" }) },
            { id: "prev", label: "Previous day", key: "[", run: () => shiftDay(-1) },
            { id: "today", label: "Today", key: "t", run: goToday },
            { id: "next", label: "Next day", key: "]", run: () => shiftDay(1) },
          ],
  });

  return (
    <div className="space-y-6">
      <h1 className="sr-only">Log</h1>
      {/* Small screens have no dock, so they keep the title and the Day / Month switch. */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between md:hidden">
        <p className="type-page" aria-hidden>
          Log
        </p>
        <Tabs defaultValue="day" value={view} onValueChange={(v) => go({ view: v as LogView })}>
          <TabsList>
            <TabsTrigger value="day">Day</TabsTrigger>
            <TabsTrigger value="month">Month</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {view === "day" && <DayLogView viewDate={viewDate} onNavigate={setViewDate} />}

      {view === "month" && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {/* Desktop: the month as one quiet line; the dock steps months. */}
            <p className="mr-auto hidden md:block type-title text-foreground">
              {MONTHS[viewDate.getMonth()]} {viewDate.getFullYear()}
            </p>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={goPrevMonth}
              aria-label="Previous month"
              className="md:hidden"
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>
            <Button variant="outline" size="sm" onClick={goToday} className="md:hidden">
              Today
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={goNextMonth}
              aria-label="Next month"
              className="md:hidden"
            >
              <ChevronRight className="w-4 h-4" />
            </Button>
            <Select
              triggerClassName="w-36"
              value={String(viewDate.getMonth())}
              onValueChange={(v) => setViewDate(new Date(viewDate.getFullYear(), Number(v), 1))}
              options={monthOptions}
            />
            <Select
              triggerClassName="w-24"
              value={String(viewDate.getFullYear())}
              onValueChange={(v) => setViewDate(new Date(Number(v), viewDate.getMonth(), 1))}
              options={yearOptions}
            />
          </div>
          <MonthView
            viewDate={viewDate}
            calendarDays={calendarDays}
            onDayClick={(date) => go({ view: "day", date })}
          />
        </>
      )}
    </div>
  );
}
