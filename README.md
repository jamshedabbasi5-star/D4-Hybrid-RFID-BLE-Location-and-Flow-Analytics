# Hybrid RFID/BLE Location and Flow Analytics

A production-oriented AIoT warehouse intelligence platform uniting fixed UHF RAIN RFID readers (LLRP/SDK), BLE gateways (MQTT/HTTP), BLE Angle-of-Arrival (AoA CTE) anchors, probabilistic Bayesian sensor fusion, and AI/ML flow analytics.

## Architecture Overview

```
UHF RFID Readers + BLE Gateways + BLE AoA Anchors
  -> Hardware Collector Adapters (LLRP / MQTT / HTTP / CTE)
  -> Event Normalization & Idempotent Raw Telemetry Storage
  -> Hybrid Bayesian Sensor Fusion & RFID/BLE Identity Association
  -> AI/ML Engine (P0 Trajectory & Dwell · P1 Congestion & Slotting)
  -> REST APIs + WebSocket Stream + Interactive Leaflet Digital Twin
```

## Quick Start (Local Development Runtime)

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. Use any seeded role account on the sign-in screen (password `DemoPass2026!`):
- `admin@aetherflow.io` (Admin)
- `supervisor@aetherflow.io` (Supervisor)
- `operator@aetherflow.io` (Operator)
- `viewer@aetherflow.io` (Viewer)

## Full Docker Compose Stack Deployment

```bash
cp .env.example .env
# Edit .env with strong database and JWT secrets
docker compose up -d --build
docker compose ps
docker compose logs -f
```

Access the Nginx-proxied platform at `http://localhost:8080` (or `${APP_PORT}`).

### Container Services
1. `nginx` — Reverse proxy routing `/`, `/api/`, and `/ws`
2. `frontend` — React + TypeScript + Vite + Leaflet + Recharts SPA
3. `backend` — FastAPI REST + WebSocket server (`/api/docs`, `/api/openapi.json`)
4. `worker` — MQTT Mosquitto consumer bridging device topics to ingestion
5. `ai-engine` — Python Scikit-learn / LightGBM / ONNX inference microservice
6. `simulator` — MQTT hardware simulator for demo and fault testing
7. `postgres` — PostgreSQL 16 + TimescaleDB hypertables & 30-day retention policies
8. `redis` — Ephemeral state & cache
9. `mosquitto` — Eclipse Mosquitto MQTT broker (ports 1883 / 9001)

## Positioning Modes

The platform strictly distinguishes three positioning operating modes:
1. **BLE AoA Positioning Mode**: Requires calibrated CTE anchors (`azimuth_deg`, `elevation_deg`, covariance).
2. **BLE RSSI Zone Estimation Mode**: Estimates zone posterior probabilities and coarse uncertainty without claiming centimeter-level coordinates.
3. **Simulated Positioning Mode**: Clearly labels all telemetry and predictions with `is_simulated = 1` / `SIMULATED`.

## Testing & Verification

Run the automated TypeScript test suite:
```bash
npm test
```

Run Python unit tests:
```bash
pytest tests/integration/test_api_and_pipeline.py
```

## Backup & Restore (PostgreSQL)

```bash
./scripts/backup.sh
./scripts/restore.sh backups/aiot_pg_YYYYMMDD_HHMMSS.sql.gz
```
