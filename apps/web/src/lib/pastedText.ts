export const PASTED_TEXT_ATTACHMENT_BYTES = 32 * 1024;

export function shouldAttachPastedText(text: string, bypass: boolean): boolean {
  return (
    !bypass &&
    text.length > PASTED_TEXT_ATTACHMENT_BYTES / 4 &&
    new TextEncoder().encode(text).byteLength > PASTED_TEXT_ATTACHMENT_BYTES
  );
}

/**
 * Paste as Text keeps the text even when the source also put an image of it on the clipboard
 * (Word, Excel and browsers copy a rendered picture next to the text).
 */
export function shouldPasteClipboardFilesAsText(text: string, bypass: boolean): boolean {
  return bypass && text.length > 0;
}

export type ClipboardHtmlImageContent = "only-image" | "image-and-text" | "none";

/**
 * A browser's Copy Image puts only an <img> in text/html; a chat message (QQ, WeChat) puts its text
 * beside the <img>; rich text sources (Word, Pages) put only the text there.
 */
export function clipboardHtmlImageContent(html: string): ClipboardHtmlImageContent {
  if (html.length === 0 || typeof DOMParser !== "function") return "none";
  const body = new DOMParser().parseFromString(html, "text/html").body;
  if (body.querySelector("img") === null) return "none";
  return (body.textContent ?? "").trim().length === 0 ? "only-image" : "image-and-text";
}

function isOnlyFileNames(text: string, fileNames: ReadonlyArray<string>): boolean {
  const names = new Set(fileNames);
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .every((line) => names.has(line));
}

/**
 * What a paste that carries files does: "attach" claims the paste and attaches the files, "text"
 * leaves it to the editor so the text pastes, and "text-and-images" pastes the text and attaches
 * the pictures beside it.
 *
 * Rich text sources (Word, Pages) add a rendered picture of the copied text, so an image beside
 * text only attaches when it is the real payload: Copy Image adds the image URL as text beside a
 * lone <img>, and a Finder copy adds the file names.
 */
export function resolveClipboardFilePaste(input: {
  readonly text: string;
  readonly bypass: boolean;
  readonly fileNames: ReadonlyArray<string>;
  readonly hasImage: boolean;
  readonly htmlImageContent: ClipboardHtmlImageContent;
}): "attach" | "text" | "text-and-images" {
  if (shouldPasteClipboardFilesAsText(input.text, input.bypass)) return "text";
  if (input.text.length === 0 || !input.hasImage) return "attach";
  if (input.htmlImageContent === "only-image" || isOnlyFileNames(input.text, input.fileNames)) {
    return "attach";
  }
  return input.htmlImageContent === "image-and-text" ? "text-and-images" : "text";
}

export function nextPastedTextFileName(names: ReadonlyArray<string>): string {
  const used = new Set(names);
  let name = "pasted-text.txt";
  for (let suffix = 2; used.has(name); suffix++) name = `pasted-text-${suffix}.txt`;
  return name;
}
