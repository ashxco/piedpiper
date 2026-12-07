import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { ThreadErrorBoundary } from "./ThreadErrorBoundary";

function Thread({ threadId }: { threadId: string }) {
  if (threadId === "broken") throw new Error("render failed");
  return <p>Thread {threadId}</p>;
}

function view(threadId: string) {
  return (
    <ThreadErrorBoundary threadId={threadId}>
      <Thread threadId={threadId} />
    </ThreadErrorBoundary>
  );
}

describe("ThreadErrorBoundary", () => {
  it("shows the next thread after one fails to render", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const screen = await render(view("broken"));
    await expect.element(page.getByText("Something went wrong")).toBeInTheDocument();

    await screen.rerender(view("healthy"));
    await expect.element(page.getByText("Thread healthy")).toBeInTheDocument();
    consoleError.mockRestore();
  });
});
