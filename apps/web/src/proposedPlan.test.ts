import { describe, expect, it } from "vitest";

import {
  buildCollapsedProposedPlanPreviewMarkdown,
  buildPlanImplementationThreadTitle,
  buildPlanImplementationPrompt,
  buildProposedPlanMarkdownFilename,
  proposedPlanTitle,
  resolvePlanFollowUpSubmission,
  stripDisplayedPlanMarkdown,
} from "./proposedPlan";

describe("proposedPlanTitle", () => {
  it("reads the first markdown heading as the plan title", () => {
    expect(proposedPlanTitle("# Integrate RPC\n\nBody")).toBe("Integrate RPC");
  });

  it("returns null when the plan has no heading", () => {
    expect(proposedPlanTitle("- step 1")).toBeNull();
  });

  it("takes the plan title from headings outside code", () => {
    for (const [open, inner, close] of [
      ["```bash", "~~~", "```"],
      ["~~~bash", "```", "~~~"],
      ["````bash", "```", "````"],
      ["```html", "<!--", "```"],
      ["```md", "``` ", "``` \t"],
      ["```md ", "example", "```"],
    ]) {
      const code = `${open}\n# Back up database\n${inner}\n# Still code\n${close}\n`;
      expect(proposedPlanTitle(`${code}\n## Real Plan Title\n`)).toBe("Real Plan Title");
    }
    expect(proposedPlanTitle("```bash\n# Back up database\n")).toBeNull();
    expect(proposedPlanTitle("\t# Back up database\n\n## Real Plan Title")).toBe("Real Plan Title");
  });

  it("takes the plan title from headings outside HTML comments", () => {
    for (const comment of [
      "<!--\n```ts\n-->",
      "<!--\n# Hidden title\n-->",
      "   <!-- # Hidden -->",
    ]) {
      expect(proposedPlanTitle(`${comment}\n# Release plan`)).toBe("Release plan");
    }
    expect(proposedPlanTitle("<!--\n# Hidden title\n# Release plan")).toBeNull();
  });

  it("skips empty plan headings without reading into the next line", () => {
    for (const [heading, title] of [
      ["#   \r\n###\t\r\n## ###\r\n## Real Title", "Real Title"],
      ["## # #", "#"],
      ["## ###\t###", "###"],
    ]) {
      const markdown = `${heading}\r\n\r\n## Summary\r\n\r\nBody text`;
      expect(proposedPlanTitle(markdown)).toBe(title);
      expect(stripDisplayedPlanMarkdown(markdown)).toBe("Body text");
    }
  });

  it("strips the displayed plan title and summary after leading blank lines", () => {
    const markdown = "\r\n# My Plan\r\n\r\n## Summary\r\n\r\nBody text";
    expect(proposedPlanTitle(markdown)).toBe("My Plan");
    expect(stripDisplayedPlanMarkdown(markdown)).toBe("Body text");
  });

  it("reads the plan title past a leading byte-order mark", () => {
    for (const markdown of [
      "﻿# Rollout\n\nDeploy",
      "﻿   # Rollout\r\n\r\n## Summary\r\n\r\nDeploy",
    ]) {
      expect(proposedPlanTitle(markdown)).toBe("Rollout");
      expect(stripDisplayedPlanMarkdown(markdown)).toBe("Deploy");
    }
    expect(proposedPlanTitle("﻿    # Indented code")).toBeNull();
  });
});

describe("buildPlanImplementationPrompt", () => {
  it("formats the plan exactly like the Codex follow-up handoff prompt", () => {
    expect(buildPlanImplementationPrompt("## Ship it\n\n- step 1\n")).toBe(
      "PLEASE IMPLEMENT THIS PLAN:\n## Ship it\n\n- step 1",
    );
  });
});

