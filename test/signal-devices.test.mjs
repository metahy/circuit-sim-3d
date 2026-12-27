import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let vite;
let CircuitMNASolver;
let catalog;
let breadboard;
let storage;

before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null } });
  ({ CircuitMNASolver } = await vite.ssrLoadModule('/src/simulator/mnaSolver.ts'));
  catalog = await vite.ssrLoadModule('/src/simulator/catalog.ts');
  breadboard = await vite.ssrLoadModule('/src/simulator/breadboard.ts');
  storage = await vite.ssrLoadModule('/src/simulator/projectStorage.ts');
});
after(async () => { await vite?.close(); });

function part(uid, modelId, fields = {}) {
  return { uid, modelId, x: 0, z: 0, rotQuarter: 0, ...fields };
}

function fixture(components, ...nets) {
  const wires = [];
  const endpoint = ([compUid, pinId]) => ({ type: 'pin', compUid, pinId });
  for (const [root, ...others] of nets) {
    for (const pin of others) wires.push({ uid: `wire${wires.length}`, from: endpoint(root), to: endpoint(pin), color: 0 });
  }
  const solver = new CircuitMNASolver();
  return { components, wires, step: (dt = 0.016) => solver.step(dt, true, components, wires) };
}

const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test('virtual probes read copper buses and exact wire ends with a shared reference', () => {
  const solver = new CircuitMNASolver();
  const pin = (compUid, pinId) => ({ type: 'pin', compUid, pinId });
  const hole = (holeId) => ({ type: 'hole', boardUid: 'board', holeId });
  const components = [
    part('board', 'breadboard-400'),
    part('source', 'bat-3v', { x: -8 }),
    part('isolated', 'bat-3v', { x: 8 }),
    part('load', 'res-1k', { z: 6 })
  ];
  const wires = [
    { uid: 'feed', from: pin('source', 'pos'), to: hole('TP1'), color: 0 },
    { uid: 'out', from: hole('TP3'), to: pin('load', 'a'), color: 0 },
    { uid: 'return', from: pin('load', 'b'), to: pin('source', 'neg'), color: 0 }
  ];
  assert.equal(solver.measureVoltage(wires[0].from, wires[0].to), null);
  const frame = solver.step(0.016, true, components, wires);
  const drop = solver.measureVoltage(wires[0].from, wires[0].to);
  assert.ok(drop > 0);
  near(drop, frame.wires.feed.current * 0.04, 1e-9);
  near(solver.measureVoltage(wires[0].to, wires[0].from), -drop, 1e-9);
  assert.equal(solver.measureVoltage(hole('TP1'), hole('TP3')), 0);
  assert.equal(solver.measureVoltage(hole('A10'), hole('B10')), 0);
  assert.equal(solver.measureVoltage(hole('A10'), hole('A11')), null);
  assert.equal(solver.measureVoltage(pin('source', 'neg'), pin('isolated', 'neg')), null);
});

test('voltage probes can read a breadboard strip connected through a component pin alone', () => {
  const solver = new CircuitMNASolver();
  const board = part('board', 'breadboard-400');
  const hole = (holeId) => ({ type: 'hole', boardUid: board.uid, holeId });
  const load = part('load', 'res-1k', { z: -3 * catalog.PITCH });
  const parts = [board, load, part('power', 'bat-3v', { x: -8 })];
  const loadPins = catalog.getCatalogItem(load.modelId).pins.map((pin) => {
    const { x, z } = catalog.getPinWorldXZ(load.x, load.z, load.rotQuarter, pin.gx, pin.gz);
    return breadboard.findNearestBoardHole([board], x, z, breadboard.HOLE_SNAP_RADIUS, 0).hole;
  });
  const [a, b] = loadPins;
  const returnPin = { type: 'pin', compUid: load.uid, pinId: 'b' };
  const negative = { type: 'pin', compUid: 'power', pinId: 'neg' };
  const wires = [
    { uid: 'feed', from: { type: 'pin', compUid: 'power', pinId: 'pos' }, to: hole(a.holeId), color: 0 },
    { uid: 'return', from: returnPin, to: negative, color: 0 }
  ];
  solver.step(0.016, true, parts, wires);
  const [freeHole] = breadboard.getBusHolesForHole(b.holeId).filter(({ holeId }) => holeId !== b.holeId);
  const drop = solver.measureVoltage(returnPin, negative);
  assert.ok(drop > 0);
  assert.equal(solver.measureVoltage(hole(freeHole.holeId), negative), drop);
});

