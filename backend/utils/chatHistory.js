// #48: the chat history sent to Ask AutoResolve: only well-formed recent turns.
const MAX_TURNS = 10;
const MAX_TURN_TEXT = 1500;

// Keeps only well-formed recent turns, trimmed to size.
const cleanHistory = (history) =>
  (Array.isArray(history) ? history : [])
    .filter(
      (turn) =>
        turn &&
        ["user", "assistant"].includes(turn.role) &&
        typeof turn.text === "string" &&
        turn.text.trim()
    )
    .slice(-MAX_TURNS)
    .map((turn) => ({ role: turn.role, text: turn.text.trim().slice(0, MAX_TURN_TEXT) }));

module.exports = { cleanHistory, MAX_TURNS, MAX_TURN_TEXT };
