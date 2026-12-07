import { type NativeApi, type ProjectId, type ThreadId } from "@piedpiper/contracts";

import { deleteThreadsSequentially } from "../threadSelectionStore";
import { newCommandId } from "./utils";

interface ProjectDeletionApi {
  readonly orchestration: Pick<NativeApi["orchestration"], "dispatchCommand">;
}

/**
 * Deletes a project's threads, then the project. The server keeps a deleted project's threads,
 * so skipping them would leave orphans that come back with the next snapshot. Throws the first
 * thread failure without deleting the project, which would take the surviving threads' data.
 */
export async function deleteProjectWithThreads(
  api: ProjectDeletionApi,
  input: {
    readonly projectId: ProjectId;
    readonly threadIds: ReadonlyArray<ThreadId>;
    /** Runs once every thread is gone, just before the project delete. */
    readonly beforeProjectDelete?: () => void;
  },
): Promise<void> {
  const { firstError } = await deleteThreadsSequentially(input.threadIds, async (threadId) => {
    await api.orchestration.dispatchCommand({
      type: "thread.delete",
      commandId: newCommandId(),
      threadId,
    });
  });
  if (firstError !== null) throw firstError;
  input.beforeProjectDelete?.();
  await api.orchestration.dispatchCommand({
    type: "project.delete",
    commandId: newCommandId(),
    projectId: input.projectId,
  });
}
