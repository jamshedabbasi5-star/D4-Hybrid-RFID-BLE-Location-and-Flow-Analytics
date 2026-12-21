import { db } from '../db.js';
import { createAlertIfNew } from './alerts.js';

export function qualityAlert(id: string, simulated: boolean, evidence: string, action: string) {
  createAlertIfNew({ category: 'SENSOR_QUALITY', severity: 'MEDIUM', related_entity_type: 'DEVICE',
    related_entity_id: id, zone_id: null, location_label: id, ai_confidence: 0,
    evidence, recommended_action: action, is_simulated: simulated });
}

export function observationTime(time: string, device: string, simulated: boolean) {
  const ms = Date.parse(time);
  if (!Number.isFinite(ms)) throw new Error('Invalid observation timestamp');
  const age = Date.now() - ms;
  if (age < -2000 || age > 30000) {
    qualityAlert(device,simulated,'Observation timestamp differs from server by '+Math.round(age/1000)+' seconds.',
      'Check the device clock and delivery latency. Historical records are excluded from current positions.');
  }
  if (age < -2000) throw new Error('Future observation timestamp');
  return new Date(ms).toISOString();
}

type Fix = {anchor_id:string; calc_x:number|null; calc_y:number|null; confidence:number; observed_at:string};
export function validFixes<T extends Fix>(rows:T[], assetId:string, warehouse:string, simulated:boolean) {
  const anchors = db.prepare(`SELECT id,calibrated,status FROM aoa_anchors WHERE warehouse_id=?`).all(warehouse);
  const bounds = db.prepare('SELECT width_m,height_m FROM warehouses WHERE id=?').get(warehouse)!;
  const previous = db.prepare(`SELECT est_x,est_y,computed_at FROM sensor_fusion_results
    WHERE asset_id=? AND is_simulated=? AND uncertainty_m<2 AND est_x IS NOT NULL
    ORDER BY computed_at DESC LIMIT 1`).get(assetId,Number(simulated));
  const seen = new Set<string>();
  const valid = rows.filter(row=>{
    if (seen.has(row.anchor_id)) return false;
    seen.add(row.anchor_id);
    const anchor = anchors.find(a=>a.id===row.anchor_id);
    const x=row.calc_x, y=row.calc_y, time=Date.parse(row.observed_at);
    if (!anchor?.calibrated || anchor.status!=='ONLINE' || x===null || y===null ||
        x<0 || y<0 || x>Number(bounds.width_m) || y>Number(bounds.height_m) || row.confidence<0.35) {
      qualityAlert(row.anchor_id,simulated,'AoA fix excluded: calibration, bounds or signal quality failed.',
        'Check anchor calibration and calculated coordinates.');
      return false;
    }
    if (previous && !simulated) {
      const seconds = (time-Date.parse(String(previous.computed_at)))/1000;
      if (seconds < 0) return false;
      if (Math.hypot(x-Number(previous.est_x),y-Number(previous.est_y))>2+4*seconds) {
        qualityAlert(row.anchor_id,simulated,'Implausible position jump for '+assetId+'. Fix excluded.',
          'Inspect timestamps and anchor alignment.'); return false;
      }
    }
    return true;
  });
  if (!valid.length) return [];
  const current = valid.filter(r=>Date.parse(valid[0].observed_at)-Date.parse(r.observed_at)<=1500);
  return current.filter(row=>{
    const agreeing = current.filter(other=>Math.hypot(row.calc_x!-other.calc_x!,row.calc_y!-other.calc_y!)<=3);
    if (agreeing.length>current.length/2) return true;
    qualityAlert(row.anchor_id,simulated,'Conflicting AoA positions for '+assetId+'. Fix excluded.',
      'Inspect anchor alignment and coordinate frames.');
    return false;
  });
}

// Compare each new transition against the preceding 200 transitions of
// the same asset type and source. Never train on the transition under review.
export function assessRoute(assetId:string, from:string, to:string, simulated:boolean, at:string) {
  const zone = db.prepare('SELECT is_restricted,name FROM warehouse_zones WHERE id=?').get(to);
  if (!zone || db.prepare(`SELECT 1 FROM route_permissions WHERE asset_id=? AND from_zone=? AND to_zone=? AND expires_at>=?`)
    .get(assetId,from,to,at)) return;
  const rows = db.prepare(`SELECT t.to_zone_id FROM zone_transitions t JOIN assets a ON a.id=t.asset_id
    JOIN assets subject ON subject.id=? AND subject.warehouse_id=a.warehouse_id AND subject.asset_type=a.asset_type
    WHERE t.from_zone_id=? AND t.is_simulated=? AND t.transition_ts<? ORDER BY t.transition_ts DESC LIMIT 200`)
    .all(assetId,from,Number(simulated),at);
  const count = rows.filter(r=>r.to_zone_id===to).length;
  if (!zone.is_restricted && (rows.length<20 || count/rows.length>=0.05)) return;
  createAlertIfNew({ category:'UNUSUAL_ROUTE', severity:zone.is_restricted?'HIGH':'MEDIUM', related_entity_type:'ASSET',
    related_entity_id:assetId, zone_id:to,location_label:String(zone.name),is_simulated:simulated,
    ai_confidence:0,evidence:from+' to '+to+' occurred in '+count+' of '+rows.length+' previous departures. '+
      (zone.is_restricted?'Restricted destination. ':'')+'No active route exception.',
    recommended_action:'Verify the assigned task and route authorization with the supervisor.' });
}

export function checkStaleDevices(now=Date.now()) {
  for (const [table,key,device] of [['rfid_raw_observations','reader_id','RFID reader'],
    ['ble_raw_observations','gateway_id','BLE gateway'],['aoa_measurements','anchor_id','AoA locator']]) {
    const rows = db.prepare(`SELECT ${key} AS id, MAX(observed_at) AS seen FROM ${table}
      WHERE is_simulated=0 AND observed_at>=? GROUP BY ${key}`).all(new Date(now-3600000).toISOString());
    for (const r of rows) if (now-Date.parse(String(r.seen))>60000) {
      qualityAlert(String(r.id),false,device+' has no fresh observations for over 60 seconds.',
        'Verify coverage and device connectivity. Silence alone does not prove a failure.');
    }
  }
}
