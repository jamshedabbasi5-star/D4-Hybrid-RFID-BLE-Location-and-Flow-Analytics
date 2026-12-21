import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { createAlertIfNew } from './alerts.js';

type Item = {
  id: string; warehouse_id: string; epc: string; expected_zone_id: string; observed_zone_id: string;
  last_seen: string; last_antenna_id: string; last_reader_id: string; data_source: string;
  associated_asset_id: string | null; status: string; occluded: number;
};
type Mapping = {
  id: string; inventory_item_id: string; asset_id: string; pickup_at: string; origin_zone: string;
  status: string; evidence_json: string; is_simulated: number; code: string;
};
const iso = (ms: number) => new Date(ms).toISOString();
const pending = ['SUSPECTED', 'PROBABLE', 'NEEDS_VERIFICATION'];
const reviewAfter = 180_000;

function alert(item: Item, category: 'IDENTITY_MISMATCH' | 'MISPLACED_INVENTORY' | 'INCOMPLETE_TRANSFER' | 'UNEXPECTED_INVENTORY_MOVEMENT',
  evidence: string, action: string) {
  createAlertIfNew({
    category, severity: category === 'IDENTITY_MISMATCH' ? 'MEDIUM' : 'HIGH',
    related_entity_type: 'INVENTORY', related_entity_id: item.id, zone_id: item.observed_zone_id,
    location_label: item.observed_zone_id, evidence: item.epc + ' - ' + evidence,
    recommended_action: action, ai_confidence: 0, is_simulated: item.data_source === 'SIMULATOR',
  });
}

// Read only independent, reliable fixes. A linked item's RFID observation must
// never confirm its own delivery by pulling the cart into the receiving zone.
function cartsAt(item: Item, zone: string, time: number) {
  return db.prepare(`SELECT a.id, a.code, MAX(f.confidence) AS quality
    FROM sensor_fusion_results f JOIN assets a ON a.id=f.asset_id
    WHERE a.asset_type='CART' AND a.warehouse_id=? AND a.data_source=?
    AND f.zone_id=? AND f.is_simulated=? AND f.computed_at BETWEEN ? AND ?
    AND f.sensor_reliability>=0.45 AND f.confidence>=0.5 AND f.movement_state!='SIGNAL_LOST'
    AND f.evidence_json NOT LIKE '%RFID support%'
    GROUP BY a.id ORDER BY quality DESC,a.id`).all(item.warehouse_id,item.data_source,zone,
      Number(item.data_source === 'SIMULATOR'),iso(time-10_000),iso(time+10_000)) as Array<{id:string;code:string;quality:number}>;
}

function departed(asset: string, zone: string, sim: number, at: string, until: string) {
  return !!db.prepare(`SELECT 1 FROM zone_transitions WHERE asset_id=? AND from_zone_id=?
    AND is_simulated=? AND session_id='LIVE-SESSION' AND transition_ts BETWEEN ? AND ? LIMIT 1`)
    .get(asset,zone,sim,at,until);
}

function resolve(m: Mapping, status: string, reason: string, now: string, destination: string | null = null) {
  const evidence = [...JSON.parse(m.evidence_json), reason];
  db.prepare('UPDATE identity_mappings SET status=?,evidence_json=?,updated_at=? WHERE id=?')
    .run(status,JSON.stringify(evidence),now,m.id);
  db.prepare('UPDATE transfer_evidence SET resolution=?,destination_zone=? WHERE mapping_id=?')
    .run(reason,destination,m.id);
}

