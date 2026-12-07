// Why a workspace save was refused (no server-only import: the tests read it).

/** A save the database refused, with its reason (Postgres error code and
 *  message), so a caller can tell an erasure record from a lost connection. */
export class WorkspaceSaveError extends Error {
  constructor(readonly code: string | undefined, readonly detail: string | undefined) {
    super("Workspace could not be saved.");
  }
}

/** The save was refused because it would bring back a person whose data
 *  was erased (the workspace_state trigger, errcode 23514). */
export function isErasureRefusal(error: unknown): boolean {
  return error instanceof WorkspaceSaveError && error.code === "23514" && /erasure tombstone/i.test(error.detail ?? "");
}
