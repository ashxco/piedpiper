import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { TIER_2 } from "./npcCharacters";
import { OfficeQuoteCard, type OfficeQuote } from "./OfficeQuoteCard";

const QUOTE: OfficeQuote = {
  kind: "npc",
  bubbleId: "npc-1",
  characterFile: TIER_2[0]!,
  lineIndex: 0,
  line: "A line",
};

function Harness({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<"quote" | "swap">("quote");
  return (
    <OfficeQuoteCard
      quote={QUOTE}
      open
      mode={mode}
      onShiftLine={() => {}}
      onClose={onClose}
      onModeChange={setMode}
      onSwap={() => {}}
    />
  );
}

describe("OfficeQuoteCard", () => {
  it("keeps focus in the card when switching to and from the character picker", async () => {
    const onClose = vi.fn();
    await render(<Harness onClose={onClose} />);
    const card = page.getByRole("dialog").element();

    // The swap button goes away when pressed; focus must not fall back to the page.
    (page.getByRole("button", { name: "Swap character" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("button", { name: "Close character picker" }))
      .toBeVisible();
    expect(card.contains(document.activeElement)).toBe(true);

    // So Escape still reaches the card and leaves the picker, then closes the card.
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("button", { name: "Swap character" })).toBeVisible();
    expect(card.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
