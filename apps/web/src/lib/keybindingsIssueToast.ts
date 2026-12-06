import { type ServerConfigIssue } from "@piedpiper/contracts";

export type KeybindingsToastDecision =
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "success" };

export interface KeybindingsToastGate {
  /**
   * `reloaded` is true for a keybindings file reload, which always gets a toast. Every other
   * config update (connection snapshots included) only reports the file's current state: it warns
   * once per distinct problem and never announces success, since each reconnect sends a snapshot.
   */
  readonly decide: (input: {
    readonly reloaded: boolean;
    readonly issues: ReadonlyArray<ServerConfigIssue>;
  }) => KeybindingsToastDecision | null;
}

export function createKeybindingsToastGate(): KeybindingsToastGate {
  let lastInvalidMessage: string | null = null;
  return {
    decide: ({ reloaded, issues }) => {
      const issue = issues.find((entry) => entry.kind.startsWith("keybindings."));
      const alreadyWarned = issue !== undefined && issue.message === lastInvalidMessage;
      lastInvalidMessage = issue?.message ?? null;
      if (!reloaded && (!issue || alreadyWarned)) return null;
      return issue ? { kind: "invalid", message: issue.message } : { kind: "success" };
    },
  };
}
