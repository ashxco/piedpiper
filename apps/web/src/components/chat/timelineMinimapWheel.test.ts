import { afterEach, describe, expect, it, vi } from "vitest";

import { forwardWheelToTimeline } from "./timelineMinimapWheel";

function wheel(init: { deltaX: number; deltaY: number; shiftKey: boolean }): WheelEvent {
  // A trackpad wheel: pixel deltas, with no legacy wheelDeltaY to mark a mouse notch.
  return { defaultPrevented: false, ctrlKey: false, deltaMode: 0, ...init } as WheelEvent;
}

function makeTimeline() {
  const scrollBy = vi.fn();
  return { scrollBy, timeline: { scrollBy } as unknown as HTMLElement };
}

describe("forwardWheelToTimeline", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["Shift-wheel", { deltaX: 0, deltaY: -80, shiftKey: true }],
    ["mostly horizontal trackpad gesture", { deltaX: 120, deltaY: -8, shiftKey: false }],
  ])("ignores %s", (_label, init) => {
    const { scrollBy, timeline } = makeTimeline();
    const onLeaveBottom = vi.fn();

    forwardWheelToTimeline(wheel(init), timeline, onLeaveBottom);

    expect(scrollBy).not.toHaveBeenCalled();
    expect(onLeaveBottom).not.toHaveBeenCalled();
  });

  it("still scrolls for a mostly vertical trackpad gesture", () => {
    vi.stubGlobal("WheelEvent", { DOM_DELTA_PIXEL: 0, DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 });
    const { scrollBy, timeline } = makeTimeline();

    forwardWheelToTimeline(wheel({ deltaX: 8, deltaY: -80, shiftKey: false }), timeline);

    expect(scrollBy).toHaveBeenCalledWith({ top: -80, left: 0 });
  });
});
