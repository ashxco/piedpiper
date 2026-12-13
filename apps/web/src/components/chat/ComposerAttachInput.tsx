/** HEIC is listed by extension too: some systems report no MIME type for it. */
export const COMPOSER_ATTACH_IMAGE_ACCEPT = [
  "image/gif",
  "image/heic",
  "image/heic-sequence",
  "image/heif",
  "image/heif-sequence",
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
  "text/*",
  ".md,.mdx,.json,.jsonl,.yaml,.yml,.toml,.log,.csv,.ts,.tsx,.js,.jsx,.py,.go,.rs,.sh,.sql",
  ".jfif",
  ".desktop,.m4,.mod,.sum,.work",
  ".heic",
  ".heif",
  ".pdf",
].join(",");

/**
 * The hidden file input behind "Attach files". Click it through `inputRef` to open the picker;
 * picked files take the same path as dropped ones.
 */
export function ComposerAttachInput({
  inputRef,
  onFiles,
}: {
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly onFiles: (files: File[]) => void;
}) {
  return (
    <input
      ref={inputRef}
      type="file"
      multiple
      hidden
      tabIndex={-1}
      accept={COMPOSER_ATTACH_IMAGE_ACCEPT}
      data-testid="composer-attach-input"
      onChange={(event) => {
        // Resetting the value empties the live FileList, and is what lets the same file be re-picked.
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = "";
        if (files.length > 0) onFiles(files);
      }}
    />
  );
}
