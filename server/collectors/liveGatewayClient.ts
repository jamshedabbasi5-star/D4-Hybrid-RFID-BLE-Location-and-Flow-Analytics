import { db } from '../db.js';
import { reconcileInventoryAndAssociations, runSensorFusionForAsset } from '../fusion/fusionEngine.js';
import { isDeterministicFallbackMode } from '../ai/mlEngine.js';
import {
  ingestBleObservation,
  ingestRfidObservation,
  type BleObservationInput,
  type RfidObservationInput,
} from './adapters.js';

export type GatewayEndpointKey = 'uhfrfid_latest' | 'uhfrfid_history' | 'ble_latest' | 'ble_history';

export const LIVE_GATEWAY_ENDPOINTS: Record<GatewayEndpointKey, { label: string; kind: 'UHF_RFID' | 'BLE'; mode: 'LATEST' | 'HISTORY'; url: string }> = {
  uhfrfid_latest: {
    label: 'UHF RFID Telemetry (Latest)',
    kind: 'UHF_RFID',
    mode: 'LATEST',
    url: 'https://gateway.apertureventurestudio.com/api/v1/gateway/uhfrfid/telemetry/latest',
  },
  uhfrfid_history: {
    label: 'UHF RFID Telemetry (History)',
    kind: 'UHF_RFID',
    mode: 'HISTORY',
    url: 'https://gateway.apertureventurestudio.com/api/v1/gateway/uhfrfid/telemetry/history',
  },
  ble_latest: {
    label: 'BLE Telemetry (Latest)',
    kind: 'BLE',
    mode: 'LATEST',
    url: 'https://gateway.apertureventurestudio.com/api/v1/gateway/ble/telemetry/latest',
  },
  ble_history: {
    label: 'BLE Telemetry (History)',
    kind: 'BLE',
    mode: 'HISTORY',
    url: 'https://gateway.apertureventurestudio.com/api/v1/gateway/ble/telemetry/history',
  },
};

export interface LiveUhfRawRecord {
  ant?: number;
  count?: number;
  customcode?: string;
  epc?: string;
  rssi?: number;
  serialno?: string;
  timestamp?: string;
}

export interface LiveBleObjRecord {
  type?: number;
  dmac?: string;
  rssi?: number;
  time?: string;
  data1?: string;
  uuid?: string;
  majorID?: number;
  minorID?: number;
  refpower?: number;
  vbatt?: number;
  temp?: number;
  advCnt?: number;
  secCnt?: number;
}

export interface NormalizedLiveUhfItem {
  reader_id: string;
  antenna_id: string;
  serialno: string;
  ant: number;
  epc: string;
  epc_scheme: string;
  rssi_dbm: number;
  raw_rssi: number;
  signal_quality: 'Excellent' | 'Good' | 'Fair' | 'Weak';
  count: number;
  customcode: string;
  observed_at: string;
  observed_at_source: 'device' | 'fallback';
  received_at: string | null;
  ingested: boolean;
  deduplicated: boolean;
}

export interface NormalizedLiveBleItem {
  gateway_id: string;
  gmac: string;
  beacon_id: string;
  dmac: string;
  frame_type: number;
  frame_label: string;
  rssi_dbm: number;
  signal_quality: 'Excellent' | 'Good' | 'Fair' | 'Weak';
  vbatt_mv: number | null;
  battery_pct: number | null;
  temp_c: number | null;
  adv_cnt: number | null;
  major_id: number | null;
  minor_id: number | null;
  uuid: string | null;
  decoded_info: string;
  refpower: number | null;
  data1: string | null;
  observed_at: string;
  observed_at_source: 'device' | 'fallback';
  received_at: string | null;
  ingested: boolean;
  deduplicated: boolean;
}

export interface EndpointSummaryStats {
  batchCount: number;
  uniqueTagsOrBeacons: number;
  sources: string[];
  avgRssiDbm: number | null;
  avgTempC: number | null;
  latestSampleLabel: string | null;
}

export interface EndpointDispatchState {
  endpointKey: GatewayEndpointKey;
  label: string;
  kind: 'UHF_RFID' | 'BLE';
  mode: 'LATEST' | 'HISTORY';
  url: string;
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number | null;
  dispatchedAt: string | null;
  receivedAt: string | null;
  lastSuccessfulAt: string | null;
  latestObservedAt: string | null;
  recordsFetched: number;
  recordsIngested: number;
  recordsDeduplicated: number;
  totalDispatches: number;
  totalIngested: number;
  error: string | null;
  summary: EndpointSummaryStats;
  latestRecords: Array<NormalizedLiveUhfItem | NormalizedLiveBleItem>;
  rawPayload: unknown;
}

