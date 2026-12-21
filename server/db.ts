import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const DB_PATH = process.env.AIOT_DB_PATH || path.join(DATA_DIR, 'aiot_platform.db');

function removeCorruptedSqliteFiles(dbPath: string): void {
  if (dbPath === ':memory:') return;
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const target = `${dbPath}${suffix}`;
    if (fs.existsSync(target)) {
      try {
        fs.unlinkSync(target);
      } catch {
        // ignore unlink errors
      }
    }
  }
}

function openDatabaseSafe(): DatabaseSync {
  const configure = (instance: DatabaseSync) => {
    instance.exec('PRAGMA busy_timeout = 5000;');
    if (DB_PATH !== ':memory:') {
      instance.exec('PRAGMA journal_mode = WAL;');
    }
    instance.exec('PRAGMA synchronous = NORMAL;');
    instance.exec('PRAGMA foreign_keys = ON;');
    const check = instance.prepare('PRAGMA quick_check(1);').get() as { quick_check?: string } | undefined;
    if (check?.quick_check && check.quick_check !== 'ok') {
      throw new Error(`SQLite quick_check failed: ${check.quick_check}`);
    }
    return instance;
  };

  let instance: DatabaseSync | undefined;
  try {
    instance = new DatabaseSync(DB_PATH);
    return configure(instance);
  } catch (err) {
    try {
      instance?.close();
    } catch {
      // ignore close errors on corrupted handle
    }
    console.warn('[DB] Corrupted SQLite file detected; recreating clean database:', err);
    removeCorruptedSqliteFiles(DB_PATH);
    return configure(new DatabaseSync(DB_PATH));
  }
}

export const db = openDatabaseSafe();

