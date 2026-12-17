export type StatusPart = { label: string; value: number; tone: string };

export function statusSegments(parts: StatusPart[], total?: number) {
  if (!total || total < 0) return [];
  const segments = parts.filter(p => p.value > 0).map(({ value, tone }) => ({ value, tone }));
  const remaining = total - segments.reduce((sum, p) => sum + p.value, 0);
  if (remaining > 0) segments.push({ value: remaining, tone: 'healthy' });
  return segments;
}

export function share(value: number, total?: number) {
  return total && total > 0 ? (value / total * 100).toFixed(1) + '%' : '—';
}
