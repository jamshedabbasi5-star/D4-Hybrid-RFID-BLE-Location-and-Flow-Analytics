import math
from typing import Dict, List, Tuple


def log_distance_likelihood(rssi: float, dist_m: float, tx_1m: float = -55.0, path_loss_n: float = 2.4, sigma: float = 5.5) -> float:
    expected = tx_1m - 10.0 * path_loss_n * math.log10(max(1.0, dist_m))
    return math.exp(-((rssi - expected) ** 2) / (2.0 * sigma * sigma))


def fuse_zone_posterior(
    zones: List[Dict],
    gateways: Dict[str, Tuple[float, float]],
    ble_obs: List[Dict],
    current_zone_id: str,
) -> Dict[str, float]:
    """Bayesian spatial zone posterior; missing BLE never implies stationary."""
    if not ble_obs:
        n_other = max(1, len(zones) - 1)
        return {z["id"]: (0.55 if z["id"] == current_zone_id else round(0.45 / n_other, 4)) for z in zones}

    scores: Dict[str, float] = {}
    for z in zones:
        cx = (z["x_min"] + z["x_max"]) / 2.0
        cy = (z["y_min"] + z["y_max"]) / 2.0
        prior = 1.6 if z["id"] == current_zone_id else 0.7
        likelihood = 1.0
        for obs in ble_obs:
            gw_xy = gateways.get(obs["gateway_id"])
            if gw_xy:
                dist = math.hypot(cx - gw_xy[0], cy - gw_xy[1])
                likelihood *= max(0.05, log_distance_likelihood(obs["rssi"], dist))
        scores[z["id"]] = prior * likelihood

    total = sum(scores.values()) or 1.0
    return {k: round(v / total, 4) for k, v in scores.items()}