export interface DispatchLogEntry {
  dispatchId: string;
  endpointKey: GatewayEndpointKey;
  label: string;
  url: string;
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number;
  dispatchedAt: string;
  receivedAt: string | null;
  recordsFetched: number;
  recordsIngested: number;
  recordsDeduplicated: number;
  error: string | null;
}

type WsBroadcaster = (event: string, payload: unknown) => void;

function readDeviceTimestamp(ts?: string | null): string | null {
  const candidate = (ts || '').trim();
  if (candidate) {
    // Handles "2026-11-27 13:16:38.768" -> ISO UTC
    const isoCandidate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(candidate)
      ? `${candidate.replace(' ', 'T')}Z`
      : candidate;
    const parsed = Date.parse(isoCandidate);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return null;
}

export function parseGatewayTimestamp(ts?: string | null, fallback?: string | null): string {
  const deviceTimestamp = readDeviceTimestamp(ts);
  if (deviceTimestamp) return deviceTimestamp;
  if (fallback) {
    const parsedFb = Date.parse(fallback);
    if (!Number.isNaN(parsedFb)) {
      return new Date(parsedFb).toISOString();
    }
  }
  return new Date().toISOString();
}

export function vbattMvToPercent(vbattMv?: number | null): number | null {
  if (vbattMv === undefined || vbattMv === null || Number.isNaN(Number(vbattMv))) return null;
  // Standard 3V CR2032/CR2477 BLE beacon curve (2000mV = 0%, 3000mV+ = 100%)
  return Math.max(0, Math.min(100, Math.round(((Number(vbattMv) - 2000) / 1000) * 100)));
}

export function formatMacAddress(hex: string): string {
  const clean = hex.replace(/[^A-Fa-f0-9]/g, '').toUpperCase();
  if (clean.length !== 12) return clean;
  return clean.match(/.{1,2}/g)!.join(':');
}

export function classifySignalQuality(rssiDbm: number): 'Excellent' | 'Good' | 'Fair' | 'Weak' {
  if (rssiDbm >= -62) return 'Excellent';
  if (rssiDbm >= -74) return 'Good';
  if (rssiDbm >= -84) return 'Fair';
  return 'Weak';
}

export function classifyEpcScheme(epc: string): string {
  if (/^303[0-9A-F]/i.test(epc)) return 'GS1 SGTIN-96';
  if (/^E280/i.test(epc)) return 'E280-series UHF tag';
  if (/^E200/i.test(epc)) return 'E200-series UHF tag';
  if (/^0{12,}/.test(epc)) return `Short ID (#${epc.replace(/^0+/, '') || '0'})`;
  return 'RAIN EPC Gen2';
}

function decodeHexAsciiHint(hex?: string | null): string | null {
  if (!hex) return null;
  const clean = hex.replace(/[^A-Fa-f0-9]/g, '');
  let chars = '';
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const code = parseInt(clean.slice(i, i + 2), 16);
    if (code >= 32 && code <= 126) {
      chars += String.fromCharCode(code);
    }
  }
  return chars.length >= 6 ? chars : null;
}

export function normalizeLiveUhfRecord(
  record: LiveUhfRawRecord,
  receivedAt: string
): { input: RfidObservationInput; preview: Omit<NormalizedLiveUhfItem, 'ingested' | 'deduplicated'> } {
  const serialno = String(record.serialno || 'UNKNOWN').trim();
  const ant = Number(record.ant ?? 1) || 1;
  const readerId = `RDR-GW-${serialno}`;
  const antennaId = `${readerId}-ANT${ant}`;
  const epc = String(record.epc || '').toUpperCase().trim();
  const rawRssi = Number(record.rssi ?? -70);
  // Gateway returns positive magnitudes (e.g., 87 for -87 dBm)
  const rssiDbm = Math.max(-105, Math.min(-15, rawRssi > 0 ? -rawRssi : rawRssi));
  const deviceTimestamp = readDeviceTimestamp(record.timestamp);
  const observedAt = deviceTimestamp ?? parseGatewayTimestamp(null, receivedAt);

  return {
    input: {
      reader_id: readerId,
      antenna_id: antennaId,
      epc,
      rssi: rssiDbm,
      phase_rad: null,
      doppler_hz: null,
      observed_at: observedAt,
      data_source: 'HARDWARE',
      is_simulated: false,
      raw_payload: {
        ...record,
        received_at: receivedAt,
        gateway_api: 'uhfrfid',
      },
    },
    preview: {
      reader_id: readerId,
      antenna_id: antennaId,
      serialno,
      ant,
      epc,
      epc_scheme: classifyEpcScheme(epc),
      rssi_dbm: rssiDbm,
      raw_rssi: rawRssi,
      signal_quality: classifySignalQuality(rssiDbm),
      count: Number(record.count ?? 1),
      customcode: String(record.customcode ?? ''),
      observed_at: observedAt,
      observed_at_source: deviceTimestamp ? 'device' : 'fallback',
      received_at: receivedAt,
    },
  };
}

