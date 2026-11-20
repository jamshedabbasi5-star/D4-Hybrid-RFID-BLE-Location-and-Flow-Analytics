from datetime import datetime, timezone
import os
from typing import Any, Dict, List, Optional
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
import httpx

app = FastAPI(
    title="Hybrid RFID/BLE Location and Flow Analytics API",
    version="1.0.0",
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

AI_ENGINE_URL = os.getenv("AI_ENGINE_URL", "http://ai-engine:8010")


class RfidIngestPayload(BaseModel):
    reader_id: str
    antenna_id: str
    epc: str
    rssi: float = Field(ge=-105, le=-15)
    phase_rad: Optional[float] = None
    doppler_hz: Optional[float] = None
    observed_at: Optional[str] = None
    is_simulated: bool = False


class BleIngestPayload(BaseModel):
    gateway_id: str
    beacon_id: str
    rssi: float = Field(ge=-110, le=-20)
    battery_pct: Optional[int] = None
    packet_count: Optional[int] = None
    accel_x: Optional[float] = None
    accel_y: Optional[float] = None
    accel_z: Optional[float] = None
    temp_c: Optional[float] = None
    humidity_pct: Optional[float] = None
    observed_at: Optional[str] = None
    is_simulated: bool = False


class AoaIngestPayload(BaseModel):
    anchor_id: str
    beacon_id: str
    azimuth_deg: float
    elevation_deg: float
    calc_x: Optional[float] = None
    calc_y: Optional[float] = None
    confidence: float = Field(ge=0.0, le=1.0)
    observed_at: Optional[str] = None
    is_simulated: bool = False


class ConnectionManager:
    def __init__(self) -> None:
        self.active: List[WebSocket] = []

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self.active.append(ws)

    def disconnect(self, ws: WebSocket) -> None:
        if ws in self.active:
            self.active.remove(ws)

    async def broadcast(self, message: Dict[str, Any]) -> None:
        for ws in list(self.active):
            try:
                await ws.send_json(message)
            except Exception:
                self.disconnect(ws)


ws_manager = ConnectionManager()


@app.get("/api/system/health")
async def health() -> Dict[str, Any]:
    return {
        "status": "healthy",
        "service": "fastapi-backend",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.post("/api/rfid/ingest")
async def ingest_rfid(payload: RfidIngestPayload) -> Dict[str, Any]:
    event = {
        "event_type": "RFID_READ",
        "payload": payload.model_dump(),
        "ingested_at": datetime.now(timezone.utc).isoformat(),
    }
    await ws_manager.broadcast(event)
    return {"ok": True, "event": event}


@app.post("/api/ble/ingest")
async def ingest_ble(payload: BleIngestPayload) -> Dict[str, Any]:
    event = {
        "event_type": "BLE_ADV",
        "payload": payload.model_dump(),
        "ingested_at": datetime.now(timezone.utc).isoformat(),
    }
    await ws_manager.broadcast(event)
    return {"ok": True, "event": event}


@app.post("/api/aoa/ingest")
async def ingest_aoa(payload: AoaIngestPayload) -> Dict[str, Any]:
    event = {
        "event_type": "AOA_MEASUREMENT",
        "payload": payload.model_dump(),
        "ingested_at": datetime.now(timezone.utc).isoformat(),
    }
    await ws_manager.broadcast(event)
    return {"ok": True, "event": event}


@app.post("/api/predictions/forward")
async def forward_to_ai(request: Dict[str, Any]) -> Dict[str, Any]:
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.post(f"{AI_ENGINE_URL}/infer/trajectory", json=request)
            resp.raise_for_status()
            return resp.json()
    except Exception as exc:
        # Deterministic fallback if AI engine is unavailable
        return {
            "inference_mode": "DETERMINISTIC_FALLBACK",
            "reason": f"AI service unavailable: {exc}",
            "next_zone": "Z-AISLE",
            "confidence": 0.5,
        }


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    await ws_manager.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
