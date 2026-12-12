import type { ThreadId } from "@piedpiper/contracts";
import { useQuery } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { threadById } from "../lib/threadIndex";
import { useStore } from "../store";

// Take one page at a time. Closing search stops requesting more pages. Opening a
// thread can jump the queue and shares an in-flight request with search.
export function useThreadHistories(ids: readonly ThreadId[]) {
  const load = useStore((state) => state.loadThreadMessages);
  const epoch = useStore((state) => state.historyEpoch);
  const page = useStore(
    useShallow((state) => {
      const next: ThreadId[] = [];
      for (const id of ids) {
        if (threadById(state.threads, id)?.deferredMessages) next.push(id);
        if (next.length === 16) break;
      }
      return next;
    }),
  );
  const query = useQuery({
    queryKey: ["thread-histories", epoch, page],
    enabled: !!load && page.length > 0,
    queryFn: async () => {
      await load!(page);
      return true;
    },
    gcTime: 0,
    retry: 2,
  });
  return { pending: page.length > 0, failed: query.isError, retry: query.refetch };
}
