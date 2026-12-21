import { deviceLabel, type DeviceKind } from '../src/services/deviceLabels.js';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db, writeAuditLog } from './db.js';
import { apiRateLimiter, requireAuth, requireRole, signToken, type AuthedRequest } from './auth.js';
import {
  aoaAdapter,
  bleAdapter,
  ingestAoaMeasurement,
  ingestBleObservation,
  ingestRfidObservation,
  llrpAdapter,
} from './collectors/adapters.js';
import { verifyTransfer } from './fusion/transfers.js';
import { reconcileInventoryAndAssociations, runSensorFusionForAsset } from './fusion/fusionEngine.js';
import {
  forecastCongestion,
  generateSlottingRecommendations,
  isDeterministicFallbackMode,
  predictAssetTrajectories,
  runHoldoutEvaluation,
  EvaluationDataError,
  setDeterministicFallbackMode,
} from './ai/mlEngine.js';
import { deviceSimulator } from './simulator/deviceSimulator.js';
import {
  LIVE_GATEWAY_ENDPOINTS,
  liveGatewayClient,
  type GatewayEndpointKey,
} from './collectors/liveGatewayClient.js';
import { broadcastWs } from './ws.js';
import type { AlertStatus, PositioningMode, UserRole } from './types.js';

export const apiRouter = Router();

apiRouter.use(apiRateLimiter(600));

// Health check
apiRouter.get('/system/health', (_req, res) => {
  const wh = db.prepare('SELECT id, name, positioning_mode FROM warehouses LIMIT 1').get();
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    warehouse: wh,
    simulator: deviceSimulator.getStatus(),
    liveGateway: liveGatewayClient.getStatus(),
    deterministicFallback: isDeterministicFallbackMode(),
  });
});

// OpenAPI 3.0 Spec & Docs
apiRouter.get('/openapi.json', (_req, res) => {
  res.json({
    openapi: '3.0.3',
    info: {
      title: 'Hybrid RFID/BLE Location and Flow Analytics API',
      version: '1.0.0',
      description: 'AIoT Platform REST API for UHF RFID, BLE Gateways, BLE AoA, Sensor Fusion, and ML Analytics.',
    },
    paths: {
      '/api/auth/login': { post: { summary: 'Authenticate user and issue JWT' } },
      '/api/users': { get: { summary: 'List users (Admin)' }, post: { summary: 'Create user (Admin)' } },
      '/api/warehouses': { get: { summary: 'List warehouses' }, patch: { summary: 'Update warehouse settings' } },
      '/api/zones': { get: { summary: 'List warehouse zones' }, post: { summary: 'Create zone' } },
      '/api/racks': { get: { summary: 'List racks' } },
      '/api/bins': { get: { summary: 'List storage bins' } },
      '/api/devices': { get: { summary: 'Unified device health & registry summary' } },
      '/api/rfid/ingest': { post: { summary: 'Ingest UHF RFID observation via LLRP/REST adapter' } },
      '/api/ble/ingest': { post: { summary: 'Ingest BLE gateway advertisement via MQTT/HTTP adapter' } },
      '/api/aoa/ingest': { post: { summary: 'Ingest BLE AoA CTE measurement' } },
      '/api/assets': { get: { summary: 'List tracked assets with fused state' } },
      '/api/inventory': { get: { summary: 'List RFID-tagged inventory items & shelf reconciliation' } },
      '/api/identity-mappings': { get: { summary: 'List RFID-to-BLE identity associations' } },
      '/api/locations': { get: { summary: 'Current fused asset locations and zone distributions' } },
      '/api/tracking': { get: { summary: 'Live asset tracking table' } },
      '/api/fusion/run': { post: { summary: 'Trigger probabilistic sensor fusion cycle' } },
      '/api/analytics/overview': { get: { summary: 'Overview KPIs & sensor telemetry summaries' } },
      '/api/predictions/trajectories': { get: { summary: 'P0 next-zone trajectory & dwell predictions' } },
      '/api/congestion': { get: { summary: 'P1 5-10 min aisle congestion forecasts' } },
      '/api/slotting': { get: { summary: 'P1 dynamic inventory slotting recommendations' } },
      '/api/alerts': { get: { summary: 'List exception alerts' } },
      '/api/models': { get: { summary: 'AI model registry & evaluation runs' } },
      '/api/reports': { get: { summary: 'Generate structured reports for CSV/Excel/PDF export' } },
      '/api/simulator/status': { get: { summary: 'Get device simulator state' } },
      '/api/gateway/live/status': { get: { summary: 'Get live hardware gateway API polling & endpoint status' } },
      '/api/gateway/live/dispatch': { get: { summary: 'Get dispatched live UHF RFID & BLE gateway results' } },
      '/api/gateway/live/sync': { post: { summary: 'Fetch live data from gateway APIs and dispatch results' } },
      '/api/gateway/live/polling': { post: { summary: 'Enable or disable background live gateway polling' } },
      '/api/system/audit-logs': { get: { summary: 'Query immutable operator & system audit logs' } },
    },
  });
});

apiRouter.get('/docs', (_req, res) => {
  res.type('html').send(`<!doctype html><html><head><title>API Docs · Hybrid RFID/BLE</title>
  <style>body{font-family:system-ui,sans-serif;max-width:920px;margin:40px auto;padding:0 20px;color:#0f172a}
  code{background:#f1f5f9;padding:2px 6px;border-radius:4px}</style></head>
  <body><h1>Hybrid RFID/BLE Location and Flow Analytics — OpenAPI Reference</h1>
  <p>Machine-readable OpenAPI 3.0 schema: <a href="/api/openapi.json"><code>/api/openapi.json</code></a></p>
  <p>WebSocket live stream: <code>ws://host/ws</code></p></body></html>`);
});

// ======================== AUTH & USERS ========================
apiRouter.post('/auth/login', (req, res) => {
  const { email, password } = req.body ?? {};
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required' });
    return;
  }
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).toLowerCase()) as
    | { id: string; email: string; full_name: string; password_hash: string; role: UserRole; is_active: number }
    | undefined;
  if (!user || !user.is_active || !bcrypt.compareSync(String(password), user.password_hash)) {
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }
  const authUser = { id: user.id, email: user.email, full_name: user.full_name, role: user.role };
  const token = signToken(authUser);
  writeAuditLog(user.email, user.role, 'USER_LOGIN', 'USER', user.id);
  res.json({ token, user: authUser });
});

apiRouter.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.user });
});

apiRouter.get('/users', requireAuth, requireRole('Admin', 'Supervisor'), (_req, res) => {
  const rows = db.prepare('SELECT id, email, full_name, role, is_active, created_at FROM users ORDER BY created_at').all();
  res.json({ users: rows });
});

