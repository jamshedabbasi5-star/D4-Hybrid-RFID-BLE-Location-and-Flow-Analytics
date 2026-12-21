export type UserRole = 'Admin' | 'Supervisor' | 'Operator' | 'Viewer';

export type PositioningMode =
  | 'BLE_AOA'
  | 'BLE_RSSI_ZONE'
  | 'SIMULATED';

export type DataSource = 'HARDWARE' | 'SIMULATOR';

export type MovementState =
  | 'MOVING'
  | 'STATIONARY'
  | 'DWELL_ANOMALY'
  | 'SIGNAL_LOST';

export type AlertSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type AlertStatus =
  | 'OPEN'
  | 'ACKNOWLEDGED'
  | 'INVESTIGATING'
  | 'RESOLVED'
  | 'DISMISSED'
  | 'ESCALATED';

export type AlertCategory =
  | 'UNEXPECTED_INVENTORY_MOVEMENT'
  | 'MISPLACED_INVENTORY'
  | 'ABNORMAL_DWELL'
  | 'UNUSUAL_ROUTE'
  | 'AISLE_CONGESTION'
  | 'AISLE_BLOCKAGE'
  | 'LOW_BEACON_BATTERY'
  | 'OFFLINE_RFID_READER'
  | 'OFFLINE_BLE_GATEWAY'
  | 'STALE_OBSERVATIONS'
  | 'IDENTITY_MISMATCH'
  | 'SENSOR_QUALITY'
  | 'INCOMPLETE_TRANSFER'
  | 'LOW_LOCATION_CONFIDENCE';

export interface Warehouse {
  id: string;
  name: string;
  code: string;
  width_m: number;
  height_m: number;
  floors: number;
  positioning_mode: PositioningMode;
  dwell_threshold_sec: number;
  congestion_cart_threshold: number;
  created_at: string;
  updated_at: string;
}

export interface WarehouseZone {
  id: string;
  warehouse_id: string;
  code: string;
  name: string;
  zone_type: 'RACK_BAY' | 'AISLE' | 'RECEIVING' | 'DISPATCH' | 'PACKING' | 'RESTRICTED';
  floor: number;
  x_min: number;
  y_min: number;
  x_max: number;
  y_max: number;
  max_capacity_carts: number;
  is_restricted: number;
  color: string;
}

export interface Rack {
  id: string;
  warehouse_id: string;
  zone_id: string;
  code: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  levels: number;
}

export interface StorageBin {
  id: string;
  rack_id: string;
  zone_id: string;
  code: string;
  shelf_level: number;
  x: number;
  y: number;
  max_weight_kg: number;
  max_volume_m3: number;
  hazard_allowed: string;
  expected_sku_id: string | null;
}

export interface RfidReader {
  id: string;
  warehouse_id: string;
  name: string;
  vendor: string;
  protocol: 'LLRP' | 'REST_SDK' | 'SIMULATED_LLRP';
  ip_address: string;
  port: number;
  zone_id: string;
  x: number;
  y: number;
  status: 'ONLINE' | 'OFFLINE' | 'DEGRADED' | 'SIMULATED_OFFLINE';
  supports_phase: number;
  supports_doppler: number;
  last_heartbeat: string;
  config_json: string;
}

export interface RfidAntenna {
  id: string;
  reader_id: string;
  port_number: number;
  zone_id: string;
  rack_id: string | null;
  tx_power_dbm: number;
  azimuth_deg: number;
  status: 'ACTIVE' | 'INACTIVE' | 'FAULT';
  read_count: number;
}

export interface BleGateway {
  id: string;
  warehouse_id: string;
  name: string;
  vendor: string;
  ingest_protocol: 'MQTT' | 'HTTP' | 'SIMULATED';
  mac_address: string;
  zone_id: string;
  x: number;
  y: number;
  status: 'ONLINE' | 'OFFLINE' | 'STALE';
  last_seen: string;
  packet_loss_rate: number;
}

export interface AoaAnchor {
  id: string;
  warehouse_id: string;
  name: string;
  network_address: string;
  zone_id: string;
  x: number;
  y: number;
  z: number;
  orientation_yaw_deg: number;
  orientation_pitch_deg: number;
  calibrated: number;
  calibration_error_m: number | null;
  status: 'ONLINE' | 'OFFLINE' | 'UNCALIBRATED';
  last_seen: string;
}