export function normalizeLiveBleFrame(
  gmac: string,
  frame: LiveBleObjRecord,
  receivedAt: string
): { input: BleObservationInput; preview: Omit<NormalizedLiveBleItem, 'ingested' | 'deduplicated'> } {
  const cleanGmac = String(gmac || 'UNKNOWN').toUpperCase().replace(/[^A-F0-9]/g, '') || 'UNKNOWN';
  const gatewayId = `GW-LIVE-${cleanGmac}`;
  const dmac = String(frame.dmac || '').toUpperCase().replace(/[^A-F0-9]/g, '');
  const beaconId = dmac || 'UNKNOWN';
  const rawRssi = Number(frame.rssi ?? -75);
  const rssiDbm = Math.max(-110, Math.min(-20, rawRssi > 0 ? -rawRssi : rawRssi));
  const vbattMv = frame.vbatt !== undefined && frame.vbatt !== null ? Number(frame.vbatt) : null;
  const batteryPct = vbattMvToPercent(vbattMv);
  const tempC = frame.temp !== undefined && frame.temp !== null ? Number(frame.temp) : null;
  const advCnt = frame.advCnt !== undefined && frame.advCnt !== null ? Number(frame.advCnt) : null;
  const deviceTimestamp = readDeviceTimestamp(frame.time);
  const observedAt = deviceTimestamp ?? parseGatewayTimestamp(null, receivedAt);
  const frameType = Number(frame.type ?? 0);
  const uuidStr = frame.uuid ? String(frame.uuid) : null;
  const uuidHint = decodeHexAsciiHint(uuidStr);
  const frameLabel =
    frameType === 4
      ? 'Beacon advertisement'
      : frameType === 8
        ? 'Sensor telemetry'
        : frameType === 32
          ? 'BLE advertisement'
          : `Type ${frameType}`;

  let decodedInfo = 'Advertisement Frame';
  if (frameType === 4 && frame.majorID !== undefined) {
    decodedInfo = `Major ${frame.majorID} / Minor ${frame.minorID ?? 0}${uuidHint ? ` · ${uuidHint}` : ''}`;
  } else if (frameType === 8) {
    const parts: string[] = [];
    if (batteryPct !== null) parts.push(`Batt ${batteryPct}% (${vbattMv}mV)`);
    if (tempC !== null) parts.push(`Temp ${tempC.toFixed(1)}°C`);
    if (advCnt !== null) parts.push(`Adv #${advCnt.toLocaleString()}`);
    decodedInfo = parts.join(' · ') || 'Sensor Telemetry';
  } else if (frame.data1) {
    const data1 = String(frame.data1);
    if (data1.startsWith('1EFF0600')) decodedInfo = 'Nearby device advertisement';
    else if (data1.startsWith('0201021616F1FC')) decodedInfo = 'Sensor Tag Service (0xFCF1)';
    else if (data1.startsWith('02011A')) decodedInfo = 'Proximity advertisement';
    else decodedInfo = `Raw Adv (${data1.length / 2} bytes)`;
  }

  return {
    input: {
      gateway_id: gatewayId,
      beacon_id: beaconId,
      rssi: rssiDbm,
      packet_count: advCnt,
      battery_pct: batteryPct,
      accel_x: null,
      accel_y: null,
      accel_z: null,
      temp_c: tempC,
      humidity_pct: null,
      observed_at: observedAt,
      data_source: 'HARDWARE',
      is_simulated: false,
      raw_payload: {
        ...frame,
        gmac: cleanGmac,
        received_at: receivedAt,
        gateway_api: 'ble',
      },
    },
    preview: {
      gateway_id: gatewayId,
      gmac: cleanGmac,
      beacon_id: beaconId,
      dmac: formatMacAddress(dmac),
      frame_type: frameType,
      frame_label: frameLabel,
      rssi_dbm: rssiDbm,
      signal_quality: classifySignalQuality(rssiDbm),
      vbatt_mv: vbattMv,
      battery_pct: batteryPct,
      temp_c: tempC,
      adv_cnt: advCnt,
      major_id: frame.majorID !== undefined && frame.majorID !== null ? Number(frame.majorID) : null,
      minor_id: frame.minorID !== undefined && frame.minorID !== null ? Number(frame.minorID) : null,
      uuid: uuidStr,
      decoded_info: decodedInfo,
      refpower: frame.refpower !== undefined && frame.refpower !== null ? Number(frame.refpower) : null,
      data1: frame.data1 ? String(frame.data1) : null,
      observed_at: observedAt,
      observed_at_source: deviceTimestamp ? 'device' : 'fallback',
      received_at: receivedAt,
    },
  };
}

