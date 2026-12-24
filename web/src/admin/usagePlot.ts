type ChartRange = { from_ms: number; to_ms: number; bucket_ms: number; inclusiveEnd?: boolean };

/** API points are sparse, epoch-aligned bucket starts. Only search includes the end instant. */
export function chartBuckets({ from_ms: from, to_ms: to, bucket_ms: step, inclusiveEnd }: ChartRange) {
  const first = Math.floor(from / step) * step;
  const last = inclusiveEnd ? to : to - 1;
  const count = Math.floor((last - first) / step) + 1;
  const start = (index: number) => Math.max(from, first + index * step);
  const end = (index: number) => Math.min(to, first + (index + 1) * step);
  const position = (index: number) => count === 1 ? 0.5 : (start(index) - from) / (to - from);
  function indexAt(fraction: number) {
    const offset = from - first + fraction * (to - from);
    return Math.max(0, Math.min(count - 1, Math.floor(offset / step)));
  }
  function values(points: { at_ms: number; value: number }[]) {
    const result = new Float64Array(count);
    for (const point of points) {
      const index = (point.at_ms - first) / step;
      if (index >= 0 && index < count) result[index] = point.value;
    }
    return result;
  }
  return { count, start, end, position, indexAt, values };
}
