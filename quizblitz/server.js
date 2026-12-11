// QuizBlitz — a Kahoot-style live quiz server (Express + Socket.IO)
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const QUIZ_DIR = path.join(__dirname, 'quizzes');
const MAX_POINTS = 1000;          // points for an instant correct answer
const MIN_POINTS = 500;           // points for a correct answer at the last second
const REVEAL_GRACE_MS = 300;      // small buffer for network lag after the timer ends
const ROOM_IDLE_MS = 3 * 60 * 60 * 1000; // rooms are removed after 3h of inactivity

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2e6 });

app.use(express.static(path.join(__dirname, 'public')));

// ---------- Quiz library (JSON files in /quizzes) ----------
app.get('/api/quizzes', (req, res) => {
  let files = [];
  try { files = fs.readdirSync(QUIZ_DIR).filter(f => f.endsWith('.json')); } catch { /* no dir */ }
  const list = [];
  for (const f of files) {
    try {
      const q = validateQuiz(JSON.parse(fs.readFileSync(path.join(QUIZ_DIR, f), 'utf8')));
      list.push({ id: f.replace(/\.json$/, ''), title: q.title, count: q.questions.length });
    } catch (e) {
      list.push({ id: f.replace(/\.json$/, ''), title: f + ' (invalid: ' + e.message + ')', count: 0, invalid: true });
    }
  }
  res.json(list);
});

app.get('/api/quizzes/:id', (req, res) => {
  const id = path.basename(String(req.params.id));
  const file = path.join(QUIZ_DIR, id + '.json');
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Quiz not found' });
  res.type('application/json').send(fs.readFileSync(file, 'utf8'));
});

// ---------- Quiz validation ----------
function validateQuiz(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Quiz must be a JSON object');
  const questionsRaw = Array.isArray(raw) ? raw : raw.questions;
  if (!Array.isArray(questionsRaw) || questionsRaw.length === 0) throw new Error('Quiz needs a non-empty "questions" array');
  const defaultTime = clampInt(raw.timeLimit ?? raw.time ?? 20, 5, 600, 'timeLimit');
  const questions = questionsRaw.map((q, i) => {
    const n = i + 1;
    if (!q || typeof q !== 'object') throw new Error(`Question ${n} is not an object`);
    const text = String(q.question ?? q.text ?? '').trim();
    if (!text) throw new Error(`Question ${n} has no "question" text`);
    const options = (q.options ?? q.choices ?? []).map(o => String(o).trim());
    if (options.length < 2 || options.length > 6) throw new Error(`Question ${n} needs 2–6 options`);
    if (options.some(o => !o)) throw new Error(`Question ${n} has an empty option`);
    let ans = q.answer ?? q.correct;
    if (ans === undefined) throw new Error(`Question ${n} has no "answer"`);
    if (!Array.isArray(ans)) ans = [ans];
    const correct = ans.map(a => {
      if (typeof a === 'number' && Number.isInteger(a) && a >= 0 && a < options.length) return a;
      const idx = options.findIndex(o => o.toLowerCase() === String(a).trim().toLowerCase());
      if (idx === -1) throw new Error(`Question ${n}: answer "${a}" is not a valid option index (0-based) or option text`);
      return idx;
    });
    const time = q.time !== undefined || q.timeLimit !== undefined
      ? clampInt(q.time ?? q.timeLimit, 5, 600, `question ${n} time`) : defaultTime;
    return { question: text.slice(0, 500), options: options.map(o => o.slice(0, 200)), correct: [...new Set(correct)], time };
  });
  return { title: String(raw.title || 'Untitled quiz').slice(0, 120), timeLimit: defaultTime, questions };
}

