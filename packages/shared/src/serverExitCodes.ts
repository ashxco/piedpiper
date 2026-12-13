/** A running server already owns the state directory; restarting right away cannot succeed. */
export const SERVER_EXIT_CODE_STATE_DIR_OWNED = 78;

/** Retrying the same build cannot open a database with incompatible migrations. */
export const SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE = 79;
