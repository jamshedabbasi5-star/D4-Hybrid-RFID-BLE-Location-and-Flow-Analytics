import { observationTime } from '../fusion/quality.js';
import crypto from 'node:crypto';
import { db } from '../db.js';
import type { DataSource } from '../types.js';

export interface RfidObservationInput {
  reader_id: string;
  antenna_id: string;
  epc: string;
  rssi: number;
  phase_rad?: number | null;
  doppler_hz?: number | null;
  observed_at: string;
  data_source: DataSource;
  is_simulated: boolean;
  raw_payload: Record<string, unknown>;
}

export interface BleObservationInput {
  gateway_id: string;
  beacon_id: string;
  rssi: number;
  packet_count?: number | null;
  battery_pct?: number | null;
  accel_x?: number | null;
  accel_y?: number | null;
  accel_z?: number | null;
  temp_c?: number | null;
  humidity_pct?: number | null;
  observed_at: string;
  data_source: DataSource;
  is_simulated: boolean;
  raw_payload: Record<string, unknown>;
}

export interface AoaMeasurementInput {
  anchor_id: string;
  beacon_id: string;
  azimuth_deg: number;
  elevation_deg: number;
  calc_x?: number | null;
  calc_y?: number | null;
  confidence: number;
  covariance?: number[][] | null;
  observed_at: string;
  data_source: DataSource;
  is_simulated: boolean;
  raw_payload: Record<string, unknown>;
}

export interface IRfidReaderAdapter {
  readonly vendor: string;
  readonly protocol: 'LLRP' | 'REST_SDK' | 'SIMULATED_LLRP';
  normalizePayload(raw: Record<string, unknown>, dataSource: DataSource, isSimulated: boolean): RfidObservationInput;
}

export interface IBleGatewayAdapter {
  readonly vendor: string;
  readonly protocol: 'MQTT' | 'HTTP' | 'SIMULATED';
  normalizePayload(raw: Record<string, unknown>, dataSource: DataSource, isSimulated: boolean): BleObservationInput;
}

export interface IAoaAdapter {
  readonly vendor: string;
  normalizePayload(raw: Record<string, unknown>, dataSource: DataSource, isSimulated: boolean): AoaMeasurementInput;
}

// Generic LLRP / EPC Gen2 RAIN RFID adapter (supports optional phase & Doppler)
export class LlrpRfidAdapter implements IRfidReaderAdapter {
  readonly vendor = 'Generic LLRP / RAIN RFID';
  readonly protocol = 'LLRP' as const;

  normalizePayload(raw: Record<string, unknown>, dataSource: DataSource, isSimulated: boolean): RfidObservationInput {
    const readerId = String(raw.reader_id ?? raw.ReaderID ?? '');
    const antennaId = String(raw.antenna_id ?? raw.AntennaID ?? `${readerId}-ANT1`);
    const epc = String(raw.epc ?? raw.EPC96 ?? '').toUpperCase().trim();
    const rssi = Number(raw.rssi ?? raw.PeakRSSI ?? -65);
    const observedAt = String(raw.observed_at ?? raw.FirstSeenTimestampUTC ?? new Date().toISOString());

    return {
      reader_id: readerId,
      antenna_id: antennaId,
      epc,
      rssi: Math.max(-105, Math.min(-15, rssi)),
      phase_rad: raw.phase_rad !== undefined && raw.phase_rad !== null ? Number(raw.phase_rad) : null,
      doppler_hz: raw.doppler_hz !== undefined && raw.doppler_hz !== null ? Number(raw.doppler_hz) : null,
      observed_at: observedAt,
      data_source: dataSource,
      is_simulated: isSimulated,
      raw_payload: raw,
    };
  }
}

// Generic BLE Gateway Adapter (MQTT & HTTP webhook compatible)
export class GenericBleGatewayAdapter implements IBleGatewayAdapter {
  readonly vendor = 'Cassia / Rigado / Generic BLE';
  readonly protocol = 'MQTT' as const;

