/**
 * Which forecast to show for a post. For a sent post it's the last one made
 * before it went out (else the first), so actuals are compared with what
 * Surge said beforehand; otherwise the latest.
 */
export function shownForecast<F extends { createdAt: Date }>(
  oldestFirst: readonly F[],
  sentAt: Date | null,
): F | undefined {
  if (sentAt) return oldestFirst.filter((f) => f.createdAt <= sentAt).at(-1) ?? oldestFirst[0];
  return oldestFirst.at(-1);
}
