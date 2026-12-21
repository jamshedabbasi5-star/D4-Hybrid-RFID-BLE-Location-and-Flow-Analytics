import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeDatabase, db } from '../../server/db.ts';
import { runSensorFusionForAsset } from '../../server/fusion/fusionEngine.ts';
import { reconcileInventoryAndAssociations as reconcile, verifyTransfer } from '../../server/fusion/transfers.ts';
import { assessRoute, checkStaleDevices } from '../../server/fusion/quality.ts';
import { ingestRfidObservation, llrpAdapter, aoaAdapter, ingestAoaMeasurement, bleAdapter, ingestBleObservation } from '../../server/collectors/adapters.ts';
import { deviceSimulator } from '../../server/simulator/deviceSimulator.ts';

assert.equal(process.env.AIOT_DB_PATH,':memory:');
initializeDatabase();
const query = (sql:string)=>db.prepare(sql).get()!;
const cart='ASSET-CART-01';
const status=()=>query("SELECT status FROM identity_mappings ORDER BY created_at DESC LIMIT 1")?.status;
let clock=Date.now()+10000;

test.beforeEach(t=>{
  if (!('mock' in t)) throw new Error('Test clock unavailable');
  db.exec('SAVEPOINT fixture');
  clock+=600000;
  t.mock.timers.enable({apis:['Date'],now:clock});
  db.exec(`UPDATE warehouses SET positioning_mode='BLE_AOA';
    UPDATE inventory_items SET data_source='HARDWARE',expected_zone_id='Z-BAYA',observed_zone_id='Z-BAYA'
      WHERE id='INV-001';
    UPDATE assets SET data_source='HARDWARE',current_zone_id=NULL;`);
});
test.afterEach(()=>db.exec('ROLLBACK TO fixture; RELEASE fixture'));

function read(delta:number,epc='3034257BF468D48000000001',reader='RDR-BAY-A') {
  return ingestRfidObservation(llrpAdapter.normalizePayload({epc,reader_id:reader,antenna_id:reader+'-ANT1',
    observed_at:new Date(clock+delta).toISOString()},'HARDWARE',false));
}
function position(delta:number,y=5,number=1,x=20,sim=false) {
  ingestAoaMeasurement(aoaAdapter.normalizePayload({anchor_id:'AOA-NW-01',beacon_id:'BCN-A00'+number,
    azimuth_deg:20,elevation_deg:0,calc_x:x,calc_y:y,confidence:0.95,observed_at:new Date(clock+delta).toISOString()},
    sim?'SIMULATOR':'HARDWARE',sim));
  return runSensorFusionForAsset('ASSET-CART-0'+number)!;
}
function pickup(second=false) {
  read(-14000); read(-11000); position(-11000);
  if (second) position(-11000,5,2);
  read(-2000,'REFERENCE');
  reconcile();
}

test('repeated reads and independent evidence progress from suspected to probable to verified handoff',()=>{
  pickup();
  assert.equal(status(),'SUSPECTED');
  assert.equal(reconcile().associationsCreated,0);
  assert.equal(query("SELECT associated_asset_id FROM inventory_items WHERE id='INV-001'").associated_asset_id,null);
  assert.equal(position(-1000,21).zone_id,'Z-BAYB');
  reconcile();
  assert.equal(status(),'PROBABLE');
  read(0,undefined,'RDR-BAY-B');
  reconcile();
  assert.equal(status(),'CONFIRMED');
  assert.equal(query("SELECT status FROM inventory_items WHERE id='INV-001'").status,'DELIVERED');
  assert.equal(query("SELECT destination_zone FROM transfer_evidence").destination_zone,'Z-BAYB');
  assert.equal(verifyTransfer(String(query('SELECT id FROM identity_mappings').id),'REJECT'),false);
  read(-25000);
  assert.equal(query("SELECT observed_zone_id FROM inventory_items WHERE id='INV-001'").observed_zone_id,'Z-BAYB');
});

test('quiet antenna, isolated missed reads, stale data and simulator evidence cannot establish pickup',()=>{
  read(-14000); position(-12000);
  assert.equal(reconcile().associationsCreated,0);
  read(-11000);
  assert.equal(reconcile().associationsCreated,0);
  db.exec('UPDATE sensor_fusion_results SET is_simulated=1');
  read(0,'REFERENCE');
  assert.equal(reconcile().associationsCreated,0);
  assert.equal(reconcile(clock+120000).associationsCreated,0);
});

test('competing carts require review, operator selection is exclusive and supports incomplete transfers',()=>{
  pickup(true);
  assert.equal(query("SELECT COUNT(*) n FROM identity_mappings WHERE status='NEEDS_VERIFICATION'").n,2);
  const id=String(query("SELECT id FROM identity_mappings WHERE asset_id='ASSET-CART-01'").id);
  assert.equal(verifyTransfer(id,'UNKNOWN'),false);
  assert.equal(verifyTransfer(id,'CONFIRM'),true);
  assert.equal(query("SELECT COUNT(*) n FROM identity_mappings WHERE status='REJECTED'").n,1);
  assert.equal(query("SELECT associated_asset_id FROM inventory_items WHERE id='INV-001'").associated_asset_id,cart);
  reconcile(clock+181000);
  assert.ok(query("SELECT id FROM alerts WHERE category='INCOMPLETE_TRANSFER'"));
  assert.equal(verifyTransfer(id,'DELIVER'),true);
  assert.equal(verifyTransfer(id,'DELIVER'),false);
});

