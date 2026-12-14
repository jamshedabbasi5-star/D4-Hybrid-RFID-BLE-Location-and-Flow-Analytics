import { percentageStatus } from './metricColors';

export function PercentageBadge({ value, metric, digits = 0, blackText = false }: {
  value: number | null | undefined;
  metric: Parameters<typeof percentageStatus>[1];
  digits?: number;
  blackText?: boolean;
}) {
  if (value == null || !Number.isFinite(value)) return <span>—</span>;

  const rounded = value.toFixed(digits);
  const status = percentageStatus(Number(rounded), metric);
  return <span className={'inline-block whitespace-nowrap rounded-md px-2 py-0.5 font-semibold tabular-nums ' + status.background + ' ' + (blackText ? 'text-black' : status.text)}>
    {rounded}% <span className="font-medium">· {status.label}</span>
  </span>;
}