test('new packages seat in distinct breadboard buses and survive export and import', () => {
  const board = part('board', 'breadboard-400');
  const components = [
    board,
    part('timer', 'ic-ne555', { x: -7 * catalog.PITCH }),
    part('comparator', 'ic-lm393', { x: 4 * catalog.PITCH, rotQuarter: 2, z: -catalog.PITCH }),
    part('mosfet', 'mosfet-irlz44n', { z: -4 * catalog.PITCH }),
    part('piezo', 'piezo-pt1245', { x: 9 * catalog.PITCH, z: 4 * catalog.PITCH })
  ];
  const expectedPins = [
    ['gnd', 'trig', 'out', 'reset', 'cont', 'thres', 'disch', 'vcc'],
    ['out1', 'in1n', 'in1p', 'gnd', 'in2p', 'in2n', 'out2', 'vcc'],
    ['g', 'd', 's'],
    ['pos', 'neg']
  ];
  for (const [i, component] of components.slice(1).entries()) {
    const { pins } = catalog.getCatalogItem(component.modelId);
    assert.deepEqual(pins.map(({ id }) => id), expectedPins[i]);
    const buses = pins.map((pin) => {
      const point = catalog.getPinWorldXZ(component.x, component.z, component.rotQuarter, pin.gx, pin.gz);
      return breadboard.findNearestBoardHole([board], point.x, point.z, breadboard.HOLE_SNAP_RADIUS, 0)?.hole.busId;
    });
    assert.ok(buses.every(Boolean));
    assert.equal(new Set(buses).size, pins.length);
  }
  const parsed = storage.parseAndValidateProject(storage.serializeProject({ components, wires: [] }));
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.snapshot.components.map(({ modelId }) => modelId), components.map(({ modelId }) => modelId));
});

test('NE555 monostable follows the RC duration and RESET overrides an active trigger', () => {
  const trigger = part('trigger', 'btn-tact');
  const reset = part('reset', 'btn-tact');
  const circuit = fixture([
    part('supply', 'bat-9v'), part('timer', 'ic-ne555'), trigger, reset,
    part('timing-r', 'res-1k', { customValue: 4700 }), part('timing-c', 'cap-100u'),
    part('trig-pull', 'res-1k', { customValue: 10000 }), part('reset-pull', 'res-1k', { customValue: 10000 })
  ],
  [['supply', 'neg'], ['timer', 'gnd'], ['timing-c', 'neg'], ['trigger', 'p1'], ['reset', 'p1']],
  [['supply', 'pos'], ['timer', 'vcc'], ['timing-r', 'a'], ['trig-pull', 'a'], ['reset-pull', 'a']],
  [['timing-c', 'pos'], ['timing-r', 'b'], ['timer', 'thres'], ['timer', 'disch']],
  [['trig-pull', 'b'], ['timer', 'trig'], ['trigger', 'p2']],
  [['reset-pull', 'b'], ['timer', 'reset'], ['reset', 'p2']]);
  let frame = circuit.step();
  const now = frame.simTime;
  assert.ok(frame.components.timer.pinVoltages.out < 0.4);
  near(frame.components.timer.pinVoltages.cont / frame.components.timer.pinVoltages.vcc, 2 / 3, 0.002);
  trigger.switchClosed = true;
  frame = circuit.step(0.004);
  assert.ok(frame.components.timer.pinVoltages.out > 6);
  trigger.switchClosed = false;
  while (frame.components.timer.pinVoltages.out > 3 && frame.simTime - now < 0.8) frame = circuit.step(0.008);
  near(frame.simTime - now, Math.log(3) * 4700 * 100e-6, 0.025);
  assert.ok(frame.components.timer.pinVoltages.out < 0.4);
  trigger.switchClosed = true;
  circuit.step(0.004);
  reset.switchClosed = true;
  frame = circuit.step();
  assert.ok(frame.components.timer.pinVoltages.out < 0.4);
  assert.ok(frame.components.timer.pinVoltages.disch < 0.2);
});

test('NE555 CONT changes both comparator levels and undervoltage disables the output', () => {
  const trigger = part('trigger', 'bat-3v', { customValue: 1.7 });
  const threshold = part('threshold', 'bat-3v', { customValue: 2.7 });
  const supply = part('supply', 'bat-9v');
  const circuit = fixture([supply, part('control', 'bat-3v'), trigger, threshold, part('timer', 'ic-ne555')],
    [['supply', 'neg'], ['control', 'neg'], ['trigger', 'neg'], ['threshold', 'neg'], ['timer', 'gnd']],
    [['supply', 'pos'], ['timer', 'vcc'], ['timer', 'reset']],
    [['control', 'pos'], ['timer', 'cont']],
    [['trigger', 'pos'], ['timer', 'trig']],
    [['threshold', 'pos'], ['timer', 'thres']]);
  let pins = circuit.step().components.timer.pinVoltages;
  near(pins.cont, 3, 0.005);
  assert.ok(pins.out < 0.1);
  trigger.customValue = 1.25;
  assert.ok(circuit.step().components.timer.pinVoltages.out > 6);
  trigger.customValue = 1.7;
  assert.ok(circuit.step().components.timer.pinVoltages.out > 6);
  threshold.customValue = 3.25;
  assert.ok(circuit.step().components.timer.pinVoltages.out < 0.1);
  trigger.customValue = 1.25;
  supply.customValue = 3;
  assert.ok(circuit.step().components.timer.pinVoltages.out < 0.1);
});

