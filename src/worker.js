import { DurableObject } from "cloudflare:workers";

// Jeden obiekt "main" trzyma cały stan aplikacji i rozsyła zmiany przez WebSocket.
export class EdrState extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);
        // odpowiedź na "ping" bez budzenia obiektu (oszczędza zasoby darmowego planu)
        this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }

    async fetch(request) {
        const url = new URL(request.url);

        if (url.pathname === "/api/ws") {
            if (request.headers.get("Upgrade") !== "websocket") {
                return new Response("Expected WebSocket", { status: 426 });
            }
            const pair = new WebSocketPair();
            this.ctx.acceptWebSocket(pair[1]); // tryb hibernacji
            return new Response(null, { status: 101, webSocket: pair[0] });
        }

        if (url.pathname === "/api/state" && request.method === "GET") {
            const state = await this.ctx.storage.get("state");
            if (!state) return new Response(null, { status: 204 });
            return Response.json(state, { headers: { "Cache-Control": "no-store" } });
        }

        if (url.pathname === "/api/state" && request.method === "PUT") {
            let body;
            try {
                body = await request.json();
                if (typeof body.payload !== "string") throw new Error("bad payload");
                JSON.parse(body.payload); // walidacja
            } catch (err) {
                return Response.json({ ok: false, error: String(err.message || err) }, { status: 400 });
            }
            const next = { updatedAt: Date.now(), payload: body.payload };
            await this.ctx.storage.put("state", next); // zapis trwały
            const origin = request.headers.get("X-Client-Id");
            // WebSocket ma limit ok. 1 MB na wiadomość - większe dane tylko sygnalizujemy
            const small = next.payload.length < 800000;
            const msg = JSON.stringify(small
                ? { updatedAt: next.updatedAt, payload: next.payload, origin }
                : { updatedAt: next.updatedAt, origin });
            for (const ws of this.ctx.getWebSockets()) {
                try { ws.send(msg); } catch { /* zamknięte połączenie */ }
            }
            return Response.json({ ok: true, updatedAt: next.updatedAt });
        }

        return new Response("Not found", { status: 404 });
    }

    // klient wysyła tylko "ping" (obsługiwany automatycznie); inne wiadomości ignorujemy
    async webSocketMessage() {}
    async webSocketClose(ws, code) { try { ws.close(code); } catch {} }
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname === "/api/health") return new Response("ok");
        if (url.pathname.startsWith("/api/")) {
            const stub = env.EDR_STATE.get(env.EDR_STATE.idFromName("main"));
            return stub.fetch(request);
        }
        return new Response("Not found", { status: 404 });
    }
};
