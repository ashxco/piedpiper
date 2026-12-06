import { describe, expect, it } from "vitest";
import {
  nextPastedTextFileName,
  resolveClipboardFilePaste,
  shouldAttachPastedText,
  shouldPasteClipboardFilesAsText,
} from "./pastedText";

describe("large text paste", () => {
  it("uses UTF-8 bytes and lets paste-as-text bypass attachment conversion", () => {
    expect(shouldAttachPastedText("x".repeat(32 * 1024), false)).toBe(false);
    expect(shouldAttachPastedText("x".repeat(32 * 1024 + 1), false)).toBe(true);
    expect(shouldAttachPastedText("界".repeat(12_000), false)).toBe(true);
    expect(shouldAttachPastedText("x".repeat(100_000), true)).toBe(false);
  });
  it("leaves an image-and-text clipboard to the text path under Paste as Text", () => {
    expect(shouldPasteClipboardFilesAsText("Hello from Word", true)).toBe(true);
    expect(shouldPasteClipboardFilesAsText("Hello from Word", false)).toBe(false);
    // Nothing to paste as text, so the image still attaches.
    expect(shouldPasteClipboardFilesAsText("", true)).toBe(false);
  });
  it("keeps the text of a Word image-and-text clipboard, with or without Paste as Text", () => {
    const word = {
      text: "Hello from Word",
      bypass: false,
      fileNames: ["image.png"],
      hasImage: true,
      htmlImageContent: "none",
    } as const;
    expect(resolveClipboardFilePaste(word)).toBe("text");
    expect(resolveClipboardFilePaste({ ...word, bypass: true })).toBe("text");
    // A lone image with no text attaches.
    expect(resolveClipboardFilePaste({ ...word, text: "" })).toBe("attach");
    expect(resolveClipboardFilePaste({ ...word, text: "", bypass: true })).toBe("attach");
    // Firefox's Copy Image adds the image URL as text and only an <img> as HTML; the image attaches.
    expect(
      resolveClipboardFilePaste({
        ...word,
        text: "https://example.com/image.png",
        htmlImageContent: "only-image",
      }),
    ).toBe("attach");
    // Finder adds a copied file's name as text.
    expect(resolveClipboardFilePaste({ ...word, text: "image.png" })).toBe("attach");
    expect(
      resolveClipboardFilePaste({
        ...word,
        text: "a.png\r\nb.png",
        fileNames: ["a.png", "b.png"],
      }),
    ).toBe("attach");
  });
  it("pastes the text and attaches the picture of a copied chat message", () => {
    // A QQ or WeChat message has its text beside an <img> in the HTML.
    const message = {
      text: "Look at this",
      bypass: false,
      fileNames: ["image.png"],
      hasImage: true,
      htmlImageContent: "image-and-text",
    } as const;
    expect(resolveClipboardFilePaste(message)).toBe("text-and-images");
    expect(resolveClipboardFilePaste({ ...message, htmlImageContent: "none" })).toBe("text");
    expect(resolveClipboardFilePaste({ ...message, bypass: true })).toBe("text");
  });
  it("still attaches documents pasted beside text", () => {
    expect(
      resolveClipboardFilePaste({
        text: "notes",
        bypass: false,
        fileNames: ["report.pdf"],
        hasImage: false,
        htmlImageContent: "none",
      }),
    ).toBe("attach");
  });
  it("chooses a name without colliding with previous pasted files", () => {
    expect(nextPastedTextFileName(["pasted-text.txt", "pasted-text-2.txt"])).toBe(
      "pasted-text-3.txt",
    );
  });
});