apiRouter.post('/users', requireAuth, requireRole('Admin'), (req: AuthedRequest, res) => {
  const { email, full_name, password, role } = req.body ?? {};
  if (!email || !full_name || !password || !role) {
    res.status(400).json({ error: 'email, full_name, password, and role are required' });
    return;
  }
  const id = `USR-${Date.now()}`;
  const hash = bcrypt.hashSync(String(password), 8);
  try {
    db.prepare(
      'INSERT INTO users (id, email, full_name, password_hash, role, is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
    ).run(id, String(email).toLowerCase(), String(full_name), hash, String(role), new Date().toISOString());
    writeAuditLog(req.user!.email, req.user!.role, 'CREATE_USER', 'USER', id, { email, role });
    res.status(201).json({ id, email, full_name, role });
  } catch {
    res.status(409).json({ error: 'User with this email already exists' });
  }
});

apiRouter.patch('/users/:id', requireAuth, requireRole('Admin'), (req: AuthedRequest, res) => {
  const { role, is_active } = req.body ?? {};
  db.prepare('UPDATE users SET role = COALESCE(?, role), is_active = COALESCE(?, is_active) WHERE id = ?').run(
    role ?? null,
    is_active !== undefined ? (is_active ? 1 : 0) : null,
    req.params.id
  );
  writeAuditLog(req.user!.email, req.user!.role, 'UPDATE_USER', 'USER', String(req.params.id), { role, is_active });
  res.json({ ok: true });
});

// ======================== WAREHOUSES, ZONES, RACKS, BINS ========================
apiRouter.get('/warehouses', requireAuth, (_req, res) => {
  const warehouses = db.prepare('SELECT * FROM warehouses').all();
  res.json({ warehouses });
});

apiRouter.patch('/warehouses/:id', requireAuth, requireRole('Admin', 'Supervisor'), (req: AuthedRequest, res) => {
  const { name, width_m, height_m, positioning_mode, dwell_threshold_sec, congestion_cart_threshold } = req.body ?? {};
  const validModes: PositioningMode[] = ['BLE_AOA', 'BLE_RSSI_ZONE', 'SIMULATED'];
  if (positioning_mode && !validModes.includes(positioning_mode)) {
    res.status(400).json({ error: 'Invalid positioning_mode' });
    return;
  }
  db.prepare(
    `UPDATE warehouses
     SET name = COALESCE(?, name),
         width_m = COALESCE(?, width_m),
         height_m = COALESCE(?, height_m),
         positioning_mode = COALESCE(?, positioning_mode),
         dwell_threshold_sec = COALESCE(?, dwell_threshold_sec),
         congestion_cart_threshold = COALESCE(?, congestion_cart_threshold),
         updated_at = ?
     WHERE id = ?`
  ).run(
    name ?? null,
    width_m ?? null,
    height_m ?? null,
    positioning_mode ?? null,
    dwell_threshold_sec ?? null,
    congestion_cart_threshold ?? null,
    new Date().toISOString(),
    req.params.id
  );
  if (positioning_mode) {
    db.prepare('UPDATE assets SET positioning_mode = ? WHERE warehouse_id = ?').run(positioning_mode, req.params.id);
  }
  writeAuditLog(req.user!.email, req.user!.role, 'UPDATE_WAREHOUSE', 'WAREHOUSE', String(req.params.id), req.body);
  broadcastWs('warehouse:updated', { id: req.params.id, positioning_mode });
  res.json({ ok: true });
});

apiRouter.get('/zones', requireAuth, (_req, res) => {
  const zones = db.prepare('SELECT * FROM warehouse_zones ORDER BY code').all();
  res.json({ zones });
});

