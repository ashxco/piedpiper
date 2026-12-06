import { isImeComposingKeyboardEvent } from "../../lib/imeComposition";

/**
 * A fresh Escape closes settings unless a control handled it or an IME is cancelling a composition.
 * A held Escape repeats, and the press that closed a nested menu or cleared the search must not go on.
 */
export function isSettingsCloseKey(
  event: Pick<KeyboardEvent, "defaultPrevented" | "key" | "isComposing" | "keyCode" | "repeat">,
): boolean {
  return (
    event.key === "Escape" &&
    !event.repeat &&
    !event.defaultPrevented &&
    !isImeComposingKeyboardEvent(event)
  );
}
