// How long a provider asks to wait, from the text of its error: "Your limit will reset in 16 seconds", "Please retry in
// 52.03s". The rule of the pi CLI's patch agent/patches/pi/0007, which has to carry its own copy because it edits pi's
// built files; the test keeps the two the same. Plain ESM, no imports: each host loads it as shipped.

export const HINT = /\b(?:resets?|retry|try again) in ~?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)\b/i;

/** pi's own ceiling for one wait (retry.maxAgentDelayMs): a longer one can't be waited out by retrying. */
export const LONGEST_WAIT_MS = 60_000;

/** The wait an error's text asks for, in milliseconds, or undefined when it names none. */
export function hintMs(text) {
  const found = HINT.exec(text ?? "");
  if (found === null) return undefined;
  const unit = found[2].toLowerCase();
  const ms = unit.startsWith("ms") || unit.startsWith("milli") ? 1 : unit.startsWith("h") ? 3_600_000 : unit.startsWith("m") ? 60_000 : 1000;
  return Math.ceil(Number(found[1]) * ms);
}