apiRouter.post('/zones', requireAuth, requireRole('Admin', 'Supervisor'), (req: AuthedRequest, res) => {
  const { warehouse_id = 'WH-NORTH-01', code, name, zone_type, x_min, y_min, x_max, y_max, max_capacity_carts = 4, is_restricted = 0, color = '#475569' } = req.body ?? {};
  if (!code || !name || !zone_type) {
    res.status(400).json({ error: 'code, name, and zone_type are required' });
    return;
  }
  const id = `Z-${String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')}-${Date.now().toString().slice(-3)}`;
  db.prepare(
    `INSERT INTO warehouse_zones (id, warehouse_id, code, name, zone_type, floor, x_min, y_min, x_max, y_max, max_capacity_carts, is_restricted, color)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, warehouse_id, code, name, zone_type, Number(x_min), Number(y_min), Number(x_max), Number(y_max), Number(max_capacity_carts), is_restricted ? 1 : 0, color);
  writeAuditLog(req.user!.email, req.user!.role, 'CREATE_ZONE', 'ZONE', id, { code, name });
  res.status(201).json({ id });
});

apiRouter.get('/racks', requireAuth, (_req, res) => {
  const racks = db.prepare('SELECT * FROM racks ORDER BY code').all();
  res.json({ racks });
});

apiRouter.get('/bins', requireAuth, (_req, res) => {
  const bins = db
    .prepare(
      `SELECT b.*, s.sku_code, s.name as sku_name
       FROM storage_bins b
       LEFT JOIN skus s ON s.id = b.expected_sku_id
       ORDER BY b.code`
    )
    .all();
  res.json({ bins });
});

// ======================== DEVICES, RFID, BLE, AOA ========================
apiRouter.get('/devices', requireAuth, (_req, res) => {
  const readers = db.prepare('SELECT * FROM rfid_readers').all();
  const antennas = db.prepare('SELECT * FROM rfid_antennas').all();
  const gateways = db.prepare('SELECT * FROM ble_gateways').all();
  const beacons = db.prepare('SELECT * FROM ble_beacons').all();
  const anchors = db.prepare('SELECT * FROM aoa_anchors').all();
  res.json({ readers, antennas, gateways, beacons, anchors });
});

apiRouter.get('/rfid/observations', requireAuth, (_req, res) => {
  const observations = db.prepare('SELECT * FROM rfid_raw_observations ORDER BY observed_at DESC LIMIT 80').all();
  const antennas = db.prepare('SELECT * FROM rfid_antennas').all();
  res.json({ observations, antennas });
});

// Auto-discovered devices start with placeholder coordinates. Let a supervisor
// place each device on the floor plan and align its antenna ports.
apiRouter.patch('/devices/:kind/:id/location',requireAuth,requireRole('Admin','Supervisor'),(req:AuthedRequest,res)=>{
  const {kind,id}=req.params;
  const table=kind==='gateway'?'ble_gateways':kind==='reader'?'rfid_readers':null;
  const {zone_id,x,y}=req.body ?? {};
  if (!table || typeof zone_id!=='string' || !Number.isFinite(x) || !Number.isFinite(y) ||
      !db.prepare(`SELECT 1 FROM ${table} d JOIN warehouse_zones z ON z.warehouse_id=d.warehouse_id
        WHERE d.id=? AND z.id=? AND ? BETWEEN z.x_min AND z.x_max AND ? BETWEEN z.y_min AND z.y_max`).get(id,zone_id,x,y)) {
    res.status(400).json({error:'Select an existing device and enter coordinates inside the selected zone.'}); return;
  }
  db.prepare(`UPDATE ${table} SET zone_id=?,x=?,y=? WHERE id=?`).run(zone_id,x,y,id);
  if (kind==='reader') db.prepare('UPDATE rfid_antennas SET zone_id=?,rack_id=NULL WHERE reader_id=?').run(zone_id,id);
  writeAuditLog(req.user!.email,req.user!.role,'SET_DEVICE_LOCATION',kind,String(id),{zone_id,x,y});
  res.json({ok:true});
});

apiRouter.post('/rfid/readers', requireAuth, requireRole('Admin', 'Supervisor'), (req: AuthedRequest, res) => {
  const { name, vendor, protocol = 'LLRP', ip_address, port = 5084, zone_id, x = 15, y = 5, supports_phase = 1, supports_doppler = 0 } = req.body ?? {};
  if (!name || !ip_address || !zone_id) {
    res.status(400).json({ error: 'name, ip_address, and zone_id are required' });
    return;
  }
  const id = `RDR-${Date.now().toString().slice(-5)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO rfid_readers (id, warehouse_id, name, vendor, protocol, ip_address, port, zone_id, x, y, status, supports_phase, supports_doppler, last_heartbeat, config_json)
     VALUES (?, 'WH-NORTH-01', ?, ?, ?, ?, ?, ?, ?, ?, 'ONLINE', ?, ?, ?, '{}')`
  ).run(id, name, vendor || 'Unspecified', protocol, ip_address, Number(port), zone_id, Number(x), Number(y), supports_phase ? 1 : 0, supports_doppler ? 1 : 0, now);
  db.prepare(
    `INSERT INTO rfid_antennas (id, reader_id, port_number, zone_id, rack_id, tx_power_dbm, azimuth_deg, status, read_count)
     VALUES (?, ?, 1, ?, NULL, 28.5, 0, 'ACTIVE', 0)`
  ).run(`${id}-ANT1`, id, zone_id);
  writeAuditLog(req.user!.email, req.user!.role, 'REGISTER_RFID_READER', 'RFID_READER', id, { ip_address, protocol });
  res.status(201).json({ id });
});

apiRouter.post('/rfid/ingest', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req, res) => {
  try {
    const isSimulated = Boolean(req.body?.is_simulated);
    const normalized = llrpAdapter.normalizePayload(req.body ?? {}, isSimulated ? 'SIMULATOR' : 'HARDWARE', isSimulated);
    const result = ingestRfidObservation(normalized);
    reconcileInventoryAndAssociations();
    broadcastWs('telemetry:tick', { type: 'RFID_INGEST', epc: normalized.epc });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid RFID payload' });
  }
});

apiRouter.get('/ble/observations', requireAuth, (_req, res) => {
  const observations = db.prepare('SELECT * FROM ble_raw_observations ORDER BY observed_at DESC LIMIT 80').all();
  res.json({ observations });
});

apiRouter.post('/ble/gateways', requireAuth, requireRole('Admin', 'Supervisor'), (req: AuthedRequest, res) => {
  const { name, vendor, ingest_protocol = 'MQTT', mac_address, zone_id, x = 20, y = 12 } = req.body ?? {};
  if (!name || !mac_address || !zone_id) {
    res.status(400).json({ error: 'name, mac_address, and zone_id are required' });
    return;
  }
  const id = `GW-${Date.now().toString().slice(-5)}`;
  db.prepare(
    `INSERT INTO ble_gateways (id, warehouse_id, name, vendor, ingest_protocol, mac_address, zone_id, x, y, status, last_seen, packet_loss_rate)
     VALUES (?, 'WH-NORTH-01', ?, ?, ?, ?, ?, ?, ?, 'ONLINE', ?, 0.01)`
  ).run(id, name, vendor || 'Unspecified', ingest_protocol, mac_address, zone_id, Number(x), Number(y), new Date().toISOString());
  writeAuditLog(req.user!.email, req.user!.role, 'REGISTER_BLE_GATEWAY', 'BLE_GATEWAY', id, { mac_address });
  res.status(201).json({ id });
});

apiRouter.post('/ble/beacons/:id/pair', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req: AuthedRequest, res) => {
  const { asset_id } = req.body ?? {};
  const beaconId = String(req.params.id);
  if (asset_id) {
    const device = db.prepare('SELECT id FROM ble_beacons WHERE id=?').get(beaconId);
    if (!device || !db.prepare('SELECT id FROM assets WHERE id=?').get(asset_id)) {
      res.status(404).json({error:'Beacon or asset not found'}); return;
    }
    const live = db.prepare('SELECT 1 FROM ble_raw_observations WHERE beacon_id=? AND is_simulated=0 LIMIT 1').get(beaconId)
      || db.prepare('SELECT 1 FROM aoa_measurements WHERE beacon_id=? AND is_simulated=0 LIMIT 1').get(beaconId);
    if (db.prepare(`SELECT 1 FROM identity_mappings m JOIN transfer_evidence e ON e.mapping_id=m.id
      WHERE m.asset_id=? AND e.resolution IS NULL`).get(asset_id)) {
      res.status(409).json({error:'Complete the open transfer review before changing beacons.'}); return;
    }
    db.prepare('UPDATE assets SET beacon_id=NULL WHERE beacon_id=?').run(beaconId);
    db.prepare("UPDATE ble_beacons SET asset_id=NULL,status='UNPAIRED' WHERE asset_id=?").run(asset_id);
    if (live) db.prepare("UPDATE assets SET data_source='HARDWARE', current_zone_id=NULL, est_x=NULL, est_y=NULL, speed_mps=0, movement_state='SIGNAL_LOST',location_confidence=0 WHERE id=?").run(asset_id);
    db.prepare('UPDATE ble_beacons SET asset_id = ?, status = ? WHERE id = ?').run(asset_id, 'ACTIVE', beaconId);
    db.prepare('UPDATE assets SET beacon_id = ? WHERE id = ?').run(beaconId, asset_id);
  } else {
    db.prepare('UPDATE assets SET beacon_id = NULL WHERE beacon_id = ?').run(beaconId);
    db.prepare("UPDATE ble_beacons SET asset_id = NULL, status = 'UNPAIRED' WHERE id = ?").run(beaconId);
  }
  writeAuditLog(req.user!.email, req.user!.role, 'PAIR_BEACON', 'BLE_BEACON', beaconId, { asset_id: asset_id ?? null });
  res.json({ ok: true });
});

apiRouter.post('/ble/ingest', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req, res) => {
  try {
    const isSimulated = Boolean(req.body?.is_simulated);
    const normalized = bleAdapter.normalizePayload(req.body ?? {}, isSimulated ? 'SIMULATOR' : 'HARDWARE', isSimulated);
    const result = ingestBleObservation(normalized);
    const beacon = db.prepare('SELECT asset_id FROM ble_beacons WHERE id = ?').get(normalized.beacon_id) as
      | { asset_id: string | null }
      | undefined;
    if (beacon?.asset_id) {
      runSensorFusionForAsset(beacon.asset_id, { useDeterministicFallback: isDeterministicFallbackMode() });
    }
    reconcileInventoryAndAssociations();
    broadcastWs('telemetry:tick', { type: 'BLE_INGEST', beaconId: normalized.beacon_id });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid BLE payload' });
  }
});

apiRouter.get('/aoa/anchors', requireAuth, (_req, res) => {
  const anchors = db.prepare('SELECT * FROM aoa_anchors').all();
  const measurements = db.prepare('SELECT * FROM aoa_measurements ORDER BY observed_at DESC LIMIT 50').all();
  res.json({ anchors, measurements });
});

apiRouter.post('/aoa/anchors/:id/calibrate', requireAuth, requireRole('Admin', 'Supervisor'), (req: AuthedRequest, res) => {
  const { x, y, z, orientation_yaw_deg, orientation_pitch_deg } = req.body ?? {};
  db.prepare(
    `UPDATE aoa_anchors
     SET x = COALESCE(?, x), y = COALESCE(?, y), z = COALESCE(?, z),
         orientation_yaw_deg = COALESCE(?, orientation_yaw_deg),
         orientation_pitch_deg = COALESCE(?, orientation_pitch_deg),
         calibrated = 1, calibration_error_m = 0.34, status = 'ONLINE', last_seen = ?
     WHERE id = ?`
  ).run(x ?? null, y ?? null, z ?? null, orientation_yaw_deg ?? null, orientation_pitch_deg ?? null, new Date().toISOString(), req.params.id);
  writeAuditLog(req.user!.email, req.user!.role, 'CALIBRATE_AOA_ANCHOR', 'AOA_ANCHOR', String(req.params.id), req.body);
  res.json({ ok: true });
});

apiRouter.post('/aoa/ingest', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req, res) => {
  try {
    const isSimulated = Boolean(req.body?.is_simulated);
    const normalized = aoaAdapter.normalizePayload(req.body ?? {}, isSimulated ? 'SIMULATOR' : 'HARDWARE', isSimulated);
    const result = ingestAoaMeasurement(normalized);
    const beacon = db.prepare('SELECT asset_id FROM ble_beacons WHERE id=?').get(normalized.beacon_id);
    if (beacon?.asset_id) runSensorFusionForAsset(String(beacon.asset_id), {useDeterministicFallback:isDeterministicFallbackMode()});
    reconcileInventoryAndAssociations();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid AoA payload' });
  }
});

// ======================== LIVE HARDWARE GATEWAY APIs ========================
apiRouter.get('/gateway/live/status', requireAuth, (_req, res) => {
  res.json(liveGatewayClient.getStatus());
});

apiRouter.get('/gateway/live/dispatch', requireAuth, (_req, res) => {
  res.json(liveGatewayClient.getDispatchSnapshot());
});

apiRouter.post('/gateway/live/sync', requireAuth, async (req: AuthedRequest, res) => {
  const requestedKey = req.body?.endpointKey ? String(req.body.endpointKey) : null;
  const requestedKeys = Array.isArray(req.body?.keys) ? (req.body.keys as string[]) : null;
  const validKeys = Object.keys(LIVE_GATEWAY_ENDPOINTS) as GatewayEndpointKey[];

  let keysToSync: GatewayEndpointKey[] = validKeys;
  if (requestedKey) {
    if (!validKeys.includes(requestedKey as GatewayEndpointKey)) {
      res.status(400).json({ error: `Unknown gateway endpointKey: ${requestedKey}` });
      return;
    }
    keysToSync = [requestedKey as GatewayEndpointKey];
  } else if (requestedKeys && requestedKeys.length > 0) {
    keysToSync = requestedKeys.filter((k): k is GatewayEndpointKey => validKeys.includes(k as GatewayEndpointKey));
    if (keysToSync.length === 0) {
      res.status(400).json({ error: 'No valid gateway endpoint keys provided' });
      return;
    }
  }

  const syncResult = await liveGatewayClient.syncEndpoints(keysToSync);
  writeAuditLog(req.user!.email, req.user!.role, 'LIVE_GATEWAY_SYNC', 'GATEWAY_API', keysToSync.join(','), {
    results: syncResult.results.map((r) => ({
      endpointKey: r.endpointKey,
      ok: r.ok,
      fetched: r.recordsFetched,
      ingested: r.recordsIngested,
    })),
  });

  res.json({
    ok: syncResult.results.every((r) => r.ok),
    dispatchedAt: new Date().toISOString(),
    results: syncResult.results,
    dispatchLog: syncResult.dispatchLog,
    snapshot: liveGatewayClient.getDispatchSnapshot(),
  });
});

apiRouter.post('/gateway/live/polling', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req: AuthedRequest, res) => {
  const enabled = Boolean(req.body?.enabled);
  const intervalMs = Number(req.body?.intervalMs ?? 5000);
  if (enabled) {
    liveGatewayClient.start(intervalMs);
  } else {
    liveGatewayClient.stop();
  }
  writeAuditLog(req.user!.email, req.user!.role, 'LIVE_GATEWAY_POLLING', 'GATEWAY_API', 'POLLER', {
    enabled,
    intervalMs,
  });
  const status = liveGatewayClient.getStatus();
  broadcastWs('gateway:polling', { pollingEnabled: status.pollingEnabled });
  res.json(status);
});

// ======================== ASSETS, TRACKING, LOCATIONS, FUSION ========================
apiRouter.get('/assets', requireAuth, (_req, res) => {
  const assets = db
    .prepare(
      `SELECT a.*, z.name as zone_name, z.code as zone_code, b.battery_pct, b.last_rssi
       FROM assets a
       LEFT JOIN warehouse_zones z ON z.id = a.current_zone_id
       LEFT JOIN ble_beacons b ON b.id = a.beacon_id
       ORDER BY a.code`
    )
    .all();
  res.json({ assets });
});

apiRouter.get('/assets/:id/history', requireAuth, (req, res) => {
  const asset = db.prepare('SELECT * FROM assets WHERE id = ?').get(req.params.id);
  if (!asset) {
    res.status(404).json({ error: 'Asset not found' });
    return;
  }
  const positions = db
    .prepare('SELECT * FROM asset_positions WHERE asset_id = ? ORDER BY recorded_at DESC LIMIT 60')
    .all(req.params.id);
  const transitions = db
    .prepare('SELECT * FROM zone_transitions WHERE asset_id = ? ORDER BY transition_ts DESC LIMIT 30')
    .all(req.params.id);
  const fusion = db
    .prepare('SELECT * FROM sensor_fusion_results WHERE asset_id = ? ORDER BY computed_at DESC LIMIT 10')
    .all(req.params.id);
  const items = db
    .prepare(
      `SELECT i.*, s.sku_code, s.name as sku_name
       FROM inventory_items i JOIN skus s ON s.id = i.sku_id
       WHERE i.associated_asset_id = ?`
    )
    .all(req.params.id);
  res.json({ asset, positions, transitions, fusion, items });
});

apiRouter.get('/locations', requireAuth, (_req, res) => {
  const latestFusion = db
    .prepare(
      `SELECT f.* FROM sensor_fusion_results f
       INNER JOIN (SELECT asset_id, MAX(computed_at) as max_ts FROM sensor_fusion_results GROUP BY asset_id) m
       ON f.asset_id = m.asset_id AND f.computed_at = m.max_ts`
    )
    .all();
  res.json({ locations: latestFusion });
});

apiRouter.get('/tracking', requireAuth, (_req, res) => {
  const assets = db
    .prepare(
      `SELECT a.*, z.name as zone_name, b.battery_pct, b.last_rssi
       FROM assets a
       LEFT JOIN warehouse_zones z ON z.id = a.current_zone_id
       LEFT JOIN ble_beacons b ON b.id = a.beacon_id
       ORDER BY a.code`
    )
    .all();
  res.json({ tracking: assets });
});

apiRouter.post('/fusion/run', requireAuth, (_req, res) => {
  const assets = db.prepare('SELECT id FROM assets').all() as Array<{ id: string }>;
  const fallback = isDeterministicFallbackMode();
  const results = assets.map((a) => runSensorFusionForAsset(a.id, { useDeterministicFallback: fallback })).filter(Boolean);
  const recon = reconcileInventoryAndAssociations();
  broadcastWs('fusion:update', { count: results.length });
  res.json({ results, reconciliation: recon });
});

// ======================== INVENTORY & IDENTITY MAPPINGS ========================
apiRouter.get('/inventory', requireAuth, (_req, res) => {
  const items = db
    .prepare(
      `SELECT i.*, s.sku_code, s.name as sku_name, s.category, s.hazard_class, s.pick_frequency_daily,
              eb.code as expected_bin_code, ob.code as observed_bin_code,
              ez.name as expected_zone_name, oz.name as observed_zone_name,
              a.code as associated_asset_code
       FROM inventory_items i
       JOIN skus s ON s.id = i.sku_id
       LEFT JOIN storage_bins eb ON eb.id = i.expected_bin_id
       LEFT JOIN storage_bins ob ON ob.id = i.observed_bin_id
       LEFT JOIN warehouse_zones ez ON ez.id = i.expected_zone_id
       LEFT JOIN warehouse_zones oz ON oz.id = i.observed_zone_id
       LEFT JOIN assets a ON a.id = i.associated_asset_id
       ORDER BY i.id`
    )
    .all();
  const skus = db.prepare('SELECT * FROM skus ORDER BY sku_code').all();
  res.json({ items, skus });
});

apiRouter.post('/inventory', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req: AuthedRequest, res) => {
  const { epc, sku_id, expected_bin_id } = req.body ?? {};
  if (!epc || !sku_id || !expected_bin_id) {
    res.status(400).json({ error: 'epc, sku_id, and expected_bin_id are required' });
    return;
  }
  const bin = db.prepare('SELECT id, zone_id FROM storage_bins WHERE id = ?').get(expected_bin_id) as
    | { id: string; zone_id: string }
    | undefined;
  if (!bin) {
    res.status(404).json({ error: 'Storage bin not found' });
    return;
  }
  const id = `INV-${Date.now()}`;
  const now = new Date().toISOString();
  try {
    db.prepare(
      `INSERT INTO inventory_items (id, epc, sku_id, warehouse_id, expected_bin_id, expected_zone_id, observed_bin_id, observed_zone_id, status, last_seen, occluded)
       VALUES (?, ?, ?, 'WH-NORTH-01', ?, ?, ?, ?, 'IN_EXPECTED_BIN', ?, 0)`
    ).run(id, String(epc).toUpperCase(), sku_id, bin.id, bin.zone_id, bin.id, bin.zone_id, now);
    writeAuditLog(req.user!.email, req.user!.role, 'REGISTER_RFID_ITEM', 'INVENTORY', id, { epc, sku_id, expected_bin_id });
    res.status(201).json({ id });
  } catch {
    res.status(409).json({ error: 'EPC already registered' });
  }
});

apiRouter.get('/identity-mappings', requireAuth, (_req, res) => {
  const mappings = db
    .prepare(
      `SELECT m.*, e.pickup_at,e.origin_zone,e.destination_zone,e.resolution,e.is_simulated, a.code as asset_code, a.name as asset_name, s.sku_code, s.name as sku_name
       FROM identity_mappings m LEFT JOIN transfer_evidence e ON e.mapping_id=m.id
       JOIN assets a ON a.id = m.asset_id
       JOIN inventory_items i ON i.id = m.inventory_item_id
       JOIN skus s ON s.id = i.sku_id
       ORDER BY m.updated_at DESC`
    )
    .all();
  res.json({ mappings });
});

apiRouter.post('/identity-mappings/:id/verify', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req: AuthedRequest, res) => {
  const { decision } = req.body ?? {};
  const status = decision === 'REJECT' ? 'REJECTED' : 'CONFIRMED';
  if (!['CONFIRM','REJECT','DELIVER'].includes(decision)) {
    res.status(400).json({error:'A valid decision is required'}); return;
  }
  if (!verifyTransfer(String(req.params.id),decision)) {
    res.status(409).json({error:'This transfer is no longer pending that decision.'}); return;
  }
  writeAuditLog(req.user!.email,req.user!.role,'VERIFY_IDENTITY_MAPPING','IDENTITY_MAPPING',String(req.params.id),{decision});
  broadcastWs('telemetry:tick',{type:'TRANSFER_REVIEW'});
  res.json({ok:true,status:decision==='REJECT'?'REJECTED':'CONFIRMED'});
});

apiRouter.post('/route-permissions',requireAuth,requireRole('Admin','Supervisor'),(req: AuthedRequest,res)=>{
  const {asset_id,from_zone,to_zone,expires_at,reason} = req.body ?? {};
  const end = Date.parse(expires_at);
  if (![asset_id,from_zone,to_zone,reason,expires_at].every(v=>typeof v==='string' && v.trim()) ||
      !Number.isFinite(end) || end<=Date.now() || from_zone===to_zone ||
      !db.prepare(`SELECT 1 FROM assets a JOIN warehouse_zones f ON f.warehouse_id=a.warehouse_id
        JOIN warehouse_zones t ON t.warehouse_id=a.warehouse_id WHERE a.id=? AND f.id=? AND t.id=?`).get(asset_id,from_zone,to_zone)) {
    res.status(400).json({error:'Specify a valid asset, route, reason and future expiration.'}); return;
  }
  db.prepare('INSERT OR REPLACE INTO route_permissions VALUES (?,?,?,?,?)')
    .run(asset_id,from_zone,to_zone,new Date(end).toISOString(),reason);
  writeAuditLog(req.user!.email,req.user!.role,'AUTHORIZE_ROUTE','ASSET',asset_id,{from_zone,to_zone,expires_at,reason});
  res.json({ok:true});
});

// ======================== ANALYTICS, PREDICTIONS, CONGESTION, SLOTTING ========================
apiRouter.get('/analytics/overview', requireAuth, (_req, res) => {
  const wh = db.prepare('SELECT * FROM warehouses LIMIT 1').get();
  const totalRfidTags = (db.prepare('SELECT COUNT(*) as c FROM inventory_items').get() as { c: number }).c;
  const misplacedCount = (db.prepare("SELECT COUNT(*) as c FROM inventory_items WHERE status = 'MISPLACED'").get() as { c: number }).c;
  const totalAssets = (db.prepare('SELECT COUNT(*) as c FROM assets').get() as { c: number }).c;
  const movingAssets = (db.prepare("SELECT COUNT(*) as c FROM assets WHERE movement_state = 'MOVING'").get() as { c: number }).c;
  const stationaryAssets = (db.prepare("SELECT COUNT(*) as c FROM assets WHERE movement_state != 'MOVING'").get() as { c: number }).c;
  const dwellAlertCount = (db.prepare("SELECT COUNT(*) as c FROM alerts WHERE category = 'ABNORMAL_DWELL' AND status IN ('OPEN','ACKNOWLEDGED','INVESTIGATING')").get() as { c: number }).c;
  const congestionAlertCount = (db.prepare("SELECT COUNT(*) as c FROM alerts WHERE category IN ('AISLE_CONGESTION','AISLE_BLOCKAGE') AND status IN ('OPEN','ACKNOWLEDGED','INVESTIGATING')").get() as { c: number }).c;

  const activeReaders = (db.prepare("SELECT COUNT(*) as c FROM rfid_readers WHERE status = 'ONLINE'").get() as { c: number }).c;
  const totalReaders = (db.prepare('SELECT COUNT(*) as c FROM rfid_readers').get() as { c: number }).c;
  const activeGateways = (db.prepare("SELECT COUNT(*) as c FROM ble_gateways WHERE status = 'ONLINE'").get() as { c: number }).c;
  const totalGateways = (db.prepare('SELECT COUNT(*) as c FROM ble_gateways').get() as { c: number }).c;
  const activeAnchors = (db.prepare("SELECT COUNT(*) as c FROM aoa_anchors WHERE status = 'ONLINE'").get() as { c: number }).c;
  const totalAnchors = (db.prepare('SELECT COUNT(*) as c FROM aoa_anchors').get() as { c: number }).c;

  const inventoryByZone = db
    .prepare(
      `SELECT COALESCE(z.name, 'Unassigned') as zone_name, COUNT(i.id) as item_count,
              SUM(CASE WHEN i.status = 'MISPLACED' THEN 1 ELSE 0 END) as misplaced_count
       FROM warehouse_zones z
       LEFT JOIN inventory_items i ON COALESCE(i.observed_zone_id, i.expected_zone_id) = z.id
       GROUP BY z.id, z.name`
    )
    .all();

  const avgDwellByZone = db
    .prepare(
      `SELECT z.name as zone_name, ROUND(AVG(t.dwell_before_sec), 1) as avg_dwell_sec, COUNT(*) as transitions
       FROM zone_transitions t
       JOIN warehouse_zones z ON z.id = t.from_zone_id
       GROUP BY z.id, z.name`
    )
    .all();

  const recentEvents = db.prepare('SELECT * FROM canonical_events ORDER BY ingested_at DESC LIMIT 20').all();

  res.json({
    warehouse: wh,
    kpis: {
      totalRfidTags,
      misplacedCount,
      totalAssets,
      movingAssets,
      stationaryAssets,
      dwellAlertCount,
      congestionAlertCount,
      activeReaders,
      totalReaders,
      activeGateways,
      totalGateways,
      activeAnchors,
      totalAnchors,
    },
    inventoryByZone,
    avgDwellByZone,
    recentEvents,
  });
});

apiRouter.get('/predictions/trajectories', requireAuth, (_req, res) => {
  const trajectories = predictAssetTrajectories();
  const transitions = db
    .prepare(
      `SELECT fz.code as from_zone, tz.code as to_zone, COUNT(*) as count, ROUND(AVG(t.dwell_before_sec), 1) as avg_dwell
       FROM zone_transitions t
       JOIN warehouse_zones fz ON fz.id = t.from_zone_id
       JOIN warehouse_zones tz ON tz.id = t.to_zone_id
       GROUP BY t.from_zone_id, t.to_zone_id`
    )
    .all();
  res.json({ trajectories, transitions, deterministicFallback: isDeterministicFallbackMode() });
});

apiRouter.get('/congestion', requireAuth, (_req, res) => {
  const forecasts = forecastCongestion();
  const history = db.prepare('SELECT * FROM congestion_predictions ORDER BY predicted_at DESC LIMIT 35').all();
  res.json({ forecasts, history });
});

apiRouter.get('/slotting', requireAuth, (_req, res) => {
  const recs = db
    .prepare(
      `SELECT r.*, s.sku_code, s.name as sku_name, s.pick_frequency_daily,
              cb.code as current_bin_code, rb.code as recommended_bin_code
       FROM slotting_recommendations r
       JOIN skus s ON s.id = r.sku_id
       JOIN storage_bins cb ON cb.id = r.current_bin_id
       JOIN storage_bins rb ON rb.id = r.recommended_bin_id
       ORDER BY r.travel_distance_delta_m ASC`
    )
    .all();
  if (recs.length === 0) {
    const generated = generateSlottingRecommendations();
    res.json({ recommendations: generated });
    return;
  }
  res.json({ recommendations: recs });
});

apiRouter.post('/slotting/optimize', requireAuth, requireRole('Admin', 'Supervisor'), (req: AuthedRequest, res) => {
  const recommendations = generateSlottingRecommendations();
  writeAuditLog(req.user!.email, req.user!.role, 'RUN_SLOTTING_OPTIMIZER', 'SLOTTING', 'BATCH', { count: recommendations.length });
  res.json({ recommendations });
});

apiRouter.post('/slotting/:id/apply', requireAuth, requireRole('Admin', 'Supervisor'), (req: AuthedRequest, res) => {
  const rec = db.prepare('SELECT * FROM slotting_recommendations WHERE id = ?').get(req.params.id) as
    | { id: string; sku_id: string; recommended_bin_id: string }
    | undefined;
  if (!rec) {
    res.status(404).json({ error: 'Recommendation not found' });
    return;
  }
  const targetBin = db.prepare('SELECT id, zone_id FROM storage_bins WHERE id = ?').get(rec.recommended_bin_id) as {
    id: string;
    zone_id: string;
  };
  db.prepare("UPDATE slotting_recommendations SET status = 'APPLIED' WHERE id = ?").run(rec.id);
  db.prepare('UPDATE inventory_items SET expected_bin_id = ?, expected_zone_id = ? WHERE sku_id = ?').run(
    targetBin.id,
    targetBin.zone_id,
    rec.sku_id
  );
  writeAuditLog(req.user!.email, req.user!.role, 'APPLY_SLOTTING', 'SLOTTING', rec.id, { sku_id: rec.sku_id, target_bin: targetBin.id });
  res.json({ ok: true });
});

// ======================== ALERTS & OPERATOR ACTIONS ========================
apiRouter.get('/alerts', requireAuth, (req, res) => {
  const statusFilter = req.query.status ? String(req.query.status) : null;
  const rows = statusFilter
    ? db.prepare('SELECT * FROM alerts WHERE status = ? ORDER BY detected_at DESC').all(statusFilter)
    : db.prepare('SELECT * FROM alerts ORDER BY detected_at DESC LIMIT 100').all();
  const actions = db.prepare('SELECT * FROM operator_actions ORDER BY created_at DESC LIMIT 80').all();
  res.json({ alerts: rows, actions });
});

apiRouter.post('/alerts/:id/action', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req: AuthedRequest, res) => {
  const { action, notes = '' } = req.body ?? {};
  const statusMap: Record<string, AlertStatus> = {
    ACKNOWLEDGE: 'ACKNOWLEDGED',
    INVESTIGATE: 'INVESTIGATING',
    RESOLVE: 'RESOLVED',
    DISMISS: 'DISMISSED',
    ESCALATE: 'ESCALATED',
  };
  const newStatus = statusMap[String(action).toUpperCase()];
  if (!newStatus) {
    res.status(400).json({ error: 'Invalid alert action' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE alerts
     SET status = ?,
         operator_notes = CASE WHEN ? != '' THEN ? ELSE operator_notes END,
         acknowledged_by = COALESCE(acknowledged_by, ?),
         resolved_at = CASE WHEN ? IN ('RESOLVED', 'DISMISSED') THEN ? ELSE resolved_at END
     WHERE id = ?`
  ).run(newStatus, notes, notes, req.user!.email, newStatus, now, req.params.id);

  db.prepare(
    'INSERT INTO operator_actions (id, alert_id, operator_email, action, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(`ACT-${Date.now()}`, req.params.id, req.user!.email, newStatus, String(notes), now);

  writeAuditLog(req.user!.email, req.user!.role, `ALERT_${newStatus}`, 'ALERT', String(req.params.id), { notes });
  broadcastWs('alert:updated', { id: req.params.id, status: newStatus });
  res.json({ ok: true, status: newStatus });
});

// ======================== AI MODELS & EVALUATION ========================
apiRouter.get('/models', requireAuth, (_req, res) => {
  const models = db.prepare('SELECT * FROM ai_model_versions ORDER BY priority_tier, model_name').all();
  const testRuns = db.prepare('SELECT * FROM test_runs ORDER BY created_at DESC LIMIT 20').all();
  res.json({ models, testRuns, deterministicFallback: isDeterministicFallbackMode() });
});

apiRouter.post('/models/:id/status', requireAuth, requireRole('Admin', 'Supervisor'), (req: AuthedRequest, res) => {
  const { status } = req.body ?? {};
  if (!['ACTIVE', 'STAGING', 'ROLLED_BACK'].includes(String(status))) {
    res.status(400).json({ error: 'Invalid model status' });
    return;
  }
  if (status === 'ACTIVE' && db.prepare('SELECT 1 FROM warehouse_model_artifacts WHERE model_id = ?').get(req.params.id)) {
    res.status(409).json({ error: 'Synthetic candidates need independent warehouse validation before live activation.' });
    return;
  }
  db.prepare('UPDATE ai_model_versions SET status = ? WHERE id = ?').run(status, req.params.id);
  writeAuditLog(req.user!.email, req.user!.role, 'MODEL_STATUS_CHANGE', 'AI_MODEL', String(req.params.id), { status });
  res.json({ ok: true });
});

apiRouter.post('/models/fallback', requireAuth, requireRole('Admin', 'Supervisor'), (req: AuthedRequest, res) => {
  const { enabled } = req.body ?? {};
  setDeterministicFallbackMode(Boolean(enabled));
  writeAuditLog(req.user!.email, req.user!.role, 'TOGGLE_FALLBACK_MODE', 'AI_ENGINE', 'GLOBAL', { enabled: Boolean(enabled) });
  res.json({ ok: true, deterministicFallback: isDeterministicFallbackMode() });
});

apiRouter.post('/models/evaluate', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req: AuthedRequest, res) => {
  const warehouseId = req.body?.warehouse_id;
  if (warehouseId !== undefined && (typeof warehouseId !== 'string' || !warehouseId.trim())) {
    res.status(400).json({ error: 'warehouse_id must be a nonempty string.' });
    return;
  }
  try {
    const result = runHoldoutEvaluation(req.user!.email, warehouseId);
    writeAuditLog(req.user!.email, req.user!.role, 'RUN_MODEL_EVALUATION', 'TEST_RUN', result.runId);
    res.json(result);
  } catch (error) {
    if (!(error instanceof EvaluationDataError)) throw error;
    res.status(error.status).json({ error: error.message });
  }
});

apiRouter.post('/models/test-runs/:id/signoff', requireAuth, requireRole('Admin', 'Supervisor'), (req: AuthedRequest, res) => {
  const { signoff_status = 'APPROVED_QA' } = req.body ?? {};
  db.prepare('UPDATE test_runs SET signoff_status = ? WHERE id = ?').run(signoff_status, req.params.id);
  writeAuditLog(req.user!.email, req.user!.role, 'QA_SIGNOFF', 'TEST_RUN', String(req.params.id), { signoff_status });
  res.json({ ok: true });
});

// ======================== SIMULATOR CONTROLS ========================
apiRouter.get('/simulator/status', requireAuth, (_req, res) => {
  res.json(deviceSimulator.getStatus());
});

apiRouter.post('/simulator/start', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req: AuthedRequest, res) => {
  const intervalMs = Number(req.body?.intervalMs ?? 2000);
  deviceSimulator.start(intervalMs);
  writeAuditLog(req.user!.email, req.user!.role, 'SIMULATOR_START', 'SIMULATOR', 'MAIN', { intervalMs });
  res.json(deviceSimulator.getStatus());
});

