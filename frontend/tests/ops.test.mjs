import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coordsText } from '../src/ops/format.js';
import { loadActiveFires } from '../src/ops/missions/missionUtils.js';

test('Coordinate mancanti o fuori intervallo non diventano un punto sulla mappa', () => {
  for (const value of [null, undefined, '', '  ', false, [], 91]) {
    assert.equal(coordsText(value, 12), 'coordinate assenti');
  }
  assert.equal(coordsText(0, '0'), '0.00000, 0.00000');
});

test('Il planner chiede uno stato alla volta e deduplica i cambi di stato', async () => {
  const fires = await loadActiveFires(async path => {
    const query = new URL(path, 'http://localhost').searchParams;
    assert.equal(query.getAll('status').length, 1);
    const status = query.get('status');
    const id = status === 'detected' ? 1 : 2;
    return { items: [{ id, status }, { id: 3, status }] };
  });
  assert.deepEqual(fires, [
    { id: 1, status: 'detected' },
    { id: 3, status: 'in_progress' },
    { id: 2, status: 'in_progress' },
  ]);
});

test('Nessun incidente attivo evita di scaricare lo storico', async () => {
  const requests = [];
  assert.deepEqual(await loadActiveFires(async path => {
    requests.push(path);
    return { items: [] };
  }), []);
  assert.equal(requests.length, 2);
});

test('Se la lista operativa fallisce, lo storico esclude gli estinti', async () => {
  const fire = { id: 4, status: 'detected' };
  const fires = await loadActiveFires(async path => {
    if (path === '/api/fire-events') return [fire, { id: 2, status: 'extinguished' }];
    throw new Error('Endpoint non disponibile');
  });
  assert.deepEqual(fires, [fire]);
});

test('Il planner include gli incidenti oltre la prima pagina', async () => {
  const fires = await loadActiveFires(async path => {
    const query = new URL(path, 'http://localhost').searchParams;
    if (query.get('status') !== 'detected') return { items: [], count: 0 };
    const offset = Number(query.get('offset'));
    const items = Array.from({ length: Math.min(100, 103 - offset) },
      (_, i) => ({ id: offset + i, status: 'detected' }));
    return { items, count: 103 };
  });
  assert.equal(fires.length, 103);
  assert.equal(fires.at(-1).id, 102);
});
