import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

let wss: WebSocketServer | null = null;

export function attachWebSocketServer(server: HttpServer): WebSocketServer {
  wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (socket) => {
    socket.send(
      JSON.stringify({
        event: 'ws:connected',
        payload: { connectedAt: new Date().toISOString() },
      })
    );
  });

  return wss;
}

export function broadcastWs(event: string, payload: unknown): void {
  if (!wss) return;
  const msg = JSON.stringify({ event, payload, ts: new Date().toISOString() });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  }
}