apiRouter.post('/simulator/stop', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req: AuthedRequest, res) => {
  deviceSimulator.stop();
  writeAuditLog(req.user!.email, req.user!.role, 'SIMULATOR_STOP', 'SIMULATOR', 'MAIN');
  res.json(deviceSimulator.getStatus());
});

apiRouter.post('/simulator/reset', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req: AuthedRequest, res) => {
  if (db.prepare("SELECT 1 FROM assets WHERE data_source='HARDWARE' UNION ALL SELECT 1 FROM inventory_items WHERE data_source='HARDWARE' LIMIT 1").get()) {
    res.status(409).json({error:'A simulator reset would remove registered hardware records. Use an isolated demo database.'}); return;
  }
  deviceSimulator.reset();
  writeAuditLog(req.user!.email, req.user!.role, 'SIMULATOR_RESET', 'SIMULATOR', 'MAIN');
  res.json({ ok: true, status: deviceSimulator.getStatus() });
});

apiRouter.post('/simulator/scenario', requireAuth, requireRole('Admin', 'Supervisor', 'Operator'), (req: AuthedRequest, res) => {
  const { scenario, assetId = 'ASSET-CART-01', zoneId = 'Z-PACK', itemId = 'INV-001', deviceId, online } = req.body ?? {};
  let result = { ok: false, message: 'Unknown scenario' };

  if (db.prepare("SELECT 1 FROM assets WHERE id=? AND data_source='HARDWARE'").get(assetId) ||
      db.prepare("SELECT 1 FROM inventory_items WHERE id=? AND data_source='HARDWARE'").get(itemId)) {
    res.status(409).json({error:'Select simulator records only.'}); return;
  }
  switch (scenario) {
    case 'MOVE_CART':
      result = deviceSimulator.moveCartToZone(assetId, zoneId);
      break;
    case 'TRANSFER_CARTON':
      result = deviceSimulator.transferCartonToCart(itemId, assetId);
      break;
    case 'MISPLACE_ITEM':
      result = deviceSimulator.misplaceItem(itemId, zoneId);
      break;
    case 'DWELL_ANOMALY':
      result = deviceSimulator.triggerAbnormalDwell(assetId);
      break;
    case 'AISLE_CONGESTION':
      result = deviceSimulator.introduceAisleCongestion();
      break;
    case 'TOGGLE_GATEWAY':
      result = deviceSimulator.toggleBleGateway(deviceId || 'GW-AISLE-02', Boolean(online));
      break;
    case 'TOGGLE_READER':
      result = deviceSimulator.toggleRfidReader(deviceId || 'RDR-BAY-A', Boolean(online));
      break;
    case 'OCCLUDE_TAG':
      result = deviceSimulator.occludeRfidTag(itemId, online === undefined ? true : Boolean(online));
      break;
    default:
      res.status(400).json({ error: `Unknown scenario: ${scenario}` });
      return;
  }

  writeAuditLog(req.user!.email, req.user!.role, `SIM_${scenario}`, 'SIMULATOR', assetId || itemId, req.body);
  res.json(result);
});

