import React, { useState } from 'react';
import { Lock, Radio } from 'lucide-react';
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
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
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
    <div className="min-h-screen bg-gradient-to-br from-sky-50 to-slate-100 flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8 shadow-xl">
        <div className="flex items-center gap-2 text-sky-700 mb-2">
          <Radio className="w-4 h-4" />
          <span className="font-display font-semibold text-xs tracking-wide uppercase">Hybrid RFID/BLE</span>
        </div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-slate-900 mb-2">Sign in to Warehouse Analytics</h1>
        <p className="mb-6 text-sm text-slate-600">Use your workspace account or select a demo role.</p>

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label htmlFor="login-email" className="block text-sm font-medium text-slate-700 mb-1.5">Email</label>
            <input
              id="login-email"
              autoComplete="username"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600 focus:border-sky-600"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-sm font-medium text-slate-700 mb-1.5">Password</label>
            <input
              id="login-password"
              autoComplete="current-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600 focus:border-sky-600"
            />
          </div>

          {error && (
            <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 bg-sky-600 hover:bg-sky-700 text-white text-sm font-medium rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <Lock className="w-4 h-4" />
            <span>{loading ? 'Signing in...' : 'Sign In'}</span>
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-slate-200">
          <div className="text-xs font-medium text-slate-600 mb-2">Demo Accounts</div>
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
  );
};
