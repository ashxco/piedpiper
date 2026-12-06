import { describe, expect, it } from "vitest";

import {
  type ChatComposerOpenMenu,
  createComposerMenuOpenChangeHandlers,
  resolveComposerActionsShortcutLabel,
  resolveComposerControlMenu,
} from "./composerControlMenu";

const base = { controlsShown: true, hasTraitsMenu: true };

describe("resolveComposerControlMenu", () => {
  it("opens the model picker for the model control", () => {
    expect(resolveComposerControlMenu({ ...base, control: "model" })).toBe("model");
  });

  it("opens the + menu for effort and access", () => {
    expect(resolveComposerControlMenu({ ...base, control: "effort" })).toBe("actions");
    expect(resolveComposerControlMenu({ ...base, control: "mode" })).toBe("actions");
  });

  it("opens nothing when the control is not shown", () => {
    expect(
      resolveComposerControlMenu({ ...base, control: "effort", hasTraitsMenu: false }),
    ).toBeNull();
    expect(
      resolveComposerControlMenu({ ...base, control: "model", controlsShown: false }),
    ).toBeNull();
    expect(
      resolveComposerControlMenu({ ...base, control: "mode", controlsShown: false }),
    ).toBeNull();
  });

  it("still opens access when the model has no effort levels", () => {
    expect(resolveComposerControlMenu({ ...base, control: "mode", hasTraitsMenu: false })).toBe(
      "actions",
    );
  });
});

describe("resolveComposerActionsShortcutLabel", () => {
  const labels = { effortShortcutLabel: "⇧⌘E", modeShortcutLabel: "⇧⌘A" };

  it("prefers the effort shortcut when the model has effort levels", () => {
    expect(resolveComposerActionsShortcutLabel({ ...labels, hasTraitsMenu: true })).toBe("⇧⌘E");
  });

  it("falls back to the access shortcut", () => {
    expect(resolveComposerActionsShortcutLabel({ ...labels, hasTraitsMenu: false })).toBe("⇧⌘A");
    expect(
      resolveComposerActionsShortcutLabel({
        ...labels,
        effortShortcutLabel: null,
        hasTraitsMenu: true,
      }),
    ).toBe("⇧⌘A");
  });
});

describe("createComposerMenuOpenChangeHandlers", () => {
  it("opens one menu at a time and only closes the menu that asked", () => {
    let openMenu: ChatComposerOpenMenu | null = null;
    const handlers = createComposerMenuOpenChangeHandlers((update) => {
      openMenu = update(openMenu);
    });
    handlers.model(true);
    expect(openMenu).toBe("model");
    handlers.actions(true);
    expect(openMenu).toBe("actions");
    // The model picker closing late must not close the menu that replaced it.
    handlers.model(false);
    expect(openMenu).toBe("actions");
    handlers.actions(false);
    expect(openMenu).toBeNull();
  });
});
