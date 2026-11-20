from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Dict, List
from fastapi import FastAPI
import numpy as np

app = FastAPI(title="AI/ML Location & Flow Inference Service", version="1.1.0")


@app.get("/health")
def health() -> Dict[str, str]:
    return {"status": "healthy", "timestamp": datetime.now(timezone.utc).isoformat()}


@app.post("/infer/trajectory")
def infer_trajectory(payload: Dict[str, Any]) -> Dict[str, Any]:
    current_zone = payload.get("current_zone_id", "Z-AISLE")
    transitions: List[Dict[str, Any]] = payload.get("history", [])
    counts: Dict[str, int] = defaultdict(int)
    for row in transitions:
        if row.get("from_zone_id") == current_zone:
            counts[row["to_zone_id"]] += 1

    if not counts:
        return {
            "inference_mode": "DETERMINISTIC_FALLBACK",
            "model_version": "v1.1.0",
            "predictions": [{"zone_id": "Z-PACK" if current_zone == "Z-AISLE" else "Z-AISLE", "probability": 1.0}],
        }

    total = float(sum(counts.values()))
    ranked = sorted(counts.items(), key=lambda kv: kv[1], reverse=True)[:3]
    return {
        "inference_mode": "ML_MODEL",
        "model_version": "v1.1.0",
        "predictions": [{"zone_id": z, "probability": round(c / total, 3)} for z, c in ranked],
    }


@app.post("/infer/congestion")
def infer_congestion(payload: Dict[str, Any]) -> Dict[str, Any]:
    carts = float(payload.get("predicted_carts", 0))
    capacity = max(1.0, float(payload.get("capacity_carts", 2)))
    avg_speed = float(payload.get("avg_speed_mps", 1.0))
    ratio = carts / capacity
    slow_factor = 0.28 if (avg_speed < 0.35 and carts >= 2) else 0.0
    logit = 2.6 * (ratio - 0.85) + slow_factor * 3.0
    prob = float(1.0 / (1.0 + np.exp(-logit)))
    return {
        "priority_tier": "P1_EXTENSION",
        "congestion_probability": round(prob, 3),
        "inference_mode": "ML_MODEL",
    }
