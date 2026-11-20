import React, { useState } from 'react';
import { Lock, Radio, ShieldCheck } from 'lucide-react';
import { apiFetch, storeAuth } from '../services/api';
import type { AuthUser } from '../types/platform';

interface LoginViewProps {
  onSuccess: (user: AuthUser) => void;
}

const DEMO_ACCOUNTS = [
  { email: 'admin@aetherflow.io', role: 'Admin', name: 'Elena Vance' },
  { email: 'supervisor@aetherflow.io', role: 'Supervisor', name: 'Marcus Chen' },
  { email: 'operator@aetherflow.io', role: 'Operator', name: 'Sofia Patel' },
  { email: 'viewer@aetherflow.io', role: 'Viewer', name: 'David K.' },
];

export const LoginView: React.FC<LoginViewProps> = ({ onSuccess }) => {
  const [email, setEmail] = useState('admin@aetherflow.io');
  const [password, setPassword] = useState('DemoPass2026!');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      storeAuth(res.token, res.user);
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xl">
        {/* Left Navy Context Panel */}
        <div className="lg:col-span-5 bg-slate-900 text-slate-100 p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2.5 text-sky-400 mb-6">
              <Radio className="w-5 h-5" />
              <span className="font-display font-semibold text-sm tracking-wide">AIoT Warehouse Operations</span>
            </div>
            <h1 className="font-display text-2xl font-bold text-white leading-tight mb-4">
              Hybrid RFID/BLE Location and Flow Analytics
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed">
              Unified UHF RAIN RFID inventory sensing, BLE gateway and Angle-of-Arrival positioning, probabilistic
              Bayesian sensor fusion, and operational flow forecasting.
            </p>
          </div>

          <div className="pt-8 border-t border-slate-800 space-y-2 text-xs text-slate-400">
            <div className="flex items-center gap-2 text-slate-300">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Role-Based Access Control · JWT Auth · Audit Trail</span>
            </div>
            <p>Select a seeded role credential on the right or enter operator credentials to access the console.</p>
          </div>
        </div>

        {/* Right Sign-In Form */}
        <div className="lg:col-span-7 p-8 bg-white">
          <div className="mb-6">
            <h2 className="font-display text-xl font-semibold text-slate-900">Operator Sign In</h2>
            <p className="text-sm text-slate-500 mt-1">Authenticate against the facility backend API</p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Work Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600 focus:border-sky-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Password</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600 focus:border-sky-600"
              />
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Lock className="w-4 h-4" />
              <span>{loading ? 'Authenticating...' : 'Sign In to Platform'}</span>
            </button>
          </form>

          <div className="mt-7 pt-5 border-t border-slate-200">
            <div className="text-xs font-medium text-slate-600 mb-2.5">Quick Fill Demo Role Credentials</div>
            <div className="grid grid-cols-2 gap-2">
              {DEMO_ACCOUNTS.map((acc) => (
                <button
                  key={acc.email}
                  type="button"
                  onClick={() => {
                    setEmail(acc.email);
                    setPassword('DemoPass2026!');
                  }}
                  className={`text-left px-3 py-2 rounded-lg border text-xs transition-colors ${
                    email === acc.email
                      ? 'border-sky-600 bg-sky-50 text-slate-900'
                      : 'border-slate-200 hover:border-slate-300 text-slate-700'
                  }`}
                >
                  <div className="font-medium">{acc.role}</div>
                  <div className="text-slate-500 truncate font-mono text-[11px]">{acc.email}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
