// QA-10: no two players share a name in a room; reconnect keeps the name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../room.js';

const names = (r) => r.players.map((p) => p.name);

test('same name after Arabic folding gets a number', () => {
  const r = new Room('NAME');
  r.addPlayer({ name: 'أحمد' });
  r.addPlayer({ name: 'احمد' });
  r.addPlayer({ name: 'أحمد' });
  assert.deepEqual(names(r), ['أحمد', 'احمد ٢', 'أحمد ٣']);
});

test('a name that already ends in a number is handled', () => {
  const r = new Room('NAME');
  r.addPlayer({ name: 'أحمد' });
  r.addPlayer({ name: 'أحمد ٢' });
  r.addPlayer({ name: 'أحمد' });
  assert.deepEqual(names(r), ['أحمد', 'أحمد ٢', 'أحمد ٣']);
});

test('emoji-only names are compared as typed, not all treated as the same', () => {
  const r = new Room('NAME');
  r.addPlayer({ name: '🦁' });
  r.addPlayer({ name: '🐯' });
  r.addPlayer({ name: '🦁' });
  assert.deepEqual(names(r), ['🦁', '🐯', '🦁 ٢']);
});

test('long names are trimmed so the number fits in 16 characters', () => {
  const r = new Room('NAME');
  r.addPlayer({ name: 'عبد الرحمن محمود' });
  r.addPlayer({ name: 'عبد الرحمن محمود' });
  const second = r.players[1].name;
  assert.ok([...second].length <= 16, second);
  assert.ok(second.endsWith('٢'));
});

test('reconnecting keeps your own name; renaming into a taken name gets a number', () => {
  const r = new Room('NAME');
  const a = r.addPlayer({ name: 'سارة' }).player;
  r.addPlayer({ name: 'كريم' });
  const again = r.addPlayer({ name: 'سارة', playerId: a.id, token: a.token });
  assert.equal(again.player.name, 'سارة');
  r.applyLook(r.players[1], { name: 'ساره' });
  assert.equal(r.players[1].name, 'ساره ٢');
});

test('players who type no name are told apart', () => {
  const r = new Room('NAME');
  r.addPlayer({});
  r.addPlayer({});
  assert.deepEqual(names(r), ['لاعب', 'لاعب ٢']);
});
