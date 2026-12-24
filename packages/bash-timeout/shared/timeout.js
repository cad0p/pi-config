// The one rule every half applies: a bash command without a timeout gets this one, an explicit timeout always wins,
// and the tool's description says so. Plain ESM, no imports: each host loads it as shipped.

export const DEFAULT_TIMEOUT_SECONDS = 120;

/** The host's own description of its bash tool, with the default named so the model knows it. */
export function describe(description) {
  return `${description} (default timeout: ${DEFAULT_TIMEOUT_SECONDS}s when omitted)`;
}

/** The call's arguments with the default filled in. A new object: the arguments belong to the call. */
export function withDefault(params) {
  return { ...params, timeout: params.timeout ?? DEFAULT_TIMEOUT_SECONDS };
}