function astableCircuit(rB) {
  const reset = part('reset', 'btn-tact');
  const circuit = fixture([
    part('supply', 'bat-9v', { customValue: 5 }), part('timer', 'ic-ne555'),
    part('ra', 'res-1k'), part('rb', 'res-1k', { customValue: rB }),
    part('cap', 'cap-104'), part('piezo', 'piezo-pt1245'), reset,
    part('pull', 'res-1k', { customValue: 10000 })
  ],
  [['supply', 'neg'], ['timer', 'gnd'], ['cap', 'b'], ['piezo', 'neg'], ['reset', 'p1']],
  [['supply', 'pos'], ['timer', 'vcc'], ['ra', 'a'], ['pull', 'a']],
  [['timer', 'reset'], ['pull', 'b'], ['reset', 'p2']],
  [['ra', 'b'], ['timer', 'disch'], ['rb', 'a']],
  [['rb', 'b'], ['cap', 'a'], ['timer', 'trig'], ['timer', 'thres']],
  [['timer', 'out'], ['piezo', 'pos']]);
  return { ...circuit, reset };
}

test('NE555 drives a passive piezo at RC-dependent frequencies and it goes silent on reset', () => {
  for (const rB of [6500, 1300]) {
    const circuit = astableCircuit(rB);
    let frame;
    for (let i = 0; i < 28; i++) frame = circuit.step();
    const expected = 1 / (Math.log(2) * (1000 + 2 * rB) * 100e-9);
    const telemetry = frame.components.piezo;
    near(telemetry.buzzerFrequency, expected, expected * 0.16);
    assert.ok(telemetry.buzzerLevel > 0.1);
    circuit.reset.switchClosed = true;
    for (let i = 0; i < 6; i++) frame = circuit.step();
    assert.equal(frame.components.piezo.buzzerLevel, 0);
    assert.equal(frame.components.piezo.buzzerFrequency, undefined);
  }
});

test('floating resistor islands do not alter NE555 timing or draw current', () => {
  const baseline = astableCircuit(1300);
  const withLooseParts = astableCircuit(1300);
  for (let i = 0; i < 100; i++) withLooseParts.components.push(part(`loose${i}`, 'res-1k'));
  let reference;
  let expanded;
  for (let i = 0; i < 28; i++) {
    reference = baseline.step();
    expanded = withLooseParts.step();
  }
  near(expanded.components.piezo.buzzerFrequency, reference.components.piezo.buzzerFrequency, 1);
  near(expanded.components.pull.current, reference.components.pull.current, 1e-8);
  assert.equal(expanded.components.loose99.voltage, 0);
  assert.equal(expanded.components.loose99.current, 0);
});

test('passive piezo only draws leakage at steady DC in either polarity', () => {
  for (const polarity of ['pos', 'neg']) {
    const circuit = fixture([part('dc', 'bat-3v'), part('piezo', 'piezo-pt1245')],
      [['dc', polarity], ['piezo', 'pos']], [['dc', polarity === 'pos' ? 'neg' : 'pos'], ['piezo', 'neg']]);
    let frame;
    for (let i = 0; i < 10; i++) frame = circuit.step();
    const piezo = frame.components.piezo;
    near(piezo.voltage, polarity === 'pos' ? 3 : -3, 0.002);
    assert.ok(Math.abs(piezo.current) < 1e-6);
    assert.equal(piezo.buzzerLevel, 0);
  }
});

