import { db, seedSampleWarehouse } from '../db.js';
import {
  aoaAdapter,
  bleAdapter,
  ingestAoaMeasurement,
  ingestBleObservation,
  ingestRfidObservation,
  llrpAdapter,
} from '../collectors/adapters.js';
import { createAlertIfNew, reconcileInventoryAndAssociations, runSensorFusionForAsset } from '../fusion/fusionEngine.js';
import { forecastCongestion, isDeterministicFallbackMode, predictAssetTrajectories } from '../ai/mlEngine.js';

export type BroadcastFn = (event: string, payload: unknown) => void;

interface SimAssetMotion {
  assetId: string;
  targetX: number;
  targetY: number;
  pausedForDwell: boolean;
}

class DeviceSimulator {
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private tickCount = 0;
  private transfer: {assetId:string; itemId:string; epc:string; origin:string; started:number; lastRead:number; departed:boolean} | null = null;
  private tickIntervalMs = 2000;
  private motionTargets = new Map<string, SimAssetMotion>();
  private broadcast: BroadcastFn = () => {};

  setBroadcaster(fn: BroadcastFn): void {
    this.broadcast = fn;
  }

  getStatus() {
    return {
      running: this.running,
      tickCount: this.tickCount,
      tickIntervalMs: this.tickIntervalMs,
      pausedAssets: Array.from(this.motionTargets.values())
        .filter((m) => m.pausedForDwell)
        .map((m) => m.assetId),
    };
  }

