import { describe, expect, it, vi } from "vitest";

import { onProjectScriptRunRequest, requestProjectScriptRun } from "./projectScriptRunRequests";

describe("requestProjectScriptRun", () => {
  it("reports false when no chat view is listening", () => {
    expect(requestProjectScriptRun({ threadId: "thread-1", scriptId: "test" })).toBe(false);
  });

  it("hands the request to the handler that owns the thread, and stops there", () => {
    const other = vi.fn((request: { threadId: string }) => request.threadId === "thread-2");
    const owner = vi.fn((request: { threadId: string }) => request.threadId === "thread-1");
    const stopOther = onProjectScriptRunRequest(other);
    const stopOwner = onProjectScriptRunRequest(owner);
    try {
      expect(requestProjectScriptRun({ threadId: "thread-1", scriptId: "test" })).toBe(true);
      expect(owner).toHaveBeenCalledWith({ threadId: "thread-1", scriptId: "test" });
      expect(other).toHaveBeenCalledTimes(1);
    } finally {
      stopOther();
      stopOwner();
    }
    expect(requestProjectScriptRun({ threadId: "thread-1", scriptId: "test" })).toBe(false);
  });
});
