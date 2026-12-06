/**
 * The composer's placeholder. Kept short, because the prompt shares one row with the
 * "+" menu, model picker and send button, and a long one would wrap on a phone.
 */
export function resolveComposerPlaceholder(input: {
  /** An approval is pending: a message declines it and redirects the agent. */
  awaitingApproval: boolean;
  /** A proposed plan is waiting for feedback or implementation. */
  planFollowUp: boolean;
  /** The thread has sent its first message, so the next one is a follow-up. */
  threadStarted: boolean;
}): string {
  if (input.awaitingApproval) return "Decline and redirect the agent";
  if (input.planFollowUp) return "Refine the plan, or leave blank to implement";
  return input.threadStarted ? "Ask for follow-up changes" : "Ask anything";
}
