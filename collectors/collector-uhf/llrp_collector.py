from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, Optional


@dataclass
class NormalizedRfidRead:
    reader_id: str
    antenna_id: str
    epc: str
    rssi: float
    observed_at: str
    phase_rad: Optional[float] = None
    doppler_hz: Optional[float] = None
    is_simulated: bool = False
    raw_payload: Dict[str, Any] = None


class RfidReaderAdapter(ABC):
    @abstractmethod
    def normalize(self, raw_payload: Dict[str, Any], is_simulated: bool = False) -> NormalizedRfidRead:
        raise NotImplementedError


class LlrpReaderAdapter(RfidReaderAdapter):
    """Adapter for EPC Gen2 / RAIN RFID fixed readers speaking LLRP (Impinj, Zebra, Alien)."""

    def normalize(self, raw_payload: Dict[str, Any], is_simulated: bool = False) -> NormalizedRfidRead:
        epc = str(raw_payload.get("EPC96") or raw_payload.get("epc") or "").upper().strip()
        if not epc:
            raise ValueError("Missing EPC identifier in LLRP tag report")
        return NormalizedRfidRead(
            reader_id=str(raw_payload["reader_id"]),
            antenna_id=str(raw_payload.get("antenna_id", f"{raw_payload['reader_id']}-ANT1")),
            epc=epc,
            rssi=float(raw_payload.get("PeakRSSI", raw_payload.get("rssi", -65.0))),
            observed_at=str(raw_payload.get("FirstSeenTimestampUTC", datetime.now(timezone.utc).isoformat())),
            phase_rad=float(raw_payload["phase_rad"]) if raw_payload.get("phase_rad") is not None else None,
            doppler_hz=float(raw_payload["doppler_hz"]) if raw_payload.get("doppler_hz") is not None else None,
            is_simulated=is_simulated,
            raw_payload=raw_payload,
        )
