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

## Hybrid tracking and transfer review

Use Node 22.15 or newer. Restart the server after updating so SQLite can add the transfer evidence and route permission tables. Existing three-digit demo items with the sample EPC prefix stay simulated. Newly registered items use hardware readings.

1. In Simulation Lab, start simulation and choose **Observe a shelf pickup and handoff**. Select a cart and an unoccluded demo item in its expected bay. Allow about 20 seconds at the default tick interval.
2. In Devices, open **RFID/BLE Identity Verification**. Inspect pickup evidence, competing carts, and destination reads. Confirm a pickup only after checking the cart. Confirming a pickup links the load until a verified handoff. A rejected candidate stays rejected for the same pickup event.
3. In Inventory, filter by **DELIVERED** to see verified handoffs. Delivery records the observed transfer. It does not change the assigned storage bin. Check alerts for incomplete transfers, unusual routes, missing readings and sensor problems.
4. Before a planned exception, a supervisor can authorize an asset, origin, destination and expiry in the verification tab. Restricted zones are checked immediately. Rare transitions are flagged below 5% after at least 20 prior departures of the same asset type and source, using the latest 200.

For a hardware trial, configure the actual zones and floor coordinates under **Set location** for discovered readers and gateways. The reader setting applies to every antenna on that reader. Register the physical EPC, then pair a beacon that has sent hardware telemetry to the correct cart. Select BLE AoA for calibrated locators reporting calculated X/Y coordinates. RSSI provides coarse zone estimates. Use synchronized device clocks. Keep simulation and hardware exercises separate.

Pickup detection requires two reads within 30 seconds, at least eight seconds of silence for that tag, and another tag still visible on the same antenna. Candidate cart fixes must be within ten seconds of the last product read. A unique independent destination match and a cart departure can verify the transfer. Competing candidates require human review. After three minutes an unresolved probable or confirmed pickup generates a verification alert. These thresholds and location scores are starting assumptions for a site trial. Measure false matches, missed transfers and location errors against independently recorded pickups before relying on the results.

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
