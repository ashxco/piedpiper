import type { NativeApi, OrchestrationEvent, ThreadId } from "@piedpiper/contracts";
import { threadById } from "./lib/threadIndex";
import { hydrateThreadMessages, useStore } from "./store";

type MessageEvent = Extract<OrchestrationEvent, { type: "thread.message-sent" }>;

export function createThreadHistoryLoader(input: {
  read: NativeApi["orchestration"]["getThreadMessages"];
  sequence: () => number;
  recover: () => Promise<void>;
}) {
  type Pending = {
    events: MessageEvent[];
    lastRevert: number;
    done: Promise<void>;
  };
  const pending = new Map<ThreadId, Pending>();

  async function read(ids: ThreadId[], request: Pending) {
    const before = input.sequence();
    const page = await input.read({ threadIds: ids });
    const current = () => pending.get(ids[0]!) === request;
    if (!current()) return;
    // The RPC can overtake publication of committed events. Catch up before merging.
    if (page.snapshotSequence > input.sequence()) await input.recover();
    if (!current()) return;
    if (
      page.snapshotSequence < Math.max(before, request.lastRevert) ||
      page.snapshotSequence > input.sequence()
    ) {
      throw new Error("Conversation history changed during loading.");
    }
    useStore.setState((state) => hydrateThreadMessages(state, page, request.events));
  }

  async function load(ids: readonly ThreadId[]) {
    const waits = new Set<Promise<void>>();
    const missing: ThreadId[] = [];
    const { threads } = useStore.getState();
    for (const id of new Set(ids)) {
      if (!threadById(threads, id)?.deferredMessages) continue;
      const existing = pending.get(id);
      if (existing) waits.add(existing.done);
      else missing.push(id);
    }
    if (missing.length > 0) {
      const request: Pending = { events: [], lastRevert: 0, done: Promise.resolve() };
      for (const id of missing) pending.set(id, request);
      request.done = read(missing, request).finally(() => {
        for (const id of missing) if (pending.get(id) === request) pending.delete(id);
      });
      waits.add(request.done);
    }
    await Promise.all(waits);
  }

  return {
    load,
    reset: () => pending.clear(),
    // Record raw events before UI coalescing. A page can land between adjacent deltas.
    observe(events: readonly OrchestrationEvent[]) {
      if (!pending.size) return;
      for (const event of events) {
        if (event.type === "thread.message-sent")
          pending.get(event.payload.threadId)?.events.push(event);
        if (event.type === "thread.reverted") {
          const request = pending.get(event.payload.threadId);
          if (request) request.lastRevert = event.sequence;
        }
      }
    },
  };
}
