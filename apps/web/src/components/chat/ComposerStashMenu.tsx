import type { ProviderKind } from "@piedpiper/contracts";
import { ArchiveIcon, Trash2Icon } from "lucide-react";
import { markdownProseDirection } from "~/markdown-text-direction";
import { usePromptStashStore, type PromptStashEntry } from "../../promptStashStore";
import { Button } from "../ui/button";
import { MenuItem } from "../ui/menu";

/** The stash section of the composer's "+" menu: stash the prompt, or bring a stashed one back. */
export function ComposerStashMenuItems(props: {
  provider: ProviderKind;
  hasContent: boolean;
  disabled: boolean;
  onStash: () => void;
  onRestore: (entry: PromptStashEntry) => void;
  onError: (error: unknown) => void;
}) {
  const allEntries = usePromptStashStore((state) => state.entries);
  const entries = allEntries.filter((entry) => entry.provider === props.provider);
  return (
    <>
      <MenuItem disabled={props.disabled || !props.hasContent} onClick={props.onStash}>
        <ArchiveIcon className="size-4 shrink-0" />
        Stash prompt
      </MenuItem>
      {entries.length > 0 && (
        <div className="px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs">
          Stashed prompts
        </div>
      )}
      {entries.map((entry) => {
        const snippet = entry.prompt.trim() || entry.attachments[0]?.name || "Attached context";
        return (
          <div key={entry.id} className="flex min-w-0 items-center">
            <MenuItem
              className="min-w-0 flex-1"
              disabled={props.disabled || props.hasContent}
              onClick={() => props.onRestore(entry)}
              title={props.hasContent ? "Stash or clear the current prompt first" : entry.prompt}
            >
              {/* An RTL prompt reads, and is cut, from its own start. */}
              <span
                className="min-w-0 flex-1 truncate text-start"
                dir={markdownProseDirection(snippet)}
              >
                {snippet}
              </span>
            </MenuItem>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Delete stashed prompt: ${entry.prompt.slice(0, 40) || "Attached context"}`}
              onClick={() => {
                try {
                  usePromptStashStore.getState().remove(entry.id);
                } catch (error) {
                  props.onError(error);
                }
              }}
            >
              <Trash2Icon />
            </Button>
          </div>
        );
      })}
    </>
  );
}