function getDefaultZoneId(preferredId: string): string {
  const row = db.prepare('SELECT id FROM warehouse_zones WHERE id = ?').get(preferredId) as { id: string } | undefined;
  if (row) return row.id;
  const fallback = db.prepare('SELECT id FROM warehouse_zones LIMIT 1').get() as { id: string } | undefined;
  if (!fallback) throw new Error('No warehouse_zones exist for live gateway auto-registration');
  return fallback.id;
}

function ensureLiveRfidReaderAndAntenna(serialno: string, antPort: number): { readerId: string; antennaId: string } {
  const readerId = `RDR-GW-${serialno}`;
  const antennaId = `${readerId}-ANT${antPort}`;
  const now = new Date().toISOString();
  const zoneId = getDefaultZoneId('Z-RCV');

  const existingReader = db.prepare('SELECT id, status, zone_id FROM rfid_readers WHERE id = ?').get(readerId) as
    | { id: string; status: string; zone_id:string }
    | undefined;
  if (!existingReader) {
    db.prepare(
      `INSERT INTO rfid_readers (id, warehouse_id, name, vendor, protocol, ip_address, port, zone_id, x, y, status, supports_phase, supports_doppler, last_heartbeat, config_json)
       VALUES (?, 'WH-NORTH-01', ?, 'Aperture Live Gateway', 'REST_SDK', 'gateway.apertureventurestudio.com', 443, ?, 6.0, 7.0, 'ONLINE', 0, 0, ?, ?)`
    ).run(readerId, `Live UHF Reader (${serialno})`, zoneId, now, JSON.stringify({ serialno, source: 'LIVE_GATEWAY' }));
  } else if (existingReader.status === 'OFFLINE' || existingReader.status === 'SIMULATED_OFFLINE') {
    db.prepare("UPDATE rfid_readers SET status = 'ONLINE', last_heartbeat = ? WHERE id = ?").run(now, readerId);
  }

  const existingAnt = db.prepare('SELECT id FROM rfid_antennas WHERE id = ?').get(antennaId) as { id: string } | undefined;
  if (!existingAnt) {
    db.prepare(
      `INSERT INTO rfid_antennas (id, reader_id, port_number, zone_id, rack_id, tx_power_dbm, azimuth_deg, status, read_count)
       VALUES (?, ?, ?, ?, NULL, 30.0, 0, 'ACTIVE', 0)`
    ).run(antennaId, readerId, antPort, existingReader?.zone_id ?? zoneId);
  }

  return { readerId, antennaId };
}

function ensureLiveBleGateway(cleanGmac: string): string {
  const gatewayId = `GW-LIVE-${cleanGmac}`;
  const macFormatted = formatMacAddress(cleanGmac);
  const now = new Date().toISOString();
  const zoneId = getDefaultZoneId('Z-AISLE');

  const existing = db.prepare('SELECT id, status FROM ble_gateways WHERE id = ?').get(gatewayId) as
    | { id: string; status: string }
    | undefined;
  if (!existing) {
    db.prepare(
      `INSERT INTO ble_gateways (id, warehouse_id, name, vendor, ingest_protocol, mac_address, zone_id, x, y, status, last_seen, packet_loss_rate)
       VALUES (?, 'WH-NORTH-01', ?, 'Aperture Live BLE Gateway', 'HTTP', ?, ?, 22.0, 13.0, 'ONLINE', ?, 0.0)`
    ).run(gatewayId, `Live BLE Gateway (${macFormatted})`, macFormatted, zoneId, now);
  } else if (existing.status === 'OFFLINE') {
    db.prepare("UPDATE ble_gateways SET status = 'ONLINE', last_seen = ? WHERE id = ?").run(now, gatewayId);
  }

  return gatewayId;
}

