import { describe, expect, it } from "vitest";

import {
  deriveLocalBranchNameFromRemoteRef,
  flattenTemporaryWorktreeBranchName,
  foldRefSearchText,
  isTemporaryWorktreeBranch,
  sanitizeBranchFragment,
} from "./git";

describe("deriveLocalBranchNameFromRemoteRef", () => {
  it("cuts at the first slash when the remote name is unknown", () => {
    expect(deriveLocalBranchNameFromRemoteRef("team/origin/feature")).toBe("origin/feature");
  });

  it("strips the whole remote name when it is known", () => {
    expect(deriveLocalBranchNameFromRemoteRef("team/origin/feature", "team/origin")).toBe(
      "feature",
    );
  });
});

describe("foldRefSearchText", () => {
  it("folds a final sigma so a lowercased prefix still matches the longer name", () => {
    expect(foldRefSearchText("feature/ΟΣ")).toBe("feature/οσ");
    expect(foldRefSearchText("feature/ΟΣΑ")).toContain(foldRefSearchText("feature/ΟΣ"));
  });
});

describe("sanitizeBranchFragment", () => {
  it("transliterates accented letters instead of replacing them with dashes", () => {
    expect(sanitizeBranchFragment("Réparer le café")).toBe("reparer-le-cafe");
    expect(sanitizeBranchFragment("Ünïcödé naïve")).toBe("unicode-naive");
  });

  it("keeps words with letters that have no Unicode decomposition whole", () => {
    expect(sanitizeBranchFragment("Größe der Straße korrigieren")).toBe(
      "grosse-der-strasse-korrigieren",
    );
    expect(sanitizeBranchFragment("GROẞ")).toBe("gross");
    expect(sanitizeBranchFragment("fix/Đặt tên")).toBe("fix/dat-ten");
    expect(sanitizeBranchFragment("Napraw błąd w żółtym przycisku")).toBe(
      "napraw-blad-w-zoltym-przycisku",
    );
    expect(sanitizeBranchFragment("Øl på Þingvellir ı")).toBe("ol-pa-thingvellir-i");
  });
});

describe("temporary worktree branches", () => {
  it("recognizes nested and flattened placeholder names", () => {
    expect(isTemporaryWorktreeBranch("piedpiper/0123abcd")).toBe(true);
    expect(isTemporaryWorktreeBranch("piedpiper-0123abcd")).toBe(true);
    expect(isTemporaryWorktreeBranch("piedpiper/fix-login")).toBe(false);
    expect(isTemporaryWorktreeBranch("piedpiper-0123abcd/x")).toBe(false);
  });

  it("flattens a placeholder name to its sibling", () => {
    const flattened = flattenTemporaryWorktreeBranchName("piedpiper/0123abcd");
    expect(flattened).toBe("piedpiper-0123abcd");
    expect(isTemporaryWorktreeBranch(flattened)).toBe(true);
  });
});
