/**
 * Combine abort signals. Empty input returns undefined; a single live
 * signal is returned as-is; two or more are combined with AbortSignal.any.
 *
 * @param {...AbortSignal|null|undefined} signals
 * @returns {AbortSignal|undefined}
 */
export function combineAbortSignals(...signals) {
  const live = signals.filter((signal) => signal && typeof signal === "object");
  if (!live.length) return undefined;
  if (live.length === 1) return live[0];
  return AbortSignal.any(live);
}
