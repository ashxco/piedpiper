import { deriveTimelineEntries, type TimelineEntry } from "../../session-logic";
import { deriveMessagesTimelineRows, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  deriveTimelineMinimapItems,
  type TimelineMinimapItem,
} from "./MessagesTimeline.minimap.logic";

// Immutable inputs. Check the prefix as well as the tail to catch late edits, replay and reverts.
function samePrefix<T>(previous: readonly T[], current: readonly T[]) {
  if (previous.length !== current.length) return false;
  for (let i = 0; i < current.length - 1; i++) {
    if (previous[i] !== current[i]) return false;
  }
  return true;
}

export function createTimelineEntriesSelector() {
  type Args = Parameters<typeof deriveTimelineEntries>;
  let previous: Args | undefined;
  let entries: TimelineEntry[] = [];
  return (...args: Args) => {
    const [messages, plans, work] = args;
    const tail = messages.at(-1);
    const last = entries.at(-1);
    if (
      previous &&
      previous[1] === plans &&
      previous[2] === work &&
      tail?.streaming &&
      last?.kind === "message" &&
      last.message === previous[0].at(-1) &&
      last.id === tail.id &&
      last.createdAt === tail.createdAt &&
      samePrefix(previous[0], messages)
    ) {
      entries = entries.with(-1, { ...last, message: tail });
    } else {
      entries = deriveTimelineEntries(...args);
    }
    previous = args;
    return entries;
  };
}

type RowsInput = Parameters<typeof deriveMessagesTimelineRows>[0];

function sameLayout(a: RowsInput, b: RowsInput) {
  return (
    a.toolCallVisibility === b.toolCallVisibility &&
    a.toolCallVisibility !== "zen" &&
    a.activeTurnId === b.activeTurnId &&
    a.activeTurnInProgress === b.activeTurnInProgress &&
    a.completionDividerBeforeEntryId === b.completionDividerBeforeEntryId &&
    a.expandedWorkGroups === b.expandedWorkGroups &&
    a.turnDiffSummaryByAssistantMessageId === b.turnDiffSummaryByAssistantMessageId &&
    a.modelSwitchLabelByMessageId === b.modelSwitchLabelByMessageId &&
    (a.latestTurn === b.latestTurn ||
      (a.latestTurn &&
        b.latestTurn &&
        a.latestTurn.turnId === b.latestTurn.turnId &&
        a.latestTurn.state === b.latestTurn.state &&
        a.latestTurn.startedAt === b.latestTurn.startedAt &&
        a.latestTurn.completedAt === b.latestTurn.completedAt))
  );
}

/** Only a visible, already streaming reply can change in place. Folds, tools and Zen use full derivation. */
export function createTimelineRowsSelector() {
  let previous: RowsInput | undefined;
  let rows: MessagesTimelineRow[] = [];
  let minimapItems: TimelineMinimapItem[] = [];
  return (input: RowsInput) => {
    const last = rows.at(-1);
    const entry = input.timelineEntries.at(-1);
    const prior = previous?.timelineEntries.at(-1);
    if (
      previous &&
      entry?.kind === "message" &&
      prior?.kind === "message" &&
      last?.kind === "message" &&
      last.message === prior.message &&
      last.message.streaming &&
      entry.message.streaming &&
      last.message.role === "assistant" &&
      entry.message.role === "assistant" &&
      last.id === entry.id &&
      last.createdAt === entry.createdAt &&
      last.message.turnId === entry.message.turnId &&
      last.message.text.trim() &&
      entry.message.text.trim() &&
      sameLayout(previous, input) &&
      samePrefix(previous.timelineEntries, input.timelineEntries)
    ) {
      rows = rows.with(-1, { ...last, message: entry.message });
      const item = minimapItems.at(-1);
      if (item)
        minimapItems = minimapItems.with(-1, { ...item, assistantText: entry.message.text });
    } else {
      rows = deriveMessagesTimelineRows(input);
      minimapItems = deriveTimelineMinimapItems(rows);
    }
    previous = input;
    return { rows, minimapItems };
  };
}
