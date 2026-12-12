export interface CodexFileCitationLink {
  readonly path: string;
  readonly href: string;
  readonly label: string;
  readonly lineRangeStart?: number;
}

export type CodexFileCitationAttributes = Readonly<Record<string, string | null | undefined>>;

function positiveInteger(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function citationLabel(path: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1) || normalized || "File";
}

const FILE_URL_PATTERN = /^file:\//i;
const SINGLE_SLASH_POSIX_PATH_PATTERN = /^\/(?!\/)/;
const WEB_URL_PATTERN = /^https?:\/\//i;
const FILE_EXTENSION_PATTERN = /\.[A-Za-z0-9_-]+$/;

function decodeFileUrl(path: string): string | null {
  if (!FILE_URL_PATTERN.test(path)) return null;
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

// `%`, `#` and `?` would otherwise be read as an escape, a fragment or a query.
function markdownDestinationPath(path: string, isEncoded: boolean): string {
  if (WEB_URL_PATTERN.test(path)) return path;
  // A file URL is already percent-encoded; escaping its `%` again would name a different file.
  const destination = (isEncoded ? path : path.replaceAll("%", "%25"))
    .replaceAll("#", "%23")
    .replaceAll("?", "%3F");
  // A citation always names a file, but the link heuristic reads an absolute path without an
  // extension as a web link, so mark it. A URL parser would change `\` and drop tabs and newlines.
  if (
    SINGLE_SLASH_POSIX_PATH_PATTERN.test(path) &&
    !FILE_EXTENSION_PATTERN.test(path.slice(path.lastIndexOf("/") + 1))
  ) {
    return `file://${destination.replace(/[\\\t\r\n]/g, (unit) => encodeURIComponent(unit))}`;
  }
  return destination;
}

/** The file link a `:codex-file-citation{path=... line_range_start=...}` directive stands for. */
export function resolveCodexFileCitationLink(
  attributes: CodexFileCitationAttributes | null | undefined,
): CodexFileCitationLink | null {
  const path = attributes?.path?.trim();
  if (!path) return null;

  const lineRangeStart = positiveInteger(attributes?.line_range_start);
  const decodedFileUrl = decodeFileUrl(path);
  const destinationPath = markdownDestinationPath(path, decodedFileUrl !== null);
  return {
    path,
    href:
      lineRangeStart === undefined || destinationPath.includes("#")
        ? destinationPath
        : `${destinationPath}#L${lineRangeStart}`,
    label: citationLabel(decodedFileUrl ?? path),
    ...(lineRangeStart === undefined ? {} : { lineRangeStart }),
  };
}

// Line breaks become entities: a blank line would end the link's paragraph.
function markdownLabel(value: string): string {
  return value
    .replace(/[\\[\]*_`~<&|$^]/g, "\\$&")
    .replaceAll("\r", "&#13;")
    .replaceAll("\n", "&#10;");
}

function markdownDestination(value: string): string {
  return value
    .replaceAll("\\", "%5C")
    .replace(WEB_URL_PATTERN.test(value) ? /&(?=#?[a-z\d]+;)/gi : /&/g, "%26")
    .replaceAll("<", "%3C")
    .replaceAll(">", "%3E")
    .replaceAll("|", "%7C")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
}

export function codexFileCitationMarkdown(citation: CodexFileCitationLink): string {
  return `[${markdownLabel(citation.label)}](<${markdownDestination(citation.href)}>)`;
}
