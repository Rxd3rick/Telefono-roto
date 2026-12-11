const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { io } = require('socket.io-client');

const PORT = Number(process.env.TEST_PORT) || 3111;
const URL = `http://127.0.0.1:${PORT}`;

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForHealth(child) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Server exited with code ${child.exitCode}`);
    try {
      const response = await fetch(`${URL}/health`);
      if (response.ok) return;
    } catch {}
    await wait(100);
  }
  throw new Error('Server did not become healthy');
}

function connect(name) {
  return new Promise((resolve, reject) => {
    const socket = io(URL, {
      transports: ['websocket', 'polling'],
      reconnection: false,
      timeout: 5000
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function ack(socket, event, payload = {}) {
  return new Promise((resolve) => {
    socket.timeout(5000).emit(event, payload, (error, response) => {
      if (error) resolve({ ok: false, error: error.message });
      else resolve(response);
    });
  });
}

function once(socket, event, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);
    function handler(payload) {
      clearTimeout(timeout);
      resolve(payload);
    }
    socket.once(event, handler);
  });
}

function onceMatching(socket, event, predicate, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for matching ${event}`));
    }, timeoutMs);
    function handler(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timeout);
      socket.off(event, handler);
      resolve(payload);
    }
    socket.on(event, handler);
  });
}

async function disconnect(socket) {
  socket.disconnect();
  await wait(50);
}

async function runLobbyDisconnectCount(clientCount) {
  const host = await connect(`host-${clientCount}`);
  const created = await ack(host, 'room:create', { name: `Host-${clientCount}`, avatar: 'H' });
  assert.equal(created.ok, true);
  const code = created.room.code;

  const badJoin = await ack(host, 'room:join', { code: 'XXXXX', name: 'Bad' });
  assert.equal(badJoin.ok, false);
  const badName = await ack(host, 'room:create', { name: '', avatar: '!' });
  assert.equal(badName.ok, false);
  const clients = [host];

  for (let index = 1; index < clientCount; index += 1) {
    const socket = await connect(`join-${index}`);
    const joined = await ack(socket, 'room:join', { code, name: `Player-${index}`, avatar: String(index) });
    assert.equal(joined.ok, true);
    clients.push(socket);
  }

  await Promise.all(clients.map((socket, index) =>
    ack(socket, 'player:ready', { ready: true })
  ));

  const countUpdate = onceMatching(
    host,
    'room:update',
    (update) => update.players.length === clientCount - 1
  );
  await disconnect(clients[clientCount - 1]);
  const update = await countUpdate;
  assert.equal(update.players.length, clientCount - 1);
  assert.equal(update.players.filter((player) => player.connected).length, clientCount - 1);

  const replacement = await connect(`replacement-${clientCount}`);
  const replacementJoin = await ack(replacement, 'room:join', {
    code,
    name: `Replacement-${clientCount}`,
    avatar: 'R'
  });
  assert.equal(replacementJoin.ok, true);
  assert.equal(replacementJoin.room.players.length, clientCount);

  const nonHost = clients[1];
  const nonHostStart = await ack(nonHost, 'game:start');
  assert.equal(nonHostStart.ok, false);

  await Promise.all(clients.slice(0, -1).map(disconnect));
  await disconnect(replacement);
  return {
    code,
    joining: clientCount,
    lobbyAfterDisconnect: update.players.length,
    lobbyAfterReconnect: replacementJoin.room.players.length
  };
}

