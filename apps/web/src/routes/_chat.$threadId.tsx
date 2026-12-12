import { ThreadId } from "@piedpiper/contracts";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import ChatView from "../components/ChatView";
import { ThreadErrorBoundary } from "../components/ThreadErrorBoundary";
import { useComposerDraftStore } from "../composerDraftStore";
import { useStore } from "../store";
import { useThreadHistories } from "../hooks/useThreadHistories";
import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";

function ChatThreadRouteView() {
  const bootstrapComplete = useStore((store) => store.bootstrapComplete);
  const navigate = useNavigate();
  const threadId = Route.useParams({
    select: (params) => ThreadId.makeUnsafe(params.threadId),
  });
  const history = useThreadHistories([threadId]);
  const threadExists = useStore((store) => store.threads.some((thread) => thread.id === threadId));
  const draftThreadExists = useComposerDraftStore((store) =>
    Object.hasOwn(store.draftThreadsByThreadId, threadId),
  );
  const routeThreadExists = threadExists || draftThreadExists;

  useEffect(() => {
    if (!bootstrapComplete) {
      return;
    }

    if (!routeThreadExists) {
      void navigate({ to: "/", replace: true });
      return;
    }
  }, [bootstrapComplete, navigate, routeThreadExists, threadId]);

  if (!bootstrapComplete || !routeThreadExists) {
    return null;
  }

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <ThreadErrorBoundary threadId={threadId}>
        {history.pending ? (
          <div role="status" className="m-auto text-sm text-muted-foreground">
            {history.failed ? (
              <>
                Couldn’t load this conversation.{" "}
                <Button variant="ghost" size="sm" onClick={() => void history.retry()}>
                  Retry
                </Button>
              </>
            ) : (
              "Loading conversation…"
            )}
          </div>
        ) : (
          <ChatView threadId={threadId} />
        )}
      </ThreadErrorBoundary>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/$threadId")({
  component: ChatThreadRouteView,
});
