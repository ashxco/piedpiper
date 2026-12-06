import { ProviderInteractionMode, RuntimeMode } from "@piedpiper/contracts";
import * as Schema from "effect/Schema";
import { Fragment, memo, type ReactNode, useState } from "react";
import { ListTodoIcon, PaperclipIcon, PlusIcon } from "lucide-react";
import { useComposerMenuFinalFocus } from "../ChatView.composerMenuFocus";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator as MenuDivider,
  MenuTrigger,
} from "../ui/menu";

const isRuntimeMode = Schema.is(RuntimeMode);
const isInteractionMode = Schema.is(ProviderInteractionMode);

/**
 * The composer's "+" menu: attaching files, stashed prompts, and the settings a message is sent
 * with (effort, agent or plan mode, access).
 */
export const ComposerActionsMenu = memo(function ComposerActionsMenu(props: {
  /** Opens the file picker. */
  onAttach: () => void;
  disabled?: boolean | undefined;
  /** The stash section's menu items; left out where prompts cannot be stashed. */
  stashMenuContent?: ReactNode;
  activePlan: boolean;
  interactionMode: ProviderInteractionMode;
  planSidebarOpen: boolean;
  runtimeMode: RuntimeMode;
  traitsMenuContent?: ReactNode;
  onInteractionModeChange: (mode: ProviderInteractionMode) => void;
  onTogglePlanSidebar: () => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  shortcutLabel?: string | null | undefined;
  /** Controls the menu from outside (keyboard shortcut); local state is used when omitted. */
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const isOpen = props.open ?? localOpen;
  const setIsOpen = (open: boolean) => {
    setLocalOpen(open);
    props.onOpenChange?.(open);
  };
  const finalFocus = useComposerMenuFinalFocus();
  const triggerLabel =
    props.interactionMode === "plan"
      ? "Attach and settings (plan mode)"
      : props.interactionMode === "ask"
        ? "Attach and settings (ask mode)"
        : "Attach and settings";
  const sections: Array<{ id: string; content: ReactNode }> = [
    {
      id: "attach",
      content: (
        <MenuItem disabled={props.disabled} onClick={props.onAttach}>
          <PaperclipIcon className="size-4 shrink-0" />
          Attach files
        </MenuItem>
      ),
    },
  ];
  if (props.stashMenuContent) {
    sections.push({ id: "stash", content: props.stashMenuContent });
  }
  {
    sections.push({
      id: "mode",
      content: (
        <>
          <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">Mode</div>
          <MenuRadioGroup
            value={props.interactionMode}
            onValueChange={(value) => {
              if (!isInteractionMode(value) || value === props.interactionMode) return;
              props.onInteractionModeChange(value);
            }}
          >
            <MenuRadioItem value="default">Agent</MenuRadioItem>
            <MenuRadioItem value="plan">Plan</MenuRadioItem>
          </MenuRadioGroup>
        </>
      ),
    });
  }
  {
    sections.push({
      id: "access",
      content: (
        <>
          <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">Access</div>
          <MenuRadioGroup
            value={props.runtimeMode}
            onValueChange={(value) => {
              if (!isRuntimeMode(value) || value === props.runtimeMode) return;
              props.onRuntimeModeChange(value);
            }}
          >
            <MenuRadioItem value="approval-required">Supervised</MenuRadioItem>
            <MenuRadioItem value="auto">Auto</MenuRadioItem>
            <MenuRadioItem value="full-access">Full access</MenuRadioItem>
          </MenuRadioGroup>
        </>
      ),
    });
  }
  if (props.activePlan) {
    sections.push({
      id: "plan",
      content: (
        <MenuItem onClick={props.onTogglePlanSidebar}>
          <ListTodoIcon className="size-4 shrink-0" />
          {props.planSidebarOpen ? "Hide plan sidebar" : "Show plan sidebar"}
        </MenuItem>
      ),
    });
  }
  // Last, because a model's effort and feature options can run long.
  if (props.traitsMenuContent) {
    sections.push({ id: "traits", content: props.traitsMenuContent });
  }
  return (
    <Menu open={isOpen} onOpenChange={setIsOpen}>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="ghost"
            data-composer-actions-menu
            className={cn(
              "size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground",
              // The mode a message will be sent in stays visible while the menu is closed.
              props.interactionMode === "plan" &&
                "bg-amber-500/15 text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300",
              props.interactionMode === "ask" &&
                "bg-sky-500/15 text-sky-600 hover:text-sky-700 dark:text-sky-400 dark:hover:text-sky-300",
            )}
            aria-label={triggerLabel}
            title={props.shortcutLabel ? `${triggerLabel} (${props.shortcutLabel})` : triggerLabel}
          />
        }
      >
        <PlusIcon aria-hidden="true" className="size-[18px]" />
      </MenuTrigger>
      <MenuPopup
        align="start"
        side="top"
        className="max-h-[min(32rem,70dvh)] max-w-80 overflow-y-auto"
        finalFocus={finalFocus}
      >
        {sections.map((section, index) => (
          <Fragment key={section.id}>
            {index > 0 ? <MenuDivider /> : null}
            {section.content}
          </Fragment>
        ))}
      </MenuPopup>
    </Menu>
  );
});