async function runCompleteGame(clientCount) {
  const sockets = [];
  for (let index = 0; index < clientCount; index += 1) {
    sockets.push(await connect(`game-${clientCount}-${index}`));
  }

  const created = await ack(sockets[0], 'room:create', { name: 'Host', avatar: 'A' });
  assert.equal(created.ok, true);
  const code = created.room.code;
  assert.equal(created.room.players.length, 1);

  for (let index = 1; index < clientCount; index += 1) {
    const joined = await ack(sockets[index], 'room:join', {
      code,
      name: `P${index + 1}`,
      avatar: ['B', 'C', 'D', 'E', 'F'][index - 1] || String(index)
    });
    assert.equal(joined.ok, true);
  }

  await Promise.all(sockets.map((socket, index) =>
    ack(socket, 'player:ready', { ready: true })
  ));

  const lobbyState = once(sockets[0], 'room:update');
  const phrasePromises = sockets.map((socket) => once(socket, 'game:phrases'));
  await wait(20);
  const started = await ack(sockets[0], 'game:start');
  assert.equal(started.ok, true);
  await lobbyState;

  const phrases = {};
  const phraseEvents = await Promise.all(phrasePromises);
  const playerNamesById = new Map();
  phraseEvents[0].players.forEach((player) => playerNamesById.set(player.id, player.name));
  const playerIds = [];
  for (let index = 0; index < clientCount; index += 1) {
    const playerId = phraseEvents[0].players.find((player) => player.name === (index === 0 ? 'Host' : `P${index + 1}`)).id;
    playerIds[index] = playerId;
  }

  let turnPromises = sockets.map((socket) => once(socket, 'game:turn'));
  for (let index = 0; index < clientCount; index += 1) {
    const phrase = `phrase-${clientCount}-${index}`;
    const submitted = await ack(sockets[index], 'game:phrase', { text: phrase });
    assert.equal(submitted.ok, true);
    phrases[playerIds[index]] = phrase;
  }

  let resultPromises;
  let totalDrawingBytes = 0;
  let maxDrawingBytes = 0;

  for (let roundIndex = 0; roundIndex < clientCount - 1; roundIndex += 1) {
    const turns = await Promise.all(turnPromises);
    for (let playerIndex = 0; playerIndex < clientCount; playerIndex += 1) {
      const turn = turns[playerIndex];
      assert.equal(turn.round, roundIndex + 1);
      assert.equal(turn.totalRounds, clientCount - 1);
      assert.equal(turn.kind, roundIndex % 2 === 0 ? 'draw' : 'guess');
      assert.equal(turn.durationMs, roundIndex % 2 === 0 ? 45_000 : 30_000);
      const expectedOwnerIndex = (playerIndex - roundIndex - 1 + clientCount) % clientCount;
      assert.equal(turn.chainId, playerIds[expectedOwnerIndex]);
      if (roundIndex === 0) assert.equal(turn.prompt.content, phrases[playerIds[expectedOwnerIndex]]);
    }

    if (roundIndex + 1 < clientCount - 1) {
      turnPromises = sockets.map((socket) => once(socket, 'game:turn'));
    } else {
      resultPromises = sockets.map((socket) => once(socket, 'game:results'));
    }

    const submissions = await Promise.all(sockets.map(async (socket, playerIndex) => {
      if (roundIndex % 2 === 0) {
        if (roundIndex === 0 && playerIndex === 0) {
          const oversize = {
            width: 640,
            height: 400,
            strokes: [{ color: '#000000', width: 10, points: [{ x: 0.5, y: 0.5, padding: 'x'.repeat(500_000) }] }]
          };
          const rejected = await ack(socket, 'game:submit', { round: roundIndex + 1, drawing: oversize });
          assert.equal(rejected.ok, false);
          assert.match(rejected.error, /tamaño/i);
        }
        const drawing = {
          width: 640,
          height: 400,
          strokes: [{
            color: '#f05b4f',
            width: 10,
            points: [
              { x: 0.1, y: 0.2 },
              { x: 0.35, y: 0.65 },
              { x: 0.8, y: 0.4 }
            ]
          }]
        };
        const size = Buffer.byteLength(JSON.stringify(drawing));
        totalDrawingBytes += size;
        maxDrawingBytes = Math.max(maxDrawingBytes, size);
        return ack(socket, 'game:submit', { round: roundIndex + 1, drawing });
      }
      return ack(socket, 'game:submit', {
        round: roundIndex + 1,
        text: `guess-${clientCount}-${roundIndex}-${playerIndex}`
      });
    }));

    submissions.forEach((submission) => assert.equal(submission.ok, true));
  }

  const results = await Promise.all(resultPromises);
  results.forEach((payload, index) => {
    assert.equal(payload.chains.length, clientCount);
    payload.chains.forEach((chain, chainIndex) => {
      assert.equal(chain.id, playerIds[chainIndex]);
      assert.equal(chain.entries.length, clientCount);
      assert.equal(chain.entries[0].type, 'phrase');
      assert.equal(new Set(chain.entries.map((entry) => entry.playerId)).size, clientCount);
      assert.equal(chain.entries.filter((entry) => entry.type === 'drawing').length, Math.ceil((clientCount - 1) / 2));
      assert.equal(chain.entries.filter((entry) => entry.type === 'guess').length, Math.floor((clientCount - 1) / 2));
      chain.entries.forEach((entry, entryIndex) => {
        const expectedPlayerIndex = (chainIndex + entryIndex) % clientCount;
        assert.equal(entry.playerId, playerIds[expectedPlayerIndex]);
        assert.equal(entry.playerName, playerNamesById.get(playerIds[expectedPlayerIndex]));
        if (entryIndex === 0) {
          assert.equal(entry.type, 'phrase');
          assert.equal(entry.content, phrases[playerIds[chainIndex]]);
        } else {
          assert.equal(entry.type, entryIndex % 2 === 1 ? 'drawing' : 'guess');
          assert.notEqual(entry.content, null);
        }
      });
    });
  });

  await Promise.all(sockets.map(disconnect));
  return {
    code,
    joining: clientCount,
    players: clientCount,
    rounds: clientCount - 1,
    chains: results[0].chains.length,
    entriesPerChain: results[0].chains[0].entries.length,
    totalDrawingBytes,
    maxDrawingBytes
  };
}

