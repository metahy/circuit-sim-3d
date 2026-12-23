import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let vite;
let storage;
let workbench;
let presets;
let breadboard;

before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null } });
  storage = await vite.ssrLoadModule('/src/simulator/projectStorage.ts');
  workbench = await vite.ssrLoadModule('/src/simulator/workbench.ts');
  presets = await vite.ssrLoadModule('/src/simulator/presets.ts');
  breadboard = await vite.ssrLoadModule('/src/simulator/breadboard.ts');
});

after(async () => { await vite?.close(); });

const part = (uid, modelId, x = 0, z = 0) => ({ uid, modelId, x, z, rotQuarter: 0 });
const board = part('board', 'breadboard-400');
const battery = part('battery', 'bat-2s', -9, -4.2);
const resistor = part('resistor', 'res-220', 6.72, -1.4);
const wire = {
  uid: 'wire',
  from: { type: 'pin', compUid: battery.uid, pinId: 'pos' },
  to: { type: 'hole', boardUid: board.uid, holeId: 'A1' },
  color: 0xef4444
};

test('all built-in presets round-trip through strict import', () => {
  for (const preset of presets.SIM_PRESETS) {
    const result = storage.parseAndValidateProject(storage.serializeProject(preset.build()));
    assert.equal(result.ok, true, preset.id);
    assert.deepEqual(result.warnings, []);
  }
});

test('strict import reports out-of-bounds parts and pins over solid breadboard areas', () => {
  for (const [components, message] of [
    [[part('outside', 'res-220', 49)], /边界/],
    [[board, part('resistor', 'res-220')], /无孔区/]
  ]) {
    const result = storage.parseAndValidateProject(JSON.stringify({ components, wires: [] }));
    assert.equal(result.ok, false);
    assert.match(result.error, message);
  }
});

test('moving a carrier into a filled hole introduces a conflict and moving it back resolves it', () => {
  const movedBoard = { ...board, x: 10.08 };
  const center = breadboard.getHoleWorldPos(movedBoard, 'A3');
  const alignedResistor = { ...resistor, x: center.x, z: center.z };
  const before = { components: [board, battery, alignedResistor], wires: [wire] };
  const after = { ...before, components: [movedBoard, battery, alignedResistor] };
  assert.match(workbench.getNewPlacementError(before, after), /A1/);
  assert.equal(workbench.getNewPlacementError(after, before), undefined);
});

test('import keeps endpoint references when a reserved object key is normalized', () => {
  const components = [part('__proto__', 'res-220', 0, 4), board];
  const wires = [{ ...wire, from: { type: 'pin', compUid: '__proto__', pinId: 'a' } }];
  const result = storage.parseAndValidateProject(JSON.stringify({ components, wires }));
  assert.equal(result.ok, true);
  assert.notEqual(result.snapshot.components[0].uid, '__proto__');
  assert.equal(result.snapshot.wires[0].from.compUid, result.snapshot.components[0].uid);
});

test('identifier counters ignore suffixes beyond the safe integer range', () => {
  const components = [
    part('resistor_103', 'res-220'),
    part('resistor_9007199254740992', 'res-220')
  ];
  assert.equal(storage.getMaxUidSuffix(components, []), 103);
});