// ======================== REPORTS & SYSTEM ADMIN ========================
apiRouter.get('/reports', requireAuth, (req, res) => {
  const type = String(req.query.type ?? 'asset_tracking');
  let rows: unknown[] = [];

  switch (type) {
    case 'asset_tracking':
      rows = db
        .prepare(
          `SELECT a.code, a.name, a.asset_type, a.beacon_id, z.name as current_zone, a.est_x, a.est_y,
                  a.location_confidence, a.movement_state, a.speed_mps, a.dwell_seconds, a.positioning_mode, a.last_seen
           FROM assets a LEFT JOIN warehouse_zones z ON z.id = a.current_zone_id`
        )
        .all();
      break;
    case 'inventory_location':
      rows = db
        .prepare(
          `SELECT i.id, i.epc, s.sku_code, s.name as sku_name, i.expected_bin_id, i.expected_zone_id,
                  i.observed_zone_id, i.status, i.last_rssi, i.last_seen
           FROM inventory_items i JOIN skus s ON s.id = i.sku_id`
        )
        .all();
      break;
    case 'movement_history':
      rows = db
        .prepare(
          `SELECT t.id, a.code as asset_code, t.from_zone_id, t.to_zone_id, t.dwell_before_sec, t.transition_ts, t.session_id
           FROM zone_transitions t JOIN assets a ON a.id = t.asset_id ORDER BY t.transition_ts DESC LIMIT 200`
        )
        .all();
      break;
    case 'congestion':
      rows = db.prepare('SELECT * FROM congestion_predictions ORDER BY predicted_at DESC LIMIT 100').all();
      break;
    case 'misplacement':
      rows = db
        .prepare(
          `SELECT i.id, i.epc, s.sku_code, i.expected_zone_id, i.observed_zone_id, i.status, i.last_seen
           FROM inventory_items i JOIN skus s ON s.id = i.sku_id WHERE i.status != 'IN_EXPECTED_BIN'`
        )
        .all();
      break;
    case 'device_health': {
      const zones = db.prepare('SELECT id, name FROM warehouse_zones').all() as { id: string; name: string }[];
      const kinds = { RFID_READER: 'reader', BLE_GATEWAY: 'gateway', AOA_ANCHOR: 'anchor' } satisfies Record<string, DeviceKind>;
      const devices = db.prepare(`
        SELECT 'RFID_READER' AS kind, id, zone_id, status, last_heartbeat AS last_seen FROM rfid_readers
        UNION ALL
        SELECT 'BLE_GATEWAY', id, zone_id, status, last_seen FROM ble_gateways
        UNION ALL
        SELECT 'AOA_ANCHOR', id, zone_id, status, last_seen FROM aoa_anchors
      `).all() as { kind: keyof typeof kinds; id: string; zone_id: string | null; status: string; last_seen: string }[];
      rows = devices.map(({ kind, id, zone_id, status, last_seen }) => ({
        kind, id, name: deviceLabel(kinds[kind], { id, zone_id }, zones), status, last_seen,
      }));
      break;
    }
    case 'ai_performance':
      rows = db.prepare('SELECT id, operator_email, model_version, ground_truth_count, metrics_json, baseline_metrics_json, signoff_status, created_at FROM test_runs ORDER BY created_at DESC').all();
      break;
    default:
      rows = [];
  }

  res.json({ type, generatedAt: new Date().toISOString(), rows });
});

