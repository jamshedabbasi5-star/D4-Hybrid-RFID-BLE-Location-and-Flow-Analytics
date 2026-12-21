import { db } from '../db.js';
import type { AlertCategory, AlertSeverity } from '../types.js';

export function createAlertIfNew(params: {
  category: AlertCategory;
  severity: AlertSeverity;
  related_entity_type: 'ASSET' | 'INVENTORY' | 'DEVICE' | 'ZONE';
  related_entity_id: string;
  zone_id: string | null;
  location_label: string;
  ai_confidence: number;
  evidence: string;
  recommended_action: string;
  is_simulated: boolean;
}): { created: boolean; alertId: string | null } {
  const existing = db
    .prepare(
      `SELECT id FROM alerts
       WHERE category = ? AND related_entity_id = ? AND is_simulated = ? AND status IN ('OPEN', 'ACKNOWLEDGED', 'INVESTIGATING')
       LIMIT 1`
    )
    .get(params.category, params.related_entity_id, Number(params.is_simulated)) as { id: string } | undefined;

  if (existing) {
    return { created: false, alertId: existing.id };
  }

  const alertId = `ALT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    `INSERT INTO alerts (id, category, severity, related_entity_type, related_entity_id, zone_id, location_label, detected_at, ai_confidence, evidence, recommended_action, status, operator_notes, is_simulated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', '', ?)`
  ).run(
    alertId,
    params.category,
    params.severity,
    params.related_entity_type,
    params.related_entity_id,
    params.zone_id,
    params.location_label,
    new Date().toISOString(),
    Number(params.ai_confidence.toFixed(3)),
    params.evidence,
    params.recommended_action,
    params.is_simulated ? 1 : 0
  );
  return { created: true, alertId };
}