async function runConcurrentMaxPlayersJoin() {
  const host = await connect('capacity-host');
  const created = await ack(host, 'room:create', { name: 'Capacity-Host', avatar: 'H' });
  assert.equal(created.ok, true);
  const code = created.room.code;
  const roomUpdates = [];
  host.on('room:update', (update) => {
    if (update.players.length > 1) roomUpdates.push(update);
  });
  const fullRoomUpdate = onceMatching(host, 'room:update', (update) => update.players.length === 12);
  const contenders = await Promise.all(
    Array.from({ length: 12 }, (_, index) => connect(`capacity-${index}`))
  );
  const joins = await Promise.all(contenders.map((socket, index) =>
    ack(socket, 'room:join', { code, name: `Capacity-${index}`, avatar: 'C' })
  ));
  const accepted = joins.filter((result) => result.ok);
  const rejected = joins.filter((result) => !result.ok);

  assert.equal(accepted.length, 11);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].error, /sala llena.*12/i);
  accepted.forEach((result) => assert.ok(result.room.players.length <= 12));
  assert.equal(joins.some((result) => result.ok && result.room.players.length > 12), false);
  await fullRoomUpdate;
  assert.equal(roomUpdates.length, 11);

  const updatesBeforeReject = roomUpdates.length;
  const finalRejected = await ack(contenders[joins.findIndex((result) => !result.ok)], 'room:join', {
    code,
    name: 'Still-Full',
    avatar: 'F'
  });
  assert.equal(finalRejected.ok, false);
  assert.equal(finalRejected.error, rejected[0].error);
  assert.equal(Object.hasOwn(finalRejected, 'room'), false);
  assert.equal(roomUpdates.length, updatesBeforeReject);

  await Promise.all([host, ...contenders].map(disconnect));
  return { code, attempted: contenders.length, accepted: accepted.length, rejected: rejected.length };
}

async function main() {
  const server = spawn(process.execPath, ['index.js'], {
    cwd: require('node:path').resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', () => {});

  try {
    await waitForHealth(server);
    const matrix = [];
    for (const clientCount of [5, 6, 12]) {
      matrix.push(await runCompleteGame(clientCount));
      matrix.push(await runLobbyDisconnectCount(clientCount));
    }
    matrix.push(await runConcurrentMaxPlayersJoin());
    console.log(JSON.stringify({ pass: true, matrix }, null, 2));
  } finally {
    if (server.exitCode === null) server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
