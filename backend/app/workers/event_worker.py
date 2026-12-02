import json
import os
import signal
import sys
import time
import paho.mqtt.client as mqtt
import httpx

MQTT_HOST = os.getenv("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
BACKEND_URL = os.getenv("BACKEND_URL", "http://backend:3000").rstrip("/")
API_EMAIL = os.getenv("WORKER_API_EMAIL", "operator@aetherflow.io")
API_PASSWORD = os.getenv("WORKER_API_PASSWORD", "DemoPass2026!")

http_client = httpx.Client(timeout=5.0)
_cached_token: str | None = None


def get_auth_token(force_refresh: bool = False) -> str | None:
    global _cached_token
    if _cached_token and not force_refresh:
        return _cached_token
    try:
        resp = http_client.post(
            f"{BACKEND_URL}/api/auth/login",
            json={"email": API_EMAIL, "password": API_PASSWORD},
        )
        if resp.status_code == 200:
            _cached_token = resp.json().get("token")
            return _cached_token
        print(f"[Worker] Auth failed ({resp.status_code}): {resp.text}")
    except Exception as exc:
        print(f"[Worker] Auth request error: {exc}")
    return None


def forward_event(endpoint: str, payload: dict) -> None:
    token = get_auth_token()
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    resp = http_client.post(f"{BACKEND_URL}{endpoint}", json=payload, headers=headers)
    if resp.status_code == 401:
        token = get_auth_token(force_refresh=True)
        if token:
            headers = {"Authorization": f"Bearer {token}"}
            resp = http_client.post(f"{BACKEND_URL}{endpoint}", json=payload, headers=headers)
    if resp.status_code >= 400:
        print(f"[Worker] Ingest {endpoint} returned {resp.status_code}: {resp.text}")


def on_connect(client, userdata, flags, reason_code, properties=None):
    print(f"[Worker] Connected to Mosquitto ({reason_code}), subscribing to aiot/#")
    client.subscribe("aiot/rfid/#")
    client.subscribe("aiot/ble/#")
    client.subscribe("aiot/aoa/#")


def on_message(client, userdata, msg):
    try:
        payload = json.loads(msg.payload.decode("utf-8"))
        if msg.topic.startswith("aiot/rfid/"):
            forward_event("/api/rfid/ingest", payload)
        elif msg.topic.startswith("aiot/ble/"):
            forward_event("/api/ble/ingest", payload)
        elif msg.topic.startswith("aiot/aoa/"):
            forward_event("/api/aoa/ingest", payload)
    except Exception as exc:
        print(f"[Worker] Failed processing topic {msg.topic}: {exc}")


def main():
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    client.on_connect = on_connect
    client.on_message = on_message

    def shutdown_handler(_signum, _frame):
        print("[Worker] Shutting down MQTT worker...")
        try:
            client.disconnect()
        finally:
            http_client.close()
            sys.exit(0)

    signal.signal(signal.SIGTERM, shutdown_handler)
    signal.signal(signal.SIGINT, shutdown_handler)

    while True:
        try:
            client.connect(MQTT_HOST, MQTT_PORT, keepalive=60)
            client.loop_forever()
        except Exception as exc:
            print(f"[Worker] MQTT reconnect in 5s: {exc}")
            time.sleep(5)


if __name__ == "__main__":
    main()
