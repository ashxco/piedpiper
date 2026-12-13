// Turns rendered chat Markdown (DOM) back into Markdown source for copying.
import { markdownImageCopy } from "./markdown-images";
import { inlineMarkdownMarker, wrapInlineCode, wrapInlineMarker } from "./markdown-inline-markers";

const SKIPPED_TAGS = new Set(["BUTTON", "INPUT", "SCRIPT", "STYLE", "TEMPLATE"]);
const SKIPPED_CLASS_NAMES = ["select-none", "sr-only"];
const SANITIZED_HTML_SELECTOR = [
  "button",
  "input",
  "script",
  "style",
  "svg",
  '[aria-hidden="true"]',
  ...SKIPPED_CLASS_NAMES.map((className) => `.${className}`),
].join(", ");

const DETAILS_SELECTOR = "[data-markdown-details]";
const DETAILS_SUMMARY_SELECTOR = "[data-markdown-details-summary]";
const DETAILS_CONTENT_SELECTOR = "[data-markdown-details-content]";

export interface MarkdownClipboardPayload {
  text: string;
  html: string;
}

function isSkippedElement(element: Element): boolean {
  if (SKIPPED_TAGS.has(element.tagName) || element.localName === "svg") return true;
  if (element.getAttribute("aria-hidden") === "true") return true;
  return SKIPPED_CLASS_NAMES.some((className) => element.classList.contains(className));
}

// Highlighter spans or newlines identify block code even when its pre wrapper was not copied.
function isBlockCodeElement(element: Element, content: string): boolean {
  if (content.includes("\n")) return true;
  for (const child of element.childNodes) {
    if (child.nodeType === Node.ELEMENT_NODE && (child as Element).classList.contains("line")) {
      return true;
    }
  }
  return false;
}