describe("buildCollapsedProposedPlanPreviewMarkdown", () => {
  it("drops the redundant title heading and preserves the following markdown lines", () => {
    expect(
      buildCollapsedProposedPlanPreviewMarkdown(
        "# Integrate RPC\n\n## Summary\n\n- step 1\n- step 2",
        {
          maxLines: 4,
        },
      ),
    ).toBe("- step 1\n- step 2");
  });

  it("appends an overflow marker when the preview truncates remaining content", () => {
    expect(
      buildCollapsedProposedPlanPreviewMarkdown("# Integrate RPC\n\n- step 1\n- step 2\n- step 3", {
        maxLines: 2,
      }),
    ).toBe("- step 1\n- step 2\n\n...");
  });

  it("closes a code block the preview cuts through, so the ellipsis stays outside it", () => {
    const plan = [
      "- Step",
      "  ```ts",
      "  const a = 1;",
      "  const b = 2;",
      "  ```",
      "",
      "Done.",
    ].join("\n");
    expect(buildCollapsedProposedPlanPreviewMarkdown(plan, { maxLines: 3 })).toBe(
      ["- Step", "  ```ts", "  const a = 1;", "  ```", "", "..."].join("\n"),
    );
  });

  it("keeps trailing spaces in retained code and hard-break lines", () => {
    const plan = [
      "# Release plan",
      "",
      "```python",
      'value = """keep  ',
      'this"""',
      "```",
      "",
      "First line  ",
      "Second line",
      ...Array.from({ length: 21 }, (_, index) => `Step ${index + 1}`),
    ].join("\n");
    const displayedLines = stripDisplayedPlanMarkdown(plan).split("\n");
    expect(buildCollapsedProposedPlanPreviewMarkdown(plan, { maxLines: 10 })).toBe(
      [...displayedLines.slice(0, 11), "", "..."].join("\n"),
    );
  });

  it("closes a cut tilde fence whose opener ends in a Unicode line separator", () => {
    const plan = ["~~~python ", "a = 1", "b = 2", "~~~"].join("\n");
    expect(buildCollapsedProposedPlanPreviewMarkdown(plan, { maxLines: 2 })).toBe(
      ["~~~python ", "a = 1", "~~~", "", "..."].join("\n"),
    );
  });

  it("adds no fence when every code block ends inside the preview, inline code included", () => {
    const plan = ["~~~~", "```", "~~~~", "", "```npm i```", "Next", "More"].join("\n");
    expect(buildCollapsedProposedPlanPreviewMarkdown(plan, { maxLines: 5 })).toBe(
      ["~~~~", "```", "~~~~", "", "```npm i```", "Next", "", "..."].join("\n"),
    );
  });
});

describe("stripDisplayedPlanMarkdown", () => {
  it("drops the leading title heading from displayed plan markdown", () => {
    expect(stripDisplayedPlanMarkdown("# Integrate RPC\n\n## Summary\n\n- step 1\n")).toBe(
      "- step 1",
    );
  });

  it("preserves non-summary headings after dropping the title heading", () => {
    expect(stripDisplayedPlanMarkdown("# Integrate RPC\n\n## Scope\n\n- step 1\n")).toBe(
      "## Scope\n\n- step 1",
    );
  });

  it("keeps markdown without a title and skips leading blank lines", () => {
    expect(stripDisplayedPlanMarkdown("\n\n- step 1\r\n- step 2")).toBe("- step 1\n- step 2");
    expect(stripDisplayedPlanMarkdown("## Summary\n\n\n- step 1")).toBe("- step 1");
    expect(stripDisplayedPlanMarkdown("# Only title")).toBe("");
    expect(stripDisplayedPlanMarkdown("")).toBe("");
  });

  it("strips the prefix of a large plan in linear time", () => {
    const body = Array.from({ length: 50_000 }, (_, index) => `- step ${index}`).join("\n");
    const blank = "\n".repeat(50_000);
    const started = performance.now();
    expect(stripDisplayedPlanMarkdown(`# Title\n${blank}## Summary\n${blank}${body}`)).toBe(body);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("resolvePlanFollowUpSubmission", () => {
  it("switches to default mode when implementing the ready plan without extra text", () => {
    expect(
      resolvePlanFollowUpSubmission({
        draftText: "   ",
        planMarkdown: "## Ship it\n\n- step 1\n",
      }),
    ).toEqual({
      text: "PLEASE IMPLEMENT THIS PLAN:\n## Ship it\n\n- step 1",
      interactionMode: "default",
    });
  });

  it("stays in plan mode when the user adds a follow-up prompt", () => {
    expect(
      resolvePlanFollowUpSubmission({
        draftText: "Refine step 2 first",
        planMarkdown: "## Ship it\n\n- step 1\n",
      }),
    ).toEqual({
      text: "Refine step 2 first",
      interactionMode: "plan",
    });
  });
});

describe("buildPlanImplementationThreadTitle", () => {
  it("uses the plan heading when building the implementation thread title", () => {
    expect(buildPlanImplementationThreadTitle("# Integrate RPC\n\nBody")).toBe(
      "Implement Integrate RPC",
    );
  });

  it("falls back when the plan has no markdown heading", () => {
    expect(buildPlanImplementationThreadTitle("- step 1")).toBe("Implement plan");
  });
});

describe("buildProposedPlanMarkdownFilename", () => {
  it("preserves Unicode titles within the filename byte limit", () => {
    expect(buildProposedPlanMarkdownFilename("# Cafe\u0301 計画")).toBe("café-計画.md");
    expect(buildProposedPlanMarkdownFilename("# " + "計".repeat(100))).toBe(
      "計".repeat(80) + ".md",
    );
  });
  it("derives a stable markdown filename from the plan heading", () => {
    expect(buildProposedPlanMarkdownFilename("# Integrate Effect RPC Into Server App")).toBe(
      "integrate-effect-rpc-into-server-app.md",
    );
  });

  it("falls back to a generic filename when the plan has no heading", () => {
    expect(buildProposedPlanMarkdownFilename("- step 1")).toBe("plan.md");
  });
});
