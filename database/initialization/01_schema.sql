-- Hybrid RFID/BLE Location and Flow Analytics — PostgreSQL / TimescaleDB Schema
CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE IF NOT EXISTS roles (
    id TEXT PRIMARY KEY,
    name TEXT UNIQUE NOT NULL,
    permissions_json JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL REFERENCES roles(name),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS warehouses (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT UNIQUE NOT NULL,
    width_m DOUBLE PRECISION NOT NULL,
    height_m DOUBLE PRECISION NOT NULL,
    floors INTEGER NOT NULL DEFAULT 1,
    positioning_mode TEXT NOT NULL DEFAULT 'SIMULATED',
    dwell_threshold_sec INTEGER NOT NULL DEFAULT 60,
    congestion_cart_threshold INTEGER NOT NULL DEFAULT 2,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS warehouse_zones (
    id TEXT PRIMARY KEY,
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    zone_type TEXT NOT NULL,
    floor INTEGER NOT NULL DEFAULT 1,
    x_min DOUBLE PRECISION NOT NULL,
    y_min DOUBLE PRECISION NOT NULL,
    x_max DOUBLE PRECISION NOT NULL,
    y_max DOUBLE PRECISION NOT NULL,
    max_capacity_carts INTEGER NOT NULL DEFAULT 4,
    is_restricted BOOLEAN NOT NULL DEFAULT FALSE,
    color TEXT NOT NULL DEFAULT '#334155'
);

CREATE TABLE IF NOT EXISTS racks (
    id TEXT PRIMARY KEY,
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    zone_id TEXT NOT NULL REFERENCES warehouse_zones(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    x DOUBLE PRECISION NOT NULL,
    y DOUBLE PRECISION NOT NULL,
    width DOUBLE PRECISION NOT NULL,
    height DOUBLE PRECISION NOT NULL,
    levels INTEGER NOT NULL DEFAULT 3
);

CREATE TABLE IF NOT EXISTS storage_bins (
    id TEXT PRIMARY KEY,
    rack_id TEXT NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
    zone_id TEXT NOT NULL REFERENCES warehouse_zones(id) ON DELETE CASCADE,
    code TEXT UNIQUE NOT NULL,
    shelf_level INTEGER NOT NULL,
    x DOUBLE PRECISION NOT NULL,
    y DOUBLE PRECISION NOT NULL,
    max_weight_kg DOUBLE PRECISION NOT NULL DEFAULT 250,
    max_volume_m3 DOUBLE PRECISION NOT NULL DEFAULT 1.5,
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
    x DOUBLE PRECISION NOT NULL,
    y DOUBLE PRECISION NOT NULL,
    status TEXT NOT NULL DEFAULT 'ONLINE',
    supports_phase BOOLEAN NOT NULL DEFAULT TRUE,
    supports_doppler BOOLEAN NOT NULL DEFAULT FALSE,
    last_heartbeat TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    config_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS ble_gateways (
    id TEXT PRIMARY KEY,
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    vendor TEXT NOT NULL,
    ingest_protocol TEXT NOT NULL,
    mac_address TEXT NOT NULL,
    zone_id TEXT NOT NULL REFERENCES warehouse_zones(id),
    x DOUBLE PRECISION NOT NULL,
    y DOUBLE PRECISION NOT NULL,
    status TEXT NOT NULL DEFAULT 'ONLINE',
    last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    packet_loss_rate DOUBLE PRECISION NOT NULL DEFAULT 0.02
);

CREATE TABLE IF NOT EXISTS aoa_anchors (
    id TEXT PRIMARY KEY,
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    network_address TEXT NOT NULL,
    zone_id TEXT NOT NULL REFERENCES warehouse_zones(id),
    x DOUBLE PRECISION NOT NULL,
    y DOUBLE PRECISION NOT NULL,
    z DOUBLE PRECISION NOT NULL DEFAULT 4.2,
    orientation_yaw_deg DOUBLE PRECISION NOT NULL DEFAULT 0,
    orientation_pitch_deg DOUBLE PRECISION NOT NULL DEFAULT -35,
    calibrated BOOLEAN NOT NULL DEFAULT TRUE,
    calibration_error_m DOUBLE PRECISION,
    status TEXT NOT NULL DEFAULT 'ONLINE',
    last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rfid_raw_observations (
    id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    reader_id TEXT NOT NULL,
    antenna_id TEXT NOT NULL,
    epc TEXT NOT NULL,
    rssi DOUBLE PRECISION NOT NULL,
    phase_rad DOUBLE PRECISION,
    doppler_hz DOUBLE PRECISION,
    observed_at TIMESTAMPTZ NOT NULL,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    data_source TEXT NOT NULL,
    is_simulated BOOLEAN NOT NULL DEFAULT FALSE,
    raw_payload_json JSONB NOT NULL,
    PRIMARY KEY (id, observed_at)
);

SELECT create_hypertable('rfid_raw_observations', 'observed_at', if_not_exists => TRUE);
SELECT add_retention_policy('rfid_raw_observations', INTERVAL '30 days', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS ble_raw_observations (
    id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    gateway_id TEXT NOT NULL,
    beacon_id TEXT NOT NULL,
    rssi DOUBLE PRECISION NOT NULL,
    packet_count INTEGER,
    battery_pct INTEGER,
    accel_x DOUBLE PRECISION,
    accel_y DOUBLE PRECISION,
    accel_z DOUBLE PRECISION,
    temp_c DOUBLE PRECISION,
    humidity_pct DOUBLE PRECISION,
    observed_at TIMESTAMPTZ NOT NULL,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    data_source TEXT NOT NULL,
    is_simulated BOOLEAN NOT NULL DEFAULT FALSE,
    raw_payload_json JSONB NOT NULL,
    PRIMARY KEY (id, observed_at)
);

SELECT create_hypertable('ble_raw_observations', 'observed_at', if_not_exists => TRUE);
SELECT add_retention_policy('ble_raw_observations', INTERVAL '30 days', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS aoa_measurements (
    id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    anchor_id TEXT NOT NULL,
    beacon_id TEXT NOT NULL,
    azimuth_deg DOUBLE PRECISION NOT NULL,
    elevation_deg DOUBLE PRECISION NOT NULL,
    calc_x DOUBLE PRECISION,
    calc_y DOUBLE PRECISION,
    confidence DOUBLE PRECISION NOT NULL,
    covariance_json JSONB,
    observed_at TIMESTAMPTZ NOT NULL,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    data_source TEXT NOT NULL,
    is_simulated BOOLEAN NOT NULL DEFAULT FALSE,
    raw_payload_json JSONB NOT NULL,
    PRIMARY KEY (id, observed_at)
);

SELECT create_hypertable('aoa_measurements', 'observed_at', if_not_exists => TRUE);
SELECT add_retention_policy('aoa_measurements', INTERVAL '30 days', if_not_exists => TRUE);

CREATE INDEX IF NOT EXISTS idx_pg_rfid_epc ON rfid_raw_observations (epc, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_pg_ble_beacon ON ble_raw_observations (beacon_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_pg_aoa_beacon ON aoa_measurements (beacon_id, observed_at DESC);