function ensureLiveBleBeacon(dmacClean: string, rssi: number, batteryPct: number | null, observedAt: string): string {
  const macFormatted = formatMacAddress(dmacClean);
  const existing = db
    .prepare("SELECT id, asset_id FROM ble_beacons WHERE id = ? OR UPPER(REPLACE(mac_address, ':', '')) = ?")
    .get(dmacClean, dmacClean) as { id: string; asset_id: string | null } | undefined;
  if (existing) {
    return existing.id;
  }

  db.prepare(
    `INSERT OR IGNORE INTO ble_beacons (id, mac_address, asset_id, adv_interval_ms, battery_pct, tx_power_dbm, supports_accel, supports_env, last_seen, last_rssi, status)
     VALUES (?, ?, NULL, 1000, ?, -59, 0, 1, ?, ?, 'UNPAIRED')`
  ).run(dmacClean, macFormatted, batteryPct ?? 100, observedAt, rssi);

  return dmacClean;
}

class LiveGatewayClient {
  private broadcaster: WsBroadcaster | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollingEnabled = false;
  private pollIntervalMs = 5000;
  private tickCounter = 0;
  private syncInFlight: Promise<unknown> | null = null;
  private dispatchLog: DispatchLogEntry[] = [];
  private states: Record<GatewayEndpointKey, EndpointDispatchState>;

  constructor() {
    this.states = {
      uhfrfid_latest: this.makeInitialState('uhfrfid_latest'),
      uhfrfid_history: this.makeInitialState('uhfrfid_history'),
      ble_latest: this.makeInitialState('ble_latest'),
      ble_history: this.makeInitialState('ble_history'),
    };
  }

  private makeInitialState(key: GatewayEndpointKey): EndpointDispatchState {
    const meta = LIVE_GATEWAY_ENDPOINTS[key];
    return {
      endpointKey: key,
      label: meta.label,
      kind: meta.kind,
      mode: meta.mode,
      url: meta.url,
      ok: false,
      httpStatus: null,
      latencyMs: null,
      dispatchedAt: null,
      receivedAt: null,
      lastSuccessfulAt: null,
      latestObservedAt: null,
      recordsFetched: 0,
      recordsIngested: 0,
      recordsDeduplicated: 0,
      totalDispatches: 0,
      totalIngested: 0,
      error: null,
      summary: {
        batchCount: 0,
        uniqueTagsOrBeacons: 0,
        sources: [],
        avgRssiDbm: null,
        avgTempC: null,
        latestSampleLabel: null,
      },
      latestRecords: [],
      rawPayload: null,
    };
  }

  setBroadcaster(fn: WsBroadcaster): void {
    this.broadcaster = fn;
  }

  start(intervalMs = 5000): void {
    this.stop();
    this.pollingEnabled = true;
    this.pollIntervalMs = Math.max(3000, intervalMs);
    this.tickCounter = 0;

    // Immediate initial sync of all 4 APIs on boot
    void this.syncAll();

    this.pollTimer = setInterval(() => {
      this.tickCounter += 1;
      const includeHistory = this.tickCounter % 4 === 0;
      const keys: GatewayEndpointKey[] = includeHistory
        ? ['uhfrfid_latest', 'ble_latest', 'uhfrfid_history', 'ble_history']
        : ['uhfrfid_latest', 'ble_latest'];
      void this.syncEndpoints(keys, { skipIfBusy: true });
    }, this.pollIntervalMs);
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.pollingEnabled = false;
  }

  getStatus() {
    return {
      pollingEnabled: this.pollingEnabled,
      pollIntervalMs: this.pollIntervalMs,
      endpoints: (Object.keys(this.states) as GatewayEndpointKey[]).map((k) => ({
        endpointKey: this.states[k].endpointKey,
        label: this.states[k].label,
        kind: this.states[k].kind,
        mode: this.states[k].mode,
        url: this.states[k].url,
        ok: this.states[k].ok,
        httpStatus: this.states[k].httpStatus,
        latencyMs: this.states[k].latencyMs,
        dispatchedAt: this.states[k].dispatchedAt,
        receivedAt: this.states[k].receivedAt,
        recordsFetched: this.states[k].recordsFetched,
        recordsIngested: this.states[k].recordsIngested,
        recordsDeduplicated: this.states[k].recordsDeduplicated,
        totalDispatches: this.states[k].totalDispatches,
        totalIngested: this.states[k].totalIngested,
        error: this.states[k].error,
      })),
    };
  }

