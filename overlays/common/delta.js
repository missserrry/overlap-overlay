// Signed racing time delta. Round the magnitude first, then apply the original
// sign only when the rounded magnitude is nonzero. A displayed tie is neutral.
export function formatDelta(value, decimals = 3) {
  const digits = [1, 2, 3].includes(decimals) ? decimals : 3;
  if (!Number.isFinite(value)) return { text: '–', tone: '' };
  const scale = 10 ** digits, scaled = Math.abs(value) * scale;
  if (!Number.isFinite(scaled)) return { text: '–', tone: '' };
  // Compensate for decimal tie representation (e.g. 1.005 * 100).
  const magnitude = Math.round(scaled + Math.max(1, scaled) * Number.EPSILON) / scale;
  if (!magnitude) return { text: magnitude.toFixed(digits), tone: '' };
  return { text: (value < 0 ? '-' : '+') + magnitude.toFixed(digits), tone: value < 0 ? 'fast' : 'slow' };
}