  normalizePayload(raw: Record<string, unknown>, dataSource: DataSource, isSimulated: boolean): BleObservationInput {
    const gatewayId = String(raw.gateway_id ?? raw.gw_mac ?? '');
    const beaconId = String(raw.beacon_id ?? raw.mac ?? '').trim();
    const rssi = Number(raw.rssi ?? -70);
    const observedAt = String(raw.observed_at ?? raw.timestamp ?? new Date().toISOString());

    return {
      gateway_id: gatewayId,
      beacon_id: beaconId,
      rssi: Math.max(-110, Math.min(-20, rssi)),
      packet_count: raw.packet_count !== undefined && raw.packet_count !== null ? Number(raw.packet_count) : null,
      battery_pct: raw.battery_pct !== undefined && raw.battery_pct !== null ? Number(raw.battery_pct) : null,
      accel_x: raw.accel_x !== undefined && raw.accel_x !== null ? Number(raw.accel_x) : null,
      accel_y: raw.accel_y !== undefined && raw.accel_y !== null ? Number(raw.accel_y) : null,
      accel_z: raw.accel_z !== undefined && raw.accel_z !== null ? Number(raw.accel_z) : null,
      temp_c: raw.temp_c !== undefined && raw.temp_c !== null ? Number(raw.temp_c) : null,
      humidity_pct: raw.humidity_pct !== undefined && raw.humidity_pct !== null ? Number(raw.humidity_pct) : null,
      observed_at: observedAt,
      data_source: dataSource,
      is_simulated: isSimulated,
      raw_payload: raw,
    };
  }
}

// Specialized BLE AoA CTE Adapter (azimuth/elevation + optional calculated coordinates + covariance)
export class BleAoaCteAdapter implements IAoaAdapter {
  readonly vendor = 'u-blox / Silicon Labs CTE AoA';

  normalizePayload(raw: Record<string, unknown>, dataSource: DataSource, isSimulated: boolean): AoaMeasurementInput {
    const anchorId = String(raw.anchor_id ?? '');
    const beaconId = String(raw.beacon_id ?? '');
    const azimuth = Number(raw.azimuth_deg ?? 0);
    const elevation = Number(raw.elevation_deg ?? 0);
    if (!anchorId || !beaconId || Number.isNaN(azimuth) || Number.isNaN(elevation)) {
      throw new Error('Invalid AoA CTE payload: anchor_id, beacon_id, azimuth_deg, elevation_deg are required.');
    }
    return {
      anchor_id: anchorId,
      beacon_id: beaconId,
      azimuth_deg: azimuth,
      elevation_deg: elevation,
      calc_x: raw.calc_x !== undefined && raw.calc_x !== null ? Number(raw.calc_x) : null,
      calc_y: raw.calc_y !== undefined && raw.calc_y !== null ? Number(raw.calc_y) : null,
      confidence: Math.max(0, Math.min(1, Number(raw.confidence ?? 0.8))),
      covariance: Array.isArray(raw.covariance) ? (raw.covariance as number[][]) : null,
      observed_at: String(raw.observed_at ?? new Date().toISOString()),
      data_source: dataSource,
      is_simulated: isSimulated,
      raw_payload: raw,
    };
  }
}

export const llrpAdapter = new LlrpRfidAdapter();
export const bleAdapter = new GenericBleGatewayAdapter();
export const aoaAdapter = new BleAoaCteAdapter();

// In-memory dedup cache for high-rate RFID reads (1.5 second suppression per reader+antenna+epc)
const recentRfidReads = new Map<string, number>();

