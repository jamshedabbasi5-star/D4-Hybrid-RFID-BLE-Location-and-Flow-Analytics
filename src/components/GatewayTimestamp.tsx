const gatewayTimeFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
});

export function GatewayTimestamp({ value, empty = '—' }: { value: string | number | null; empty?: string }) {
  const timestamp = typeof value === 'string' ? Date.parse(value) : value;
  if (timestamp == null || !Number.isFinite(timestamp)) return <>{empty}</>;

  const iso = new Date(timestamp).toISOString();
  return <time className="tabular-nums" dateTime={iso} title={iso}>{gatewayTimeFormat.format(timestamp)}</time>;
}
