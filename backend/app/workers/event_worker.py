import json
import os
import time
import paho.mqtt.client as mqtt
import httpx

MQTT_HOST = os.getenv("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
BACKEND_URL = os.getenv("BACKEND_URL", "http://backend:8000")


def on_connect(client, userdata, flags, reason_code, properties=None):
    print(f"[Worker] Connected to Mosquitto ({reason_code}), subscribing to aiot/#")
    client.subscribe("aiot/rfid/#")
    client.subscribe("aiot/ble/#")
    client.subscribe("aiot/aoa/#")


def on_message(client, userdata, msg):
    try:
        payload = json.loads(msg.payload.decode("utf-8"))
        if msg.topic.startswith("aiot/rfid/"):
            httpx.post(f"{BACKEND_URL}/api/rfid/ingest", json=payload, timeout=2.0)
        elif msg.topic.startswith("aiot/ble/"):
            httpx.post(f"{BACKEND_URL}/api/ble/ingest", json=payload, timeout=2.0)
        elif msg.topic.startswith("aiot/aoa/"):
            httpx.post(f"{BACKEND_URL}/api/aoa/ingest", json=payload, timeout=2.0)
    except Exception as exc:
        print(f"[Worker] Failed processing topic {msg.topic}: {exc}")


def main():
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    client.on_connect = on_connect
    client.on_message = on_message
    while True:
        try:
            client.connect(MQTT_HOST, MQTT_PORT, keepalive=60)
            client.loop_forever()
        except Exception as exc:
            print(f"[Worker] MQTT reconnect in 5s: {exc}")
            time.sleep(5)


if __name__ == "__main__":
    main()