export interface BleBeacon {
  id: string;
  mac_address: string;
  asset_id: string | null;
  adv_interval_ms: number;
  battery_pct: number;
  tx_power_dbm: number;
  supports_accel: number;
  supports_env: number;
  last_seen: string;
  last_rssi: number | null;
  status: 'ACTIVE' | 'LOW_BATTERY' | 'STALE' | 'UNPAIRED';
}

export interface Asset {
  id: string;
  code: string;
  name: string;
  asset_type: 'CART' | 'TOTE' | 'PALLET' | 'FORKLIFT';
  warehouse_id: string;
  beacon_id: string | null;
  current_zone_id: string | null;
  est_x: number | null;
  est_y: number | null;
  position_uncertainty_m: number;
  location_confidence: number;
  movement_state: MovementState;
  speed_mps: number;
  heading_deg: number;
  dwell_seconds: number;
  zone_entered_at: string;
  last_seen: string;
  sensor_reliability: number;
  positioning_mode: PositioningMode;
  data_source: DataSource;
}

export interface Sku {
  id: string;
  sku_code: string;
  name: string;
  category: string;
  weight_kg: number;
  volume_m3: number;
  hazard_class: 'NONE' | 'FLAMMABLE' | 'ESD_SENSITIVE' | 'HEAVY';
  pick_frequency_daily: number;
  unit_value_usd: number;
}

export interface InventoryItem {
  id: string;
  epc: string;
  sku_id: string;
  sku_code?: string;
  sku_name?: string;
  warehouse_id: string;
  expected_bin_id: string;
  expected_zone_id: string;
  observed_bin_id: string | null;
  observed_zone_id: string | null;
  associated_asset_id: string | null;
  status: 'IN_EXPECTED_BIN' | 'MISPLACED' | 'IN_TRANSIT' | 'MISSING' | 'UNEXPECTED_SHELF' | 'DELIVERED';
  last_rssi: number | null;
  last_reader_id: string | null;
  last_antenna_id: string | null;
  last_seen: string;
  occluded: number;
}

export interface CanonicalEvent {
  id: string;
  idempotency_key: string;
  event_type: 'RFID_READ' | 'BLE_ADV' | 'AOA_MEASUREMENT' | 'ASSET_ZONE_CHANGE';
  source_id: string;
  subject_id: string;
  zone_id: string | null;
  x: number | null;
  y: number | null;
  rssi: number | null;
  event_ts: string;
  ingested_at: string;
  data_source: DataSource;
  is_simulated: number;
  payload_json: string;
}

export interface SensorFusionResult {
  asset_id: string;
  zone_id: string;
  zone_probabilities: Record<string, number>;
  est_x: number | null;
  est_y: number | null;
  uncertainty_m: number;
  confidence: number;
  sensor_reliability: number;
  movement_state: MovementState;
  positioning_mode: PositioningMode;
  evidence: string[];
  model_version: string;
  inference_mode: 'ML_MODEL' | 'DETERMINISTIC_FALLBACK';
  is_simulated: boolean;
  computed_at: string;
}

export interface IdentityAssociation {
  id: string;
  epc: string;
  inventory_item_id: string;
  asset_id: string;
  confidence: number;
  status: 'SUSPECTED' | 'PROBABLE' | 'CONFIRMED' | 'NEEDS_VERIFICATION' | 'REJECTED' | 'EXPIRED';
  evidence_json: string;
  created_at: string;
  updated_at: string;
}

export interface AlertRecord {
  id: string;
  category: AlertCategory;
  severity: AlertSeverity;
  related_entity_type: 'ASSET' | 'INVENTORY' | 'DEVICE' | 'ZONE';
  related_entity_id: string;
  zone_id: string | null;
  location_label: string;
  detected_at: string;
  ai_confidence: number;
  evidence: string;
  recommended_action: string;
  status: AlertStatus;
  operator_notes: string;
  acknowledged_by: string | null;
  resolved_at: string | null;
  is_simulated: number;
}