apiRouter.get('/system/audit-logs', requireAuth, requireRole('Admin', 'Supervisor'), (_req, res) => {
  const logs = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 120').all();
  res.json({ logs });
});

apiRouter.get('/system/credentials', requireAuth, requireRole('Admin'), (_req, res) => {
  const credentials = db.prepare('SELECT * FROM api_credentials ORDER BY created_at DESC').all();
  res.json({ credentials });
});

apiRouter.post('/system/credentials', requireAuth, requireRole('Admin'), (req: AuthedRequest, res) => {
  const { name, role = 'Operator' } = req.body ?? {};
  if (!name) {
    res.status(400).json({ error: 'Credential name required' });
    return;
  }
  const id = `KEY-${Date.now()}`;
  const rawKey = `aiot_${Math.random().toString(36).slice(2, 14)}${Math.random().toString(36).slice(2, 10)}`;
  const prefix = rawKey.slice(0, 12);
  db.prepare(
    'INSERT INTO api_credentials (id, name, key_prefix, role, created_by, created_at, revoked) VALUES (?, ?, ?, ?, ?, ?, 0)'
  ).run(id, String(name), prefix, String(role), req.user!.email, new Date().toISOString());
  writeAuditLog(req.user!.email, req.user!.role, 'CREATE_API_KEY', 'API_CREDENTIAL', id, { name, role });
  res.status(201).json({ id, name, key_prefix: prefix, raw_key_once: rawKey });
});

apiRouter.get('/system/backup', requireAuth, requireRole('Admin'), (req: AuthedRequest, res) => {
  const snapshot = {
    exportedAt: new Date().toISOString(),
    warehouses: db.prepare('SELECT * FROM warehouses').all(),
    zones: db.prepare('SELECT * FROM warehouse_zones').all(),
    racks: db.prepare('SELECT * FROM racks').all(),
    bins: db.prepare('SELECT * FROM storage_bins').all(),
    skus: db.prepare('SELECT * FROM skus').all(),
    assets: db.prepare('SELECT * FROM assets').all(),
    inventory_items: db.prepare('SELECT * FROM inventory_items').all(),
  };
  writeAuditLog(req.user!.email, req.user!.role, 'EXPORT_BACKUP', 'SYSTEM', 'DB_SNAPSHOT');
  res.json(snapshot);
});
