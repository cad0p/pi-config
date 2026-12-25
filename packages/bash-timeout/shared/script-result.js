// What a code mode script is told about a command that was stopped or a file that was cut, in the pi CLI's own form.
//
// pi-durable hands a script a tool's value, or the message of its error. Two things never reach it that the pi CLI
// gives: what a command had printed when its time ran out, and the line that says a read is only a part of the file. The
// agent then takes half a file for the whole one. Plain ESM, no imports: each host loads it as shipped.

const textOf = (output) => (Array.isArray(output) ? output.flatMap((item) => (item?.type === "text" ? [item.text] : [])).join("\n") : "");

/** A command's error with what it had printed, or undefined when there is nothing to add. */
function stopped(result) {
  const printed = textOf(result.output);
  const diagnostics = result.diagnostics ?? [];
  const at = diagnostics.findIndex((note) => note.severity === "error" && note.code === "tool_error");
  if (printed === "" || at === -1) return undefined;
  const whole = diagnostics.find((note) => note.code === "full_output");
  const lines = printed.replace(/\n$/, "").split("\n").length;
  const note = whole === undefined ? [] : [`[Showing the last ${lines} lines. ${whole.message}]`];
  const message = [printed, ...note, diagnostics[at].message].join("\n\n");
  return { ...result, diagnostics: diagnostics.with(at, { ...diagnostics[at], message }) };
}

/** A file's text with the line that says where it was cut, or undefined when it is whole. */
function cut(result) {
  const notes = (result.diagnostics ?? []).filter((note) => note.severity !== "error").map((note) => note.message);
  if (typeof result.structuredOutput !== "string" || notes.length === 0) return undefined;
  return { ...result, structuredOutput: `${result.structuredOutput}\n\n[${notes.join(" ")}]` };
}

/** The result a script should get for this call, or undefined to leave it as it is. */
export function scriptResult(name, result) {
  if (name === "bash") return result.isError === true && result.structuredOutput === undefined ? stopped(result) : undefined;
  return name === "read" && result.isError !== true ? cut(result) : undefined;
}