export function initializeDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      permissions_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_credentials (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      role TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS warehouses (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT UNIQUE NOT NULL,
      width_m REAL NOT NULL,
      height_m REAL NOT NULL,
      floors INTEGER NOT NULL DEFAULT 1,
      positioning_mode TEXT NOT NULL DEFAULT 'SIMULATED',
      dwell_threshold_sec INTEGER NOT NULL DEFAULT 90,
      congestion_cart_threshold INTEGER NOT NULL DEFAULT 2,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS warehouse_zones (
      id TEXT PRIMARY KEY,
      warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      zone_type TEXT NOT NULL,
      floor INTEGER NOT NULL DEFAULT 1,
      x_min REAL NOT NULL,
      y_min REAL NOT NULL,
      x_max REAL NOT NULL,
      y_max REAL NOT NULL,
      max_capacity_carts INTEGER NOT NULL DEFAULT 4,
      is_restricted INTEGER NOT NULL DEFAULT 0,
      color TEXT NOT NULL DEFAULT '#334155'
    );

    CREATE TABLE IF NOT EXISTS racks (
      id TEXT PRIMARY KEY,
      warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      zone_id TEXT NOT NULL REFERENCES warehouse_zones(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      width REAL NOT NULL,
      height REAL NOT NULL,
      levels INTEGER NOT NULL DEFAULT 4
    );

    CREATE TABLE IF NOT EXISTS storage_bins (
      id TEXT PRIMARY KEY,
      rack_id TEXT NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
      zone_id TEXT NOT NULL REFERENCES warehouse_zones(id) ON DELETE CASCADE,
      code TEXT UNIQUE NOT NULL,
      shelf_level INTEGER NOT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      max_weight_kg REAL NOT NULL DEFAULT 250,
      max_volume_m3 REAL NOT NULL DEFAULT 1.5,
      hazard_allowed TEXT NOT NULL DEFAULT 'ALL',
      expected_sku_id TEXT
    );

    CREATE TABLE IF NOT EXISTS rfid_readers (
      id TEXT PRIMARY KEY,
      warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      vendor TEXT NOT NULL,
      protocol TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      port INTEGER NOT NULL,
      zone_id TEXT NOT NULL REFERENCES warehouse_zones(id),
      x REAL NOT NULL,
      y REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'ONLINE',
      supports_phase INTEGER NOT NULL DEFAULT 1,
      supports_doppler INTEGER NOT NULL DEFAULT 0,
      last_heartbeat TEXT NOT NULL,
      config_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS rfid_antennas (
      id TEXT PRIMARY KEY,
      reader_id TEXT NOT NULL REFERENCES rfid_readers(id) ON DELETE CASCADE,
      port_number INTEGER NOT NULL,
      zone_id TEXT NOT NULL REFERENCES warehouse_zones(id),
      rack_id TEXT REFERENCES racks(id),
      tx_power_dbm REAL NOT NULL DEFAULT 28.5,
      azimuth_deg REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      read_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS ble_gateways (
      id TEXT PRIMARY KEY,
      warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      vendor TEXT NOT NULL,
      ingest_protocol TEXT NOT NULL,
      mac_address TEXT NOT NULL,
      zone_id TEXT NOT NULL REFERENCES warehouse_zones(id),
      x REAL NOT NULL,
      y REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'ONLINE',
      last_seen TEXT NOT NULL,
      packet_loss_rate REAL NOT NULL DEFAULT 0.02
    );

    CREATE TABLE IF NOT EXISTS aoa_anchors (
      id TEXT PRIMARY KEY,
      warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      network_address TEXT NOT NULL,
      zone_id TEXT NOT NULL REFERENCES warehouse_zones(id),
      x REAL NOT NULL,
      y REAL NOT NULL,
      z REAL NOT NULL DEFAULT 4.2,
      orientation_yaw_deg REAL NOT NULL DEFAULT 0,
      orientation_pitch_deg REAL NOT NULL DEFAULT -35,
      calibrated INTEGER NOT NULL DEFAULT 1,
      calibration_error_m REAL DEFAULT 0.38,
      status TEXT NOT NULL DEFAULT 'ONLINE',
      last_seen TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      asset_type TEXT NOT NULL,
      warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      beacon_id TEXT,
      current_zone_id TEXT REFERENCES warehouse_zones(id),
      est_x REAL,
      est_y REAL,
      position_uncertainty_m REAL NOT NULL DEFAULT 1.5,
      location_confidence REAL NOT NULL DEFAULT 0.85,
      movement_state TEXT NOT NULL DEFAULT 'STATIONARY',
      speed_mps REAL NOT NULL DEFAULT 0,
      heading_deg REAL NOT NULL DEFAULT 0,
      dwell_seconds INTEGER NOT NULL DEFAULT 0,
      zone_entered_at TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      sensor_reliability REAL NOT NULL DEFAULT 0.92,
      positioning_mode TEXT NOT NULL DEFAULT 'SIMULATED',
      data_source TEXT NOT NULL DEFAULT 'SIMULATOR'
    );

    CREATE TABLE IF NOT EXISTS ble_beacons (
      id TEXT PRIMARY KEY,
      mac_address TEXT UNIQUE NOT NULL,
      asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
      adv_interval_ms INTEGER NOT NULL DEFAULT 250,
      battery_pct INTEGER NOT NULL DEFAULT 94,
      tx_power_dbm INTEGER NOT NULL DEFAULT -59,
      supports_accel INTEGER NOT NULL DEFAULT 1,
      supports_env INTEGER NOT NULL DEFAULT 1,
      last_seen TEXT NOT NULL,
      last_rssi REAL,
      status TEXT NOT NULL DEFAULT 'ACTIVE'
    );

    CREATE TABLE IF NOT EXISTS skus (
      id TEXT PRIMARY KEY,
      sku_code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      weight_kg REAL NOT NULL,
      volume_m3 REAL NOT NULL,
      hazard_class TEXT NOT NULL DEFAULT 'NONE',
      pick_frequency_daily REAL NOT NULL DEFAULT 5,
      unit_value_usd REAL NOT NULL DEFAULT 120
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id TEXT PRIMARY KEY,
      epc TEXT UNIQUE NOT NULL,
      sku_id TEXT NOT NULL REFERENCES skus(id),
      warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      expected_bin_id TEXT NOT NULL REFERENCES storage_bins(id),
      expected_zone_id TEXT NOT NULL REFERENCES warehouse_zones(id),
      observed_bin_id TEXT REFERENCES storage_bins(id),
      observed_zone_id TEXT REFERENCES warehouse_zones(id),
      associated_asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'IN_EXPECTED_BIN',
      last_rssi REAL,
      last_reader_id TEXT,
      last_antenna_id TEXT,
      last_seen TEXT NOT NULL,
      occluded INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS identity_mappings (
      id TEXT PRIMARY KEY,
      epc TEXT NOT NULL,
      inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      confidence REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'NEEDS_VERIFICATION',
      evidence_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rfid_raw_observations (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT UNIQUE NOT NULL,
      reader_id TEXT NOT NULL,
      antenna_id TEXT NOT NULL,
      epc TEXT NOT NULL,
      rssi REAL NOT NULL,
      phase_rad REAL,
      doppler_hz REAL,
      observed_at TEXT NOT NULL,
      ingested_at TEXT NOT NULL,
      data_source TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      raw_payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ble_raw_observations (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT UNIQUE NOT NULL,
      gateway_id TEXT NOT NULL,
      beacon_id TEXT NOT NULL,
      rssi REAL NOT NULL,
      packet_count INTEGER,
      battery_pct INTEGER,
      accel_x REAL,
      accel_y REAL,
      accel_z REAL,
      temp_c REAL,
      humidity_pct REAL,
      observed_at TEXT NOT NULL,
      ingested_at TEXT NOT NULL,
      data_source TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      raw_payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS aoa_measurements (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT UNIQUE NOT NULL,
      anchor_id TEXT NOT NULL,
      beacon_id TEXT NOT NULL,
      azimuth_deg REAL NOT NULL,
      elevation_deg REAL NOT NULL,
      calc_x REAL,
      calc_y REAL,
      confidence REAL NOT NULL,
      covariance_json TEXT,
      observed_at TEXT NOT NULL,
      ingested_at TEXT NOT NULL,
      data_source TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      raw_payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS canonical_events (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT UNIQUE NOT NULL,
      event_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      zone_id TEXT,
      x REAL,
      y REAL,
      rssi REAL,
      event_ts TEXT NOT NULL,
      ingested_at TEXT NOT NULL,
      data_source TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sensor_fusion_results (
      id TEXT PRIMARY KEY,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      zone_id TEXT NOT NULL,
      zone_probabilities_json TEXT NOT NULL,
      est_x REAL,
      est_y REAL,
      uncertainty_m REAL NOT NULL,
      confidence REAL NOT NULL,
      sensor_reliability REAL NOT NULL,
      movement_state TEXT NOT NULL,
      positioning_mode TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      model_version TEXT NOT NULL,
      inference_mode TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      computed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS asset_positions (
      id TEXT PRIMARY KEY,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      zone_id TEXT NOT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      uncertainty_m REAL NOT NULL,
      speed_mps REAL NOT NULL,
      positioning_mode TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      recorded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS zone_transitions (
      id TEXT PRIMARY KEY,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      from_zone_id TEXT NOT NULL,
      to_zone_id TEXT NOT NULL,
      dwell_before_sec INTEGER NOT NULL,
      transition_ts TEXT NOT NULL,
      session_id TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS ai_model_versions (
      id TEXT PRIMARY KEY,
      model_name TEXT NOT NULL,
      version TEXT NOT NULL,
      priority_tier TEXT NOT NULL,
      algorithm TEXT NOT NULL,
      status TEXT NOT NULL,
      trained_at TEXT NOT NULL,
      dataset_info TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      artifact_hash TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS warehouse_model_artifacts (
      model_id TEXT PRIMARY KEY REFERENCES ai_model_versions(id) ON DELETE CASCADE,
      artifact_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS model_predictions (
      id TEXT PRIMARY KEY,
      model_id TEXT NOT NULL,
      prediction_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      prediction_json TEXT NOT NULL,
      confidence REAL NOT NULL,
      inference_mode TEXT NOT NULL,
      latency_ms REAL NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS congestion_predictions (
      id TEXT PRIMARY KEY,
      zone_id TEXT NOT NULL,
      horizon_min INTEGER NOT NULL,
      congestion_probability REAL NOT NULL,
      current_carts INTEGER NOT NULL,
      predicted_carts INTEGER NOT NULL,
      avg_speed_mps REAL NOT NULL,
      contributing_assets_json TEXT NOT NULL,
      recommended_action TEXT NOT NULL,
      inference_mode TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      predicted_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS slotting_recommendations (
      id TEXT PRIMARY KEY,
      sku_id TEXT NOT NULL REFERENCES skus(id),
      current_bin_id TEXT NOT NULL,
      recommended_bin_id TEXT NOT NULL,
      predicted_daily_demand REAL NOT NULL,
      travel_distance_delta_m REAL NOT NULL,
      reason TEXT NOT NULL,
      constraints_satisfied INTEGER NOT NULL DEFAULT 1,
      constraint_notes TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      related_entity_type TEXT NOT NULL,
      related_entity_id TEXT NOT NULL,
      zone_id TEXT,
      location_label TEXT NOT NULL,
      detected_at TEXT NOT NULL,
      ai_confidence REAL NOT NULL,
      evidence TEXT NOT NULL,
      recommended_action TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      operator_notes TEXT NOT NULL DEFAULT '',
      acknowledged_by TEXT,
      resolved_at TEXT,
      is_simulated INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS operator_actions (
      id TEXT PRIMARY KEY,
      alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
      operator_email TEXT NOT NULL,
      action TEXT NOT NULL,
      notes TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_email TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS test_runs (
      id TEXT PRIMARY KEY,
      operator_email TEXT NOT NULL,
      warehouse_id TEXT NOT NULL,
      zone_id TEXT,
      hardware_serials TEXT NOT NULL,
      firmware_versions TEXT NOT NULL,
      config_snapshot_json TEXT NOT NULL,
      ground_truth_count INTEGER NOT NULL,
      raw_hash TEXT NOT NULL,
      model_version TEXT NOT NULL,
      model_hash TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      baseline_metrics_json TEXT NOT NULL,
      signoff_status TEXT NOT NULL DEFAULT 'PENDING_QA',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transfer_evidence (
      mapping_id TEXT PRIMARY KEY REFERENCES identity_mappings(id) ON DELETE CASCADE,
      pickup_at TEXT NOT NULL, origin_zone TEXT NOT NULL, destination_zone TEXT,
      resolution TEXT, is_simulated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS route_permissions (
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      from_zone TEXT NOT NULL, to_zone TEXT NOT NULL, expires_at TEXT NOT NULL,
      reason TEXT NOT NULL, PRIMARY KEY(asset_id, from_zone, to_zone)
    );
    CREATE INDEX IF NOT EXISTS idx_fusion_asset_time ON sensor_fusion_results(asset_id,is_simulated,computed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_mapping_item ON identity_mappings(inventory_item_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_fusion_window ON sensor_fusion_results(zone_id,is_simulated,computed_at);
    CREATE INDEX IF NOT EXISTS idx_rfid_item ON rfid_raw_observations(epc,is_simulated,observed_at);
    CREATE INDEX IF NOT EXISTS idx_rfid_port ON rfid_raw_observations(antenna_id,is_simulated,observed_at);
    CREATE INDEX IF NOT EXISTS idx_ble_window ON ble_raw_observations(beacon_id,is_simulated,observed_at);
    CREATE INDEX IF NOT EXISTS idx_aoa_window ON aoa_measurements(beacon_id,is_simulated,observed_at);
    CREATE INDEX IF NOT EXISTS idx_rfid_obs_ts ON rfid_raw_observations(observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ble_obs_ts ON ble_raw_observations(observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_canonical_ts ON canonical_events(event_ts DESC);
    CREATE INDEX IF NOT EXISTS idx_asset_pos_asset ON asset_positions(asset_id, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts(status, detected_at DESC);
    CREATE INDEX IF NOT EXISTS idx_transitions_session ON zone_transitions(session_id, transition_ts);
  `);

  if (!db.prepare("SELECT 1 FROM pragma_table_info('inventory_items') WHERE name='data_source'").get()) {
    db.exec(`ALTER TABLE inventory_items ADD COLUMN data_source TEXT NOT NULL DEFAULT 'HARDWARE';
      UPDATE inventory_items SET data_source='SIMULATOR'
      WHERE id GLOB 'INV-[0-9][0-9][0-9]' AND epc LIKE '3034257BF468D4800000%';`);
  }
  seedInitialData();
}

function seedInitialData(): void {
  const existingUsers = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
  if (existingUsers.cnt > 0) return;

  const now = new Date().toISOString();

  // Roles
  const roles = [
    { id: 'role-admin', name: 'Admin', permissions: ['*'] },
    {
      id: 'role-supervisor',
      name: 'Supervisor',
      permissions: ['read:*', 'write:alerts', 'write:slotting', 'write:models', 'write:simulator', 'export:reports'],
    },
    {
      id: 'role-operator',
      name: 'Operator',
      permissions: ['read:*', 'write:alerts', 'write:inventory', 'write:simulator', 'export:reports'],
    },
    { id: 'role-viewer', name: 'Viewer', permissions: ['read:*'] },
  ];
  const insertRole = db.prepare('INSERT INTO roles (id, name, permissions_json) VALUES (?, ?, ?)');
  for (const r of roles) {
    insertRole.run(r.id, r.name, JSON.stringify(r.permissions));
  }

  // Users (password: DemoPass2026! for all demo accounts)
  const passwordHash = bcrypt.hashSync('DemoPass2026!', 8);
  const users = [
    { id: 'usr-admin', email: 'admin@aetherflow.io', full_name: 'Elena Vance', role: 'Admin' },
    { id: 'usr-sup', email: 'supervisor@aetherflow.io', full_name: 'Marcus Chen', role: 'Supervisor' },
    { id: 'usr-op', email: 'operator@aetherflow.io', full_name: 'Sofia Patel', role: 'Operator' },
    { id: 'usr-view', email: 'viewer@aetherflow.io', full_name: 'David K.', role: 'Viewer' },
  ];
  const insertUser = db.prepare(
    'INSERT INTO users (id, email, full_name, password_hash, role, is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
  );
  for (const u of users) {
    insertUser.run(u.id, u.email, u.full_name, passwordHash, u.role, now);
  }

  seedSampleWarehouse();
}

export function seedSampleWarehouse(): void {
  const now = new Date().toISOString();

  // Clear warehouse-scoped data cleanly if resetting
  db.exec(`
    DELETE FROM operator_actions;
    DELETE FROM alerts;
    DELETE FROM slotting_recommendations;
    DELETE FROM congestion_predictions;
    DELETE FROM model_predictions;
    DELETE FROM zone_transitions;
    DELETE FROM asset_positions;
    DELETE FROM sensor_fusion_results;
    DELETE FROM canonical_events;
    DELETE FROM aoa_measurements;
    DELETE FROM ble_raw_observations;
    DELETE FROM rfid_raw_observations;
    DELETE FROM identity_mappings;
    DELETE FROM inventory_items;
    DELETE FROM skus;
    DELETE FROM ble_beacons;
    DELETE FROM assets;
    DELETE FROM aoa_anchors;
    DELETE FROM ble_gateways;
    DELETE FROM rfid_antennas;
    DELETE FROM rfid_readers;
    DELETE FROM storage_bins;
    DELETE FROM racks;
    DELETE FROM warehouse_zones;
    DELETE FROM warehouses;
  `);

  const whId = 'WH-NORTH-01';
  db.prepare(
    `INSERT INTO warehouses (id, name, code, width_m, height_m, floors, positioning_mode, dwell_threshold_sec, congestion_cart_threshold, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(whId, 'North Fulfilment Center — Hall B', 'NFC-B', 48, 28, 1, 'SIMULATED', 60, 2, now, now);

  const zones = [
    { id: 'Z-RCV', code: 'RCV', name: 'Receiving Dock', type: 'RECEIVING', x1: 1, y1: 1, x2: 10, y2: 13, cap: 5, rest: 0, color: '#0284c7' },
    { id: 'Z-BAYA', code: 'BAY-A', name: 'Rack Bay A (Fast-Move)', type: 'RACK_BAY', x1: 11, y1: 1, x2: 29, y2: 10, cap: 3, rest: 0, color: '#0f766e' },
    { id: 'Z-AISLE', code: 'AISLE-M1', name: 'Main Central Aisle (6m)', type: 'AISLE', x1: 11, y1: 10, x2: 35, y2: 16, cap: 2, rest: 0, color: '#475569' },
    { id: 'Z-BAYB', code: 'BAY-B', name: 'Rack Bay B (Bulk Storage)', type: 'RACK_BAY', x1: 11, y1: 16, x2: 29, y2: 27, cap: 3, rest: 0, color: '#0f766e' },
    { id: 'Z-PACK', code: 'PACK', name: 'Packing & QC Station', type: 'PACKING', x1: 30, y1: 1, x2: 39, y2: 10, cap: 4, rest: 0, color: '#7c3aed' },
    { id: 'Z-HAZ', code: 'HAZ-CAGE', name: 'Restricted ESD & Hazmat Cage', type: 'RESTRICTED', x1: 30, y1: 16, x2: 39, y2: 27, cap: 1, rest: 1, color: '#dc2626' },
    { id: 'Z-DISP', code: 'DISP', name: 'Dispatch Staging Dock', type: 'DISPATCH', x1: 39, y1: 1, x2: 47, y2: 27, cap: 6, rest: 0, color: '#2563eb' },
  ];

  const insZone = db.prepare(
    `INSERT INTO warehouse_zones (id, warehouse_id, code, name, zone_type, floor, x_min, y_min, x_max, y_max, max_capacity_carts, is_restricted, color)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const z of zones) {
    insZone.run(z.id, whId, z.code, z.name, z.type, z.x1, z.y1, z.x2, z.y2, z.cap, z.rest, z.color);
  }

  // Racks in Bay A and Bay B
  const racks = [
    { id: 'RACK-A1', zone_id: 'Z-BAYA', code: 'A1', name: 'Bay A · Row 1', x: 12.5, y: 2.2, w: 15, h: 2.6, levels: 3 },
    { id: 'RACK-A2', zone_id: 'Z-BAYA', code: 'A2', name: 'Bay A · Row 2', x: 12.5, y: 6.0, w: 15, h: 2.6, levels: 3 },
    { id: 'RACK-B1', zone_id: 'Z-BAYB', code: 'B1', name: 'Bay B · Row 1', x: 12.5, y: 17.5, w: 15, h: 2.6, levels: 3 },
    { id: 'RACK-B2', zone_id: 'Z-BAYB', code: 'B2', name: 'Bay B · Row 2', x: 12.5, y: 22.0, w: 15, h: 2.6, levels: 3 },
  ];
  const insRack = db.prepare(
    `INSERT INTO racks (id, warehouse_id, zone_id, code, name, x, y, width, height, levels) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const r of racks) {
    insRack.run(r.id, whId, r.zone_id, r.code, r.name, r.x, r.y, r.w, r.h, r.levels);
  }

  // SKUs (16 SKUs with realistic dimensions, weights, hazards, and pick rates)
  const skus = [
    { id: 'SKU-101', code: 'IND-VALVE-24', name: 'Pneumatic Solenoid Valve 24V', cat: 'Actuators', w: 2.4, v: 0.04, haz: 'NONE', freq: 38.5, val: 185 },
    { id: 'SKU-102', code: 'SRV-MTR-400', name: 'Brushless Servo Motor 400W', cat: 'Motion', w: 6.8, v: 0.09, haz: 'NONE', freq: 29.0, val: 540 },
    { id: 'SKU-103', code: 'PLC-MOD-8DI', name: 'Industrial PLC 8-Channel DI', cat: 'Controls', w: 0.9, v: 0.02, haz: 'ESD_SENSITIVE', freq: 44.2, val: 310 },
    { id: 'SKU-104', code: 'SNS-LIDAR-02', name: '2D Safety LiDAR Scanner', cat: 'Sensors', w: 1.6, v: 0.05, haz: 'ESD_SENSITIVE', freq: 14.0, val: 1250 },
    { id: 'SKU-105', code: 'BRG-SKF-6205', name: 'Precision Ball Bearing Pack (10x)', cat: 'Mechanical', w: 4.5, v: 0.03, haz: 'NONE', freq: 52.0, val: 95 },
    { id: 'SKU-106', code: 'CBL-M12-5M', name: 'Shielded M12 Sensor Cable 5m', cat: 'Cabling', w: 1.1, v: 0.02, haz: 'NONE', freq: 61.5, val: 42 },
    { id: 'SKU-107', code: 'PSU-24V-10A', name: 'DIN-Rail Power Supply 24V 10A', cat: 'Power', w: 1.8, v: 0.03, haz: 'NONE', freq: 31.0, val: 145 },
    { id: 'SKU-108', code: 'LUB-SYN-5L', name: 'Synthetic Gear Lubricant 5L', cat: 'Consumables', w: 5.2, v: 0.08, haz: 'FLAMMABLE', freq: 8.5, val: 78 },
    { id: 'SKU-109', code: 'FLT-HYD-10U', name: 'High-Pressure Hydraulic Filter', cat: 'Fluid', w: 3.1, v: 0.06, haz: 'NONE', freq: 19.4, val: 112 },
    { id: 'SKU-110', code: 'HMI-PNL-10', name: '10-inch Industrial Touch HMI', cat: 'Controls', w: 2.9, v: 0.07, haz: 'ESD_SENSITIVE', freq: 11.2, val: 790 },
    { id: 'SKU-111', code: 'BELT-HTD-8M', name: 'HTD Timing Belt 8M-1600', cat: 'Mechanical', w: 1.4, v: 0.04, haz: 'NONE', freq: 24.0, val: 64 },
    { id: 'SKU-112', code: 'BAT-LI-48V', name: 'AGV Lithium Pack 48V 20Ah', cat: 'Power', w: 18.5, v: 0.16, haz: 'HEAVY', freq: 4.5, val: 1420 },
    { id: 'SKU-113', code: 'RLY-SSR-40A', name: 'Solid State Relay 40A Din', cat: 'Controls', w: 0.6, v: 0.01, haz: 'NONE', freq: 47.0, val: 58 },
    { id: 'SKU-114', code: 'GRIP-PAR-32', name: 'Parallel Pneumatic Gripper 32mm', cat: 'Actuators', w: 2.1, v: 0.04, haz: 'NONE', freq: 16.8, val: 340 },
    { id: 'SKU-115', code: 'ENC-ABS-16B', name: '16-Bit Absolute Rotary Encoder', cat: 'Sensors', w: 0.8, v: 0.02, haz: 'ESD_SENSITIVE', freq: 21.5, val: 285 },
    { id: 'SKU-116', code: 'SOL-CLN-10L', name: 'Precision Electronics Solvent 10L', cat: 'Consumables', w: 9.8, v: 0.12, haz: 'FLAMMABLE', freq: 6.0, val: 92 },
  ];
  const insSku = db.prepare(
    `INSERT INTO skus (id, sku_code, name, category, weight_kg, volume_m3, hazard_class, pick_frequency_daily, unit_value_usd)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const s of skus) {
    insSku.run(s.id, s.code, s.name, s.cat, s.w, s.v, s.haz, s.freq, s.val);
  }

  // 16 Storage bins (4 per rack across 4 racks)
  const insBin = db.prepare(
    `INSERT INTO storage_bins (id, rack_id, zone_id, code, shelf_level, x, y, max_weight_kg, max_volume_m3, hazard_allowed, expected_sku_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const binList: Array<{ id: string; rack_id: string; zone_id: string; code: string; x: number; y: number; sku_id: string }> = [];
  racks.forEach((rack, rIdx) => {
    for (let slot = 0; slot < 4; slot++) {
      const skuIdx = rIdx * 4 + slot;
      const sku = skus[skuIdx];
      const binId = `BIN-${rack.code}-0${slot + 1}`;
      const binCode = `${rack.code}-0${slot + 1}`;
      const bx = rack.x + 1.8 + slot * 3.6;
      const by = rack.y + rack.h / 2;
      const maxWeight = sku.haz === 'HEAVY' ? 400 : 180;
      const hazardAllowed = sku.haz === 'FLAMMABLE' ? 'FLAMMABLE,NONE' : 'ALL';
      insBin.run(binId, rack.id, rack.zone_id, binCode, (slot % 3) + 1, bx, by, maxWeight, 1.8, hazardAllowed, sku.id);
      binList.push({ id: binId, rack_id: rack.id, zone_id: rack.zone_id, code: binCode, x: bx, y: by, sku_id: sku.id });
    }
  });

  // 2 UHF RFID Readers with 4 Antennas each
  const readers = [
    { id: 'RDR-BAY-A', name: 'Impinj Speedway R420 · Bay A', vendor: 'Impinj', proto: 'SIMULATED_LLRP', ip: '10.24.10.11', port: 5084, zone: 'Z-BAYA', x: 20.0, y: 5.5 },
    { id: 'RDR-BAY-B', name: 'Zebra FX9600 · Bay B', vendor: 'Zebra', proto: 'SIMULATED_LLRP', ip: '10.24.10.12', port: 5084, zone: 'Z-BAYB', x: 20.0, y: 21.0 },
  ];
  const insReader = db.prepare(
    `INSERT INTO rfid_readers (id, warehouse_id, name, vendor, protocol, ip_address, port, zone_id, x, y, status, supports_phase, supports_doppler, last_heartbeat, config_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ONLINE', 1, 0, ?, ?)`
  );
  const insAnt = db.prepare(
    `INSERT INTO rfid_antennas (id, reader_id, port_number, zone_id, rack_id, tx_power_dbm, azimuth_deg, status, read_count)
     VALUES (?, ?, ?, ?, ?, 29.0, ?, 'ACTIVE', ?)`
  );
  for (const r of readers) {
    insReader.run(r.id, whId, r.name, r.vendor, r.proto, r.ip, r.port, r.zone, r.x, r.y, now, JSON.stringify({ session: 2, search_mode: 'DualTarget', rssi_threshold_dbm: -78 }));
    const rackIds = r.id === 'RDR-BAY-A' ? ['RACK-A1', 'RACK-A1', 'RACK-A2', 'RACK-A2'] : ['RACK-B1', 'RACK-B1', 'RACK-B2', 'RACK-B2'];
    for (let port = 1; port <= 4; port++) {
      insAnt.run(`${r.id}-ANT${port}`, r.id, port, r.zone, rackIds[port - 1], (port - 1) * 90, 120 + port * 15);
    }
  }

  // 3 BLE Gateways
  const gateways = [
    { id: 'GW-RCV-01', name: 'Nordic/Cassia Gateway · Receiving & Bay A', vendor: 'Cassia Networks', proto: 'MQTT', mac: 'CC:1B:E0:E2:10:01', zone: 'Z-BAYA', x: 11.5, y: 6.5 },
    { id: 'GW-AISLE-02', name: 'Rigado Cascade 500 · Main Aisle', vendor: 'Rigado', proto: 'MQTT', mac: 'CC:1B:E0:E2:10:02', zone: 'Z-AISLE', x: 23.0, y: 13.0 },
    { id: 'GW-DISP-03', name: 'Cassia E1000 · Packing & Dispatch', vendor: 'Cassia Networks', proto: 'HTTP', mac: 'CC:1B:E0:E2:10:03', zone: 'Z-DISP', x: 37.5, y: 14.0 },
  ];
  const insGw = db.prepare(
    `INSERT INTO ble_gateways (id, warehouse_id, name, vendor, ingest_protocol, mac_address, zone_id, x, y, status, last_seen, packet_loss_rate)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ONLINE', ?, 0.015)`
  );
  for (const g of gateways) {
    insGw.run(g.id, whId, g.name, g.vendor, g.proto, g.mac, g.zone, g.x, g.y, now);
  }

  // 4 Simulated BLE AoA Anchors covering Bay A, Aisle M1, Bay B, Dispatch
  const anchors = [
    { id: 'AOA-NW-01', name: 'u-blox XPLR-AOA · NW Ceiling', addr: '10.24.20.101', zone: 'Z-BAYA', x: 12.0, y: 3.0, yaw: 45 },
    { id: 'AOA-NE-02', name: 'u-blox XPLR-AOA · NE Ceiling', addr: '10.24.20.102', zone: 'Z-PACK', x: 35.0, y: 3.0, yaw: 135 },
    { id: 'AOA-SW-03', name: 'u-blox XPLR-AOA · SW Ceiling', addr: '10.24.20.103', zone: 'Z-BAYB', x: 12.0, y: 25.0, yaw: -45 },
    { id: 'AOA-SE-04', name: 'u-blox XPLR-AOA · SE Ceiling', addr: '10.24.20.104', zone: 'Z-DISP', x: 40.0, y: 24.0, yaw: -135 },
  ];
  const insAnchor = db.prepare(
    `INSERT INTO aoa_anchors (id, warehouse_id, name, network_address, zone_id, x, y, z, orientation_yaw_deg, orientation_pitch_deg, calibrated, calibration_error_m, status, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, 4.4, ?, -35, 1, 0.36, 'ONLINE', ?)`
  );
  for (const a of anchors) {
    insAnchor.run(a.id, whId, a.name, a.addr, a.zone, a.x, a.y, a.yaw, now);
  }

  // 4 BLE-tagged Carts / Totes
  const assets = [
    { id: 'ASSET-CART-01', code: 'CART-01', name: 'Picking Cart Alpha', type: 'CART', beacon: 'BCN-A001', zone: 'Z-AISLE', x: 16.5, y: 13.0, state: 'MOVING', speed: 1.15, heading: 0 },
    { id: 'ASSET-CART-02', code: 'CART-02', name: 'Picking Cart Bravo', type: 'CART', beacon: 'BCN-A002', zone: 'Z-BAYA', x: 21.0, y: 4.5, state: 'STATIONARY', speed: 0.0, heading: 90 },
    { id: 'ASSET-CART-03', code: 'CART-03', name: 'Bulk Transfer Cart Charlie', type: 'CART', beacon: 'BCN-A003', zone: 'Z-PACK', x: 33.5, y: 5.5, state: 'MOVING', speed: 0.85, heading: 180 },
    { id: 'ASSET-TOTE-04', code: 'TOTE-04', name: 'Smart ESD Tote Delta', type: 'TOTE', beacon: 'BCN-A004', zone: 'Z-RCV', x: 6.2, y: 7.0, state: 'STATIONARY', speed: 0.0, heading: 0 },
  ];
  const insAsset = db.prepare(
    `INSERT INTO assets (id, code, name, asset_type, warehouse_id, beacon_id, current_zone_id, est_x, est_y, position_uncertainty_m, location_confidence, movement_state, speed_mps, heading_deg, dwell_seconds, zone_entered_at, last_seen, sensor_reliability, positioning_mode, data_source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.65, 0.91, ?, ?, ?, 12, ?, ?, 0.94, 'SIMULATED', 'SIMULATOR')`
  );
  const insBeacon = db.prepare(
    `INSERT INTO ble_beacons (id, mac_address, asset_id, adv_interval_ms, battery_pct, tx_power_dbm, supports_accel, supports_env, last_seen, last_rssi, status)
     VALUES (?, ?, ?, 250, ?, -59, 1, 1, ?, -61, 'ACTIVE')`
  );
  assets.forEach((a, idx) => {
    insAsset.run(a.id, a.code, a.name, a.type, whId, a.beacon, a.zone, a.x, a.y, a.state, a.speed, a.heading, now, now);
    insBeacon.run(a.beacon, `E4:5F:01:88:10:0${idx + 1}`, a.id, 96 - idx * 6, now);
  });

  // 48 RFID-tagged Inventory Items (3 per bin across 16 bins)
  const insItem = db.prepare(
    `INSERT INTO inventory_items (id, epc, sku_id, warehouse_id, expected_bin_id, expected_zone_id, observed_bin_id, observed_zone_id, associated_asset_id, status, last_rssi, last_reader_id, last_antenna_id, last_seen, occluded, data_source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'IN_EXPECTED_BIN', ?, ?, ?, ?, 0, 'SIMULATOR')`
  );
  let tagSeq = 1;
  for (const bin of binList) {
    const readerId = bin.zone_id === 'Z-BAYA' ? 'RDR-BAY-A' : 'RDR-BAY-B';
    const antIdx = (tagSeq % 4) + 1;
    for (let k = 0; k < 3; k++) {
      const hexSeq = tagSeq.toString(16).toUpperCase().padStart(4, '0');
      const epc = `3034257BF468D4800000${hexSeq}`;
      const rssi = -54 - (tagSeq % 14);
      insItem.run(
        `INV-${tagSeq.toString().padStart(3, '0')}`,
        epc,
        bin.sku_id,
        whId,
        bin.id,
        bin.zone_id,
        bin.id,
        bin.zone_id,
        rssi,
        readerId,
        `${readerId}-ANT${antIdx}`,
        now
      );
      tagSeq++;
    }
  }

  // Seed historical zone transitions across independent sessions (for genuine Markov model training + holdout evaluation!)
  const insTrans = db.prepare(
    `INSERT INTO zone_transitions (id, asset_id, from_zone_id, to_zone_id, dwell_before_sec, transition_ts, session_id, is_simulated)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
  );
  const commonRoutes = [
    ['Z-RCV', 'Z-AISLE', 38],
    ['Z-AISLE', 'Z-BAYA', 14],
    ['Z-BAYA', 'Z-AISLE', 42],
    ['Z-AISLE', 'Z-PACK', 16],
    ['Z-PACK', 'Z-DISP', 48],
    ['Z-DISP', 'Z-AISLE', 25],
    ['Z-AISLE', 'Z-BAYB', 15],
    ['Z-BAYB', 'Z-AISLE', 44],
    ['Z-AISLE', 'Z-PACK', 18],
    ['Z-PACK', 'Z-DISP', 52],
  ];
  let trSeq = 1;
  const baseTime = Date.now() - 3600 * 1000 * 6;
  for (let sess = 1; sess <= 6; sess++) {
    const asset = assets[sess % assets.length];
    commonRoutes.forEach(([fromZ, toZ, dwell], step) => {
      const ts = new Date(baseTime + sess * 1800_000 + step * 95_000).toISOString();
      insTrans.run(`TR-HIST-${trSeq++}`, asset.id, fromZ as string, toZ as string, (dwell as number) + (sess % 7), ts, `SESS-HIST-0${sess}`);
    });
  }

  // Seed AI Model Registry entries (P0 + P1 clearly identified)
  const existingModels = db.prepare('SELECT COUNT(*) as cnt FROM ai_model_versions').get() as { cnt: number };
  if (existingModels.cnt === 0) {
    const insModel = db.prepare(
      `INSERT INTO ai_model_versions (id, model_name, version, priority_tier, algorithm, status, trained_at, dataset_info, metrics_json, artifact_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insModel.run(
      'MDL-FUSION-P0',
      'Probabilistic Hybrid Location Fusion',
      'v1.2.0',
      'P0',
      'Bayesian Spatial Filter + Log-Distance Path Loss + AoA Covariance',
      'ACTIVE',
      now,
      '6 historical facility sessions (60 transitions, 48 EPCs, 3 BLE gateways)',
      JSON.stringify({ zone_accuracy: null, note: 'Run Holdout Evaluation to measure metrics on held-out sessions' }),
      'sha256:8f41c9e2b7a0'
    );
    insModel.run(
      'MDL-TRAJ-P0',
      'Movement Trajectory & Dwell Predictor',
      'v1.1.0',
      'P0',
      'Order-1/2 Markov Transition Matrix + Z-Score Dwell Anomaly Estimator',
      'ACTIVE',
      now,
      '6 historical facility sessions (held-out session protocol ready)',
      JSON.stringify({ top1_accuracy: null, dwell_mae_sec: null, note: 'Requires evaluation run' }),
      'sha256:3a90d411c5e8'
    );
    insModel.run(
      'MDL-CONG-P1',
      'Aisle Congestion Forecaster (P1 Extension)',
      'v0.9.0-beta',
      'P1',
      'Arrival-Rate Queueing + Velocity Decay Predictor (5-10 min horizon)',
      'STAGING',
      now,
      'Aisle M1 & Bay transition flow windows',
      JSON.stringify({ lead_time_sec: null, false_alerts_per_hr: null, note: 'P1 Extension — requires validation test run' }),
      'sha256:7d12b889f014'
    );
    insModel.run(
      'MDL-SLOT-P1',
      'Dynamic Slotting Optimizer (P1 Extension)',
      'v0.9.2-beta',
      'P1',
      'Exponential Pick-Demand Forecast + Constrained 2-Opt Travel Minimizer',
      'STAGING',
      now,
      '16 SKUs · 16 Storage Bins · Weight/Volume/Hazard constraints',
      JSON.stringify({ avg_travel_reduction_pct: null, constraint_violations: 0 }),
      'sha256:5c66a304e291'
    );
    insModel.run(
      'MDL-ASSOC-P1',
      'RFID/BLE Identity Association (P1 Extension)',
      'v0.8.5-beta',
      'P1',
      'Temporal Shelf-Departure + BLE Trajectory Proximity Scorer',
      'STAGING',
      now,
      'Co-located RFID departure & BLE cart motion pairs',
      JSON.stringify({ precision: null, recall: null, f1: null }),
      'sha256:1e44f920a817'
    );
  }
}

export function writeAuditLog(
  actorEmail: string,
  actorRole: string,
  action: string,
  resourceType: string,
  resourceId: string,
  details: Record<string, unknown> = {}
): void {
  const id = `AUD-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  db.prepare(
    `INSERT INTO audit_logs (id, actor_email, actor_role, action, resource_type, resource_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, actorEmail, actorRole, action, resourceType, resourceId, JSON.stringify(details), new Date().toISOString());
}
