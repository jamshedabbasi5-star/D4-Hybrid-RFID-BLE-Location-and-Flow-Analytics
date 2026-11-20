from dataclasses import dataclass
from typing import Any, Dict, List, Optional


@dataclass
class NormalizedAoaMeasurement:
    anchor_id: str
    beacon_id: str
    azimuth_deg: float
    elevation_deg: float
    confidence: float
    calc_x: Optional[float] = None
    calc_y: Optional[float] = None
    covariance: Optional[List[List[float]]] = None
    is_simulated: bool = False


class BleAoaCteAdapter:
    """Adapter for BLE 5.1+ Constant Tone Extension (CTE) AoA anchors."""

    def normalize(self, raw: Dict[str, Any], is_simulated: bool = False) -> NormalizedAoaMeasurement:
        if "azimuth_deg" not in raw or "elevation_deg" not in raw:
            raise ValueError("AoA CTE payload requires azimuth_deg and elevation_deg")
        return NormalizedAoaMeasurement(
            anchor_id=str(raw["anchor_id"]),
            beacon_id=str(raw["beacon_id"]),
            azimuth_deg=float(raw["azimuth_deg"]),
            elevation_deg=float(raw["elevation_deg"]),
            confidence=max(0.0, min(1.0, float(raw.get("confidence", 0.8)))),
            calc_x=float(raw["calc_x"]) if raw.get("calc_x") is not None else None,
            calc_y=float(raw["calc_y"]) if raw.get("calc_y") is not None else None,
            covariance=raw.get("covariance"),
            is_simulated=is_simulated,
        )
