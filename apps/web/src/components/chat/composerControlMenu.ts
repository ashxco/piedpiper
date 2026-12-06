/**
 * The composer controls a shortcut can open: the model picker (`modelPicker.toggle`), and
 * the "+" menu (`composer.effort`), which holds effort where the model has effort levels.
 */
export type ChatComposerControl = "model" | "effort";

/** The composer's two menus: the model picker, and the "+" menu that holds everything else. */
export type ChatComposerOpenMenu = "model" | "actions";

/**
 * Whether the "+" menu and model picker are shown: they are hidden while an approval or a
 * question is pending, and while the project's folder is missing. Shortcuts that act on
 * those controls (opening them, or `composer.mode` switching access) follow the same rule.
 */
export function areComposerControlsShown(input: {
  hasPendingApproval: boolean;
  hasPendingUserInput: boolean;
  missingCwd: string | null | undefined;
  projectId: string | null | undefined;
}): boolean {
  return (
    !input.hasPendingApproval &&
    !input.hasPendingUserInput &&
    !(input.missingCwd && input.projectId)
  );
}

/** Which composer menu a control shortcut opens, or null when the controls are not shown. */
export function resolveComposerControlMenu(input: {
  control: ChatComposerControl;
  controlsShown: boolean;
}): ChatComposerOpenMenu | null {
  if (!input.controlsShown) return null;
  if (input.control === "model") return "model";
  // The effort shortcut opens the "+" menu whether or not the model has effort levels, so
  // the shortcut the "+" button advertises always opens it.
  return "actions";
}

export type ComposerMenuOpenChangeHandlers = Record<ChatComposerOpenMenu, (open: boolean) => void>;

/** One stable onOpenChange per menu, so memoized pickers keep equal props across composer renders. */
export function createComposerMenuOpenChangeHandlers(
  setOpenMenu: (
    update: (current: ChatComposerOpenMenu | null) => ChatComposerOpenMenu | null,
  ) => void,
): ComposerMenuOpenChangeHandlers {
  const handlerFor = (menu: ChatComposerOpenMenu) => (open: boolean) =>
    setOpenMenu((current) => (open ? menu : current === menu ? null : current));
  return {
    model: handlerFor("model"),
    actions: handlerFor("actions"),
  };
}
