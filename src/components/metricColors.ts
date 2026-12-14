export const chartColors = {
  volume: '#1d4ed8',
  duration: '#6d28d9',
  grid: '#e2e8f0',
};

const tones = {
  healthy: { fill: '#047857', background: 'bg-emerald-100', text: 'text-emerald-900' },
  warning: { fill: '#b45309', background: 'bg-amber-100', text: 'text-amber-900' },
  critical: { fill: '#b91c1c', background: 'bg-red-100', text: 'text-red-900' },
};

export const exceptionColor = tones.critical.fill;
export const chartTick = { fontSize: 12, fill: '#000000' };

export function percentageStatus(value: number, metric: 'confidence' | 'battery' | 'loss' | 'risk') {
  if (metric === 'loss' || metric === 'risk') {
    const [warning, critical] = metric === 'loss' ? [2, 5] : [45, 70];
    if (value >= critical) return { ...tones.critical, label: 'High' };
    if (value >= warning) return { ...tones.warning, label: 'Moderate' };
    return { ...tones.healthy, label: 'Low' };
  }

  const [warning, healthy] = metric === 'battery' ? [20, 50] : [60, 80];
  if (value >= healthy) return { ...tones.healthy, label: metric === 'battery' ? 'Healthy' : 'High' };
  if (value >= warning) return { ...tones.warning, label: 'Moderate' };
  return { ...tones.critical, label: 'Low' };
}