function clampInt(v, min, max, label) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${label} must be a number`);
  return Math.min(max, Math.max(min, Math.round(n)));
}

// ---------- Rooms ----------
const rooms = new Map();

function newCode() {
  let code;
  do { code = String(crypto.randomInt(100000, 1000000)); } while (rooms.has(code));
  return code;
}

function ranked(room) {
  return [...room.players.values()]
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

function rankMap(room) {
  const m = new Map();
  ranked(room).forEach((p, i) => m.set(p.pid, i + 1));
  return m;
}

function currentQ(room) { return room.quiz.questions[room.qIndex]; }

function remainingMs(room) { return Math.max(0, room.qDeadline - Date.now()); }

function scoreboard(room, limit = 10) {
  return ranked(room).slice(0, limit).map((p, i) => ({
    pid: p.pid, name: p.name, score: p.score, rank: i + 1,
    prevRank: room.prevRanks.get(p.pid) ?? null, gain: p.gain, connected: p.connected,
  }));
}

function hostView(room) {
  const q = currentQ(room);
  const players = ranked(room).map(p => ({ pid: p.pid, name: p.name, score: p.score, connected: p.connected, answered: p.answer !== null }));
  const view = {
    role: 'host', phase: room.phase, code: room.code, title: room.quiz.title,
    total: room.quiz.questions.length, qIndex: room.qIndex, players,
  };
  if (q && (room.phase === 'question' || room.phase === 'reveal')) {
    view.question = { text: q.question, options: q.options, time: q.time };
    view.answeredCount = players.filter(p => p.answered).length;
    if (room.phase === 'question') view.remainingMs = remainingMs(room);
    if (room.phase === 'reveal') {
      view.question.correct = q.correct;
      view.counts = q.options.map((_, i) => [...room.players.values()].filter(p => p.answer === i).length);
    }
  }
  if (room.phase === 'scoreboard' || room.phase === 'final') view.scoreboard = scoreboard(room, room.phase === 'final' ? 1000 : 10);
  return view;
}

function playerView(room, p) {
  const q = currentQ(room);
  const ranks = rankMap(room);
  const view = {
    role: 'player', phase: room.phase, code: room.code, title: room.quiz.title,
    total: room.quiz.questions.length, qIndex: room.qIndex,
    me: { pid: p.pid, name: p.name, score: p.score, rank: ranks.get(p.pid), playerCount: room.players.size },
  };
  if (q && room.phase === 'question') {
    view.question = { text: q.question, options: q.options, time: q.time };
    view.remainingMs = remainingMs(room);
    view.answered = p.answer !== null;
  }
  if (q && room.phase === 'reveal') {
    view.question = { text: q.question, options: q.options, correct: q.correct };
    view.result = { answered: p.answer !== null, answer: p.answer, correct: p.correct, gain: p.gain };
  }
  if (room.phase === 'scoreboard' || room.phase === 'final') {
    view.scoreboard = scoreboard(room, room.phase === 'final' ? 1000 : 5);
    view.me.prevRank = room.prevRanks.get(p.pid) ?? null;
  }
  return view;
}

function broadcast(room) {
  room.lastActivity = Date.now();
  if (room.hostSocket) io.to(room.hostSocket).emit('state', hostView(room));
  for (const p of room.players.values()) {
    if (p.socketId) io.to(p.socketId).emit('state', playerView(room, p));
  }
}

function startQuestion(room) {
  clearTimeout(room.timer);
  room.prevRanks = rankMap(room);
  room.qIndex += 1;
  const q = currentQ(room);
  for (const p of room.players.values()) { p.answer = null; p.correct = false; p.gain = 0; }
  room.phase = 'question';
  room.qStartedAt = Date.now();
  room.qDeadline = room.qStartedAt + q.time * 1000;
  room.timer = setTimeout(() => endQuestion(room), q.time * 1000 + REVEAL_GRACE_MS);
  broadcast(room);
}

function endQuestion(room) {
  if (room.phase !== 'question') return;
  clearTimeout(room.timer);
  room.phase = 'reveal';
  broadcast(room);
}

function maybeEndEarly(room) {
  const active = [...room.players.values()].filter(p => p.connected);
  if (active.length > 0 && active.every(p => p.answer !== null)) endQuestion(room);
}

function isHost(socket, room) { return room && room.hostSocket === socket.id; }

// ---------- Socket events ----------
io.on('connection', socket => {
  const ack = (cb, payload) => { if (typeof cb === 'function') cb(payload); };

  // HOST: create a room with a quiz
  socket.on('host:create', ({ quiz } = {}, cb) => {
    let parsed;
    try { parsed = validateQuiz(typeof quiz === 'string' ? JSON.parse(quiz) : quiz); }
    catch (e) { return ack(cb, { error: e.message }); }
    const code = newCode();
    const room = {
      code, hostToken: crypto.randomBytes(16).toString('hex'), hostSocket: socket.id,
      quiz: parsed, players: new Map(), phase: 'lobby', qIndex: -1,
      qStartedAt: 0, qDeadline: 0, timer: null, prevRanks: new Map(), lastActivity: Date.now(),
    };
    rooms.set(code, room);
    socket.data.hostOf = code;
    ack(cb, { code, hostToken: room.hostToken });
    broadcast(room);
  });

  // HOST: reconnect after refresh
  socket.on('host:resume', ({ code, hostToken } = {}, cb) => {
    const room = rooms.get(String(code));
    if (!room || room.hostToken !== hostToken) return ack(cb, { error: 'Game not found' });
    room.hostSocket = socket.id;
    socket.data.hostOf = room.code;
    ack(cb, { ok: true });
    broadcast(room);
  });

  socket.on('host:next', (_, cb) => {
    const room = rooms.get(socket.data.hostOf);
    if (!isHost(socket, room)) return ack(cb, { error: 'Not host' });
    if (room.phase === 'lobby' && room.players.size === 0) return ack(cb, { error: 'Wait for at least one player to join' });
    if (!['lobby', 'scoreboard'].includes(room.phase)) return ack(cb, { error: 'Cannot advance now' });
    if (room.qIndex + 1 >= room.quiz.questions.length) { room.phase = 'final'; broadcast(room); return ack(cb, { ok: true }); }
    startQuestion(room);
    ack(cb, { ok: true });
  });

  socket.on('host:skip', (_, cb) => {
    const room = rooms.get(socket.data.hostOf);
    if (!isHost(socket, room)) return ack(cb, { error: 'Not host' });
    endQuestion(room);
    ack(cb, { ok: true });
  });

  socket.on('host:scoreboard', (_, cb) => {
    const room = rooms.get(socket.data.hostOf);
    if (!isHost(socket, room) || room.phase !== 'reveal') return ack(cb, { error: 'Cannot show scoreboard now' });
    room.phase = room.qIndex + 1 >= room.quiz.questions.length ? 'final' : 'scoreboard';
    broadcast(room);
    ack(cb, { ok: true });
  });

  socket.on('host:end', (_, cb) => {
    const room = rooms.get(socket.data.hostOf);
    if (!isHost(socket, room)) return ack(cb, { error: 'Not host' });
    clearTimeout(room.timer);
    room.phase = 'final';
    broadcast(room);
    ack(cb, { ok: true });
  });

  socket.on('host:kick', ({ pid } = {}, cb) => {
    const room = rooms.get(socket.data.hostOf);
    if (!isHost(socket, room)) return ack(cb, { error: 'Not host' });
    const p = room.players.get(pid);
    if (p) {
      if (p.socketId) io.to(p.socketId).emit('kicked');
      room.players.delete(pid);
      broadcast(room);
      if (room.phase === 'question') maybeEndEarly(room);
    }
    ack(cb, { ok: true });
  });

  socket.on('host:close', (_, cb) => {
    const room = rooms.get(socket.data.hostOf);
    if (!isHost(socket, room)) return ack(cb, { error: 'Not host' });
    clearTimeout(room.timer);
    for (const p of room.players.values()) if (p.socketId) io.to(p.socketId).emit('closed');
    rooms.delete(room.code);
    socket.data.hostOf = null;
    ack(cb, { ok: true });
  });

  // PLAYER: join (or rejoin with a saved pid)
  socket.on('player:join', ({ code, name, pid } = {}, cb) => {
    const room = rooms.get(String(code || '').trim());
    if (!room) return ack(cb, { error: 'No game with that code' });
    if (pid && room.players.has(pid)) {
      const p = room.players.get(pid);
      p.socketId = socket.id; p.connected = true;
      socket.data.room = room.code; socket.data.pid = pid;
      ack(cb, { ok: true, pid, name: p.name });
      return broadcast(room);
    }
    if (room.phase === 'final') return ack(cb, { error: 'This game has already finished' });
    const nick = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!nick) return ack(cb, { error: 'Please enter a nickname' });
    const taken = [...room.players.values()].some(p => p.name.toLowerCase() === nick.toLowerCase());
    if (taken) return ack(cb, { error: 'That nickname is taken — try another' });
    if (room.players.size >= 200) return ack(cb, { error: 'This game is full' });
    const newPid = crypto.randomBytes(8).toString('hex');
    room.players.set(newPid, { pid: newPid, name: nick, socketId: socket.id, connected: true, score: 0, answer: null, correct: false, gain: 0 });
    socket.data.room = room.code; socket.data.pid = newPid;
    ack(cb, { ok: true, pid: newPid, name: nick });
    broadcast(room);
  });

  socket.on('player:answer', ({ choice } = {}, cb) => {
    const room = rooms.get(socket.data.room);
    const p = room && room.players.get(socket.data.pid);
    if (!p || room.phase !== 'question') return ack(cb, { error: 'Too late' });
    if (p.answer !== null) return ack(cb, { error: 'Already answered' });
    const q = currentQ(room);
    if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return ack(cb, { error: 'Invalid choice' });
    const now = Date.now();
    if (now > room.qDeadline + REVEAL_GRACE_MS) return ack(cb, { error: 'Too late' });
    const frac = Math.min(1, Math.max(0, (now - room.qStartedAt) / (q.time * 1000)));
    p.answer = choice;
    p.correct = q.correct.includes(choice);
    p.gain = p.correct ? Math.round(MAX_POINTS - (MAX_POINTS - MIN_POINTS) * frac) : 0;
    p.score += p.gain;
    ack(cb, { ok: true });
    broadcast(room);
    maybeEndEarly(room);
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.room);
    const p = room && room.players.get(socket.data.pid);
    if (p && p.socketId === socket.id) {
      p.connected = false; p.socketId = null;
      broadcast(room);
      if (room.phase === 'question') maybeEndEarly(room);
    }
  });
});

// Clean up idle rooms
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActivity > ROOM_IDLE_MS) { clearTimeout(room.timer); rooms.delete(code); }
  }
}, 10 * 60 * 1000).unref();

if (require.main === module) {
  server.listen(PORT, () => console.log(`QuizBlitz running on http://localhost:${PORT}`));
}

module.exports = { server, validateQuiz };
