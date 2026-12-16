// Estimate a run's ascent and descent in the displayed page coordinates.
export function textBounds(item, viewport) {
  const [a, b, c, d, x, y] = item.transform;
  const scaleX = Math.hypot(a, b) || 1, scaleY = Math.hypot(c, d) || 1;
  const corners = [];
  for (const along of [0, item.width]) for (const up of [-0.25 * item.height, item.height]) {
    corners.push(viewport.convertToViewportPoint(x + a / scaleX * along + c / scaleY * up,
      y + b / scaleX * along + d / scaleY * up));
  }
  return { left: Math.min(...corners.map(p => p[0])), top: Math.min(...corners.map(p => p[1])),
    right: Math.max(...corners.map(p => p[0])), bottom: Math.max(...corners.map(p => p[1])) };
}
