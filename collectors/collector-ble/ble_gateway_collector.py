from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, Optional


@dataclass
class NormalizedBleAdvertisement:
    gateway_id: str
    beacon_id: str
    rssi: float
    observed_at: str
    packet_count: Optional[int] = None
    battery_pct: Optional[int] = None
    accel_xyz: Optional[tuple] = None
    temp_c: Optional[float] = None
    humidity_pct: Optional[float] = None
    is_simulated: bool = False


class BleGatewayAdapter:
    """MQTT & HTTP BLE gateway normalization adapter (Cassia, Rigado, Nordic)."""

    def normalize(self, raw: Dict[str, Any], is_simulated: bool = False) -> NormalizedBleAdvertisement:
        gw = str(raw.get("gateway_id") or raw.get("gw_mac") or "")
        bcn = str(raw.get("beacon_id") or raw.get("mac") or "")
        if not gw or not bcn:
            raise ValueError("gateway_id and beacon_id are required")
        accel = None
        if raw.get("accel_x") is not None:
            accel = (float(raw["accel_x"]), float(raw.get("accel_y", 0.0)), float(raw.get("accel_z", 9.81)))
        return NormalizedBleAdvertisement(
            gateway_id=gw,
            beacon_id=bcn,
            rssi=float(raw.get("rssi", -70.0)),
            observed_at=str(raw.get("observed_at", datetime.now(timezone.utc).isoformat())),
            packet_count=int(raw["packet_count"]) if raw.get("packet_count") is not None else None,
            battery_pct=int(raw["battery_pct"]) if raw.get("battery_pct") is not None else None,
            accel_xyz=accel,
            temp_c=float(raw["temp_c"]) if raw.get("temp_c") is not None else None,
            humidity_pct=float(raw["humidity_pct"]) if raw.get("humidity_pct") is not None else None,
            is_simulated=is_simulated,
        )
