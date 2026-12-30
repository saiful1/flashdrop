export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("FlashDrop signaling is online.", {headers:{"content-type":"text/plain"}});
    const match = url.pathname.match(/^\/room\/([A-Za-z0-9_-]{4,64})$/);
    if (!match) return new Response("Use /room/{roomId}", {status:404});
    if (request.headers.get("Upgrade") !== "websocket") return new Response("WebSocket upgrade required", {status:426});
    const id = env.ROOMS.idFromName(match[1].toUpperCase());
    return env.ROOMS.get(id).fetch(request);
  }
};

export class FlashDropRoom {
  constructor(state, env) { this.state=state; this.env=env; }
  async fetch(request) {
    const sockets = this.state.getWebSockets();
    if (sockets.length >= 2) return new Response("Room is full", {status:409});
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.state.acceptWebSocket(server);
    server.serializeAttachment({joinedAt:Date.now()});
    server.send(JSON.stringify({type:"connected"}));
    for (const socket of sockets) {
      try { socket.send(JSON.stringify({type:"peer-joined"})); } catch {}
    }
    return new Response(null,{status:101,webSocket:client});
  }
  async webSocketMessage(socket, message) {
    const sockets=this.state.getWebSockets();
    for (const peer of sockets) {
      if (peer === socket) continue;
      try { peer.send(message); } catch {}
    }
  }
  async webSocketClose(socket, code, reason, wasClean) {
    for (const peer of this.state.getWebSockets()) {
      if (peer !== socket) {
        try { peer.send(JSON.stringify({type:"peer-left"})); } catch {}
      }
    }
  }
  async webSocketError(socket, error) {
    for (const peer of this.state.getWebSockets()) {
      if (peer !== socket) {
        try { peer.send(JSON.stringify({type:"peer-left"})); } catch {}
      }
    }
  }
}
