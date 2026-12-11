// End-to-end simulation: 1 host + 3 players play a full game against a local server.
const { io } = require('socket.io-client');
const { server, validateQuiz } = require('../server');
const assert = require('assert');

const quiz = {
  title: 'Test quiz', timeLimit: 5,
  questions: [
    { question: '1+1?', options: ['1', '2', '3', '4'], answer: 1 },
    { question: 'Sky colour?', options: ['Blue', 'Green'], answer: 'blue', time: 6 },
  ],
};

const wait = ms => new Promise(r => setTimeout(r, ms));
const call = (s, ev, data) => new Promise(r => s.emit(ev, data, r));

(async () => {
  // validation checks
  assert.throws(() => validateQuiz({ questions: [] }));
  assert.throws(() => validateQuiz({ questions: [{ question: 'x', options: ['a', 'b'], answer: 5 }] }));
  assert.deepStrictEqual(validateQuiz(quiz).questions[1].correct, [0]);

  await new Promise(r => server.listen(0, r));
  const url = 'http://localhost:' + server.address().port;
  const mk = () => { const s = io(url, { transports: ['websocket'] }); s.last = null; s.on('state', st => (s.last = st)); return s; };

  const host = mk();
  await wait(200);
  const created = await call(host, 'host:create', { quiz });
  assert(created.code, 'room created');
  console.log('room', created.code);

  const [a, b, c] = [mk(), mk(), mk()];
  await wait(200);
  assert((await call(a, 'player:join', { code: created.code, name: 'Ana' })).ok);
  assert((await call(b, 'player:join', { code: created.code, name: 'Budi' })).ok);
  assert.strictEqual((await call(c, 'player:join', { code: created.code, name: 'ana' })).error, 'That nickname is taken — try another');
  assert((await call(c, 'player:join', { code: created.code, name: 'Citra' })).ok);
  assert.strictEqual((await call(a, 'host:next')).error, 'Not host', 'players cannot control the game');
  await wait(100);
  assert.strictEqual(host.last.players.length, 3);

  // Q1
  await call(host, 'host:next');
  await wait(100);
  assert.strictEqual(a.last.phase, 'question');
  assert.strictEqual(a.last.question.correct, undefined, 'answer not leaked to players');
  await call(a, 'player:answer', { choice: 1 });        // fast + correct
  await wait(1500);
  await call(b, 'player:answer', { choice: 1 });        // slower + correct
  assert.strictEqual((await call(b, 'player:answer', { choice: 1 })).error, 'Already answered');
  await call(c, 'player:answer', { choice: 0 });        // wrong -> all answered, ends early
  await wait(150);
  assert.strictEqual(host.last.phase, 'reveal', 'ends early when everyone answered');
  assert.deepStrictEqual(host.last.counts, [1, 2, 0, 0]);
  console.log('Q1 gains', a.last.result.gain, b.last.result.gain, c.last.result.gain);
  assert(a.last.result.gain > b.last.result.gain && b.last.result.gain > 0 && c.last.result.gain === 0);

  await call(host, 'host:scoreboard');
  await wait(100);
  assert.strictEqual(host.last.phase, 'scoreboard');
  assert.deepStrictEqual(host.last.scoreboard.map(r => r.name), ['Ana', 'Budi', 'Citra']);

  // Q2 — Citra answers, others time out
  await call(host, 'host:next');
  await wait(100);
  assert.strictEqual(c.last.qIndex, 1);
  await call(c, 'player:answer', { choice: 0 });
  // player reconnect mid-question keeps score
  const pidA = host.last.players.find(p => p.name === 'Ana').pid;
  a.disconnect();
  const a2 = mk(); await wait(150);
  assert((await call(a2, 'player:join', { code: created.code, pid: pidA })).ok);
  await wait(6500);
  assert.strictEqual(host.last.phase, 'reveal', 'timer ended question');
  assert.strictEqual(a2.last.result.answered, false);
  await call(host, 'host:scoreboard');
  await wait(100);
  assert.strictEqual(host.last.phase, 'final', 'last question goes to final');
  console.log('final', host.last.scoreboard.map(r => `${r.rank}. ${r.name} ${r.score}`).join(' | '));
  assert.strictEqual(a2.last.phase, 'final');

  console.log('ALL TESTS PASSED');
  [host, a2, b, c].forEach(s => s.disconnect());
  server.close();
  process.exit(0);
})().catch(e => { console.error('TEST FAILED', e); process.exit(1); });
