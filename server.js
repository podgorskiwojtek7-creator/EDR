// Prosty serwer EDR: trzyma stan w pliku data/state.json i rozsyła zmiany na żywo (SSE).
// Uruchomienie: node server.js   (opcjonalnie PORT=8080 DATA_DIR=/sciezka)
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'state.json');
const INDEX_FILE = path.join(__dirname, 'index.html');
const MAX_BODY = 5 * 1024 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });

let state = null; // { updatedAt, payload }
try { state = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { state = null; }

const clients = new Set();

function persist() {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, DATA_FILE); // zapis atomowy
}

function broadcast(origin) {
    const msg = `data: ${JSON.stringify({ updatedAt: state.updatedAt, payload: state.payload, origin })}\n\n`;
    for (const res of clients) res.write(msg);
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', c => {
            size += c.length;
            if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); return; }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

const server = http.createServer(async (req, res) => {
    const url = req.url.split('?')[0];

    if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
        fs.readFile(INDEX_FILE, (err, buf) => {
            if (err) { res.writeHead(500); res.end('Brak index.html'); return; }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(buf);
        });
        return;
    }

    if (req.method === 'GET' && url === '/api/state') {
        if (!state) { res.writeHead(204); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(state));
        return;
    }

    if (req.method === 'PUT' && url === '/api/state') {
        try {
            const body = JSON.parse(await readBody(req));
            if (typeof body.payload !== 'string') throw new Error('bad payload');
            JSON.parse(body.payload); // walidacja
            state = { updatedAt: Date.now(), payload: body.payload };
            persist();
            broadcast(req.headers['x-client-id'] || null);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, updatedAt: state.updatedAt }));
        } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: String(err.message || err) }));
        }
        return;
    }

    if (req.method === 'GET' && url === '/api/events') {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no'
        });
        res.write(': connected\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
});

setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000);

server.listen(PORT, () => console.log(`EDR działa na http://localhost:${PORT}  (dane: ${DATA_FILE})`));
