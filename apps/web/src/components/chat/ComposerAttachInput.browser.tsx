import "../../index.css";

import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { COMPOSER_ATTACH_IMAGE_ACCEPT, ComposerAttachInput } from "./ComposerAttachInput";

function attachInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('[data-testid="composer-attach-input"]');
  if (!input) throw new Error("attach input not mounted");
  return input;
}

function pick(input: HTMLInputElement, files: File[]): void {
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("ComposerAttachInput", () => {
  it("accepts several images and PDFs, HEIC included, from a hidden input", async () => {
    const screen = await render(<ComposerAttachInput inputRef={createRef()} onFiles={() => {}} />);
    try {
      const input = attachInput();
      expect(input.multiple).toBe(true);
      expect(input.hidden).toBe(true);
      expect(COMPOSER_ATTACH_IMAGE_ACCEPT).toContain("image/heic");
      expect(COMPOSER_ATTACH_IMAGE_ACCEPT).toContain(".heic");
      expect(input.accept.split(",")).toEqual(
        expect.arrayContaining([
          "application/pdf",
          ".pdf",
          ".jfif",
          ".desktop",
          ".m4",
          ".mod",
          ".sum",
          ".work",
        ]),
      );
    } finally {
      await screen.unmount();
    }
  });

  it("hands over a copy of the files and lets the same file be picked twice", async () => {
    const onFiles = vi.fn();
    const screen = await render(<ComposerAttachInput inputRef={createRef()} onFiles={onFiles} />);
    try {
      const input = attachInput();
      const file = new File(["x"], "a.png", { type: "image/png" });
      pick(input, [file]);
      expect(input.value).toBe("");
      pick(input, [file]);
      expect(onFiles).toHaveBeenCalledTimes(2);
      expect(onFiles.mock.calls[0]?.[0]).toEqual([file]);
      expect(onFiles.mock.calls[1]?.[0]).toEqual([file]);
    } finally {
      await screen.unmount();
    }
  });

  it("ignores a cancelled pick", async () => {
    const onFiles = vi.fn();
    const screen = await render(<ComposerAttachInput inputRef={createRef()} onFiles={onFiles} />);
    try {
      pick(attachInput(), []);
      expect(onFiles).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it("hands its input to the caller, who opens the picker by clicking it", async () => {
    const inputRef = createRef<HTMLInputElement>();
    const screen = await render(<ComposerAttachInput inputRef={inputRef} onFiles={() => {}} />);
    try {
      expect(inputRef.current).toBe(attachInput());
    } finally {
      await screen.unmount();
    }
  });
});
