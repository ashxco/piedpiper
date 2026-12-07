import { ProjectId, ThreadId } from "@piedpiper/contracts";
import { describe, expect, it, vi } from "vitest";

import { deleteProjectWithThreads } from "./projectDeletion";

const projectId = ProjectId.makeUnsafe("project-1");
const threadA = ThreadId.makeUnsafe("thread-a");
const threadB = ThreadId.makeUnsafe("thread-b");

function makeApi(failThreadId?: ThreadId) {
  const dispatched: Array<{ type: string; id: string }> = [];
  const dispatchCommand = vi.fn(async (command: { type: string } & Record<string, unknown>) => {
    const id = String(command.threadId ?? command.projectId);
    dispatched.push({ type: command.type, id });
    if (failThreadId !== undefined && command.threadId === failThreadId)
      throw new Error("delete failed");
    return { sequence: dispatched.length };
  });
  return { api: { orchestration: { dispatchCommand } } as never, dispatched };
}

describe("deleteProjectWithThreads", () => {
  it("deletes every thread before the project, since the server keeps a deleted project's threads", async () => {
    const { api, dispatched } = makeApi();
    const beforeProjectDelete = vi.fn();
    await deleteProjectWithThreads(api, {
      projectId,
      threadIds: [threadA, threadB],
      beforeProjectDelete,
    });
    expect(dispatched).toEqual([
      { type: "thread.delete", id: threadA },
      { type: "thread.delete", id: threadB },
      { type: "project.delete", id: projectId },
    ]);
    expect(beforeProjectDelete).toHaveBeenCalledOnce();
  });

  it("keeps the project when a thread fails to delete", async () => {
    const { api, dispatched } = makeApi(threadA);
    const beforeProjectDelete = vi.fn();
    await expect(
      deleteProjectWithThreads(api, {
        projectId,
        threadIds: [threadA, threadB],
        beforeProjectDelete,
      }),
    ).rejects.toThrow("delete failed");
    expect(dispatched.map((entry) => entry.type)).toEqual(["thread.delete", "thread.delete"]);
    expect(beforeProjectDelete).not.toHaveBeenCalled();
  });
});
