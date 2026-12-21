export const deviceTypeLabels = {
  reader: 'UHF RFID reader',
  gateway: 'BLE gateway',
  anchor: 'AoA anchor',
};

export type DeviceKind = keyof typeof deviceTypeLabels;

export function deviceLabel(
  kind: DeviceKind,
  device: { id: string; zone_id: string | null },
  zones: readonly { id: string; name: string }[],
  includeId = false,
): string {
  const live = (kind === 'reader' && device.id.startsWith('RDR-GW-')) ||
    (kind === 'gateway' && device.id.startsWith('GW-LIVE-'));
  const type = (live ? 'Live ' : '') + deviceTypeLabels[kind];
  const zone = zones.find((entry) => entry.id === device.zone_id)?.name;
  if (!zone) return type + ' · ' + device.id;
  return type + ' · ' + zone + (includeId ? ' (' + device.id + ')' : '');
}
