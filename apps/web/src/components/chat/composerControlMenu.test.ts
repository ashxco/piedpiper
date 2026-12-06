import { describe, expect, it } from "vitest";

import {
  type ChatComposerOpenMenu,
  createComposerMenuOpenChangeHandlers,
  areComposerControlsShown,
  resolveComposerControlMenu,
} from "./composerControlMenu";

describe("resolveComposerControlMenu", () => {
  it("opens the model picker for the model control", () => {
    expect(resolveComposerControlMenu({ control: "model", controlsShown: true })).toBe("model");
  });

  it("opens the + menu for the effort control, with or without effort levels", () => {
    expect(resolveComposerControlMenu({ control: "effort", controlsShown: true })).toBe("actions");
  });

  it("opens nothing when the controls are hidden", () => {
    expect(resolveComposerControlMenu({ control: "model", controlsShown: false })).toBeNull();
    expect(resolveComposerControlMenu({ control: "effort", controlsShown: false })).toBeNull();
  });
});

describe("areComposerControlsShown", () => {
  const idle = {
    hasPendingApproval: false,
    hasPendingUserInput: false,
    missingCwd: null,
    projectId: "project-1",
  };

  it("shows the controls when nothing is pending", () => {
    expect(areComposerControlsShown(idle)).toBe(true);
    // A missing folder only hides them once a project is known.
    expect(areComposerControlsShown({ ...idle, missingCwd: "/gone", projectId: null })).toBe(true);
  });

  it("hides the controls while an approval or question is pending, or the folder is missing", () => {
    expect(areComposerControlsShown({ ...idle, hasPendingApproval: true })).toBe(false);
    expect(areComposerControlsShown({ ...idle, hasPendingUserInput: true })).toBe(false);
    expect(areComposerControlsShown({ ...idle, missingCwd: "/gone" })).toBe(false);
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