test('returning shelf reads expire a candidate',()=>{
  pickup(); read(0); reconcile();
  assert.equal(status(),'EXPIRED');
});
test('operator rejection does not immediately requeue the same evidence',()=>{
  pickup();
  assert.ok(verifyTransfer(String(query('SELECT id FROM identity_mappings').id),'REJECT'));
  assert.equal(reconcile().associationsCreated,0);
  assert.equal(status(),'REJECTED');
});

test('unreliable positioning, future clock and stale hardware are detected',()=>{
  const initial=position(-1000);
  assert.equal(initial.zone_id,'Z-BAYA');
  assert.equal(position(0,21).zone_id,'Z-BAYA');
  assert.ok(query("SELECT id FROM alerts WHERE category='SENSOR_QUALITY' AND evidence LIKE '%jump%'"));
  assert.throws(()=>read(30000),/Future/);
  checkStaleDevices(clock+65000);
  assert.ok(query("SELECT id FROM alerts WHERE related_entity_id='AOA-NW-01'"));
});

test('hardware fusion ignores simulated fixes and rejects uncalibrated AoA',()=>{
  assert.equal(position(-2000,21,1,20,true).confidence<=0.55,true);
  db.exec("UPDATE aoa_anchors SET calibrated=0");
  assert.ok(position(0).confidence<=0.55);
  assert.equal(query('SELECT COUNT(*) n FROM asset_positions').n,0);
});

test('RSSI fluctuation degrades reliability and verified RFID support is explicit',t=>{
  pickup();
  verifyTransfer(String(query('SELECT id FROM identity_mappings').id),'CONFIRM');
  t.mock.timers.tick(1000);
  read(1000,undefined,'RDR-BAY-B');
  for (const [i,rssi] of [-45,-98,-60].entries()) {
    ingestBleObservation(bleAdapter.normalizePayload({gateway_id:'GW-AISLE-02',beacon_id:'BCN-A001',rssi,
      observed_at:new Date(clock+i*100).toISOString()},'HARDWARE',false));
  }
  const result=runSensorFusionForAsset(cart)!;
  assert.ok(result.evidence.some(e=>e.includes('RFID support')));
  assert.ok(query("SELECT id FROM alerts WHERE related_entity_id='GW-AISLE-02'"));
  reconcile();
  assert.equal(query("SELECT status FROM inventory_items WHERE id='INV-001'").status,'IN_TRANSIT');
});

test('route history learns separately from simulation and honors expiring task permissions',()=>{
  const at=new Date(clock).toISOString();
  const route=()=>assessRoute(cart,'Z-BAYA','Z-PACK',false,at);
  route();
  assert.equal(query("SELECT COUNT(*) n FROM alerts WHERE category='UNUSUAL_ROUTE'").n,0);
  for (let i=0;i<25;i++) db.prepare(`INSERT INTO zone_transitions
    (id,asset_id,from_zone_id,to_zone_id,dwell_before_sec,transition_ts,session_id,is_simulated)
    VALUES (?,?,'Z-BAYA','Z-AISLE',10,?,'LIVE-SESSION',0)`).run('history'+i,cart,new Date(clock-20000-i).toISOString());
  db.prepare("INSERT INTO route_permissions VALUES (?,'Z-BAYA','Z-PACK',?,'Task 42')").run(cart,new Date(clock+60000).toISOString());
  route();
  assert.equal(query("SELECT COUNT(*) n FROM alerts WHERE category='UNUSUAL_ROUTE'").n,0);
  db.exec("UPDATE route_permissions SET expires_at='2020-01-01'");
  route(); route();
  assert.equal(query("SELECT COUNT(*) n FROM alerts WHERE category='UNUSUAL_ROUTE'").n,1);
});

test('demo produces a reviewable transfer through observations without a preset cart mapping',t=>{
  db.exec(`UPDATE assets SET data_source='SIMULATOR',current_zone_id='Z-AISLE';
    UPDATE inventory_items SET data_source='SIMULATOR';
    UPDATE warehouses SET positioning_mode='SIMULATED';`);
  deviceSimulator.start(2500);
  try {
    const result=deviceSimulator.transferCartonToCart('INV-001',cart);
    assert.equal(result.ok,true);
    assert.equal(query('SELECT COUNT(*) n FROM identity_mappings').n,0);
    for(let n=0;n<9;n++) {
      t.mock.timers.tick(2500);
      (deviceSimulator as unknown as {runTick:()=>void}).runTick();
    }
    assert.ok(query("SELECT id FROM identity_mappings WHERE inventory_item_id='INV-001'"));
  } finally {deviceSimulator.stop();}
});