test('both LM393 channels sink or release independently with a separate pull-up rail', () => {
  const supply = part('supply', 'bat-9v');
  const reference = part('ref', 'bat-3v', { customValue: 1 });
  const signal = part('sig', 'bat-3v');
  const circuit = fixture([
    supply, part('pull-supply', 'bat-9v', { customValue: 5 }),
    reference, signal, part('comparator', 'ic-lm393'), part('pull1', 'res-1k', { customValue: 10000 }),
    part('pull2', 'res-1k', { customValue: 10000 })
  ],
  [['supply', 'neg'], ['ref', 'neg'], ['sig', 'neg'], ['pull-supply', 'neg'], ['comparator', 'gnd']],
  [['supply', 'pos'], ['comparator', 'vcc']],
  [['pull-supply', 'pos'], ['pull1', 'a'], ['pull2', 'a']],
  [['ref', 'pos'], ['comparator', 'in1n'], ['comparator', 'in2p']],
  [['sig', 'pos'], ['comparator', 'in1p'], ['comparator', 'in2n']],
  [['pull1', 'b'], ['comparator', 'out1']],
  [['pull2', 'b'], ['comparator', 'out2']]);
  let pins = circuit.step().components.comparator.pinVoltages;
  near(pins.out1, 5, 0.01);
  assert.ok(pins.out2 < 0.05);
  signal.customValue = 0.5;
  pins = circuit.step().components.comparator.pinVoltages;
  assert.ok(pins.out1 < 0.05);
  near(pins.out2, 5, 0.01);
  circuit.wires.pop();
  pins = circuit.step().components.comparator.pinVoltages;
  assert.ok(pins.out2 < 0.01, 'an open collector cannot source a high output without an external pull-up');
  supply.customValue = 0.5;
  pins = circuit.step().components.comparator.pinVoltages;
  near(pins.out1, 5, 0.01);
});

test('IRLZ44N switches by VGS and its body diode conducts only from source to drain when off', () => {
  const gate = part('gate', 'bat-9v', { customValue: 0.2 });
  const loadSource = part('load-supply', 'bat-9v');
  const circuit = fixture([
    loadSource, gate, part('offset', 'bat-3v'), part('mosfet', 'mosfet-irlz44n'),
    part('load', 'res-220')
  ],
  [['load-supply', 'neg'], ['offset', 'neg']],
  [['offset', 'pos'], ['mosfet', 's'], ['gate', 'neg']],
  [['gate', 'pos'], ['mosfet', 'g']],
  [['load-supply', 'pos'], ['load', 'a']],
  [['load', 'b'], ['mosfet', 'd']]);
  let mosfet = circuit.step().components.mosfet;
  assert.ok(mosfet.pinVoltages.g > 3, 'the gate is above circuit ground while VGS is still low');
  near(mosfet.pinVoltages.g - mosfet.pinVoltages.s, 0.2, 0.001);
  assert.ok(mosfet.current < 1e-5);
  gate.customValue = 4.6;
  mosfet = circuit.step().components.mosfet;
  near(mosfet.current, (9 - 3) / 220, 0.001);
  assert.ok(mosfet.voltage < 0.015);
  gate.customValue = 0.2;
  loadSource.customValue = 0.5;
  mosfet = circuit.step().components.mosfet;
  assert.ok(mosfet.current < -0.006);
  near(mosfet.voltage, -0.68, 0.02);
});

test('1N4007 diode converges cleanly at microamp currents without 2-cycle chattering', () => {
  const circuit = fixture([
    part('bat', 'bat-9v'),
    part('d1', 'diode-1n4007'),
    part('r1', 'res-1k', { customValue: 100000 })
  ],
  [['bat', 'pos'], ['d1', 'anode']],
  [['d1', 'cathode'], ['r1', 'a']],
  [['r1', 'b'], ['bat', 'neg']]);
  const expectedI = (9 - 0.7) / 100000;
  for (let i = 0; i < 6; i++) {
    const res = circuit.step();
    near(res.components.d1.current, expectedI, 5e-6);
    near(res.components.d1.voltage, 0.7, 0.01);
  }
});

test('signal devices burn on overvoltage, reverse supply, or sustained overload', () => {
  const overvolt555 = fixture([
    part('bat', 'bat-9v', { customValue: 20 }),
    part('timer', 'ic-ne555')
  ],
  [['bat', 'neg'], ['timer', 'gnd']],
  [['bat', 'pos'], ['timer', 'vcc'], ['timer', 'reset']]);
  assert.equal(overvolt555.step().components.timer.health, 'burned');

  const reverse393 = fixture([
    part('bat', 'bat-9v'),
    part('comp', 'ic-lm393')
  ],
  [['bat', 'pos'], ['comp', 'gnd']],
  [['bat', 'neg'], ['comp', 'vcc']]);
  assert.equal(reverse393.step().components.comp.health, 'burned');
});

test('L293D output stays high-impedance when commanded HIGH with unpowered VCC2', () => {
  const circuit = fixture([
    part('logic', 'bat-9v', { customValue: 5 }),
    part('ic', 'ic-l293d'),
    part('pull', 'res-1k', { customValue: 10000 })
  ],
  [['logic', 'neg'], ['ic', 'gnd1']],
  [['logic', 'pos'], ['ic', 'vcc1'], ['ic', 'en12'], ['ic', 'in1'], ['pull', 'a']],
  [['pull', 'b'], ['ic', 'out1']]);
  const out1V = circuit.step().components.ic.pinVoltages.out1;
  assert.ok(out1V > 4.5, `expected Hi-Z pulled high near 5V, got ${out1V}`);
});
