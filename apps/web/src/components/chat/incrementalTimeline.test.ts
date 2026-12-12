import { MessageId, TurnId } from "@piedpiper/contracts";
import { expect, it } from "vitest";
import { deriveTimelineEntries, type WorkLogEntry } from "../../session-logic";
import type { ChatMessage, ProposedPlan } from "../../types";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import { deriveTimelineMinimapItems } from "./MessagesTimeline.minimap.logic";
import { createTimelineEntriesSelector, createTimelineRowsSelector } from "./incrementalTimeline";

it("reuses completed history during streaming, rebuilding on edits, settlement and visibility changes", () => {
  const entries = createTimelineEntriesSelector();
  const rows = createTimelineRowsSelector();
  const work: WorkLogEntry[] = [];
  const plans: ProposedPlan[] = [];
  const turnId = TurnId.makeUnsafe("turn");
  const user: ChatMessage = {
    id: MessageId.makeUnsafe("u"),
    role: "user",
    createdAt: "2026-01-01T01:00:00Z",
    text: "ask",
    streaming: false,
  };
  const reply: ChatMessage = {
    ...user,
    id: MessageId.makeUnsafe("a"),
    role: "assistant",
    turnId,
    createdAt: "2026-01-01T01:00:01Z",
    text: "reply",
    streaming: true,
  };
  function verify(messages: ChatMessage[], zen = false) {
    const timelineEntries = entries(messages, plans, work);
    expect(timelineEntries).toEqual(deriveTimelineEntries(messages, plans, work));
    const input = {
      timelineEntries,
      activeTurnId: turnId,
      activeTurnInProgress: true,
      latestTurn: null,
      completionDividerBeforeEntryId: null,
      toolCallVisibility: zen ? ("zen" as const) : ("showAll" as const),
    };
    const result = rows(input);
    const expected = deriveMessagesTimelineRows(input);
    expect(result.rows).toEqual(expected);
    expect(result.minimapItems).toEqual(deriveTimelineMinimapItems(expected));
    return result;
  }
  const initial = verify([user, reply]);
  const next = verify([user, { ...reply, text: "reply more" }]);
  expect(next.rows[0]).toBe(initial.rows[0]);
  expect(initial.minimapItems[0]?.assistantText).toBe("reply");
  verify([user, { ...reply, text: " " }]);
  verify([{ ...user, text: "edited" }, reply]);
  verify([user, reply], true);
  verify([user, { ...reply, streaming: false }]);
  verify([user]);
});