  getDispatchSnapshot() {
    const hardwareRfidCount = (
      db.prepare("SELECT COUNT(*) as c FROM rfid_raw_observations WHERE data_source = 'HARDWARE'").get() as { c: number }
    ).c;
    const hardwareBleCount = (
      db.prepare("SELECT COUNT(*) as c FROM ble_raw_observations WHERE data_source = 'HARDWARE'").get() as { c: number }
    ).c;
    const liveReaders = db.prepare("SELECT * FROM rfid_readers WHERE id LIKE 'RDR-GW-%' ORDER BY last_heartbeat DESC").all();
    const liveGateways = db.prepare("SELECT * FROM ble_gateways WHERE id LIKE 'GW-LIVE-%' ORDER BY last_seen DESC").all();
    const recentHardwareRfid = db
      .prepare("SELECT * FROM rfid_raw_observations WHERE data_source = 'HARDWARE' ORDER BY observed_at DESC LIMIT 40")
      .all();
    const recentHardwareBle = db
      .prepare("SELECT * FROM ble_raw_observations WHERE data_source = 'HARDWARE' ORDER BY observed_at DESC LIMIT 40")
      .all();

    return {
      pollingEnabled: this.pollingEnabled,
      pollIntervalMs: this.pollIntervalMs,
      totals: {
        hardwareRfidCount,
        hardwareBleCount,
        liveReadersCount: liveReaders.length,
        liveGatewaysCount: liveGateways.length,
      },
      endpoints: this.states,
      dispatchLog: this.dispatchLog,
      liveReaders,
      liveGateways,
      recentHardwareRfid,
      recentHardwareBle,
    };
  }

  async syncAll(): Promise<{ results: EndpointDispatchState[]; dispatchLog: DispatchLogEntry[] }> {
    return this.syncEndpoints(['uhfrfid_latest', 'uhfrfid_history', 'ble_latest', 'ble_history']);
  }

  async syncEndpoints(
    keys: GatewayEndpointKey[],
    options: { skipIfBusy?: boolean } = {}
  ): Promise<{ results: EndpointDispatchState[]; dispatchLog: DispatchLogEntry[] }> {
    if (this.syncInFlight) {
      if (options.skipIfBusy) {
        return {
          results: keys.map((k) => this.states[k]),
          dispatchLog: this.dispatchLog,
        };
      }
      // Run manual single-endpoint fetches immediately instead of blocking behind slow background history polls
    }

    const work = (async () => {
      const results: EndpointDispatchState[] = [];
      let totalNewIngested = 0;

      for (const key of keys) {
        const state = await this.fetchAndIngestEndpoint(key);
        results.push(state);
        totalNewIngested += state.recordsIngested;
      }

      if (totalNewIngested > 0) {
        reconcileInventoryAndAssociations();
      }

      if (this.broadcaster) {
        this.broadcaster('gateway:dispatch', {
          dispatchedAt: new Date().toISOString(),
          keys,
          status: this.getStatus(),
          dispatchLog: this.dispatchLog.slice(0, 12),
        });
        if (totalNewIngested > 0) {
          this.broadcaster('telemetry:tick', {
            type: 'LIVE_GATEWAY_INGEST',
            keys,
            ingested: totalNewIngested,
          });
        }
      }

      return { results, dispatchLog: this.dispatchLog };
    })();

    if (options.skipIfBusy || !this.syncInFlight) {
      this.syncInFlight = work;
      try {
        return await work;
      } finally {
        if (this.syncInFlight === work) {
          this.syncInFlight = null;
        }
      }
    }
    return await work;
  }

