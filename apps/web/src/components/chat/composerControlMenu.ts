export type ChatComposerControl = "model" | "effort" | "mode";

/** The composer's two menus: the model picker, and the "+" menu that holds everything else. */
export type ChatComposerOpenMenu = "model" | "actions";

/** Which composer menu a control shortcut opens, or null when that control is not shown. */
export function resolveComposerControlMenu(input: {
  control: ChatComposerControl;
  controlsShown: boolean;
  hasTraitsMenu: boolean;
}): ChatComposerOpenMenu | null {
  if (!input.controlsShown) return null;
  if (input.control === "model") return "model";
  if (input.control === "effort" && !input.hasTraitsMenu) return null;
  // Effort and access both live in the "+" menu.
  return "actions";
}

/** The shortcut shown on the "+" menu: effort's where the model has effort levels, else access's. */
export function resolveComposerActionsShortcutLabel(input: {
  hasTraitsMenu: boolean;
  effortShortcutLabel: string | null;
  modeShortcutLabel: string | null;
}): string | null {
  if (input.hasTraitsMenu && input.effortShortcutLabel) return input.effortShortcutLabel;
  return input.modeShortcutLabel;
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
