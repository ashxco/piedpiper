import { afterEach, describe, expect, it } from "vitest";

import { isTerminalFocused, isTerminalFindShortcut } from "./terminalFocus";

class MockHTMLElement {
  isConnected = false;
  className = "";

  readonly classList = {
    contains: (value: string) => this.className.split(/\s+/).includes(value),
  };

  closest(selector: string): MockHTMLElement | null {
    return selector.includes(".thread-terminal-drawer .xterm") && this.isConnected ? this : null;
  }
}

const originalDocument = globalThis.document;
const originalHTMLElement = globalThis.HTMLElement;

afterEach(() => {
  if (originalDocument === undefined) {
    delete (globalThis as { document?: Document }).document;
  } else {
    globalThis.document = originalDocument;
  }

  if (originalHTMLElement === undefined) {
    delete (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  } else {
    globalThis.HTMLElement = originalHTMLElement;
  }
});

const chord = (keys: Partial<KeyboardEvent>) =>
  ({
    key: "f",
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    isComposing: false,
    ...keys,
  }) as KeyboardEvent;

describe("terminal find shortcuts", () => {
  it("uses Command-F on Mac", () => {
    expect(isTerminalFindShortcut(chord({ metaKey: true }), "MacIntel")).toBe(true);
    expect(isTerminalFindShortcut(chord({ metaKey: true, shiftKey: true }), "MacIntel")).toBe(
      false,
    );
  });
  it.each(["Win32", "Linux x86_64"])("preserves shell Ctrl-F on %s", (platform) => {
    expect(isTerminalFindShortcut(chord({ ctrlKey: true }), platform)).toBe(false);
    expect(
      isTerminalFindShortcut(chord({ key: "F", ctrlKey: true, shiftKey: true }), platform),
    ).toBe(true);
    expect(
      isTerminalFindShortcut(chord({ ctrlKey: true, shiftKey: true, isComposing: true }), platform),
    ).toBe(false);
  });
});

describe("isTerminalFocused", () => {
  it("returns false for detached xterm helper textareas", () => {
    const detached = new MockHTMLElement();
    detached.className = "xterm-helper-textarea";

    globalThis.HTMLElement = MockHTMLElement as unknown as typeof HTMLElement;
    globalThis.document = { activeElement: detached } as Document;

    expect(isTerminalFocused()).toBe(false);
  });

  it("returns true for connected xterm helper textareas", () => {
    const attached = new MockHTMLElement();
    attached.className = "xterm-helper-textarea";
    attached.isConnected = true;

    globalThis.HTMLElement = MockHTMLElement as unknown as typeof HTMLElement;
    globalThis.document = { activeElement: attached } as Document;

    expect(isTerminalFocused()).toBe(true);
  });
});
