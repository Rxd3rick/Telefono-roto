const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const cors = require('cors');
const express = require('express');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT) || 3001;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || '*';
const CLIENT_DIST = path.resolve(__dirname, '..', 'client', 'dist');
const DRAW_DURATION_MS = 45_000;
const GUESS_DURATION_MS = 30_000;
const MAX_PLAYERS = 12;
const MAX_TEXT_LENGTH = 500;
const MAX_DRAWING_BYTES = 500_000;
const ROOM_CODE_CHARACTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

const app = express();
app.use(cors({ origin: CLIENT_ORIGIN }));
app.get('/health', (_request, response) => {
  response.json({ status: 'ok' });
});
app.use(express.static(CLIENT_DIST));
app.get('*', (request, response, next) => {
  if (
    request.path === '/api' ||
    request.path.startsWith('/api/') ||
    request.path === '/socket.io' ||
    request.path.startsWith('/socket.io/')
  ) {
    next();
    return;
  }
  response.sendFile(path.join(CLIENT_DIST, 'index.html'));
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: CLIENT_ORIGIN },
  maxHttpBufferSize: 1e7
});
const rooms = new Map();

function createRoomCode() {
  let code;
  do {
    code = Array.from(crypto.randomBytes(4), (byte) =>
      ROOM_CODE_CHARACTERS[byte % ROOM_CODE_CHARACTERS.length]
    ).join('');
  } while (rooms.has(code));
  return code;
}

function getRoomForSocket(socket) {
  const { roomCode, playerId } = socket.data;
  const room = roomCode && rooms.get(roomCode);
  const player = room && room.players.get(playerId);
  return room && player ? { room, player } : null;
}

function publicRoomState(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    players: Array.from(room.players.values(), (player) => ({
      id: player.id,
      name: player.name,
      avatar: player.avatar,
      ready: player.ready,
      connected: player.connected
    }))
  };
}

function emitRoomUpdate(room) {
  io.to(room.code).emit('room:update', publicRoomState(room));
}

function respond(socket, acknowledgement, event, payload) {
  if (typeof acknowledgement === 'function') {
    acknowledgement(payload);
  }
  if (!payload.ok) {
    socket.emit('server:error', { event, message: payload.error });
  }
}

function validatePlayerDetails(data = {}) {
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (!name || name.length > 24) {
    return { error: 'El nombre debe tener entre 1 y 24 caracteres.' };
  }
  const avatar = typeof data.avatar === 'string' ? data.avatar.slice(0, 32) : '🙂';
  return { name, avatar };
}

function attachPlayer(socket, room, name, avatar, id = crypto.randomUUID()) {
  const player = { id, name, avatar, ready: false, connected: true, socketId: socket.id };
  room.players.set(id, player);
  socket.data.roomCode = room.code;
  socket.data.playerId = id;
  socket.join(room.code);
  return player;
}

function sendTurn(room) {
  const durationMs = room.roundIndex % 2 === 0 ? DRAW_DURATION_MS : GUESS_DURATION_MS;
  const kind = room.roundIndex % 2 === 0 ? 'draw' : 'guess';
  const playerIds = room.playerOrder;

  playerIds.forEach((playerId, index) => {
    const player = room.players.get(playerId);
    const chainIndex = (index - room.roundIndex - 1 + playerIds.length) % playerIds.length;
    const chain = room.chains.get(playerIds[chainIndex]);
    const previousEntry = chain.entries[chain.entries.length - 1];
    if (player.connected) {
      io.to(player.socketId).emit('game:turn', {
        round: room.roundIndex + 1,
        totalRounds: playerIds.length - 1,
        kind,
        durationMs,
        chainId: chain.id,
        prompt: previousEntry
      });
    }
  });

  room.roundSubmitted = new Set();
  clearTimeout(room.timer);
  room.timer = setTimeout(() => finishRound(room, true), durationMs);
  io.to(room.code).emit('game:round', {
    round: room.roundIndex + 1,
    totalRounds: playerIds.length - 1,
    kind,
    durationMs
  });
}

function finishRound(room, timedOut = false) {
  if (room.phase !== 'playing') return;

  if (timedOut) {
    room.playerOrder.forEach((playerId, index) => {
      if (room.roundSubmitted.has(playerId)) return;
      const chainIndex = (index - room.roundIndex - 1 + room.playerOrder.length) % room.playerOrder.length;
      const chain = room.chains.get(room.playerOrder[chainIndex]);
      chain.entries.push({
        type: 'skipped',
        playerId,
        playerName: room.players.get(playerId).name,
        content: null,
        createdAt: new Date().toISOString()
      });
    });
  }

  clearTimeout(room.timer);
  room.roundIndex += 1;
  if (room.roundIndex >= room.playerOrder.length - 1) {
    room.phase = 'results';
    const chains = Array.from(room.chains.values(), (chain) => ({
      id: chain.id,
      originalPlayer: room.players.get(chain.id).name,
      entries: chain.entries
    }));
    io.to(room.code).emit('game:results', { chains });
    emitRoomUpdate(room);
    if (Array.from(room.players.values()).every((player) => !player.connected)) {
      rooms.delete(room.code);
    }
    return;
  }
  sendTurn(room);
}