  private scheduleNextTick(): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.running) return;
      try {
        this.runTick();
      } catch (err) {
        console.error('[DeviceSimulator] Tick error:', err);
      }
      this.scheduleNextTick();
    }, this.tickIntervalMs);
  }

  start(intervalMs = 2000): void {
    this.tickIntervalMs = Math.max(800, Math.min(10000, intervalMs));
    if (this.running) return;
    this.running = true;
    try {
      this.runTick();
    } catch (err) {
      console.error('[DeviceSimulator] Initial tick error:', err);
    }
    this.scheduleNextTick();
    this.broadcast('simulator:state', this.getStatus());
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.broadcast('simulator:state', this.getStatus());
  }

  reset(): void {
    const wasRunning = this.running;
    this.stop();
    this.transfer = null;
    this.motionTargets.clear();
    this.tickCount = 0;
    seedSampleWarehouse();
    if (wasRunning) this.start(this.tickIntervalMs);
    this.broadcast('simulator:reset', { resetAt: new Date().toISOString() });
  }

  // Operator Action 2: Move a cart between warehouse zones
  moveCartToZone(assetId: string, zoneId: string): { ok: boolean; message: string } {
    const zone = db.prepare('SELECT id, name, x_min, x_max, y_min, y_max FROM warehouse_zones WHERE id = ?').get(zoneId) as
      | { id: string; name: string; x_min: number; x_max: number; y_min: number; y_max: number }
      | undefined;
    if (!zone) return { ok: false, message: `Unknown zone ${zoneId}` };

    const cx = Number(((zone.x_min + zone.x_max) / 2 + (Math.random() - 0.5) * 1.8).toFixed(2));
    const cy = Number(((zone.y_min + zone.y_max) / 2 + (Math.random() - 0.5) * 1.4).toFixed(2));

    this.motionTargets.set(assetId, { assetId, targetX: cx, targetY: cy, pausedForDwell: false });
    db.prepare('UPDATE assets SET est_x = ?, est_y = ?, speed_mps = 1.25, movement_state = ? WHERE id = ?').run(
      cx,
      cy,
      'MOVING',
      assetId
    );
    this.emitTelemetryForAsset(assetId, cx, cy);
    const fusion = runSensorFusionForAsset(assetId, { useDeterministicFallback: isDeterministicFallbackMode() });
    this.broadcast('fusion:update', { assetId, fusion });
    return { ok: true, message: `Moved ${assetId} toward ${zone.name} (${cx}m, ${cy}m)` };
  }

  // Simulate observations only. The same reconciler handles hardware and demo pickups.
  transferCartonToCart(itemId: string, assetId: string): {ok:boolean;message:string} {
    if (!this.running) return {ok:false,message:'Start the simulator before running a pickup.'};
    if (this.transfer) return {ok:false,message:'A simulated pickup is already running.'};
    const item = db.prepare(`SELECT epc,expected_zone_id FROM inventory_items WHERE id=? AND data_source='SIMULATOR'
      AND associated_asset_id IS NULL AND occluded=0 AND status='IN_EXPECTED_BIN'`).get(itemId);
    const cart = db.prepare("SELECT id FROM assets WHERE id=? AND asset_type='CART' AND data_source='SIMULATOR'").get(assetId);
    if (!item || !cart) return {ok:false,message:'Choose a simulated cart and a visible carton in its expected bay.'};
    const origin = String(item.expected_zone_id);
    this.transfer = {assetId,itemId,epc:String(item.epc),origin,started:Date.now(),lastRead:0,departed:false};
    this.moveCartToZone(assetId,origin);
    this.simulatePickup();
    return {ok:true,message:'Pickup started. Watch the cart and review the evidence under RFID/BLE Identity Verification.'};
  }

  private simulatePickup() {
    const t=this.transfer;
    if (!t) return;
    const now=Date.now();
    const reader=t.origin==='Z-BAYA'?'RDR-BAY-A':'RDR-BAY-B';
    const destination=t.origin==='Z-BAYA'?'Z-BAYB':'Z-BAYA';
    const read=(epc:string,readerId:string)=>{
      ingestRfidObservation(llrpAdapter.normalizePayload({reader_id:readerId,antenna_id:readerId+'-ANT1',
        epc,rssi:-54,observed_at:new Date(now).toISOString()},'SIMULATOR',true));
    };
    try {
      if (now-t.started<4000 || t.lastRead===t.started || !t.lastRead) {
        if (!t.lastRead || now-t.lastRead>=1300) {
          read(t.epc,reader);
          if (!t.lastRead) t.started=now;
          t.lastRead=now;
        }
        return;
      }
      read('DEMO-REFERENCE-'+reader,reader);
      if (!t.departed && now-t.lastRead>=9000) {
        reconcileInventoryAndAssociations();
        this.moveCartToZone(t.assetId,destination);
        t.departed=true;
        return;
      }
      if (t.departed && now-t.lastRead>=15000) {
        read(t.epc,destination==='Z-BAYA'?'RDR-BAY-A':'RDR-BAY-B');
        this.transfer=null;
      }
    } catch (error) {
      this.transfer=null;
      console.warn('Pickup interrupted by unavailable reader',error);
    }
  }

  // Operator Action 4: Place an RFID item in an incorrect rack bay
  misplaceItem(itemId: string, wrongZoneId = 'Z-BAYB'): { ok: boolean; message: string } {
    const item = db
      .prepare('SELECT id, epc, expected_zone_id, expected_bin_id FROM inventory_items WHERE id = ?')
      .get(itemId) as { id: string; epc: string; expected_zone_id: string; expected_bin_id: string } | undefined;
    if (!item) return { ok: false, message: `Item ${itemId} not found` };

    const targetZone = wrongZoneId === item.expected_zone_id ? (item.expected_zone_id === 'Z-BAYA' ? 'Z-BAYB' : 'Z-BAYA') : wrongZoneId;
    const readerId = targetZone === 'Z-BAYA' ? 'RDR-BAY-A' : 'RDR-BAY-B';
    const reader = db.prepare('SELECT status FROM rfid_readers WHERE id = ?').get(readerId) as { status: string } | undefined;
    if (reader && reader.status !== 'ONLINE') {
      db.prepare("UPDATE rfid_readers SET status = 'ONLINE' WHERE id = ?").run(readerId);
    }

    const wrongBin = db.prepare('SELECT id FROM storage_bins WHERE zone_id = ? LIMIT 1').get(targetZone) as { id: string } | undefined;
    const now = new Date().toISOString();

    const obs = llrpAdapter.normalizePayload(
      {
        reader_id: readerId,
        antenna_id: `${readerId}-ANT2`,
        epc: item.epc,
        rssi: -52,
        phase_rad: 1.42,
        observed_at: now,
        sim_scenario: 'MISPLACED_ITEM',
      },
      'SIMULATOR',
      true
    );
    ingestRfidObservation(obs);

    db.prepare("UPDATE inventory_items SET observed_zone_id = ?, observed_bin_id = ?, status = 'MISPLACED', associated_asset_id = NULL WHERE id = ?").run(
      targetZone,
      wrongBin?.id ?? null,
      item.id
    );

    reconcileInventoryAndAssociations();
    this.broadcast('telemetry:tick', { type: 'MISPLACED_ITEM', itemId, targetZone });
    return { ok: true, message: `Placed EPC ${item.epc} in incorrect zone ${targetZone} (expected ${item.expected_zone_id})` };
  }

  // Operator Action 5: Pause a cart in aisle to trigger abnormal dwell event
  triggerAbnormalDwell(assetId: string): { ok: boolean; message: string } {
    const asset = db.prepare('SELECT id, code FROM assets WHERE id = ?').get(assetId) as { id: string; code: string } | undefined;
    if (!asset) return { ok: false, message: `Asset ${assetId} not found` };

    const aisleZone = db.prepare("SELECT id, x_min, x_max, y_min, y_max FROM warehouse_zones WHERE id = 'Z-AISLE'").get() as {
      id: string;
      x_min: number;
      x_max: number;
      y_min: number;
      y_max: number;
    };
    const ax = Number(((aisleZone.x_min + aisleZone.x_max) / 2).toFixed(2));
    const ay = Number(((aisleZone.y_min + aisleZone.y_max) / 2).toFixed(2));
    const pastEntered = new Date(Date.now() - 135_000).toISOString();

    this.motionTargets.set(assetId, { assetId, targetX: ax, targetY: ay, pausedForDwell: true });
    db.prepare(
      `UPDATE assets SET current_zone_id = 'Z-AISLE', est_x = ?, est_y = ?, speed_mps = 0, movement_state = 'DWELL_ANOMALY', zone_entered_at = ?, dwell_seconds = 135 WHERE id = ?`
    ).run(ax, ay, pastEntered, assetId);

    this.emitTelemetryForAsset(assetId, ax, ay);
    runSensorFusionForAsset(assetId, { useDeterministicFallback: isDeterministicFallbackMode() });
    this.broadcast('telemetry:tick', { type: 'ABNORMAL_DWELL', assetId });
    return { ok: true, message: `Paused ${asset.code} in Main Aisle for 135s dwell anomaly` };
  }

  // Operator Action 6: Introduce aisle congestion
  introduceAisleCongestion(): { ok: boolean; message: string } {
    const assets = db.prepare("SELECT id, code FROM assets WHERE data_source='SIMULATOR' LIMIT 3").all() as Array<{ id: string; code: string }>;
    const coords = [
      [18.5, 12.2],
      [21.5, 13.4],
      [24.2, 12.8],
    ];
    assets.forEach((a, idx) => {
      const [x, y] = coords[idx % coords.length];
      this.motionTargets.set(a.id, { assetId: a.id, targetX: x, targetY: y, pausedForDwell: true });
      db.prepare(
        `UPDATE assets SET current_zone_id = 'Z-AISLE', est_x = ?, est_y = ?, speed_mps = 0.15, movement_state = 'STATIONARY' WHERE id = ?`
      ).run(x, y, a.id);
      this.emitTelemetryForAsset(a.id, x, y);
      runSensorFusionForAsset(a.id, { useDeterministicFallback: isDeterministicFallbackMode() });
    });

    const forecasts = forecastCongestion();
    this.broadcast('congestion:update', forecasts);
    return { ok: true, message: `Converged ${assets.length} carts in Main Central Aisle (AISLE-M1)` };
  }

  // Operator Action 7: Disable / restore BLE gateway
  toggleBleGateway(gatewayId: string, online: boolean): { ok: boolean; message: string } {
    const status = online ? 'ONLINE' : 'OFFLINE';
    db.prepare('UPDATE ble_gateways SET status = ?, last_seen = ? WHERE id = ?').run(status, new Date().toISOString(), gatewayId);
    if (!online) {
      createAlertIfNew({
        category: 'OFFLINE_BLE_GATEWAY',
        severity: 'HIGH',
        related_entity_type: 'DEVICE',
        related_entity_id: gatewayId,
        zone_id: null,
        location_label: gatewayId,
        ai_confidence: 1.0,
        evidence: `BLE Gateway ${gatewayId} stopped sending MQTT/HTTP keepalives (simulated outage).`,
        recommended_action: 'Verify PoE switch link and MQTT broker connectivity; fusion engine continues with degraded RSSI confidence.',
        is_simulated: true,
      });
    }
    this.broadcast('device:status', { deviceType: 'BLE_GATEWAY', id: gatewayId, status });
    return { ok: true, message: `BLE Gateway ${gatewayId} set to ${status}` };
  }

  // Operator Action 8: Simulate RFID reader outage / restore
  toggleRfidReader(readerId: string, online: boolean): { ok: boolean; message: string } {
    const status = online ? 'ONLINE' : 'SIMULATED_OFFLINE';
    db.prepare('UPDATE rfid_readers SET status = ?, last_heartbeat = ? WHERE id = ?').run(status, new Date().toISOString(), readerId);
    if (!online) {
      createAlertIfNew({
        category: 'OFFLINE_RFID_READER',
        severity: 'HIGH',
        related_entity_type: 'DEVICE',
        related_entity_id: readerId,
        zone_id: null,
        location_label: readerId,
        ai_confidence: 1.0,
        evidence: `UHF RFID reader ${readerId} LLRP socket disconnected (simulated outage).`,
        recommended_action: 'Check LLRP port 5084 and reader power; auto-reconnect backoff active.',
        is_simulated: true,
      });
    }
    this.broadcast('device:status', { deviceType: 'RFID_READER', id: readerId, status });
    return { ok: true, message: `RFID Reader ${readerId} set to ${status}` };
  }

  // Operator Action 9: Rotate / occlude RFID tag to simulate missed reads
  occludeRfidTag(itemId: string, occluded: boolean): { ok: boolean; message: string } {
    db.prepare("UPDATE inventory_items SET occluded = ?, status = CASE WHEN ? = 1 THEN 'MISSING' ELSE 'IN_EXPECTED_BIN' END WHERE id = ?").run(
      occluded ? 1 : 0,
      occluded ? 1 : 0,
      itemId
    );
    if (occluded) {
      createAlertIfNew({
        category: 'STALE_OBSERVATIONS',
        severity: 'MEDIUM',
        related_entity_type: 'INVENTORY',
        related_entity_id: itemId,
        zone_id: null,
        location_label: itemId,
        ai_confidence: 0.87,
        evidence: `RFID tag ${itemId} missed consecutive read cycles (simulated RF occlusion/tag rotation).`,
        recommended_action: 'Inspect shelf orientation or metallic shielding near bin.',
        is_simulated: true,
      });
    }
    this.broadcast('telemetry:tick', { type: 'TAG_OCCLUSION', itemId, occluded });
    return { ok: true, message: `Tag ${itemId} occlusion set to ${occluded}` };
  }

  private emitTelemetryForAsset(assetId: string, x: number, y: number): void {
    const asset = db
      .prepare('SELECT id, beacon_id, speed_mps, warehouse_id FROM assets WHERE id = ?')
      .get(assetId) as { id: string; beacon_id: string | null; speed_mps: number; warehouse_id: string } | undefined;
    if (!asset?.beacon_id) return;

    const beacon = db.prepare('SELECT battery_pct FROM ble_beacons WHERE id = ?').get(asset.beacon_id) as
      | { battery_pct: number }
      | undefined;
    const gateways = db
      .prepare("SELECT id, x, y FROM ble_gateways WHERE warehouse_id = ? AND status = 'ONLINE'")
      .all(asset.warehouse_id) as Array<{ id: string; x: number; y: number }>;

    const nowIso = new Date().toISOString();
    for (const gw of gateways) {
      const dist = Math.max(1, Math.hypot(x - gw.x, y - gw.y));
      const noise = (Math.random() - 0.5) * 4.5;
      const rssi = Math.round(-53 - 24 * Math.log10(dist) + noise);

      const bleInput = bleAdapter.normalizePayload(
        {
          gateway_id: gw.id,
          beacon_id: asset.beacon_id,
          rssi,
          packet_count: 4,
          battery_pct: beacon?.battery_pct ?? 90,
          accel_x: Number((asset.speed_mps * 0.25 + (Math.random() - 0.5) * 0.1).toFixed(3)),
          accel_y: Number(((Math.random() - 0.5) * 0.08).toFixed(3)),
          accel_z: 9.81,
          temp_c: 21.4,
          humidity_pct: 44.2,
          observed_at: nowIso,
        },
        'SIMULATOR',
        true
      );
      try {
        ingestBleObservation(bleInput);
      } catch {
        // Ignore if gateway offline
      }
    }

    const wh = db
      .prepare('SELECT positioning_mode FROM warehouses WHERE id = ?')
      .get(asset.warehouse_id) as { positioning_mode: string };

    if (wh.positioning_mode === 'BLE_AOA' || wh.positioning_mode === 'SIMULATED') {
      const anchors = db
        .prepare("SELECT id, x, y FROM aoa_anchors WHERE warehouse_id = ? AND status = 'ONLINE' LIMIT 2")
        .all(asset.warehouse_id) as Array<{ id: string; x: number; y: number }>;

      for (const anc of anchors) {
        const az = Number(((Math.atan2(y - anc.y, x - anc.x) * 180) / Math.PI).toFixed(1));
        const aoaInput = aoaAdapter.normalizePayload(
          {
            anchor_id: anc.id,
            beacon_id: asset.beacon_id,
            azimuth_deg: az,
            elevation_deg: -28,
            calc_x: Number((x + (Math.random() - 0.5) * 0.45).toFixed(2)),
            calc_y: Number((y + (Math.random() - 0.5) * 0.45).toFixed(2)),
            confidence: 0.9,
            covariance: [
              [0.18, 0.02],
              [0.02, 0.18],
            ],
            observed_at: nowIso,
          },
          'SIMULATOR',
          true
        );
        try {
          ingestAoaMeasurement(aoaInput);
        } catch {
          // Ignore if anchor offline
        }
      }
    }
  }

  private runTick(): void {
    this.tickCount++;
    const nowIso = new Date().toISOString();
    let trajectories: ReturnType<typeof predictAssetTrajectories> = [];
    let congestion: ReturnType<typeof forecastCongestion> = [];

    db.exec('SAVEPOINT simulator_tick');
    try {
      const assets = db.prepare("SELECT id, est_x, est_y, speed_mps, movement_state FROM assets WHERE data_source='SIMULATOR'").all() as Array<{
        id: string;
        est_x: number | null;
        est_y: number | null;
        speed_mps: number;
        movement_state: string;
      }>;

      // Move unpaused assets smoothly along warehouse corridor waypoints
      const waypoints = [
        [6.5, 8.0],
        [14.0, 12.5],
        [22.0, 13.0],
        [22.0, 5.0],
        [33.5, 5.5],
        [42.5, 13.5],
        [32.0, 13.0],
        [18.0, 21.0],
      ];

      const fallback = isDeterministicFallbackMode();

      this.simulatePickup();
      for (const a of assets) {
        if (a.id===this.transfer?.assetId) {
          const zone=this.transfer.departed ? (this.transfer.origin==='Z-BAYA'?'Z-BAYB':'Z-BAYA') : this.transfer.origin;
          this.emitTelemetryForAsset(a.id,20,zone==='Z-BAYA'?5:21);
          runSensorFusionForAsset(a.id,{useDeterministicFallback:fallback});
          continue;
        }
        let motion = this.motionTargets.get(a.id);
        if (!motion) {
          const wp = waypoints[(this.tickCount + a.id.length) % waypoints.length];
          motion = { assetId: a.id, targetX: wp[0], targetY: wp[1], pausedForDwell: a.movement_state === 'DWELL_ANOMALY' };
          this.motionTargets.set(a.id, motion);
        }

        let nx = a.est_x ?? 16;
        let ny = a.est_y ?? 13;
        let speed = a.speed_mps;

        if (!motion.pausedForDwell) {
          const dx = motion.targetX - nx;
          const dy = motion.targetY - ny;
          const dist = Math.hypot(dx, dy);
          if (dist < 1.2) {
            const nextWp = waypoints[Math.floor(Math.random() * waypoints.length)];
            motion.targetX = nextWp[0];
            motion.targetY = nextWp[1];
            speed = 0.0;
          } else {
            const step = 1.6;
            nx = Number((nx + (dx / dist) * step).toFixed(2));
            ny = Number((ny + (dy / dist) * step).toFixed(2));
            speed = Number((0.8 + Math.random() * 0.55).toFixed(2));
          }
          db.prepare('UPDATE assets SET est_x = ?, est_y = ?, speed_mps = ? WHERE id = ?').run(nx, ny, speed, a.id);
        } else {
          db.prepare('UPDATE assets SET speed_mps = 0 WHERE id = ?').run(a.id);
        }

        this.emitTelemetryForAsset(a.id, nx, ny);
        runSensorFusionForAsset(a.id, { useDeterministicFallback: fallback });
      }

      // Periodic RFID shelf sweep for non-occluded inventory items
      const sampleItems = db
        .prepare("SELECT id, epc, expected_zone_id, observed_zone_id, occluded FROM inventory_items WHERE data_source='SIMULATOR' AND associated_asset_id IS NULL AND status!='DELIVERED' ORDER BY id")
        .all() as Array<{ id: string; epc: string; expected_zone_id: string; observed_zone_id: string | null; occluded: number }>;

      // Sweep the full visible inventory instead of randomly dropping tags.
      for (const it of sampleItems) {
        if (it.occluded || it.id===this.transfer?.itemId) continue;
        const zone = it.observed_zone_id ?? it.expected_zone_id;
        const readerId = zone === 'Z-BAYB' ? 'RDR-BAY-B' : 'RDR-BAY-A';
        try {
          const obs = llrpAdapter.normalizePayload(
            {
              reader_id: readerId,
              antenna_id: `${readerId}-ANT${(Number(it.id.slice(-3)) % 4) + 1}`,
              epc: it.epc,
              rssi: Math.round(-54 - Math.random() * 14),
              phase_rad: Number((Math.random() * 3.14).toFixed(2)),
              observed_at: nowIso,
            },
            'SIMULATOR',
            true
          );
          ingestRfidObservation(obs);
        } catch {
          // Reader offline
        }
      }

      reconcileInventoryAndAssociations();
      trajectories = predictAssetTrajectories();
      congestion = forecastCongestion();
      db.exec('RELEASE simulator_tick');
    } catch (err) {
      try {
        db.exec('ROLLBACK TO simulator_tick; RELEASE simulator_tick');
      } catch {
        // ignore rollback errors
      }
      throw err;
    }

    this.broadcast('telemetry:tick', {
      tick: this.tickCount,
      timestamp: nowIso,
      trajectoriesCount: trajectories.length,
      congestionZones: congestion.filter((c) => c.congestion_probability >= 0.5).length,
    });
  }
}

export const deviceSimulator = new DeviceSimulator();
