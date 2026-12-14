import { chartColors, chartTick, percentageStatus } from "./metricColors";
import { PercentageBadge } from "./PercentageBadge";
import React, { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { RefreshCw } from 'lucide-react';
import { apiFetch } from '../services/api';

export const FlowAndCongestionView: React.FC<{
  avgDwellByZone: Array<{ zone_name: string; avg_dwell_sec: number; transitions: number }>;
  onViewZone: (id: string) => void;
}> = ({ avgDwellByZone, onViewZone }) => {
  const [loading, setLoading] = useState(true);
  const [forecastError, setForecastError] = useState(false);
  const [trajectoryError, setTrajectoryError] = useState(false);
  const [trajectories, setTrajectories] = useState<
    Array<{
      asset_id: string;
      asset_code: string;
      current_zone_id: string;
      predicted_next_zones: Array<{ zone_id: string; zone_name: string; probability: number; eta_seconds: number }>;
      expected_dwell_sec: number;
      current_dwell_sec: number;
      dwell_anomaly_zscore: number;
      is_abnormal_dwell: boolean;
      route_deviation: boolean;
    }>
  >([]);

  const [forecasts, setForecasts] = useState<
    Array<{
      zone_id: string;
      zone_name: string;
      congestion_probability: number;
      current_carts: number;
      predicted_carts: number;
      capacity_carts: number;
      avg_speed_mps: number;
      contributing_assets: string[];
      recommended_action: string;
    }>
  >([]);

  const load = async () => {
    setLoading(true);
    const [paths, congestion] = await Promise.allSettled([
      apiFetch<{ trajectories: typeof trajectories }>('/predictions/trajectories'),
      apiFetch<{ forecasts: typeof forecasts }>('/congestion'),
    ]);
    if (paths.status === 'fulfilled') setTrajectories(paths.value.trajectories);
    if (congestion.status === 'fulfilled') setForecasts(congestion.value.forecasts);
    setTrajectoryError(paths.status === 'rejected');
    setForecastError(congestion.status === 'rejected');
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, []);

  const highestRisk = [...forecasts].sort((a, b) => b.congestion_probability - a.congestion_probability)[0];
  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex items-center justify-between text-xs">
        <div>
          <h2 className="font-display text-base font-bold">{highestRisk ? highestRisk.zone_name : 'Five-minute forecast'}</h2>
          {highestRisk ? <p className="mt-1 text-sm text-slate-600">
            {highestRisk.current_carts} carts now · {highestRisk.predicted_carts} predicted · capacity {highestRisk.capacity_carts}. {highestRisk.recommended_action}
          </p> : <p role="status" className="mt-1 text-sm text-slate-600">{loading ? 'Loading congestion forecast…' : forecastError ? 'Could not load the congestion forecast.' : 'No congestion forecast available yet.'}</p>}
          {highestRisk && <button type="button" onClick={() => onViewZone(highestRisk.zone_id)} className="mt-2 rounded-lg bg-sky-600 px-3 py-1.5 font-semibold text-white">View zone on map</button>}
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="px-3 py-1.5 border border-slate-300 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 font-medium"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </button>
      </div>

      {/* Asset Next-Zone & Dwell Predictions */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="font-display text-sm font-semibold text-slate-900">Live Asset Next-Zone & Dwell Predictions</h3>
        </div>
        <div className="overflow-x-auto">
          {trajectories.length === 0 && <p role="status" className="px-4 py-3 text-sm text-slate-600">{loading ? 'Loading asset predictions…' : trajectoryError ? 'Could not load asset predictions.' : 'No asset predictions available yet.'}</p>}
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 font-medium">Asset</th>
                <th className="py-2.5 px-4 font-medium">Current Zone</th>
                <th className="py-2.5 px-4 font-medium">Predicted Next Zones</th>
                <th className="py-2.5 px-4 font-medium text-right">Dwell (Actual / Exp)</th>
                <th className="py-2.5 px-4 font-medium text-right">Z-Score</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {trajectories.map((t) => (
                <tr key={t.asset_id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">{t.asset_code}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-700">{t.current_zone_id}</td>
                  <td className="py-2.5 px-4">
                    <div className="space-y-0.5">
                      {t.predicted_next_zones.slice(0, 2).map((p) => (
                        <div key={p.zone_id} className="flex items-center gap-2 font-mono tabular-nums">
                          <span className="text-slate-900 font-medium">{p.zone_name}</span>
                          <PercentageBadge value={p.probability * 100} metric="risk" />
                          <span className="text-slate-400">ETA {p.eta_seconds}s</span>
                        </div>
                      ))}
                    </div>
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-800">
                    {t.current_dwell_sec}s / {t.expected_dwell_sec}s
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                    <span className={t.dwell_anomaly_zscore > 2 ? 'text-red-700 font-semibold' : 'text-slate-700'}>
                      {t.dwell_anomaly_zscore > 0 ? `+${t.dwell_anomaly_zscore}` : t.dwell_anomaly_zscore}σ
                    </span>
                  </td>
                  <td className="py-2.5 px-4">
                    {t.is_abnormal_dwell && <span className="text-red-700 font-semibold mr-2">ABNORMAL DWELL</span>}
                    {t.route_deviation && <span className="text-red-700 font-semibold">ROUTE DEVIATION</span>}
                    {!t.is_abnormal_dwell && !t.route_deviation && <span className="text-emerald-700">Nominal</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Charts: Avg Dwell + Zone Congestion Probability */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-4">
          <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">Average Dwell Duration by Zone (sec)</h3>
          <div className="h-56">
            {avgDwellByZone.length === 0 ? <p className="text-sm text-slate-600">No dwell history available yet.</p> : <ResponsiveContainer width="100%" height="100%">
              <BarChart data={avgDwellByZone} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} />
                <XAxis dataKey="zone_name" tick={chartTick} />
                <YAxis tick={chartTick} />
                <Tooltip />
                <Bar dataKey="avg_dwell_sec" name="Avg Dwell (s)" fill={chartColors.duration} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>}
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-4">
          <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">5-Minute Congestion Risk by Zone (%)</h3>
          <div aria-label="Congestion risk ranges" className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {[{ value: 0, range: "0–44%" }, { value: 45, range: "45–69%" }, { value: 70, range: "70–100%" }].map(({ value, range }) => {
              const status = percentageStatus(value, "risk");
              return <span key={value} className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2.5 rounded-sm" style={{ backgroundColor: status.fill }} /> {status.label} {range}
              </span>;
            })}
          </div>
          <div className="h-56">
            {forecasts.length === 0 ? <p className="text-sm text-slate-600">{loading ? 'Loading zone risk…' : forecastError ? 'Zone risk is unavailable.' : 'No zones have a forecast yet.'}</p> : <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={forecasts.map((f) => ({
                  zone: f.zone_name,
                  probability_pct: Math.round(f.congestion_probability * 100),
                }))}
                margin={{ top: 8, right: 12, left: -12, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} />
                <XAxis dataKey="zone" tick={chartTick} />
                <YAxis domain={[0, 100]} tick={chartTick} />
                <Tooltip />
                <Bar dataKey="probability_pct" name="Congestion Prob (%)" fill={percentageStatus(0, "risk").fill} radius={[4, 4, 0, 0]}>
                  {forecasts.map((forecast) => <Cell key={forecast.zone_id} fill={percentageStatus(Math.round(forecast.congestion_probability * 100), "risk").fill} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>}
          </div>
        </div>
      </div>

      {/* Zone Congestion Breakdown Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="font-display text-sm font-semibold text-slate-900">Aisle Occupancy & Congestion Mitigation</h3>
        </div>
        <div className="overflow-x-auto"><table className="w-full text-xs text-left">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="py-2.5 px-4 font-medium">Zone</th>
              <th className="py-2.5 px-4 font-medium text-right">Carts / Cap</th>
              <th className="py-2.5 px-4 font-medium text-right">Predicted (5m)</th>
              <th className="py-2.5 px-4 font-medium text-right">Risk</th>
              <th className="py-2.5 px-4 font-medium">Contributing Assets</th>
              <th className="py-2.5 px-4 font-medium">Recommended Mitigation</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {forecasts.map((f) => (
              <tr key={f.zone_id} className="hover:bg-slate-50">
                <td className="py-2.5 px-4 font-medium text-slate-900">{f.zone_name}</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                  {f.current_carts} / {f.capacity_carts}
                </td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">{f.predicted_carts}</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                  <PercentageBadge value={f.congestion_probability * 100} metric="risk" />
                </td>
                <td className="py-2.5 px-4 font-mono text-slate-600">
                  {f.contributing_assets.length > 0 ? f.contributing_assets.join(', ') : 'None'}
                </td>
                <td className="py-2.5 px-4 text-slate-700">{f.recommended_action}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </div>
    </div>
  );
};
