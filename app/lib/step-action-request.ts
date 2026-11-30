/**
 * Lets the dock ask a step card to run one of its own actions (Time &
 * activity, Edit, Delete). Those open dialogs the card owns, so the card runs
 * them; the dock only says which step and which action.
 */
export type RequestedStepAction = "open" | "edit" | "delete";

type Listener = (id: string, action: RequestedStepAction) => void;

const listeners = new Set<Listener>();

export function requestStepAction(id: string, action: RequestedStepAction) {
  listeners.forEach((l) => l(id, action));
}

export function onStepActionRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