function progress(item: Item, mappings: Mapping[], now: number) {
  const first = mappings[0];
  const at = Date.parse(first.pickup_at);
  const changed = item.last_seen > first.pickup_at;
  const destination = item.observed_zone_id;
  const confirmed = first.status === 'CONFIRMED';
  if (changed && destination === first.origin_zone && !confirmed) {
    for (const m of mappings) resolve(m,'EXPIRED','Tag detected again at origin',iso(now));
    return;
  }
  if (changed && destination !== first.origin_zone && Date.parse(item.last_seen)-at <= reviewAfter) {
    const present = cartsAt(item,destination,Date.parse(item.last_seen));
    const match = mappings.filter(m => present.some(c => c.id === m.asset_id) &&
      departed(m.asset_id,first.origin_zone,m.is_simulated,first.pickup_at,iso(Date.parse(item.last_seen)+10_000)));
    if (match.length === 1 && first.status !== 'NEEDS_VERIFICATION' && mappings.length === 1 && present.length === 1) {
      const m = match[0];
      resolve(m,'CONFIRMED','Destination RFID and independent cart position agree at '+destination,iso(now),destination);
      db.prepare("UPDATE inventory_items SET associated_asset_id=NULL,status='DELIVERED' WHERE id=?").run(item.id);
      return;
    }
    if (now-Date.parse(item.last_seen) >= 10_000 || mappings.length > 1) {
      alert(item,'IDENTITY_MISMATCH','Destination '+destination+' cannot be uniquely matched to a departing cart.',
        'Verify the transfer and the receiving reader with the operator.');
      for (const m of mappings) if (m.status !== 'NEEDS_VERIFICATION' && !confirmed) {
        db.prepare("UPDATE identity_mappings SET status='NEEDS_VERIFICATION',updated_at=? WHERE id=?").run(iso(now),m.id);
      }
    }
  } else if (!changed && first.status === 'SUSPECTED' &&
    departed(first.asset_id, first.origin_zone,first.is_simulated,first.pickup_at,iso(Math.min(now,at+45_000)))) {
    db.prepare("UPDATE identity_mappings SET status='PROBABLE',confidence=0.76,evidence_json=?,updated_at=? WHERE id=?")
      .run(JSON.stringify([...JSON.parse(first.evidence_json),'Cart departed after the last shelf read']),iso(now),first.id);
  }
  if (now-at >= reviewAfter) {
    if (first.status === 'SUSPECTED') {
      resolve(first,'EXPIRED','No corroborating departure',iso(now));
      return;
    }
    alert(item,'INCOMPLETE_TRANSFER','No verified handoff for '+mappings.map(m=>m.code).join(', ')+
      ' since '+first.pickup_at+'.','Check the cart, receiving antenna and physical carton before updating inventory.');
    if (!confirmed) db.prepare("UPDATE identity_mappings SET status='NEEDS_VERIFICATION' WHERE inventory_item_id=? AND status='PROBABLE'").run(item.id);
  }
}

