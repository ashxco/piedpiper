import { describe, expect, it } from "vitest";

import { guardDomAgainstPageTranslation } from "./pageTranslationGuard";

// Just enough of a DOM node to throw the way a browser does for a child that is not its own.
class FakeNode {
  parentNode: FakeNode | null = null;
  readonly children: FakeNode[] = [];

  constructor(readonly name: string) {}

  removeChild(child: FakeNode): FakeNode {
    const index = this.children.indexOf(child);
    if (index === -1) throw new Error("NotFoundError");
    this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }

  insertBefore(node: FakeNode, reference: FakeNode | null): FakeNode {
    const index = reference === null ? this.children.length : this.children.indexOf(reference);
    if (index === -1) throw new Error("NotFoundError");
    this.children.splice(index, 0, node);
    node.parentNode = this;
    return node;
  }
}

function makeGuardedTree() {
  class GuardedNode extends FakeNode {}
  guardDomAgainstPageTranslation(
    GuardedNode.prototype as unknown as Pick<Node, "removeChild" | "insertBefore">,
  );
  const parent = new GuardedNode("div");
  const kept = parent.insertBefore(new GuardedNode("kept"), null);
  // What the translator leaves behind: a text node React still holds, no longer in the tree.
  const replaced = new GuardedNode("replaced");
  return { GuardedNode, parent, kept, replaced };
}

const names = (node: FakeNode) => node.children.map((child) => child.name);

describe("guardDomAgainstPageTranslation", () => {
  it("ignores the removal of a child the translator already detached", () => {
    const { parent, kept, replaced } = makeGuardedTree();

    expect(parent.removeChild(replaced)).toBe(replaced);
    expect(names(parent)).toEqual(["kept"]);
    expect(parent.removeChild(kept)).toBe(kept);
    expect(names(parent)).toEqual([]);
  });

  it("appends when the anchor was replaced, and still inserts before a live anchor", () => {
    const { GuardedNode, parent, kept, replaced } = makeGuardedTree();

    parent.insertBefore(new GuardedNode("appended"), replaced);
    parent.insertBefore(new GuardedNode("first"), kept);
    expect(names(parent)).toEqual(["first", "kept", "appended"]);
  });
});