export function makeIdempotencyKey(parts: string[]): string {
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

export function ingestRfidObservation(input: RfidObservationInput): { deduplicated: boolean; eventId: string | null } {
  input.observed_at = observationTime(input.observed_at, input.reader_id, input.is_simulated);
  if (input.is_simulated !== (input.data_source === 'SIMULATOR')) throw new Error('Inconsistent observation source');
  if (!input.reader_id || !input.epc || !Number.isFinite(input.rssi)) {
    throw new Error('RFID observation requires reader_id and epc');
  }

  const reader = db.prepare('SELECT id, zone_id, status FROM rfid_readers WHERE id = ?').get(input.reader_id) as
    | { id: string; zone_id: string; status: string }
    | undefined;
  if (!reader) {
    throw new Error(`Unregistered RFID reader: ${input.reader_id}`);
  }
  if (reader.status === 'OFFLINE' || reader.status === 'SIMULATED_OFFLINE') {
    throw new Error(`RFID reader ${input.reader_id} is ${reader.status}; rejecting read`);
  }

  const tsMs = Date.parse(input.observed_at) || Date.now();
  const dedupKey = `${input.data_source}:${input.reader_id}:${input.antenna_id}:${input.epc}`;
  const lastSeen = recentRfidReads.get(dedupKey);
  if (lastSeen && Math.abs(tsMs - lastSeen) < 1200) {
    return { deduplicated: true, eventId: null };
  }
  recentRfidReads.set(dedupKey, tsMs);

  const now = new Date().toISOString();
  const idempKey = makeIdempotencyKey(['RFID', input.data_source, input.reader_id, input.antenna_id, input.epc, input.observed_at]);
  const obsId = `RFID-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  try {
    db.prepare(
      `INSERT INTO rfid_raw_observations (id, idempotency_key, reader_id, antenna_id, epc, rssi, phase_rad, doppler_hz, observed_at, ingested_at, data_source, is_simulated, raw_payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      obsId,
      idempKey,
      input.reader_id,
      input.antenna_id,
      input.epc,
      input.rssi,
      input.phase_rad ?? null,
      input.doppler_hz ?? null,
      input.observed_at,
      now,
      input.data_source,
      input.is_simulated ? 1 : 0,
      JSON.stringify(input.raw_payload)
    );
  } catch {
    return { deduplicated: true, eventId: null };
  }

  // Update antenna stats & reader heartbeat
  db.prepare('UPDATE rfid_readers SET last_heartbeat = ? WHERE id = ?').run(now, input.reader_id);
  db.prepare('UPDATE rfid_antennas SET read_count = read_count + 1 WHERE id = ?').run(input.antenna_id);

  // Canonical event
  const evtId = `EVT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    `INSERT OR IGNORE INTO canonical_events (id, idempotency_key, event_type, source_id, subject_id, zone_id, x, y, rssi, event_ts, ingested_at, data_source, is_simulated, payload_json)
     VALUES (?, ?, 'RFID_READ', ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`
  ).run(
    evtId,
    idempKey,
    input.reader_id,
    input.epc,
    reader.zone_id,
    input.rssi,
    input.observed_at,
    now,
    input.data_source,
    input.is_simulated ? 1 : 0,
    JSON.stringify({ antenna_id: input.antenna_id, phase_rad: input.phase_rad, doppler_hz: input.doppler_hz })
  );

  // Preserve delayed history for reporting without rewinding current inventory.
  if (Date.now()-Date.parse(input.observed_at)>30000) return {deduplicated:false,eventId:evtId};
  const item = db
    .prepare(`SELECT id, expected_bin_id, expected_zone_id, associated_asset_id, status, observed_zone_id
      FROM inventory_items WHERE epc=? AND data_source=? AND (last_seen < ? OR last_reader_id IS NULL)
        AND warehouse_id=(SELECT warehouse_id FROM rfid_readers WHERE id=?)`)
    .get(input.epc, input.data_source, input.observed_at, input.reader_id) as
    | { id: string; expected_bin_id: string; expected_zone_id: string; associated_asset_id: string | null; status:string; observed_zone_id:string|null }
    | undefined;

  if (item) {
    const antenna = db.prepare('SELECT rack_id, zone_id FROM rfid_antennas WHERE id = ? AND reader_id=?').get(input.antenna_id,input.reader_id) as
      | { rack_id: string | null; zone_id: string }
      | undefined;
    const obsZone = antenna?.zone_id ?? reader.zone_id;
    let obsBinId: string | null = null;
    if (antenna?.rack_id) {
      const bins = db.prepare('SELECT id FROM storage_bins WHERE rack_id=? LIMIT 2').all(antenna.rack_id);
      if (bins.length===1) obsBinId=String(bins[0].id);
    }
    const newStatus = item.associated_asset_id ? 'IN_TRANSIT'
      : item.status==='DELIVERED' && item.observed_zone_id===obsZone ? 'DELIVERED'
      : obsZone===item.expected_zone_id ? 'IN_EXPECTED_BIN' : 'MISPLACED';

    db.prepare(
      `UPDATE inventory_items
       SET observed_zone_id = ?, observed_bin_id = ?, last_rssi = ?, last_reader_id = ?, last_antenna_id = ?, last_seen = ?, status = ?
       WHERE id = ?`
    ).run(obsZone, obsBinId, input.rssi, input.reader_id, input.antenna_id, input.observed_at, newStatus, item.id);
  }

  return { deduplicated: false, eventId: evtId };
}

export function ingestBleObservation(input: BleObservationInput): { deduplicated: boolean; eventId: string | null } {
  if (!input.gateway_id || !input.beacon_id) {
    throw new Error('BLE observation requires gateway_id and beacon_id');
  }

  input.observed_at = observationTime(input.observed_at, input.gateway_id, input.is_simulated);
  if (input.is_simulated !== (input.data_source === 'SIMULATOR')) throw new Error('Inconsistent observation source');
  if (!Number.isFinite(input.rssi)) throw new Error('Invalid BLE signal strength');
  const gw = db.prepare('SELECT id, zone_id, status FROM ble_gateways WHERE id = ?').get(input.gateway_id) as
    | { id: string; zone_id: string; status: string }
    | undefined;
  if (!gw) {
    throw new Error(`Unregistered BLE gateway: ${input.gateway_id}`);
  }
  if (gw.status === 'OFFLINE') {
    throw new Error(`BLE gateway ${input.gateway_id} is OFFLINE; rejecting observation`);
  }

  const now = new Date().toISOString();
  const idempKey = makeIdempotencyKey(['BLE', input.data_source, input.gateway_id, input.beacon_id, input.observed_at]);
  const obsId = `BLE-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  try {
    db.prepare(
      `INSERT INTO ble_raw_observations (id, idempotency_key, gateway_id, beacon_id, rssi, packet_count, battery_pct, accel_x, accel_y, accel_z, temp_c, humidity_pct, observed_at, ingested_at, data_source, is_simulated, raw_payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      obsId,
      idempKey,
      input.gateway_id,
      input.beacon_id,
      input.rssi,
      input.packet_count ?? null,
      input.battery_pct ?? null,
      input.accel_x ?? null,
      input.accel_y ?? null,
      input.accel_z ?? null,
      input.temp_c ?? null,
      input.humidity_pct ?? null,
      input.observed_at,
      now,
      input.data_source,
      input.is_simulated ? 1 : 0,
      JSON.stringify(input.raw_payload)
    );
  } catch {
    return { deduplicated: true, eventId: null };
  }

  db.prepare('UPDATE ble_gateways SET last_seen = ? WHERE id = ?').run(now, input.gateway_id);

  if (input.battery_pct !== null && input.battery_pct !== undefined) {
    const bStatus = input.battery_pct < 20 ? 'LOW_BATTERY' : 'ACTIVE';
    db.prepare('UPDATE ble_beacons SET battery_pct = ?, last_rssi = ?, last_seen = ?, status = ? WHERE id = ?').run(
      input.battery_pct,
      input.rssi,
      input.observed_at,
      bStatus,
      input.beacon_id
    );
  } else {
    db.prepare('UPDATE ble_beacons SET last_rssi = ?, last_seen = ? WHERE id = ?').run(input.rssi, input.observed_at, input.beacon_id);
  }

  const evtId = `EVT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    `INSERT OR IGNORE INTO canonical_events (id, idempotency_key, event_type, source_id, subject_id, zone_id, x, y, rssi, event_ts, ingested_at, data_source, is_simulated, payload_json)
     VALUES (?, ?, 'BLE_ADV', ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`
  ).run(
    evtId,
    idempKey,
    input.gateway_id,
    input.beacon_id,
    gw.zone_id,
    input.rssi,
    input.observed_at,
    now,
    input.data_source,
    input.is_simulated ? 1 : 0,
    JSON.stringify({
      battery_pct: input.battery_pct,
      accel: input.accel_x !== null ? [input.accel_x, input.accel_y, input.accel_z] : null,
      temp_c: input.temp_c,
    })
  );

  return { deduplicated: false, eventId: evtId };
}

export function ingestAoaMeasurement(input: AoaMeasurementInput): { deduplicated: boolean; eventId: string | null } {
  input.observed_at = observationTime(input.observed_at, input.anchor_id, input.is_simulated);
  if (input.is_simulated !== (input.data_source === 'SIMULATOR')) throw new Error('Inconsistent observation source');
  if (![input.azimuth_deg,input.elevation_deg,input.confidence,input.calc_x ?? 0,input.calc_y ?? 0].every(Number.isFinite))
    throw new Error('Invalid AoA measurements');
  const anchor = db.prepare('SELECT id, zone_id, status, calibrated FROM aoa_anchors WHERE id = ?').get(input.anchor_id) as
    | { id: string; zone_id: string; status: string; calibrated: number }
    | undefined;
  if (!anchor) {
    throw new Error(`Unregistered AoA anchor: ${input.anchor_id}`);
  }
  if (anchor.status === 'OFFLINE') {
    throw new Error(`AoA anchor ${input.anchor_id} is OFFLINE`);
  }

  const now = new Date().toISOString();
  const idempKey = makeIdempotencyKey(['AOA', input.data_source, input.anchor_id, input.beacon_id, input.observed_at]);
  const obsId = `AOA-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  try {
    db.prepare(
      `INSERT INTO aoa_measurements (id, idempotency_key, anchor_id, beacon_id, azimuth_deg, elevation_deg, calc_x, calc_y, confidence, covariance_json, observed_at, ingested_at, data_source, is_simulated, raw_payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      obsId,
      idempKey,
      input.anchor_id,
      input.beacon_id,
      input.azimuth_deg,
      input.elevation_deg,
      input.calc_x ?? null,
      input.calc_y ?? null,
      input.confidence,
      input.covariance ? JSON.stringify(input.covariance) : null,
      input.observed_at,
      now,
      input.data_source,
      input.is_simulated ? 1 : 0,
      JSON.stringify(input.raw_payload)
    );
  } catch {
    return { deduplicated: true, eventId: null };
  }

  db.prepare('UPDATE aoa_anchors SET last_seen = ? WHERE id = ?').run(now, input.anchor_id);

  const evtId = `EVT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    `INSERT OR IGNORE INTO canonical_events (id, idempotency_key, event_type, source_id, subject_id, zone_id, x, y, rssi, event_ts, ingested_at, data_source, is_simulated, payload_json)
     VALUES (?, ?, 'AOA_MEASUREMENT', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`
  ).run(
    evtId,
    idempKey,
    input.anchor_id,
    input.beacon_id,
    anchor.zone_id,
    input.calc_x ?? null,
    input.calc_y ?? null,
    input.observed_at,
    now,
    input.data_source,
    input.is_simulated ? 1 : 0,
    JSON.stringify({ azimuth_deg: input.azimuth_deg, elevation_deg: input.elevation_deg, confidence: input.confidence })
  );

  return { deduplicated: false, eventId: evtId };
}
