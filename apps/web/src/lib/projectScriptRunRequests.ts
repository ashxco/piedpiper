/**
 * Asks the open thread's chat view to run one of its project's scripts. The chat view owns
 * how a script runs (which terminal, cwd and env), so surfaces outside it, like the command
 * palette, hand it the request instead of running the script themselves.
 */
export interface ProjectScriptRunRequest {
  readonly threadId: string;
  readonly scriptId: string;
}

type ProjectScriptRunHandler = (request: ProjectScriptRunRequest) => boolean;

const handlers = new Set<ProjectScriptRunHandler>();

/** Registers a handler; it returns true when it ran the script. Returns the unsubscribe function. */
export function onProjectScriptRunRequest(handler: ProjectScriptRunHandler): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

/** True when a mounted chat view took the request. */
export function requestProjectScriptRun(request: ProjectScriptRunRequest): boolean {
  for (const handler of handlers) {
    if (handler(request)) return true;
  }
  return false;
}
