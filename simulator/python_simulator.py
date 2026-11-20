import json
import math
import os
import random
import time
from datetime import datetime, timezone
import paho.mqtt.client as mqtt

MQTT_HOST = os.getenv("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
TICK_SEC = float(os.getenv("SIM_TICK_SEC", "2.5"))

GATEWAYS = [
    ("GW-RCV-01", 11.5, 6.5),
    ("GW-AISLE-02", 23.0, 13.0),
    ("GW-DISP-03", 37.5, 14.0),
]
BEACONS = ["BCN-A001", "BCN-A002", "BCN-A003", "BCN-A004"]


def main():
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    while True:
        try:
            client.connect(MQTT_HOST, MQTT_PORT, keepalive=60)
            break
        except Exception:
            time.sleep(3)

    client.loop_start()
    while True:
        now = datetime.now(timezone.utc).isoformat()
        for idx, bcn in enumerate(BEACONS):
            x = 12.0 + ((time.time() + idx * 7) % 24.0)
            y = 11.0 + (idx * 2.5)
            for gw_id, gx, gy in GATEWAYS:
                dist = max(1.0, math.hypot(x - gx, y - gy))
                rssi = round(-53 - 24 * math.log10(dist) + random.uniform(-2.0, 2.0), 1)
                payload = {
                    "gateway_id": gw_id,
                    "beacon_id": bcn,
                    "rssi": rssi,
                    "battery_pct": 94 - idx * 4,
                    "observed_at": now,
                    "is_simulated": True,
                }
                client.publish(f"aiot/ble/{gw_id}", json.dumps(payload))
        time.sleep(TICK_SEC)


if __name__ == "__main__":
    main()