  private async fetchAndIngestEndpoint(key: GatewayEndpointKey): Promise<EndpointDispatchState> {
    const meta = LIVE_GATEWAY_ENDPOINTS[key];
    const started = Date.now();
    let httpStatus: number | null = null;
    let receivedAt: string | null = null;
    let recordsFetched = 0;
    let recordsIngested = 0;
    let recordsDeduplicated = 0;
    let latestObservedAt = this.states[key].latestObservedAt;
    let error: string | null = null;
    let rawPayload: unknown = null;
    const latestRecords: Array<NormalizedLiveUhfItem | NormalizedLiveBleItem> = [];
    const uniqueIds = new Set<string>();
    const sources = new Set<string>();
    let rssiSum = 0;
    let tempSum = 0;
    let tempCount = 0;
    let batchCount = 0;

    try {
      const res = await fetch(meta.url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      httpStatus = res.status;
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const json = (await res.json()) as Record<string, unknown>;

      if (meta.kind === 'UHF_RFID') {
        const batches: Array<{ received_at?: string; data?: LiveUhfRawRecord[] }> = [];
        if (meta.mode === 'LATEST') {
          const d = json.data as { received_at?: string; data?: LiveUhfRawRecord[] } | undefined;
          if (d) batches.push(d);
          rawPayload = json;
        } else {
          const arr = Array.isArray(json.data) ? (json.data as Array<{ received_at?: string; data?: LiveUhfRawRecord[] }>) : [];
          // Sort newest batch first so latestRecords captures most recent history
          arr.sort((a, b) => Date.parse(String(b.received_at ?? '')) - Date.parse(String(a.received_at ?? '')));
          batches.push(...arr);
          rawPayload = {
            ...json,
            data_preview_note: `Showing newest 5 of ${arr.length} retained history batches`,
            data: arr.slice(0, 5),
          };
        }

        batchCount = batches.length;
        receivedAt = batches[0]?.received_at ?? null;
        for (const batch of batches) {
          const batchTs = String(batch.received_at ?? new Date().toISOString());
          const rows = Array.isArray(batch.data) ? batch.data : [];
          for (const rec of rows) {
            if (!rec.epc) continue;
            recordsFetched += 1;
            const { input, preview } = normalizeLiveUhfRecord(rec, batchTs);
            uniqueIds.add(preview.epc);
            sources.add(`Reader ${preview.serialno}`);
            rssiSum += preview.rssi_dbm;
            ensureLiveRfidReaderAndAntenna(preview.serialno, preview.ant);
            const result = ingestRfidObservation(input);
            if (result.deduplicated) {
              recordsDeduplicated += 1;
            } else {
              recordsIngested += 1;
            }
            if (preview.observed_at_source === 'device' && (!latestObservedAt || preview.observed_at > latestObservedAt)) {
              latestObservedAt = preview.observed_at;
            }
            if (latestRecords.length < 60) {
              latestRecords.push({
                ...preview,
                received_at: batch.received_at ?? null,
                ingested: !result.deduplicated,
                deduplicated: result.deduplicated,
              });
            }
          }
        }
      } else {
        const batches: Array<{ received_at?: string; data?: { msg?: string; gmac?: string; obj?: LiveBleObjRecord[] } }> = [];
        if (meta.mode === 'LATEST') {
          const d = json.data as { received_at?: string; data?: { msg?: string; gmac?: string; obj?: LiveBleObjRecord[] } } | undefined;
          if (d) batches.push(d);
          rawPayload = json;
        } else {
          const arr = Array.isArray(json.data)
            ? (json.data as Array<{ received_at?: string; data?: { msg?: string; gmac?: string; obj?: LiveBleObjRecord[] } }>)
            : [];
          arr.sort((a, b) => Date.parse(String(b.received_at ?? '')) - Date.parse(String(a.received_at ?? '')));
          batches.push(...arr);
          rawPayload = {
            ...json,
            data_preview_note: `Showing newest 3 of ${arr.length} retained history batches`,
            data: arr.slice(0, 3),
          };
        }

        batchCount = batches.length;
        receivedAt = batches[0]?.received_at ?? null;
        const assetsToFuse = new Set<string>();

        for (const batch of batches) {
          const batchTs = String(batch.received_at ?? new Date().toISOString());
          const gmac = String(batch.data?.gmac || 'UNKNOWN').toUpperCase().replace(/[^A-F0-9]/g, '') || 'UNKNOWN';
          const gatewayId = ensureLiveBleGateway(gmac);
          sources.add(`GW ${formatMacAddress(gmac)}`);
          const objs = Array.isArray(batch.data?.obj) ? batch.data!.obj! : [];

          for (const obj of objs) {
            if (!obj.dmac) continue;
            recordsFetched += 1;
            const { input, preview } = normalizeLiveBleFrame(gmac, obj, batchTs);
            uniqueIds.add(preview.dmac);
            rssiSum += preview.rssi_dbm;
            if (preview.temp_c !== null) {
              tempSum += preview.temp_c;
              tempCount += 1;
            }
            const resolvedBeaconId = ensureLiveBleBeacon(
              input.beacon_id,
              input.rssi,
              input.battery_pct ?? null,
              input.observed_at
            );
            input.gateway_id = gatewayId;
            input.beacon_id = resolvedBeaconId;
            preview.gateway_id = gatewayId;
            preview.beacon_id = resolvedBeaconId;

            const result = ingestBleObservation(input);
            if (result.deduplicated) {
              recordsDeduplicated += 1;
            } else {
              recordsIngested += 1;
              const paired = db.prepare('SELECT asset_id FROM ble_beacons WHERE id = ?').get(resolvedBeaconId) as
                | { asset_id: string | null }
                | undefined;
              if (paired?.asset_id) {
                assetsToFuse.add(paired.asset_id);
              }
            }
            if (preview.observed_at_source === 'device' && (!latestObservedAt || preview.observed_at > latestObservedAt)) {
              latestObservedAt = preview.observed_at;
            }
            if (latestRecords.length < 60) {
              latestRecords.push({
                ...preview,
                received_at: batch.received_at ?? null,
                ingested: !result.deduplicated,
                deduplicated: result.deduplicated,
              });
            }
          }
        }

        for (const assetId of assetsToFuse) {
          runSensorFusionForAsset(assetId, { useDeterministicFallback: isDeterministicFallbackMode() });
        }
      }
    } catch (err) {
      error = err instanceof Error ? err.message : 'Failed to fetch gateway endpoint';
    }

    const latencyMs = Date.now() - started;
    const dispatchedAt = new Date().toISOString();
    const prev = this.states[key];
    const firstRec = latestRecords[0];
    let latestSampleLabel: string | null = prev.summary.latestSampleLabel;
    if (firstRec) {
      if ('epc' in firstRec) {
        latestSampleLabel = `${firstRec.epc_scheme} · ${firstRec.epc.slice(-8)} (${firstRec.rssi_dbm} dBm, ANT-${firstRec.ant})`;
      } else {
        latestSampleLabel = `${firstRec.frame_label} ${firstRec.dmac} (${firstRec.decoded_info})`;
      }
    }

    const summary: EndpointSummaryStats =
      recordsFetched > 0 || error === null
        ? {
            batchCount,
            uniqueTagsOrBeacons: uniqueIds.size,
            sources: Array.from(sources),
            avgRssiDbm: recordsFetched > 0 ? Math.round(rssiSum / recordsFetched) : null,
            avgTempC: tempCount > 0 ? Number((tempSum / tempCount).toFixed(1)) : null,
            latestSampleLabel,
          }
        : prev.summary;

    const nextState: EndpointDispatchState = {
      endpointKey: key,
      label: meta.label,
      kind: meta.kind,
      mode: meta.mode,
      url: meta.url,
      ok: error === null,
      httpStatus,
      latencyMs,
      dispatchedAt,
      receivedAt: receivedAt ?? prev.receivedAt,
      lastSuccessfulAt: error === null ? dispatchedAt : prev.lastSuccessfulAt,
      latestObservedAt,
      recordsFetched,
      recordsIngested,
      recordsDeduplicated,
      totalDispatches: prev.totalDispatches + 1,
      totalIngested: prev.totalIngested + recordsIngested,
      error,
      summary,
      latestRecords: latestRecords.length > 0 || error === null ? latestRecords : prev.latestRecords,
      rawPayload: rawPayload ?? prev.rawPayload,
    };

    this.states[key] = nextState;

    const logEntry: DispatchLogEntry = {
      dispatchId: `DSP-${Date.now().toString().slice(-6)}-${key.slice(0, 3).toUpperCase()}`,
      endpointKey: key,
      label: meta.label,
      url: meta.url,
      ok: error === null,
      httpStatus,
      latencyMs,
      dispatchedAt,
      receivedAt: nextState.receivedAt,
      recordsFetched,
      recordsIngested,
      recordsDeduplicated,
      error,
    };
    this.dispatchLog = [logEntry, ...this.dispatchLog].slice(0, 30);

    if (this.broadcaster) {
      this.broadcaster(`gateway:${key}`, nextState);
    }

    return nextState;
  }
}

export const liveGatewayClient = new LiveGatewayClient();
