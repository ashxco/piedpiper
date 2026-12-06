import { describe, expect, it } from "vitest";

import {
  chatMarkdownClipboardPayload,
  serializeRenderedMarkdownFragment,
} from "../markdown-clipboard";

const TABLE_HTML =
  '<table><thead><tr><th>Name</th><th style="text-align: center">Role</th><th style="text-align: right">Score</th></tr></thead>' +
  '<tbody><tr><td>Alice</td><td style="text-align: center">Engineer</td><td style="text-align: right">10</td></tr>' +
  '<tr><td>Bob</td><td style="text-align: center">Designer</td><td style="text-align: right">20</td></tr></tbody></table>';

describe("copying a selection inside a rendered table", () => {
  it.each([
    {
      label: "the full table",
      from: "Name",
      to: "20",
      text: "| Name | Role | Score |\n| --- | :---: | ---: |\n| Alice | Engineer | 10 |\n| Bob | Designer | 20 |",
      cells: 9,
    },
    {
      label: "cells in one row",
      from: "Alice",
      to: "Engineer",
      text: "| Alice | Engineer |\n| --- | :---: |",
      cells: 2,
    },
    {
      label: "a row whose selection stops at the start of the next row",
      from: "Name",
      to: "Alice",
      skipTo: true,
      text: "| Name | Role | Score |\n| --- | :---: | ---: |",
      cells: 3,
    },
    {
      label: "rows whose selection starts at the end of the row before",
      from: "Score",
      skipFrom: true,
      to: "10",
      text: "| Alice | Engineer | 10 |\n| --- | :---: | ---: |",
      cells: 3,
    },
    {
      label: "one cell whose selection stops at the start of the next cell, as plain text",
      from: "Alice",
      to: "Engineer",
      skipTo: true,
      text: "Alice",
      cells: 0,
    },
    {
      label: "an empty cell the selection ends in",
      html: "<table><thead><tr><th>Item</th><th>Note</th></tr></thead><tbody><tr><td>Alpha</td><td></td></tr></tbody></table>",
      from: "Item",
      to: "",
      text: "| Item | Note |\n| --- | --- |\n| Alpha |  |",
      cells: 4,
    },
  ])("copies $label", ({ html = TABLE_HTML, from, skipFrom, to, skipTo, text, cells }) => {
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.append(host);
    const selection = window.getSelection()!;
    try {
      const cellNode = (shown: string) => {
        const cell = [...host.querySelectorAll("th, td")].find(
          (candidate) => candidate.textContent === shown,
        )!;
        return cell.firstChild ?? cell;
      };
      const start = cellNode(from);
      const end = cellNode(to);
      const range = document.createRange();
      range.setStart(start, skipFrom ? start.textContent!.length : 0);
      range.setEnd(end, skipTo ? 0 : end.textContent!.length);
      selection.removeAllRanges();
      selection.addRange(range);

      const payload = chatMarkdownClipboardPayload(selection);
      expect(payload?.text).toBe(text);
      const pasted = new DOMParser().parseFromString(payload!.html, "text/html");
      expect(serializeRenderedMarkdownFragment(pasted.body)).toBe(text);
      expect(pasted.querySelectorAll("table th, table td")).toHaveLength(cells);
    } finally {
      selection.removeAllRanges();
      host.remove();
    }
  });

  it.each([
    { edge: "before", expected: "before" },
    { edge: "after", expected: "after" },
  ])("copies prose $edge inline code without stray backticks", ({ edge, expected }) => {
    const host = document.createElement("div");
    host.innerHTML = "<p>before <code>middle</code> after</p>";
    document.body.append(host);
    const selection = window.getSelection()!;
    try {
      const paragraph = host.querySelector("p")!;
      const code = paragraph.querySelector("code")!.firstChild!;
      const range = document.createRange();
      if (edge === "before") {
        range.setStart(paragraph.firstChild!, 0);
        range.setEnd(code, 0);
      } else {
        range.setStart(code, 6);
        range.setEnd(paragraph.lastChild!, 6);
      }
      selection.removeAllRanges();
      selection.addRange(range);
      expect(chatMarkdownClipboardPayload(selection)?.text).toBe(expected);
    } finally {
      selection.removeAllRanges();
      host.remove();
    }
  });
});
