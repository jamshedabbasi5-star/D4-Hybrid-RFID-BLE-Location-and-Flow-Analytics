import { deviceLabel } from '../services/deviceLabels';
import { GatewayTimestamp } from './GatewayTimestamp';
import { PercentageBadge } from "./PercentageBadge";
import React, { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { apiFetch } from '../services/api';
import type { AlertItem, AoaAnchor, Asset, BleGateway, PositioningMode, RfidReader, Warehouse, WarehouseZone } from '../types/platform';

export const AlertsCenterView: React.FC<{
  alerts: AlertItem[];
  selectedAlertId: string | null;
  onRefresh: () => void;
  onSelectAlert: (alert: AlertItem) => void;
  onViewMap: (alert: AlertItem) => void;
  onViewAsset: (alert: AlertItem) => void;
  hasAsset: (alert: AlertItem) => boolean;
}> = ({ alerts, selectedAlertId, onRefresh, onSelectAlert, onViewMap, onViewAsset, hasAsset }) => {
  const [statusFilter, setStatusFilter] = useState('UNRESOLVED');
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);

  const filtered = alerts.filter((a) => statusFilter === 'ALL' || a.status === statusFilter ||
    (statusFilter === 'UNRESOLVED' && !['RESOLVED', 'DISMISSED'].includes(a.status)) ||
    a.id === selectedAlertId).sort((a, b) => Number(b.id === selectedAlertId) - Number(a.id === selectedAlertId));

  const handleAction = async (alert: AlertItem, action: string) => {
    setPending(alert.id);
    setFeedback(null);
    try {
      await apiFetch('/alerts/' + encodeURIComponent(alert.id) + '/action', {
        method: 'POST',
        body: JSON.stringify({ action, notes: notesById[alert.id] ?? alert.operator_notes ?? '' }),
      });
      setFeedback({ text: 'Alert updated.' });
      onRefresh();
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : 'Could not update the alert.', error: true });
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-amber-600" />
          <span className="text-sm font-semibold text-slate-900">Exception & Alert Queue ({filtered.length})</span>
        </div>
        <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-lg text-xs">
          {['UNRESOLVED', 'ALL', 'OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'ESCALATED', 'RESOLVED', 'DISMISSED'].map((st) => (
            <button
              key={st}
              type="button"
              aria-pressed={statusFilter === st}
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 rounded whitespace-nowrap ${
                statusFilter === st ? 'bg-sky-100 text-sky-900 font-semibold' : 'text-slate-600'
              }`}
            >
              {st.charAt(0) + st.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
      </div>

      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={'rounded-lg px-3 py-2 text-sm ' + (feedback.error ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-800')}>{feedback.text}</p>}
      <div className="space-y-3">
        {filtered.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-xs text-slate-500">
            No matching alerts
          </div>
        ) : (
          filtered.map((al) => (
            <div key={al.id} className={'bg-white border rounded-xl p-4 space-y-3 ' + (selectedAlertId === al.id ? 'border-sky-400 ring-1 ring-sky-200' : 'border-slate-200')}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`font-bold ${
                      al.severity === 'CRITICAL'
                        ? 'text-red-700'
                        : al.severity === 'HIGH'
                          ? 'text-amber-700'
                          : 'text-slate-700'
                    }`}
                  >
                    {al.severity}
                  </span>
                  <span className="font-semibold text-slate-900">{al.category.replace(/_/g, ' ')}</span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">{al.is_simulated ? 'Simulation' : 'Hardware'}</span>
                  <span className="text-slate-500 font-mono">
                    {al.id} · {al.location_label}
                  </span>
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-500">
                  Status: <strong className="text-slate-800">{al.status}</strong> ·{' '}
                  {new Date(al.detected_at).toLocaleString()}
                </div>
              </div>

              <div className="flex flex-wrap gap-2 text-xs font-semibold text-sky-800">
                {selectedAlertId !== al.id && <button type="button" onClick={() => onSelectAlert(al)} className="rounded-lg border border-slate-200 px-2.5 py-1.5 hover:bg-slate-50">Select alert</button>}
                {al.zone_id && <button type="button" onClick={() => onViewMap(al)} className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5">View on map</button>}
                {hasAsset(al) && <button type="button" onClick={() => onViewAsset(al)} className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5">View asset</button>}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="text-slate-500 font-medium mb-0.5">Evidence</div>
                  <p className="text-slate-800">{al.evidence}</p>
                </div>
                <div>
                  <div className="text-slate-500 font-medium mb-0.5">Recommended Action</div>
                  <p className="text-slate-800">{al.recommended_action}</p>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <input
                  aria-label={'Investigation notes for ' + al.id}
                  placeholder="Operator investigation notes..."
                  value={notesById[al.id] ?? al.operator_notes ?? ''}
                  onChange={(e) => setNotesById({ ...notesById, [al.id]: e.target.value })}
                  className="flex-1 min-w-[220px] px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                />
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {['ACKNOWLEDGE', 'INVESTIGATE', 'RESOLVE', 'DISMISS', 'ESCALATE'].map((act) => (
                    <button
                      key={act}
                      type="button"
                      disabled={pending !== null}
                      onClick={() => handleAction(al, act)}
                      className={`px-2.5 py-1.5 rounded font-medium border transition-colors whitespace-nowrap ${
                        (al.status === 'OPEN' ? act === 'ACKNOWLEDGE' : al.status === 'INVESTIGATING' && act === 'RESOLVE')
                          ? 'bg-sky-600 text-white border-sky-600 hover:bg-sky-700'
                          : act === 'ESCALATE'
                            ? 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {act[0] + act.slice(1).toLowerCase()}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export const DevicesAndRegistryView: React.FC<{
  warehouse: Warehouse;
  zones: WarehouseZone[];
  readers: RfidReader[];
  gateways: BleGateway[];
  anchors: AoaAnchor[];
  beacons: Array<{ id: string; mac_address: string; asset_id: string | null; adv_interval_ms: number; battery_pct: number; last_rssi: number | null; status: string }>;
  assets: Asset[];
  onRefresh: () => void;
}> = ({ warehouse, zones, readers, gateways, anchors, beacons, assets, onRefresh }) => {
  const [subTab, setSubTab] = useState<'rfid' | 'ble' | 'aoa' | 'identity'>('rfid');
  const [mappings, setMappings] = useState<
    Array<{ id: string; epc: string; asset_code: string; sku_code: string; confidence: number; status: string; evidence_json: string; updated_at: string; pickup_at?: string; resolution?: string; is_simulated?: number; destination_zone?: string }>
  >([]);
  const [msg, setMsg] = useState('');
  const [registerError, setRegisterError] = useState('');
  const [registering, setRegistering] = useState(false);

  const [rdrName, setRdrName] = useState('');
  const [rdrIp, setRdrIp] = useState('10.24.10.25');
  const [gwName, setGwName] = useState('');
  const [gwMac, setGwMac] = useState('CC:1B:E0:E2:10:99');
  const [readerZone, setReaderZone] = useState('');
  const [gatewayZone, setGatewayZone] = useState('');

  const loadMappings = () => {
    apiFetch<{ mappings: typeof mappings }>('/identity-mappings')
      .then((r) => setMappings(r.mappings))
      .catch(() => {});
  };

  useEffect(() => {
    if (subTab !== 'identity') return;
    loadMappings();
    const timer = window.setInterval(loadMappings, 5000);
    return () => window.clearInterval(timer);
  }, [subTab]);

  const switchPositioningMode = async (mode: PositioningMode) => {
    await apiFetch(`/warehouses/${warehouse.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ positioning_mode: mode }),
    });
    setMsg(`Positioning mode updated to ${mode}`);
    onRefresh();
  };

  const registerDevice = async (e: React.FormEvent, kind: 'reader' | 'gateway') => {
    e.preventDefault();
    const isReader = kind === 'reader';
    const name = (isReader ? rdrName : gwName).trim();
    const zoneId = isReader ? readerZone : gatewayZone;
    if (!name || !zoneId || registering) return;
    setRegistering(true);
    setRegisterError('');
    setMsg('');
    try {
      await apiFetch(isReader ? '/rfid/readers' : '/ble/gateways', {
        method: 'POST',
        body: JSON.stringify(isReader ? { name, ip_address: rdrIp, zone_id: zoneId } : { name, mac_address: gwMac, zone_id: zoneId }),
      });
      if (isReader) setRdrName('');
      else setGwName('');
      setMsg(isReader ? 'RFID reader registered.' : 'BLE gateway registered.');
      onRefresh();
    } catch (error) {
      setRegisterError(error instanceof Error ? error.message : 'Could not register the device.');
    } finally {
      setRegistering(false);
    }
  };

  const handlePairBeacon = async (beaconId: string, assetId: string) => {
    setRegisterError('');
    try {
      await apiFetch(`/ble/beacons/${beaconId}/pair`, {
        method: 'POST',
        body: JSON.stringify({ asset_id: assetId || null }),
      });
      onRefresh();
    } catch(error) { setRegisterError(error instanceof Error ? error.message : 'Beacon pairing failed.'); }
  };

  const handleVerifyMapping = async (id: string, decision: 'CONFIRM' | 'REJECT' | 'DELIVER') => {
    setRegisterError('');
    try {
      await apiFetch(`/identity-mappings/${id}/verify`, { method:'POST', body:JSON.stringify({decision}) });
      onRefresh();
    } catch (error) { setRegisterError(error instanceof Error ? error.message : 'Review failed.'); }
    loadMappings();
  };

  const allowRoute = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    setRegisterError('');
    try {
      await apiFetch('/route-permissions', {method:'POST',body:JSON.stringify({...values,
        expires_at:new Date(String(values.expires_at)).toISOString()})});
      setMsg('Authorized route until '+String(values.expires_at).replace('T',' '));
      form.reset();
    } catch(error) { setRegisterError(error instanceof Error ? error.message : 'Authorization failed.'); }
  };

  const placeDevice = (kind:'reader'|'gateway', device:{id:string;zone_id:string|null;x:number;y:number}) => (
    <details className="mt-1 text-xs">
      <summary className="cursor-pointer text-sky-800">Set location</summary>
      <form className="mt-2 grid gap-2 [&_input]:border [&_select]:border" onSubmit={async event=>{
        event.preventDefault();
        const fields=new FormData(event.currentTarget);
        setRegisterError('');
        try {
          await apiFetch('/devices/'+kind+'/'+encodeURIComponent(device.id)+'/location',{
            method:'PATCH',body:JSON.stringify({zone_id:fields.get('zone'),x:Number(fields.get('x')),y:Number(fields.get('y'))})});
          setMsg('Updated location for '+device.id);
          onRefresh();
        } catch(error) {setRegisterError(error instanceof Error ? error.message : 'Location update failed.');}
      }}>
        <label>Zone <select name="zone" required defaultValue={device.zone_id??''}>{zones.map(z=>
          <option key={z.id} value={z.id}>{z.name} ({z.x_min}-{z.x_max}, {z.y_min}-{z.y_max})</option>)}</select></label>
        <label>X (m) <input name="x" type="number" step="any" required defaultValue={device.x}/></label>
        <label>Y (m) <input name="y" type="number" step="any" required defaultValue={device.y}/></label>
        {kind==='reader' && <p>Applies to all antenna ports and clears their rack assignments.</p>}
        <button type="submit" className="rounded p-2 bg-sky-800 text-white">Save location</button>
      </form>
    </details>
  );

  const zoneField = (value: string, update: (id: string) => void) => (
    <label className="grid gap-1 text-xs font-medium text-slate-700">
      Zone
      <select required value={value} onChange={(event) => update(event.target.value)} className="max-w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
        <option value="">Select zone</option>
        {zones.map((zone) => <option key={zone.id} value={zone.id}>{zone.name}</option>)}
      </select>
    </label>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-lg text-xs">
          {[
            ['rfid', 'UHF RFID Readers'],
            ['ble', 'BLE Gateways & Beacons'],
            ['aoa', 'Positioning Mode & AoA Anchors'],
            ['identity', 'RFID/BLE Identity Verification'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={subTab === key}
              onClick={() => setSubTab(key as typeof subTab)}
              className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap ${
                subTab === key ? 'bg-sky-100 text-sky-900' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {msg && <span role="status" className="text-xs text-emerald-700 font-medium">{msg}</span>}
      </div>
      {registerError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{registerError}</p>}

      {subTab === 'rfid' && (
        <div className="space-y-4">
          <form onSubmit={(event) => registerDevice(event, 'reader')} className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="reader-name" className="block text-xs font-medium text-slate-700 mb-1">Registered name</label>
              <input
                id="reader-name"
                required
                placeholder="UHF RFID reader · Storage Zone A"
                value={rdrName}
                onChange={(e) => setRdrName(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-md w-56"
              />
            </div>
            <div>
              <label htmlFor="reader-ip" className="block text-xs font-medium text-slate-700 mb-1">LLRP IP Address</label>
              <input
                id="reader-ip"
                value={rdrIp}
                onChange={(e) => setRdrIp(e.target.value)}
                className="px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md w-40"
              />
            </div>
            {zoneField(readerZone, setReaderZone)}
            <button type="submit" disabled={registering} className="px-3.5 py-1.5 bg-sky-600 text-white text-xs font-medium rounded-lg disabled:opacity-50">
              Register UHF Reader
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Reader ID</th>
                  <th className="py-2.5 px-4 font-medium">Device / Zone</th>
                  <th className="py-2.5 px-4 font-medium">Protocol / IP</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Last Heartbeat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {readers.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">{r.id}</td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900">{deviceLabel('reader', r, zones)}</div>{r.id.startsWith('RDR-GW-') && placeDevice('reader',r)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">
                      {r.protocol} · {r.ip_address}:{r.port}
                      <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">{r.protocol.startsWith("SIMULATED") ? "Simulation" : "Hardware"}</span>
                    </td>
                    <td className="py-2.5 px-4">
                      <span className={r.status === 'ONLINE' ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                        {r.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500">
                      {new Date(r.last_heartbeat).toLocaleTimeString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'ble' && (
        <div className="space-y-6">
          <form onSubmit={(event) => registerDevice(event, 'gateway')} className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="gateway-name" className="block text-xs font-medium text-slate-700 mb-1">Registered name</label>
              <input
                id="gateway-name"
                required
                placeholder="BLE gateway · Receiving"
                value={gwName}
                onChange={(e) => setGwName(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-md w-56"
              />
            </div>
            <div>
              <label htmlFor="gateway-mac" className="block text-xs font-medium text-slate-700 mb-1">MAC Address</label>
              <input
                id="gateway-mac"
                value={gwMac}
                onChange={(e) => setGwMac(e.target.value)}
                className="px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md w-44"
              />
            </div>
            {zoneField(gatewayZone, setGatewayZone)}
            <button type="submit" disabled={registering} className="px-3.5 py-1.5 bg-sky-600 text-white text-xs font-medium rounded-lg disabled:opacity-50">
              Register BLE Gateway
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 text-xs font-semibold text-slate-800">BLE Gateways</div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-4 font-medium">Gateway ID</th>
                  <th className="py-2 px-4 font-medium">Device / Zone</th>
                  <th className="py-2 px-4 font-medium">Ingest</th>
                  <th className="py-2 px-4 font-medium text-right">Packet Loss</th>
                  <th className="py-2 px-4 font-medium">Status</th>
                  <th className="py-2 px-4 font-medium text-right">Last Seen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gateways.map((g) => (
                  <tr key={g.id}>
                    <td className="py-2 px-4 font-mono font-semibold text-slate-900">{g.id}</td>
                    <td className="py-2 px-4">{deviceLabel('gateway', g, zones)}{g.id.startsWith('GW-LIVE-') && placeDevice('gateway',g)}</td>
                    <td className="py-2 px-4 font-mono">{g.ingest_protocol} · {g.mac_address}</td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums"><PercentageBadge value={g.packet_loss_rate * 100} metric="loss" digits={1} /></td>
                    <td className="py-2 px-4">
                      <span className={g.status === 'ONLINE' ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                        {g.status}
                      </span>
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-500">
                      <GatewayTimestamp value={g.last_seen} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 text-xs font-semibold text-slate-800">BLE Beacons & Asset Pairing</div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-4 font-medium">Beacon ID</th>
                  <th className="py-2 px-4 font-medium">MAC</th>
                  <th className="py-2 px-4 font-medium text-right">Battery</th>
                  <th className="py-2 px-4 font-medium text-right">Last RSSI</th>
                  <th className="py-2 px-4 font-medium">Paired Asset</th>
                  <th className="py-2 px-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {beacons.map((b) => (
                  <tr key={b.id}>
                    <td className="py-2 px-4 font-mono font-semibold text-slate-900">{b.id}</td>
                    <td className="py-2 px-4 font-mono text-slate-600">{b.mac_address}</td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums"><PercentageBadge value={b.battery_pct} metric="battery" /></td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums">{b.last_rssi ?? '—'} dBm</td>
                    <td className="py-2 px-4">
                      <select
                        value={b.asset_id ?? ''}
                        onChange={(e) => handlePairBeacon(b.id, e.target.value)}
                        className="border border-slate-300 rounded px-2 py-1 text-xs"
                      >
                        <option value="">Unpaired</option>
                        {assets.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} — {a.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 px-4 font-medium text-emerald-700">{b.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'aoa' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">Operating Positioning Mode</h3>
              </div>
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg text-xs">
                {(
                  [
                    ['BLE_AOA', 'BLE AoA Positioning Mode'],
                    ['BLE_RSSI_ZONE', 'BLE RSSI Zone Estimation Mode'],
                    ['SIMULATED', 'Simulated Positioning Mode'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => switchPositioningMode(mode)}
                    className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap ${
                      warehouse.positioning_mode === mode ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Anchor ID</th>
                  <th className="py-2.5 px-4 font-medium">Device / Network</th>
                  <th className="py-2.5 px-4 font-medium text-right">Coordinates (X, Y, Z)</th>
                  <th className="py-2.5 px-4 font-medium text-right">Calib Error</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {anchors.map((anc) => (
                  <tr key={anc.id}>
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">{anc.id}</td>
                    <td className="py-2.5 px-4">
                      <div>{deviceLabel('anchor', anc, zones)}</div>
                      <div className="font-mono text-slate-500">{anc.network_address}</div>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {anc.x}m, {anc.y}m, {anc.z}m
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      ±{anc.calibration_error_m ?? '—'}m
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-emerald-700">{anc.status}</td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/aoa/anchors/${anc.id}/calibrate`, { method: 'POST', body: '{}' });
                          onRefresh();
                        }}
                        className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50"
                      >
                        Calibrate
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'identity' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <div className="p-4 border-b border-slate-200">
            <h3 className="font-display text-base font-semibold text-slate-900">Cart pickups and handoffs</h3>
            <p className="mt-1 text-sm text-slate-700">Confirm a pickup only after checking the load. Verify a handoff when the carton reaches its destination. This list refreshes every five seconds.</p>
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer font-semibold text-sky-800">Authorize a temporary route for a task</summary>
              <form onSubmit={allowRoute} className="mt-2 flex flex-wrap gap-3 items-end text-xs [&_select]:border [&_input]:border [&_select]:p-2 [&_input]:p-2">
                <label className="grid">Asset<select required name="asset_id">{assets.map(a=><option key={a.id} value={a.id}>{a.code}</option>)}</select></label>
                {['from_zone','to_zone'].map((name,i)=><label key={name} className="grid">{i?'To':'From'}<select required name={name}>{zones.map(z=><option key={z.id} value={z.id}>{z.name}</option>)}</select></label>)}
                <label className="grid">Local expiry<input type="datetime-local" required name="expires_at"/></label>
                <label className="grid">Task or reason<input required name="reason"/></label>
                <button className="rounded bg-sky-800 p-2 text-white" type="submit">Authorize route</button>
              </form>
              <p className="mt-2">Supervisors and administrators can authorize a route before departure.</p>
            </details>
          </div>
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 font-medium">EPC / SKU</th>
                <th className="py-2.5 px-4 font-medium">Candidate Cart</th>
                <th className="py-2.5 px-4 font-medium">Source</th>
                <th className="py-2.5 px-4 font-medium">Evidence</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Verify</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {mappings.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-500">
                    Waiting for a shelf pickup. Run a carton transfer in the simulator or pair a live cart and register its inventory.
                  </td>
                </tr>
              ) : (
                mappings.map((m) => {
                  const ev = JSON.parse(m.evidence_json) as string[];
                  return (
                    <tr key={m.id}>
                      <td className="py-2.5 px-4">
                        <div className="font-mono font-semibold text-slate-900">{m.sku_code}</div>
                        <div className="font-mono text-slate-500">{m.epc.slice(-10)}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono font-semibold text-sky-700">{m.asset_code}</td>
                      <td className="py-2.5 px-4">{m.is_simulated == null ? 'Legacy' : m.is_simulated ? 'Simulator' : 'Hardware'}</td>
                      <td className="py-2.5 px-4 text-slate-700 max-w-md"><ul>{ev.map((line,i)=><li key={i}>{line}</li>)}</ul></td>
                      <td className="py-2.5 px-4 font-semibold">{m.status.replaceAll('_',' ')}
                        {m.destination_zone && <div className="text-emerald-800">Handoff at {m.destination_zone}</div>}
                      </td>
                      <td className="py-2.5 px-4 text-right space-y-1">
                        {m.pickup_at && !m.resolution && (m.status==='CONFIRMED' ?
                          <button type="button" onClick={()=>handleVerifyMapping(m.id,'DELIVER')} className="rounded bg-sky-800 px-2 py-1 text-white">Verify handoff</button>
                          : <>
                            <button type="button" onClick={()=>handleVerifyMapping(m.id,'CONFIRM')} className="rounded bg-emerald-700 px-2 py-1 text-white">Confirm pickup</button>
                            <button type="button" onClick={()=>handleVerifyMapping(m.id,'REJECT')} className="rounded border border-slate-300 px-2 py-1">Reject</button>
                          </>)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