function startPlay(room) {
  room.phase = 'playing';
  room.roundIndex = 0;
  room.playerOrder = Array.from(room.players.keys());
  sendTurn(room);
  emitRoomUpdate(room);
}

io.on('connection', (socket) => {
  socket.on('room:create', (data, acknowledgement) => {
    const details = validatePlayerDetails(data);
    if (details.error) {
      respond(socket, acknowledgement, 'room:create', { ok: false, error: details.error });
      return;
    }

    const code = createRoomCode();
    const room = {
      code,
      hostId: null,
      phase: 'lobby',
      players: new Map(),
      chains: new Map(),
      playerOrder: [],
      roundIndex: 0,
      roundSubmitted: new Set(),
      timer: null
    };
    const player = attachPlayer(socket, room, details.name, details.avatar);
    room.hostId = player.id;
    rooms.set(code, room);
    respond(socket, acknowledgement, 'room:create', {
      ok: true,
      playerId: player.id,
      room: publicRoomState(room)
    });
    emitRoomUpdate(room);
  });

  socket.on('room:join', (data = {}, acknowledgement) => {
    const details = validatePlayerDetails(data);
    if (details.error) {
      respond(socket, acknowledgement, 'room:join', { ok: false, error: details.error });
      return;
    }
    const code = typeof data.code === 'string' ? data.code.trim().toUpperCase() : '';
    const room = rooms.get(code);
    if (!room || room.phase !== 'lobby') {
      respond(socket, acknowledgement, 'room:join', { ok: false, error: 'La sala no existe o ya comenzó.' });
      return;
    }
    if (room.players.size >= MAX_PLAYERS) {
      respond(socket, acknowledgement, 'room:join', {
        ok: false,
        error: `Sala llena: máximo ${MAX_PLAYERS} jugadores.`
      });
      return;
    }

    const player = attachPlayer(socket, room, details.name, details.avatar);
    respond(socket, acknowledgement, 'room:join', {
      ok: true,
      playerId: player.id,
      room: publicRoomState(room)
    });
    emitRoomUpdate(room);
  });

  socket.on('player:ready', (data = {}, acknowledgement) => {
    const membership = getRoomForSocket(socket);
    if (!membership || membership.room.phase !== 'lobby') {
      respond(socket, acknowledgement, 'player:ready', { ok: false, error: 'No estás en una sala disponible.' });
      return;
    }
    membership.player.ready = Boolean(data.ready);
    respond(socket, acknowledgement, 'player:ready', { ok: true });
    emitRoomUpdate(membership.room);
  });

  socket.on('game:start', (_data, acknowledgement) => {
    const membership = getRoomForSocket(socket);
    if (!membership || membership.room.phase !== 'lobby') {
      respond(socket, acknowledgement, 'game:start', { ok: false, error: 'La partida no está en la sala de espera.' });
      return;
    }
    const { room, player } = membership;
    if (player.id !== room.hostId) {
      respond(socket, acknowledgement, 'game:start', { ok: false, error: 'Solo quien creó la sala puede iniciar.' });
      return;
    }
    if (room.players.size < 2) {
      respond(socket, acknowledgement, 'game:start', { ok: false, error: 'Se necesitan al menos 2 jugadores.' });
      return;
    }
    if (Array.from(room.players.values()).some((participant) => !participant.ready)) {
      respond(socket, acknowledgement, 'game:start', { ok: false, error: 'Todos los jugadores deben estar listos.' });
      return;
    }

    room.phase = 'phrases';
    room.players.forEach((participant) => {
      room.chains.set(participant.id, {
        id: participant.id,
        entries: []
      });
    });
    respond(socket, acknowledgement, 'game:start', { ok: true });
    io.to(room.code).emit('game:phrases', { players: publicRoomState(room).players });
    emitRoomUpdate(room);
  });

  socket.on('game:phrase', (data = {}, acknowledgement) => {
    const membership = getRoomForSocket(socket);
    const phrase = typeof data.text === 'string' ? data.text.trim() : '';
    if (!membership || membership.room.phase !== 'phrases') {
      respond(socket, acknowledgement, 'game:phrase', { ok: false, error: 'No se están recopilando frases.' });
      return;
    }
    if (!phrase || phrase.length > MAX_TEXT_LENGTH) {
      respond(socket, acknowledgement, 'game:phrase', { ok: false, error: 'La frase debe tener entre 1 y 500 caracteres.' });
      return;
    }

    const { room, player } = membership;
    const chain = room.chains.get(player.id);
    if (chain.entries.length > 0) {
      respond(socket, acknowledgement, 'game:phrase', { ok: false, error: 'Ya enviaste tu frase.' });
      return;
    }
    chain.entries.push({
      type: 'phrase',
      playerId: player.id,
      playerName: player.name,
      content: phrase,
      createdAt: new Date().toISOString()
    });
    respond(socket, acknowledgement, 'game:phrase', { ok: true });

    const allSubmitted = Array.from(room.chains.values()).every((item) => item.entries.length > 0);
    if (allSubmitted) startPlay(room);
    else io.to(room.code).emit('game:phrase-progress', {
      submitted: Array.from(room.chains.values()).filter((item) => item.entries.length > 0).length,
      total: room.players.size
    });
  });

  socket.on('game:submit', (data = {}, acknowledgement) => {
    const membership = getRoomForSocket(socket);
    if (!membership || membership.room.phase !== 'playing') {
      respond(socket, acknowledgement, 'game:submit', { ok: false, error: 'No hay una jugada pendiente.' });
      return;
    }
    const { room, player } = membership;
    const roundKind = room.roundIndex % 2 === 0 ? 'draw' : 'guess';
    if (room.roundSubmitted.has(player.id)) {
      respond(socket, acknowledgement, 'game:submit', { ok: false, error: 'Ya enviaste esta jugada.' });
      return;
    }
    const expectedChainIndex = (room.playerOrder.indexOf(player.id) - room.roundIndex - 1 + room.playerOrder.length) % room.playerOrder.length;
    const chain = room.chains.get(room.playerOrder[expectedChainIndex]);
    let content;

    if (roundKind === 'guess') {
      content = typeof data.text === 'string' ? data.text.trim() : '';
      if (!content || content.length > MAX_TEXT_LENGTH) {
        respond(socket, acknowledgement, 'game:submit', { ok: false, error: 'La respuesta debe tener entre 1 y 500 caracteres.' });
        return;
      }
    } else {
      content = data.drawing;
      if (content === undefined || content === null) {
        respond(socket, acknowledgement, 'game:submit', { ok: false, error: 'Falta el dibujo.' });
        return;
      }
      let serialized;
      try {
        serialized = JSON.stringify(content);
      } catch {
        respond(socket, acknowledgement, 'game:submit', { ok: false, error: 'El dibujo no tiene un formato válido.' });
        return;
      }
      if (Buffer.byteLength(serialized, 'utf8') > MAX_DRAWING_BYTES) {
        respond(socket, acknowledgement, 'game:submit', { ok: false, error: 'El dibujo supera el tamaño permitido.' });
        return;
      }
      content = JSON.parse(serialized);
    }

    if (data.round !== room.roundIndex + 1) {
      respond(socket, acknowledgement, 'game:submit', { ok: false, error: 'Esta ronda ya no está activa.' });
      return;
    }

    chain.entries.push({
      type: roundKind === 'draw' ? 'drawing' : 'guess',
      playerId: player.id,
      playerName: player.name,
      content,
      createdAt: new Date().toISOString()
    });
    room.roundSubmitted.add(player.id);
    respond(socket, acknowledgement, 'game:submit', { ok: true });
    if (room.roundSubmitted.size === room.playerOrder.length) finishRound(room);
  });

  socket.on('disconnect', () => {
    const membership = getRoomForSocket(socket);
    if (!membership) return;
    const { room, player } = membership;
    player.connected = false;
    player.socketId = null;
    if (room.phase === 'lobby') {
      room.players.delete(player.id);
      if (room.hostId === player.id) {
        room.hostId = room.players.size ? room.players.keys().next().value : null;
      }
      if (room.players.size === 0) {
        rooms.delete(room.code);
        return;
      }
    } else if (room.phase === 'phrases') {
      const chain = room.chains.get(player.id);
      if (chain.entries.length === 0) {
        chain.entries.push({
          type: 'skipped',
          playerId: player.id,
          playerName: player.name,
          content: null,
          createdAt: new Date().toISOString()
        });
      }
      if (Array.from(room.chains.values()).every((chain) => chain.entries.length > 0)) {
        startPlay(room);
      }
    }
    emitRoomUpdate(room);
    if (room.phase === 'results' && Array.from(room.players.values()).every((participant) => !participant.connected)) {
      rooms.delete(room.code);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Servidor Teléfono Roto escuchando en el puerto ${PORT}`);
});
