export type UserRole = 'Admin' | 'Supervisor' | 'Operator' | 'Viewer';

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
}

export type PositioningMode = 'BLE_AOA' | 'BLE_RSSI_ZONE' | 'SIMULATED';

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
}

export interface WarehouseZone {
  id: string;
  warehouse_id: string;
  code: string;
  name: string;
  zone_type: string;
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
  sku_code?: string;
  sku_name?: string;
}

export interface Asset {
  id: string;
  code: string;
  name: string;
  asset_type: string;
  beacon_id: string | null;
  current_zone_id: string | null;
  zone_name?: string;
  zone_code?: string;
  est_x: number | null;
  est_y: number | null;
  position_uncertainty_m: number;
  location_confidence: number;
  movement_state: 'MOVING' | 'STATIONARY' | 'DWELL_ANOMALY' | 'SIGNAL_LOST';
  speed_mps: number;
  heading_deg: number;
  dwell_seconds: number;
  last_seen: string;
  sensor_reliability: number;
  positioning_mode: PositioningMode;
  data_source: 'HARDWARE' | 'SIMULATOR';
  battery_pct?: number;
  last_rssi?: number;
}

export interface InventoryItem {
  id: string;
  epc: string;
  sku_id: string;
  sku_code: string;
  sku_name: string;
  category: string;
  hazard_class: string;
  pick_frequency_daily: number;
  expected_bin_id: string;
  expected_bin_code: string;
  expected_zone_id: string;
  expected_zone_name: string;
  observed_bin_id: string | null;
  observed_bin_code: string | null;
  observed_zone_id: string | null;
  observed_zone_name: string | null;
  associated_asset_id: string | null;
  associated_asset_code: string | null;
  status: string;
  last_rssi: number | null;
  last_reader_id: string | null;
  last_antenna_id: string | null;
  last_seen: string;
  occluded: number;
}

export interface AlertItem {
  id: string;
  category: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  related_entity_type: string;
  related_entity_id: string;
  zone_id: string | null;
  location_label: string;
  detected_at: string;
  ai_confidence: number;
  evidence: string;
  recommended_action: string;
  status: string;
  operator_notes: string;
  acknowledged_by: string | null;
  resolved_at: string | null;
  is_simulated: number;
}

export interface RfidReader {
  id: string;
  name: string;
  vendor: string;
  protocol: string;
  ip_address: string;
  port: number;
  zone_id: string;
  x: number;
  y: number;
  status: string;
  supports_phase: number;
  supports_doppler: number;
  last_heartbeat: string;
}

export interface BleGateway {
  id: string;
  name: string;
  vendor: string;
  ingest_protocol: string;
  mac_address: string;
  zone_id: string;
  x: number;
  y: number;
  status: string;
  last_seen: string;
  packet_loss_rate: number;
}

export interface AoaAnchor {
  id: string;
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
  status: string;
  last_seen: string;
}