function reconcile(now: number) {
  let associationsCreated = 0, misplacedDetected = 0;
  const items = db.prepare(`SELECT * FROM inventory_items WHERE last_seen BETWEEN ? AND ?
    OR status='MISPLACED' OR id IN (SELECT m.inventory_item_id FROM identity_mappings m
      JOIN transfer_evidence e ON e.mapping_id=m.id WHERE e.resolution IS NULL)`)
    .all(iso(now-60_000),iso(now)) as unknown as Item[];
  for (const item of items) {
    const sim = Number(item.data_source === 'SIMULATOR');
    const open = db.prepare(`SELECT m.*, e.*, a.code FROM identity_mappings m JOIN transfer_evidence e ON e.mapping_id=m.id
      JOIN assets a ON a.id=m.asset_id WHERE m.inventory_item_id=? AND e.resolution IS NULL AND e.is_simulated=? AND a.data_source=iif(e.is_simulated,'SIMULATOR','HARDWARE')`)
      .all(item.id,sim) as unknown as Mapping[];
    if (open.length) { progress(item,open,now); continue; }
    if (item.status === 'MISPLACED' && item.observed_zone_id && item.observed_zone_id !== item.expected_zone_id) {
      misplacedDetected++;
      alert(item,'MISPLACED_INVENTORY','Read at '+item.observed_zone_id+', expected '+item.expected_zone_id+'.',
        'Check the physical shelf and any authorized transfer before relocating the carton.');
      continue;
    }
    const at = Date.parse(item.last_seen);
    if (item.occluded || item.associated_asset_id || item.status !== 'IN_EXPECTED_BIN' ||
        now-at < 8_000 || now-at > 45_000 || !item.last_antenna_id) continue;
    if (db.prepare(`SELECT 1 FROM identity_mappings m JOIN transfer_evidence e ON e.mapping_id=m.id
      WHERE m.inventory_item_id=? AND e.pickup_at=?`).get(item.id,item.last_seen)) continue;
    // Require repeated shelf reads and proof the same antenna continued to
    // observe other products. A quiet reader or one missed read is insufficient.
    const reads = db.prepare(`SELECT COUNT(*) AS n FROM rfid_raw_observations WHERE epc=? AND antenna_id=?
      AND reader_id=? AND is_simulated=? AND observed_at BETWEEN ? AND ?`)
      .get(item.epc,item.last_antenna_id,item.last_reader_id,sim,iso(at-30_000),item.last_seen);
    if (Number(reads?.n)<2) continue;
    const active = db.prepare(`SELECT 1 FROM rfid_raw_observations r JOIN rfid_readers d ON d.id=r.reader_id
      WHERE r.antenna_id=? AND r.reader_id=? AND d.status='ONLINE' AND r.is_simulated=? AND r.epc<>?
      AND r.observed_at BETWEEN ? AND ? LIMIT 1`)
      .get(item.last_antenna_id,item.last_reader_id,sim,item.epc,iso(at+5_000),iso(now));
    if (!active) continue;
    const candidates = cartsAt(item,item.observed_zone_id,at);
    if (!candidates.length && now-at >= 30_000) {
      alert(item,'UNEXPECTED_INVENTORY_MOVEMENT','Shelf reads stopped without a matching cart. The antenna is still active.',
        'Check for tag occlusion or an unrecorded pickup.'); continue;
    }
    for (const cart of candidates) {
      const left = departed(cart.id,item.observed_zone_id,sim,item.last_seen,iso(now));
      const status = candidates.length>1 ? 'NEEDS_VERIFICATION' : left ? 'PROBABLE' : 'SUSPECTED';
      const evidence = ['Repeated reads at '+item.observed_zone_id+' ended '+item.last_seen,
        'Other tags still visible on '+item.last_antenna_id,cart.code+' observed at pickup',
        left ? 'Cart departed after last read' : 'Awaiting departure'];
      if (candidates.length>1) evidence.push('Competing carts: '+candidates.map(c=>c.code).join(', '));
      const id = 'MAP-'+randomUUID();
      db.prepare(`INSERT INTO identity_mappings (id,epc,inventory_item_id,asset_id,confidence,status,evidence_json,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(id,item.epc,item.id,cart.id,candidates.length>1 ? 0.4 : left ? 0.76 : 0.5,
          status,JSON.stringify(evidence),iso(now),iso(now));
      db.prepare('INSERT INTO transfer_evidence(mapping_id,pickup_at,origin_zone,is_simulated) VALUES (?,?,?,?)')
        .run(id,item.last_seen,item.observed_zone_id,sim);
      associationsCreated++;
    }
    if (candidates.length>1) alert(item,'IDENTITY_MISMATCH','Several carts at pickup: '+candidates.map(c=>c.code).join(', '),
      'Review candidates in Devices and confirm the carrying cart.');
  }
  return { associationsCreated, misplacedDetected };
}

// SAVEPOINT also works within a simulator tick transaction.
function atomic<T>(operation: () => T): T {
  db.exec('SAVEPOINT transfer_update');
  try { const result = operation(); db.exec('RELEASE transfer_update'); return result; }
  catch (error) { db.exec('ROLLBACK TO transfer_update; RELEASE transfer_update'); throw error; }
}

export function reconcileInventoryAndAssociations(now = Date.now()) {
  return atomic(() => reconcile(now));
}

export function verifyTransfer(id: string, decision: string) {
  return atomic(() => {
    const m = db.prepare(`SELECT m.*, e.* FROM identity_mappings m JOIN transfer_evidence e ON e.mapping_id=m.id
      WHERE m.id=? AND e.resolution IS NULL`).get(id) as unknown as Mapping | undefined;
    if (!m || !['CONFIRM','REJECT','DELIVER'].includes(decision)) return false;
    const now = iso(Date.now());
    if (decision === 'DELIVER') {
      if (m.status !== 'CONFIRMED') return false;
      resolve(m,'CONFIRMED','Operator verified handoff',now);
      db.prepare("UPDATE inventory_items SET associated_asset_id=NULL,status='DELIVERED' WHERE id=? AND associated_asset_id=?")
        .run(m.inventory_item_id,m.asset_id);
      return true;
    }
    if (!pending.includes(m.status)) return false;
    if (decision === 'REJECT') { resolve(m,'REJECTED','Operator rejected match',now); return true; }
    const others = db.prepare(`SELECT m.* FROM identity_mappings m JOIN transfer_evidence e ON m.id=e.mapping_id
      WHERE inventory_item_id=? AND m.id<>? AND e.resolution IS NULL`).all(m.inventory_item_id,id) as unknown as Mapping[];
    for (const other of others) resolve(other,'REJECTED','Operator selected another cart',now);
    db.prepare("UPDATE identity_mappings SET status='CONFIRMED',updated_at=?,evidence_json=? WHERE id=?")
      .run(now,JSON.stringify([...JSON.parse(m.evidence_json),'Pickup verified by operator']),id);
    db.prepare("UPDATE inventory_items SET associated_asset_id=?,status='IN_TRANSIT' WHERE id=?").run(m.asset_id,m.inventory_item_id);
    return true;
  });
}
