import { describe, expect, it } from "vitest";

import {
  COMPOSER_PRIMARY_ACTIONS_COMPACT_BREAKPOINT_PX,
  shouldUseCompactComposerPrimaryActions,
} from "./composerFooterLayout";

describe("shouldUseCompactComposerPrimaryActions", () => {
  it("compacts wide action states below the breakpoint", () => {
    expect(
      shouldUseCompactComposerPrimaryActions(COMPOSER_PRIMARY_ACTIONS_COMPACT_BREAKPOINT_PX - 1, {
        hasWideActions: true,
      }),
    ).toBe(true);
    expect(
      shouldUseCompactComposerPrimaryActions(COMPOSER_PRIMARY_ACTIONS_COMPACT_BREAKPOINT_PX, {
        hasWideActions: true,
      }),
    ).toBe(false);
  });

  it("never compacts ordinary actions or an unmeasured composer", () => {
    expect(shouldUseCompactComposerPrimaryActions(200)).toBe(false);
    expect(shouldUseCompactComposerPrimaryActions(null, { hasWideActions: true })).toBe(false);
  });
});
