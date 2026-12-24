const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*', methods: ['GET', 'POST'] }, maxHttpBufferSize: 2e5, pingInterval: 10000, pingTimeout: 15000 });

const PORT = process.env.PORT || 3000;
const MAX = 4;
const GRACE = Number(process.env.GRACE_MS) || 90000; // tempo para reconectar antes de perder a base
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rooms = new Map();
const random = n => Array.from({ length: n }, () => CHARS[Math.floor(Math.random() * CHARS.length)]).join('');
const clean = v => String(v || 'Jogador').trim().slice(0, 14) || 'Jogador';

const list = room => [...room.players.values()].sort((a, b) => a.seat - b.seat)
  .map(p => ({ seat: p.seat, pid: p.pid, name: p.name, connected: p.connected, host: p === room.host }));
const update = room => io.to(room.code).emit('roomUpdate', { code: room.code, players: list(room) });

// escolhe quem simula o jogo: de preferência alguém conectado e com a tela aberta
function electHost(room) {
  const h = room.host;
  if (h && h.connected && h.visible) return;
  const all = [...room.players.values()].filter(p => p.connected).sort((a, b) => a.seat - b.seat);
  const next = all.find(p => p.visible) || (h && h.connected ? h : all[0]);
  if (!next || next === h) return;
  room.host = next;
  io.to(room.code).emit('host', { seat: next.seat });
}
function remove(room, player) {
  clearTimeout(player.timer);
  room.players.delete(player.token);
  if (!room.players.size) return rooms.delete(room.code);
  if (room.host === player) room.host = null;
  electHost(room);
  update(room);
}

io.on('connection', socket => {
  let room = null, me = null;
  const current = () => room && me && me.socketId === socket.id && rooms.get(room.code) === room;
  const isHost = () => current() && room.host === me;

  function leave() {
    if (current()) { socket.leave(room.code); remove(room, me); }
    room = me = null;
  }
  function attach(r, p, reply) {
    room = r; me = p;
    clearTimeout(p.timer);
    Object.assign(p, { socketId: socket.id, connected: true, visible: true });
    socket.join(r.code);
    if (!r.host) r.host = p;
    electHost(r);
    reply({ ok: true, code: r.code, token: p.token, seat: p.seat, host: r.host === p, players: list(r), state: r.state });
    update(r);
  }
  const newPlayer = (r, name) => {
    const used = new Set([...r.players.values()].map(p => p.seat));
    const seat = [0, 1, 2, 3].find(n => !used.has(n));
    const p = { token: random(24), pid: random(8), seat, name: clean(name) };
    r.players.set(p.token, p);
    return p;
  };

  socket.on('createRoom', (data, reply) => {
    if (typeof reply !== 'function') return;
    leave();
    let code;
    do code = random(6); while (rooms.has(code));
    const r = { code, players: new Map(), host: null, state: null };
    rooms.set(code, r);
    attach(r, newPlayer(r, data && data.name), reply);
  });

  socket.on('joinRoom', (data, reply) => {
    if (typeof reply !== 'function') return;
    const r = rooms.get(String((data && data.code) || '').trim().toUpperCase());
    if (!r) return reply({ ok: false, error: 'Sala não encontrada. Confira o código.' });
    const old = r.players.get(data.token); // reconexão: mesma base
    if (!old && r.players.size >= MAX) return reply({ ok: false, error: 'Esta sala já está cheia (4 jogadores).' });
    if (room && room !== r) leave();
    attach(r, old || newPlayer(r, data.name), reply);
  });

  socket.on('rename', data => { if (current()) { me.name = clean(data && data.name); update(room); } });
  socket.on('visible', v => { if (current()) { me.visible = !!v; electHost(room); update(room); } });

  // anfitrião -> todos
  socket.on('state', s => {
    if (!isHost() || !s || !Array.isArray(s.i) || !Array.isArray(s.a)) return;
    room.state = s;
    socket.to(room.code).volatile.emit('state', s);
  });
  socket.on('tell', d => {
    if (!isHost() || !d) return;
    const p = [...room.players.values()].find(p => p.seat === d.seat);
    if (p && p.connected) io.to(p.socketId).emit('tell', { m: String(d.m).slice(0, 200) });
  });
  // convidado -> anfitrião (o número da base é definido aqui, nunca pelo cliente)
  for (const ev of ['input', 'act']) {
    socket.on(ev, d => {
      if (current() && room.host && room.host !== me && d && typeof d === 'object')
        io.to(room.host.socketId).emit(ev, { ...d, seat: me.seat });
    });
  }

  socket.on('leaveRoom', (_d, reply) => { leave(); if (typeof reply === 'function') reply({ ok: true }); });
  socket.on('disconnect', () => {
    if (!current()) return;
    const r = room, p = me;
    p.connected = false;
    p.timer = setTimeout(() => remove(r, p), GRACE);
    electHost(r);
    update(r);
  });
});

app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/health', (_req, res) => res.json({ ok: true, version: 2, rooms: rooms.size }));
server.listen(PORT, '0.0.0.0', () => console.log(`Servidor Roube Um Bijuim ativo na porta ${PORT}`));
