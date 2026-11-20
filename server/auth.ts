import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { UserRole } from './types.js';

const JWT_SECRET = process.env.JWT_SECRET || 'aiot-dev-secret-change-in-production';

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
}

export function signToken(user: AuthUser): string {
  return jwt.sign(user, JWT_SECRET, { expiresIn: '12h' });
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = header.slice(7);
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as AuthUser;
    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.user.role === 'Admin' || allowedRoles.includes(req.user.role)) {
      next();
      return;
    }
    res.status(403).json({ error: `Insufficient permissions. Required role: ${allowedRoles.join(' or ')}` });
  };
}

// Simple in-memory sliding window rate limiter
const rateWindows = new Map<string, { count: number; resetAt: number }>();

export function apiRateLimiter(maxPerMin = 300) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.ip || 'local';
    const now = Date.now();
    const entry = rateWindows.get(key);
    if (!entry || now > entry.resetAt) {
      rateWindows.set(key, { count: 1, resetAt: now + 60_000 });
      next();
      return;
    }
    entry.count++;
    if (entry.count > maxPerMin) {
      res.status(429).json({ error: 'Rate limit exceeded. Retry shortly.' });
      return;
    }
    next();
  };
}