function codeFenceFor(code: string): string {
  const longestRun = [...(code.match(/`{3,}/g) ?? [])].reduce(
    (max, run) => Math.max(max, run.length),
    0,
  );
  return "`".repeat(Math.max(3, longestRun + 1));
}

export function serializeCodeBlockToMarkdown(source: string, language: string | null): string {
  const code = source.replace(/\n$/, "");
  const fence = codeFenceFor(code);
  return `${fence}${language ?? ""}\n${code}\n${fence}\n\n`;
}

// Brackets copied code so tidyMarkdown leaves its whitespace alone. Code is copied as shown,
// without fences, so a command copied along with prose still pastes into a shell; DOM text
// from rendered markdown carries no NUL.
const CODE_BOUNDARY = "\u0000";

function verbatimBlock(code: string): string {
  return `${CODE_BOUNDARY}${code}${CODE_BOUNDARY}\n\n`;
}

// Odd parts are code and keep their markers, so outer passes still skip them.
function outsideCode(markdown: string, tidy: (prose: string) => string): string {
  return markdown
    .split(CODE_BOUNDARY)
    .map((part, index) =>
      index % 2 === 1 ? `${CODE_BOUNDARY}${part}${CODE_BOUNDARY}` : tidy(part),
    )
    .join("");
}

// Shiki replaces the original <code class="language-*">, so the code block wrapper carries it.
function resolveCodeBlockLanguage(pre: Element): string | null {
  const declared =
    pre.closest("[data-language]")?.getAttribute("data-language") ??
    /(?:^|\s)language-(\S+)/.exec(pre.querySelector("code")?.className ?? "")?.[1] ??
    null;
  return declared && declared !== "text" ? declared : null;
}

// Set for one synchronous serialization: a quote into the composer keeps code fenced, so the
// agent can tell code from prose, while the clipboard copies code as shown.
let fenceCodeBlocks = false;

function serializeCodeBlock(pre: Element): string {
  const source = pre.textContent ?? "";
  if (!fenceCodeBlocks) return verbatimBlock(source.replace(/\n$/, ""));
  return verbatimBlock(
    serializeCodeBlockToMarkdown(source, resolveCodeBlockLanguage(pre)).replace(/\n+$/, ""),
  );
}

function serializeTableCell(cell: Element): string {
  return serializeChildren(cell, true).replace(/\n+/g, " ").trim();
}

function tableSeparatorFor(headerCells: Element[]): string {
  const markers = headerCells.map((cell) => {
    const align = (cell as HTMLElement).style?.textAlign || cell.getAttribute("align") || "";
    if (align === "center") return ":---:";
    if (align === "right") return "---:";
    return "---";
  });
  return `| ${markers.join(" | ")} |`;
}

// Footers render after the body even when the source puts them first.
function tableRows(table: Element): Element[] {
  return [
    ...table.querySelectorAll(":scope > thead > tr, :scope > tbody > tr, :scope > tr"),
    ...table.querySelectorAll(":scope > tfoot > tr"),
  ];
}

function tableRowCells(row: Element): Element[] {
  return [...row.children].filter((cell) => cell.tagName === "TH" || cell.tagName === "TD");
}

function serializeTable(table: Element): string {
  const rows = tableRows(table);
  if (rows.length === 0) return "";
  const lines: string[] = [];
  let emittedSeparator = false;
  for (const row of rows) {
    const cells = tableRowCells(row);
    if (cells.length === 0) continue;
    lines.push(`| ${cells.map((cell) => serializeTableCell(cell)).join(" | ")} |`);
    if (!emittedSeparator) {
      lines.push(tableSeparatorFor(cells));
      emittedSeparator = true;
    }
  }
  return `${lines.join("\n")}\n\n`;
}

function serializeListItem(
  item: Element,
  ordered: boolean,
  index: number,
  inTableCell: boolean,
): string {
  const checkbox = item.querySelector(
    ':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]',
  );
  const task = checkbox ? `[${(checkbox as HTMLInputElement).checked ? "x" : " "}] ` : "";
  const bullet = ordered ? `${index}. ` : "- ";
  const marker = `${bullet}${task}`;
  let content = outsideCode(serializeChildren(item, inTableCell), (prose) =>
    prose.replace(/\n{3,}/g, "\n\n"),
  ).trim();
  if (!item.querySelector(":scope > p")) {
    content = outsideCode(content, (prose) => prose.replace(/\n{2,}/g, "\n"));
  }
  // Continuations align after the bullet; task boxes belong to the item text.
  const continuationIndent = " ".repeat(bullet.length);
  const [first = "", ...rest] = content.split("\n");
  return [
    `${marker}${first}`,
    ...rest.map((line) => (line.length > 0 ? `${continuationIndent}${line}` : line)),
  ].join("\n");
}

/** A list's items with the numbers an ordered list shows: from `start`, reset by each `value`. */
function numberedListItems(list: Element): { item: Element; number: number }[] {
  const start = Number.parseInt(list.getAttribute("start") ?? "1", 10);
  let next = Number.isNaN(start) ? 1 : start;
  return [...list.children]
    .filter((child) => child.tagName === "LI")
    .map((item) => {
      const value = Number.parseInt(item.getAttribute("value") ?? "", 10);
      if (!Number.isNaN(value)) next = value;
      return { item, number: next++ };
    });
}

function serializeList(list: Element, ordered: boolean, inTableCell: boolean): string {
  const items = numberedListItems(list);
  if (items.length === 0) return "";
  // CommonMark markers stop at nine digits and only the first sets the numbering, so items
  // counted on from a valid marker stay at the limit instead of turning into paragraph text.
  let cap = Infinity;
  return `${items
    .map(({ item, number }, index) => {
      if (index === 0 || item.hasAttribute("value")) {
        cap = number <= 999_999_999 ? 999_999_999 : Infinity;
        return serializeListItem(item, ordered, number, inTableCell);
      }
      return serializeListItem(item, ordered, Math.min(number, cap), inTableCell);
    })
    .join("\n")}\n\n`;
}

function serializeBlockquote(quote: Element, inTableCell: boolean): string {
  const content = outsideCode(serializeChildren(quote, inTableCell), (prose) =>
    prose.replace(/\n{3,}/g, "\n\n"),
  ).trim();
  if (!content) return "";
  const quoted = content
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
  return `${quoted}\n\n`;
}

// An alert renders as a labelled note, not a quote; the marker brings the label back on paste.
function serializeAlert(alert: Element, kind: string, inTableCell: boolean): string {
  const quoted = serializeBlockquote(alert, inTableCell);
  const marker = `> [!${kind.toUpperCase()}]`;
  return quoted ? `${marker}\n${quoted}` : `${marker}\n\n`;
}

// The body exists only while open, so a closed block copies as the label the reader can see.
function serializeDetails(details: Element, inTableCell: boolean): string {
  const summary = details.querySelector(DETAILS_SUMMARY_SELECTOR);
  const content = details.querySelector(DETAILS_CONTENT_SELECTOR);
  const label = summary ? serializeChildren(summary, inTableCell).trim() : "";
  const body = content ? serializeChildren(content, inTableCell).trim() : "";
  if (!summary) return `${body}\n\n`;
  if (!content) return `${label}\n\n`;
  return `<details open>\n<summary>${label}</summary>\n\n${body}\n\n</details>\n\n`;
}

function normalizedUrl(value: string): string | null {
  try {
    return new URL(value).href;
  } catch {
    return null;
  }
}

// A bare web address links again on paste when it reaches the same destination and does not end
// in punctuation that GFM autolinking trims.
function sameWebUrl(label: string, href: string): boolean {
  if (!/^https?:\/\/[^\s\p{C}<>`"\\]+(?<![?!.,:*_~';)])$/iu.test(label)) return false;
  const shown = normalizedUrl(label);
  return shown !== null && shown === normalizedUrl(href);
}

function autolinksBare(label: string, href: string): boolean {
  return /^https?:/i.test(href) ? sameWebUrl(label, href) : label === href;
}

// Markdown reads `&name;` in a destination as a character reference.
const CHARACTER_REFERENCE = /&(?=#?[A-Za-z0-9]+;)/g;

function serializeAnchor(anchor: Element, inTableCell: boolean): string {
  const content = serializeChildren(anchor, inTableCell);
  const href = anchor.getAttribute("href") ?? "";
  if (!/^(?:https?:\/\/|mailto:)/i.test(href)) return content;
  const label = content.trim();
  if (!label) return content;
  const destination = escapeTablePipes(
    href.replace(/[\\()]/g, "\\$&").replace(CHARACTER_REFERENCE, "&amp;"),
    inTableCell,
  );
  // Markdown keeps spaces inside a label, so a padded link pastes back as it rendered.
  if (label !== content) return `[${content}](${destination})`;
  // The label arrives with its cell pipes escaped; compare what the reader saw.
  const shown = inTableCell ? label.replaceAll("\\|", "|") : label;
  const literalReference = href.search(CHARACTER_REFERENCE) !== -1;
  if (!literalReference && autolinksBare(shown, href)) return label;
  // GFM autolinks a bare address only when it fits this shape.
  if (href === `mailto:${shown}` && /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+(?<=[a-zA-Z])$/.test(shown))
    return label;
  return `[${label}](${destination})`;
}

// GFM splits a table row at every unescaped pipe.
function escapeTablePipes(text: string, inTableCell: boolean): string {
  return inTableCell ? text.replaceAll("|", "\\|") : text;
}

// Compact HTML can put a block immediately after inline text, even in lists and quotes.
const LINE_START_TAGS = new Set([
  "ARTICLE",
  "DIV",
  "SECTION",
  "BLOCKQUOTE",
  "DD",
  "DL",
  "DT",
  "HR",
  "OL",
  "P",
  "PRE",
  "TABLE",
  "UL",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
]);

function serializeChildren(node: Node, inTableCell = false): string {
  let out = "";
  for (const child of node.childNodes) {
    const next = serializeNode(child, inTableCell);
    if (next && out && !out.endsWith("\n") && LINE_START_TAGS.has(child.nodeName)) out += "\n\n";
    // Text ending in an unescaped `!` would turn a following link into an image.
    if (next.startsWith("[") && out.endsWith("!")) {
      let backslashes = 0;
      while (out[out.length - 2 - backslashes] === "\\") backslashes += 1;
      if (backslashes % 2 === 0) out = `${out.slice(0, -1)}\\!`;
    }
    out += next;
  }
  return out;
}

function serializeNode(node: Node, inTableCell = false): string {
  if (node.nodeType === Node.TEXT_NODE) {
    let text = node.textContent ?? "";
    // A <br> already wrote the line ending that follows it.
    if (node.previousSibling?.nodeName === "BR") text = text.replace(/^\n/, "");
    if (text.includes("\n") && text.trim().length === 0) return "\n";
    return escapeTablePipes(text, inTableCell);
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const element = node as Element;
  // Rendered widgets (file chips, diagrams) declare the Markdown they stand for.
  const markdownCopy = element.getAttribute("data-markdown-copy");
  if (markdownCopy !== null) {
    // A diagram copies as its fenced source, which is code too.
    if (element.hasAttribute("data-markdown-diagram-source")) {
      return verbatimBlock(escapeTablePipes(markdownCopy.trimEnd(), inTableCell));
    }
    return escapeTablePipes(markdownCopy, inTableCell);
  }
  if (isSkippedElement(element)) return "";
  if (element.getAttribute("data-markdown-details") !== null) {
    return serializeDetails(element, inTableCell);
  }
  const alertKind = element.getAttribute("data-alert");
  if (alertKind !== null) return serializeAlert(element, alertKind, inTableCell);

  const headingLevel = /^H([1-6])$/.exec(element.tagName)?.[1];
  if (headingLevel) {
    // An ATX heading is one line, and a trailing run of # would read as its closing sequence.
    const content = serializeChildren(element, inTableCell)
      .trim()
      .replace(/[ \t]*\n[ \t]*/g, " ")
      .replace(/(^|[ \t])(#+)$/, "$1\\$2");
    return `${"#".repeat(Number(headingLevel))} ${content}\n\n`;
  }

  const inlineMarker = inlineMarkdownMarker(element.tagName);
  if (inlineMarker) return wrapInlineMarker(serializeChildren(element, inTableCell), inlineMarker);

  switch (element.tagName) {
    case "BR":
      // A cell is one source line, so only the tag keeps its line break.
      return inTableCell ? "<br>" : "\n";
    case "HR":
      return "---\n\n";
    case "P":
      return `${serializeChildren(element, inTableCell).trim()}\n\n`;
    case "PRE":
      return escapeTablePipes(serializeCodeBlock(element), inTableCell);
    case "CODE": {
      const content = escapeTablePipes(element.textContent ?? "", inTableCell);
      // A selection that stops at the edge of inline code clones it empty.
      if (!content) return "";
      return isBlockCodeElement(element, content) ? content : wrapInlineCode(content);
    }
    case "A":
      return serializeAnchor(element, inTableCell);
    case "IMG": {
      // A selection inside an image's wrapper loses its data-markdown-copy, and src holds the token.
      const source = element.getAttribute("data-markdown-image-source");
      if (source !== null) {
        return escapeTablePipes(
          markdownImageCopy(element.getAttribute("alt") ?? "", source),
          inTableCell,
        );
      }
      const alt = escapeTablePipes(element.getAttribute("alt") ?? "", inTableCell);
      const src = escapeTablePipes(element.getAttribute("src") ?? "", inTableCell);
      return alt && src ? `![${alt}](${src})` : "";
    }
    case "UL":
      return serializeList(element, false, inTableCell);
    case "OL":
      return serializeList(element, true, inTableCell);
    case "BLOCKQUOTE":
      return serializeBlockquote(element, inTableCell);
    case "TABLE":
      return escapeTablePipes(serializeTable(element), inTableCell);
    case "DL":
    case "DIV":
    case "SECTION":
    case "ARTICLE": {
      const content = serializeChildren(element, inTableCell);
      return content && !content.endsWith("\n") ? `${content}\n` : content;
    }
    default:
      return serializeChildren(element, inTableCell);
  }
}

interface SoleCodeBlockScan {
  pre: Element | null;
  other: boolean;
}

function scanForSoleCodeBlock(node: Node, scan: SoleCodeBlockScan): void {
  for (const child of node.childNodes) {
    if (scan.other) return;
    if (child.nodeType === Node.TEXT_NODE) {
      if ((child.textContent ?? "").trim().length > 0) scan.other = true;
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const element = child as Element;
    // Explicit markdown still counts on skipped tags such as file-chip buttons.
    const markdownCopy = element.getAttribute("data-markdown-copy");
    if (markdownCopy !== null) {
      if (markdownCopy.trim().length > 0) scan.other = true;
      continue;
    }
    if (isSkippedElement(element)) continue;
    if (element.tagName === "PRE") {
      if (scan.pre) scan.other = true;
      else scan.pre = element;
      continue;
    }
    if (element.tagName === "IMG" || element.tagName === "HR") {
      scan.other = true;
      continue;
    }
    if (element.tagName === "LI") {
      const preBeforeItem = scan.pre;
      scanForSoleCodeBlock(element, scan);
      if (!scan.other && scan.pre === preBeforeItem) scan.other = true;
      continue;
    }
    scanForSoleCodeBlock(element, scan);
  }
}

// Selecting a block's final newline pulls in its closing pre even when only code was highlighted.
function soleCodeBlock(container: Node): Element | null {
  const scan: SoleCodeBlockScan = { pre: null, other: false };
  scanForSoleCodeBlock(container, scan);
  return scan.other ? null : scan.pre;
}

function tidyMarkdown(markdown: string): string {
  // Odd parts are code, kept verbatim, so a selection that starts or ends inside
  // code keeps that code's leading and trailing whitespace.
  const parts = markdown.split(CODE_BOUNDARY);
  const last = parts.length - 1;
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      let prose = part.replace(/[ \t]+(?=\n)/g, "").replace(/\n{3,}/g, "\n\n");
      if (index === 0) prose = prose.trimStart();
      if (index === last) prose = prose.trimEnd();
      return prose;
    })
    .join("");
}

export interface MarkdownSerializationOptions {
  /** Fence code blocks with their language instead of copying the code as shown. */
  readonly fenceCode?: boolean;
}

export function serializeRenderedMarkdownFragment(
  container: Node,
  options: MarkdownSerializationOptions = {},
): string {
  const codeBlock = soleCodeBlock(container);
  if (codeBlock) return (codeBlock.textContent ?? "").replace(/\n$/, "");
  fenceCodeBlocks = options.fenceCode === true;
  try {
    return tidyMarkdown(serializeChildren(container));
  } finally {
    fenceCodeBlocks = false;
  }
}

export function serializeTableElementToMarkdown(table: Element): string {
  // Raw HTML can put a pre in a cell; with no tidy pass here, drop its markers.
  return serializeTable(table).replaceAll(CODE_BOUNDARY, "").trim();
}

// The wrapper ChatMarkdownMath puts on every formula; it holds the TeX in data-markdown-copy.
const MATH_SELECTOR = "[data-markdown-math]";

function mathCopySource(wrapper: Element): string {
  return wrapper.getAttribute("data-markdown-copy")?.trim() ?? "";
}

const CSV_BLOCK_TAGS = new Set([...LINE_START_TAGS, "LI", "TR", "TH", "TD"]);

function collectCsvCellText(node: Node, parts: string[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    parts.push(node.textContent ?? "");
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const element = node as Element;
  if (element.hasAttribute("data-markdown-math")) {
    parts.push(mathCopySource(element));
    return;
  }
  // A widget that declares its Markdown (a file chip button) still shows its label.
  if (!element.hasAttribute("data-markdown-copy") && isSkippedElement(element)) return;
  if (element.tagName === "BR") {
    parts.push(" ");
    return;
  }
  // csvCell collapses the spaces that keep words on either side of a block edge apart.
  const block = CSV_BLOCK_TAGS.has(element.tagName);
  if (block) parts.push(" ");
  for (const child of element.childNodes) collectCsvCellText(child, parts);
  if (block) parts.push(" ");
}

/** A cell's text on one line, with each formula as its TeX instead of KaTeX's glyphs. */
function csvCellText(cell: Element): string {
  const parts: string[] = [];
  for (const child of cell.childNodes) collectCsvCellText(child, parts);
  return parts.join("");
}

function csvCell(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return /[",\n]/.test(normalized) ? `"${normalized.replaceAll('"', '""')}"` : normalized;
}

export function serializeTableElementToCsv(table: Element): string {
  const lines: string[] = [];
  for (const row of tableRows(table)) {
    const cells = tableRowCells(row);
    if (cells.length === 0) continue;
    lines.push(cells.map((cell) => csvCell(csvCellText(cell))).join(","));
  }
  return lines.join("\n");
}

function codeSourceElement(source: string): Element {
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  code.textContent = source.trim();
  pre.appendChild(code);
  return pre;
}

function mathSourceElement(wrapper: Element): Element {
  if (wrapper.getAttribute("data-markdown-math") === "display") {
    return codeSourceElement(mathCopySource(wrapper));
  }
  const code = document.createElement("code");
  code.textContent = mathCopySource(wrapper);
  return code;
}

// Inner blocks first, since moving an outer block's content would otherwise skip them.
function restoreDetailsElements(container: Element): void {
  for (const block of [...container.querySelectorAll(DETAILS_SELECTOR)].toReversed()) {
    const trigger = block.querySelector(DETAILS_SUMMARY_SELECTOR);
    const content = block.querySelector(DETAILS_CONTENT_SELECTOR);
    if (!trigger) {
      block.replaceWith(...(content?.childNodes ?? []));
      continue;
    }
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.append(...(trigger.querySelector("span")?.childNodes ?? []));
    // The body exists only while open, so having one means the reader saw it open.
    details.open = content !== null;
    details.append(summary, ...(content?.childNodes ?? []));
    block.replaceWith(details);
  }
}

// An alert is a labelled note here; elsewhere it is a quote, with the label that the note drew.
function restoreAlertElements(container: Element): void {
  for (const alert of [...container.querySelectorAll("[data-alert]")].toReversed()) {
    const kind = alert.getAttribute("data-alert") ?? "";
    const strong = document.createElement("strong");
    strong.textContent = `${kind.charAt(0).toUpperCase()}${kind.slice(1)}`;
    const label = document.createElement("p");
    label.append(strong);
    const quote = document.createElement("blockquote");
    const dir = alert.getAttribute("dir");
    if (dir) quote.setAttribute("dir", dir);
    quote.append(label, ...alert.childNodes);
    alert.replaceWith(quote);
  }
}

function sanitizedHtmlFrom(container: Element): string {
  restoreDetailsElements(container);
  restoreAlertElements(container);
  // A workspace image's URL holds the auth token, which must not reach the clipboard.
  for (const image of container.querySelectorAll("img[data-markdown-image-source]")) {
    image.setAttribute("src", image.getAttribute("data-markdown-image-source") ?? "");
    image.removeAttribute("data-markdown-image-source");
  }
  for (const wrapper of container.querySelectorAll(MATH_SELECTOR)) {
    wrapper.replaceWith(mathSourceElement(wrapper));
  }
  for (const diagram of container.querySelectorAll("[data-markdown-diagram-source]")) {
    const source = diagram.getAttribute("data-markdown-diagram-source");
    if (source !== null) diagram.replaceChildren(codeSourceElement(source));
  }
  // A tooltip trigger's generated id, slot and state mean nothing outside the app.
  for (const trigger of container.querySelectorAll('[data-slot="tooltip-trigger"]')) {
    for (const name of trigger.getAttributeNames()) {
      if (name === "id" || (name.startsWith("data-") && name !== "data-markdown-copy")) {
        trigger.removeAttribute(name);
      }
    }
  }
  for (const node of container.querySelectorAll(SANITIZED_HTML_SELECTOR)) {
    // File chips are buttons; keep their label but drop the decorative icon.
    if (node.closest("[data-markdown-copy]") && !node.matches('svg, [aria-hidden="true"]')) {
      continue;
    }
    node.remove();
  }
  return `<meta charset="utf-8">${container.innerHTML}`;
}

/** A list cloned from a later item would renumber from its start; restart it at the shown number. */
function keepStartListNumbers(range: Range, container: Element): void {
  // The start's ancestors below the common ancestor clone as the fragment's first-child chain.
  const chain: Node[] = [];
  for (
    let node: Node | null = range.startContainer;
    node && node !== range.commonAncestorContainer;
    node = node.parentNode
  ) {
    chain.unshift(node);
  }
  let clone: Node | null = container;
  for (const [depth, source] of chain.entries()) {
    clone = clone?.firstChild ?? null;
    if (!(clone instanceof Element) || !(source instanceof Element) || source.tagName !== "OL")
      continue;
    const firstCopied = chain[depth + 1] ?? source.childNodes[range.startOffset];
    if (!firstCopied) continue;
    const shown = numberedListItems(source).find(
      ({ item }) =>
        item === firstCopied ||
        firstCopied.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const cloned = numberedListItems(clone)[0];
    if (shown && cloned && shown.number !== cloned.number) {
      clone.setAttribute("start", String(shown.number));
    }
  }
}

const TABLE_CONTAINERS = new Set(["TABLE", "THEAD", "TBODY", "TFOOT", "TR"]);

/** The table tags around a selection made within one table, innermost first; they are not cloned. */
function enclosingTableWrappers(node: Node): Element[] {
  const wrappers: Element[] = [];
  for (
    let current = node instanceof Element ? node : null;
    current;
    current = current.parentElement
  ) {
    if (!TABLE_CONTAINERS.has(current.tagName)) return [];
    wrappers.push(current);
    if (current.tagName === "TABLE") return wrappers;
  }
  return [];
}

function hasTableContent(element: Element): boolean {
  return (
    Boolean(element.textContent?.trim()) ||
    element.querySelector("img, [data-markdown-copy], input") !== null
  );
}

function tableCellOf(node: Node, table: Element): Element | null {
  const element = node instanceof Element ? node : node.parentElement;
  const cell = element?.closest("th, td") ?? null;
  return cell && cell.closest("table") === table ? cell : null;
}

/** Puts back the table tags around rows or cells cloned from within one table. */
function restoreTableWrappers(range: Range, container: Element): void {
  const wrappers = enclosingTableWrappers(range.commonAncestorContainer);
  const table = wrappers.at(-1);
  if (!table) return;
  for (const wrapper of wrappers) {
    const copy = wrapper.cloneNode(false) as Element;
    copy.append(...container.childNodes);
    container.replaceChildren(copy);
  }
  const clonedTable = container.firstElementChild;
  if (!clonedTable) return;
  const ownCells = () =>
    [...clonedTable.querySelectorAll("th, td")].filter(
      (cell) => cell.closest("table") === clonedTable,
    );
  // A selection that only touches the edge of a filled cell clones that cell empty.
  const dropEmptyEdge = (source: Element | null, clone: Element | undefined) => {
    if (!source || !clone || !hasTableContent(source) || hasTableContent(clone)) return;
    let emptied: Element | null = clone.parentElement;
    clone.remove();
    // The row and section that held only that cell go with it.
    while (emptied && emptied !== clonedTable && emptied.children.length === 0) {
      const parent: Element | null = emptied.parentElement;
      emptied.remove();
      emptied = parent;
    }
  };
  dropEmptyEdge(tableCellOf(range.startContainer, table), ownCells()[0]);
  dropEmptyEdge(tableCellOf(range.endContainer, table), ownCells().at(-1));
  // One cell is its text, not a one-cell table.
  const cells = ownCells();
  if (cells.length === 0) container.replaceChildren();
  else if (cells.length === 1) container.replaceChildren(...cells[0]!.childNodes);
}

/** Markdown (text/plain) and cleaned HTML (text/html) for the current selection, or null. */
export function chatMarkdownClipboardPayload(
  selection: Selection,
  options: MarkdownSerializationOptions = {},
): MarkdownClipboardPayload | null {
  const texts: string[] = [];
  const htmls: string[] = [];
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index);
    if (range.collapsed) continue;
    const container = document.createElement("div");
    container.appendChild(range.cloneContents());
    keepStartListNumbers(range, container);
    restoreTableWrappers(range, container);
    const ancestor = range.commonAncestorContainer;
    const ancestorElement =
      ancestor.nodeType === Node.ELEMENT_NODE ? (ancestor as Element) : ancestor.parentElement;
    const diagramSource = ancestorElement
      ?.closest("[data-markdown-diagram-source]")
      ?.getAttribute("data-markdown-diagram-source");
    // A range inside a formula clones only KaTeX's glyphs, not the wrapper holding the TeX.
    const math = ancestorElement?.closest(MATH_SELECTOR);
    if (math) {
      const text = mathCopySource(math);
      if (!text) continue;
      texts.push(text);
      htmls.push(`<meta charset="utf-8">${mathSourceElement(math).outerHTML}`);
      continue;
    }
    if (diagramSource != null) {
      const text = diagramSource.trim();
      if (!text) continue;
      texts.push(text);
      container.replaceChildren(codeSourceElement(diagramSource));
      htmls.push(sanitizedHtmlFrom(container));
      continue;
    }
    if (ancestorElement?.closest("pre")) {
      const text = range.toString();
      if (text) {
        texts.push(text);
        htmls.push(sanitizedHtmlFrom(container));
      }
      continue;
    }
    const text = serializeRenderedMarkdownFragment(container, options);
    if (!text) continue;
    texts.push(text);
    htmls.push(sanitizedHtmlFrom(container));
  }
  if (texts.length === 0) return null;
  return { text: texts.join("\n\n"), html: htmls.join("") };
}
