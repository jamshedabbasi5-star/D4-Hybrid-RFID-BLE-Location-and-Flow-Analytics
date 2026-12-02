# Hybrid RFID/BLE Location and Flow Analytics

A production-oriented AIoT warehouse intelligence platform uniting fixed UHF RAIN RFID readers (LLRP/SDK), BLE gateways (MQTT/HTTP), BLE Angle-of-Arrival (AoA CTE) anchors, live hardware gateway feeds, probabilistic Bayesian sensor fusion, and AI/ML flow analytics.

## Architecture Overview

```
UHF RFID Readers + BLE Gateways + BLE AoA Anchors + Live Gateway APIs
  -> Hardware Collector Adapters (LLRP / MQTT / HTTP / CTE / Live Gateway Client)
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

Or run `./scripts/setup.sh`. Access the Nginx-proxied platform at `http://localhost:8080` (or `${APP_PORT}`).

### Container Services
1. `nginx` (`nginx:1.27-alpine`) — Reverse proxy routing `/` to `frontend:80` and `/api/`, `/ws` to `backend:3000`
2. `frontend` (`node:22-alpine` -> `nginx:1.27-alpine`) — React + TypeScript + Vite + Leaflet + Recharts SPA
3. `backend` (`node:22-alpine`) — Express REST + WebSocket server, live hardware gateway client, sensor fusion, and SQLite telemetry store (`app_data:/app/data`)
4. `worker` (`python:3.12-slim`) — MQTT Mosquitto consumer forwarding device topics (`aiot/#`) to `backend:3000` with JWT auth
5. `ai-engine` (`python:3.12-slim`) — Python Scikit-learn / LightGBM / ONNX inference microservice (`:8010`)
6. `simulator` (`python:3.12-slim`) — MQTT hardware simulator for demo and fault testing
7. `postgres` (`timescale/timescaledb:2.17.2-pg16`) — PostgreSQL 16 + TimescaleDB hypertables & 30-day retention policies
8. `redis` (`redis:7.4-alpine`) — Ephemeral state & cache
9. `mosquitto` (`eclipse-mosquitto:2.0.20`) — Eclipse Mosquitto MQTT broker (ports `1883` / `9001`)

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
