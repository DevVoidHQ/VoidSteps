// React adapters for the calls in mutations.ts. Each call is one undo entry.
import * as m from "./mutations";

export {
  MAX_DESCRIPTION_LENGTH,
  MAX_DUE_OFFSET_DAYS,
  MAX_TITLE_LENGTH,
  TIMER_STARTED_EVENT,
} from "./mutations";

export function useCreateStep() {
  return m.createStep;
}
export function useUpdateStep() {
  return m.updateStep;
}
export function useMergeIntoStep() {
  return m.mergeIntoStep;
}
export function useDeleteStep() {
  return m.deleteStep;
}
export function useToggleStepCompletion() {
  return m.toggleStepCompletion;
}
export function useToggleStepFailed() {
  return m.toggleStepFailed;
}
export function useReorderSteps() {
  return m.reorderSteps;
}
export function useStartTimer() {
  return m.startTimer;
}
export function useStopTimer() {
  return m.stopTimer;
}
export function useStopTimerAt() {
  return m.stopTimerAt;
}
export function useDiscardTimer() {
  return m.discardTimer;
}
export function useAddTimeEntry() {
  return m.addTimeEntry;
}
export function useUpdateTimeEntry() {
  return m.updateTimeEntry;
}
export function useDeleteTimeEntry() {
  return m.deleteTimeEntry;
}
export function useCreatePath() {
  return m.createPath;
}
export function useUpdatePath() {
  return m.updatePath;
}
export function useArchivePath() {
  return m.archivePath;
}
export function useUnarchivePath() {
  return m.unarchivePath;
}
export function useDeletePathWithMigration() {
  return m.deletePathWithMigration;
}
export function useCreateRoutine() {
  return m.createRoutine;
}
export function useUpdateRoutine() {
  return m.updateRoutine;
}
export function useDeleteRoutine() {
  return m.deleteRoutine;
}
export function useCreateReminder() {
  return m.createReminder;
}
export function useUpdateReminder() {
  return m.updateReminder;
}
export function useDeleteReminder() {
  return m.deleteReminder;
}
export function useUpdateDaySettings() {
  return m.updateDaySettings;
}
