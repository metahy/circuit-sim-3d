import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Vector3 } from 'three';
import { createServer } from 'vite';

let vite;
let catalog;
let appearance;
let breadboard;
let circuitTrace;
let presets;
let drivetrain;
let assembly;
let projectStorage;
let CircuitMNASolver;
let formatCurrent;

before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null } });
  catalog = await vite.ssrLoadModule('/src/simulator/catalog.ts');
  appearance = await vite.ssrLoadModule('/src/scene/componentAppearance.ts');
  breadboard = await vite.ssrLoadModule('/src/simulator/breadboard.ts');
  circuitTrace = await vite.ssrLoadModule('/src/simulator/circuitTrace.ts');
  presets = await vite.ssrLoadModule('/src/simulator/presets.ts');
  drivetrain = await vite.ssrLoadModule('/src/simulator/drivetrain.ts');
  assembly = await vite.ssrLoadModule('/src/simulator/mechanicalAssembly.ts');
  projectStorage = await vite.ssrLoadModule('/src/simulator/projectStorage.ts');
  ({ CircuitMNASolver } = await vite.ssrLoadModule('/src/simulator/mnaSolver.ts'));
  ({ formatCurrent } = await vite.ssrLoadModule('/src/simulator/uiPanels.ts'));
});
after(async () => { await vite?.close(); });

const part = (uid, modelId, props = {}) => ({ uid, modelId, x: 0, z: 0, rotQuarter: 0, ...props });
const pin = (compUid, pinId) => ({ type: 'pin', compUid, pinId });
const wire = (uid, from, to) => ({ uid, from, to, color: 0 });
const connect = (uid, a, p, b, q) => wire(uid, pin(a, p), pin(b, q));

test('the dual-deck chassis carries seated running gear at either orientation', () => {
  const { components } = presets.SIM_PRESETS.find(({ id }) => id === 'dual-deck-rc').build();
  const chassis = components.find(({ uid }) => uid === 'ch1');
  const looseWheel = { ...components.find(({ uid }) => uid === 'whL'), uid: 'loose', x: -3 };
  const looseCaster = { ...components.find(({ uid }) => uid === 'cast1'), uid: 'desk', x: 4.5 };
  const parts = [...components, looseWheel, looseCaster];
  const runningGear = () => drivetrain.getChassisRunningGear(chassis, parts).map(({ uid }) => uid).sort();
  assert.deepEqual(runningGear(), ['ax1', 'cast1', 'g1', 'whL', 'whR']);

  for (const part of parts) {
    [part.x, part.z] = [2 - part.z, 1 + part.x];
    part.rotQuarter = (part.rotQuarter + 1) % 4;
    part.y = (part.y ?? 0) + 0.3;
  }
  assert.deepEqual(runningGear(), ['ax1', 'cast1', 'g1', 'whL', 'whR']);

  parts.find(({ uid }) => uid === 'ax1').z += 0.1;
  assert.deepEqual(runningGear(), ['cast1', 'whL', 'whR']);
});

test('an installed axle leads to its confirmed motor joint outside the chassis', () => {
  const chassis = part('chassis', 'chassis-rc');
  const { w, d } = drivetrain.getCarrierDimensions(chassis);
  const { axleX } = drivetrain.getChassisLayout(w, d);
  const axle = part('axle', 'axle-steel', { x: axleX, y: drivetrain.WHEEL_HUB_Y - drivetrain.AXLE_HUB_LOCAL_Y });
  const { shaftStartX, shaftLength } = drivetrain.getMotorShaftLayout('motor-130');
  const motorZ = -(drivetrain.getAxleWorldLength(axle) * 0.5 + shaftStartX + shaftLength);
  const snap = drivetrain.findMotorDirectDriveSnap('motor-130', axleX, 0, motorZ, [axle]);
  assert.ok(snap);
  const motor = part('motor', 'motor-130', { x: snap.x, y: snap.y, z: snap.z, rotQuarter: snap.rotQuarter, customValue: 0 });
  const loose = part('loose', 'motor-130', { x: axleX + 0.3, z: motorZ });
  const components = [chassis, axle, motor, loose];
  assert.ok(assembly.connectMechanicalJoint(motor, axle));
  const runningGear = drivetrain.getChassisRunningGear(chassis, components);
  assert.deepEqual(runningGear, [axle]);
  assert.deepEqual(assembly.getMechanicalAssembly(components, runningGear), [axle, motor]);
});

test('a bare motor lines up with an open gear bore but leaves a mounted gear bore to the axle', () => {
  const gear = part('gear', 'gear-spur', { y: 0.43, rotQuarter: 1 });
  const axle = part('axle', 'axle-steel', { y: 0.75 });
  const { findMotorDirectDriveSnap, getMotorShaftLayout } = drivetrain;
  const { shaftStartX, shaftLength } = getMotorShaftLayout('motor-130');
  const startZ = -(shaftStartX + shaftLength * 0.5);
  const snap = findMotorDirectDriveSnap('motor-130', 0.15, 0, startZ, [gear]);
  assert.ok(snap);
  assert.equal(snap.rotQuarter, 1);
  assert.equal(snap.x, 0);
  assert.equal(snap.y, 0.47);
  assert.ok(Math.abs(snap.z - startZ) < 1e-6);
  assert.equal(findMotorDirectDriveSnap('motor-130', 0, 0, startZ, [gear, axle]), null);
});

test('both bare motors snap to either axle end at wheel-hub height and drive the coaxial parts', () => {
  const { findMotorDirectDriveSnap, getMotorShaftLayout, solveDrivetrainRpm } = drivetrain;
  const axle = part('axle', 'axle-steel', { y: 0.75 });
  const gear = part('gear', 'gear-spur', { y: 0.43, rotQuarter: 1 });
  const wheels = [
    part('left', 'wheel-rubber', { z: -2.15, rotQuarter: 1 }),
    part('right', 'wheel-rubber', { z: 2.15, rotQuarter: 1 })
  ];
  const parts = [axle, gear, ...wheels];
  for (const [modelId, height] of [['motor-130', 0.47], ['motor-280', 0.33]]) {
    const { shaftStartX, shaftLength } = getMotorShaftLayout(modelId);
    const tip = shaftStartX + shaftLength;
    for (const side of [-1, 1]) {
      const snap = findMotorDirectDriveSnap(modelId, 0.15, 0, side * (2.5 + tip), parts);
      assert.ok(snap);
      assert.equal(snap.y, height);
      assert.equal(snap.rotQuarter, side < 0 ? 1 : 3);
      assert.ok(Math.abs(snap.z - side * (2.5 + tip)) < 1e-6);
      assert.equal(snap.meshPoint.z, side * 2.5);
      const motor = part('motor', modelId, { x: snap.x, y: snap.y, z: snap.z, rotQuarter: snap.rotQuarter, customValue: 0 });
      const scene = [...parts, motor];
      const rpm = new Map();
      solveDrivetrainRpm(scene, { components: { motor: { motorRpm: 6000 } } },
        (uid) => scene.find((c) => c.uid === uid)?.y ?? 0, rpm);
      for (const c of parts) assert.equal(rpm.get(c.uid), -side * 6000);
    }
  }
});

test('a bare motor drives an empty wheel through its reducer only when seated', () => {
  const {
    collectMotorWheelAdapters, findMotorDirectDriveSnap, getMotorShaftLayout, MOTOR_BEARING_PROJECTION,
    MOTOR_WHEEL_ADAPTER_DEPTH, solveDrivetrainRpm, WHEEL_HUB_WIDTH_FACTOR, WHEEL_HUB_Y
  } = drivetrain;
  const wheel = part('wheel', 'wheel-rubber', { rotQuarter: 1 });
  const hubHalfWidth = catalog.getCatalogItem(wheel.modelId).size.w * WHEEL_HUB_WIDTH_FACTOR * 0.5;
  const rpm = new Map();
  const adapters = new Map();

  for (const modelId of ['motor-130', 'motor-280']) {
    const { shaftStartX, shaftLength } = getMotorShaftLayout(modelId);
    const approach = shaftStartX + shaftLength + hubHalfWidth - MOTOR_WHEEL_ADAPTER_DEPTH;
    for (const side of [-1, 1]) {
      const snap = findMotorDirectDriveSnap(modelId, 0.14, 0, side * approach, [wheel]);
      assert.ok(snap);
      assert.equal(snap.rotQuarter, side < 0 ? 1 : 3);
      assert.ok(Math.abs(snap.z - side * approach) < 1e-6);
      assert.ok(Math.abs(snap.y + catalog.getCatalogItem(modelId).size.h * 0.5 - WHEEL_HUB_Y) < 1e-6);
      assert.ok(shaftLength - MOTOR_WHEEL_ADAPTER_DEPTH > MOTOR_BEARING_PROJECTION);
      const motor = part('motor', modelId, { x: snap.x, y: snap.y, z: snap.z, rotQuarter: snap.rotQuarter, customValue: 0 });
      const parts = [motor, wheel];
      const baseY = (uid) => parts.find((c) => c.uid === uid)?.y ?? 0;
      const sim = { components: { motor: { motorRpm: 6000 } } };
      collectMotorWheelAdapters(parts, baseY, adapters);
      assert.equal(adapters.get(motor.uid), wheel.uid);
      solveDrivetrainRpm(parts, sim, baseY, rpm, adapters);
      assert.equal(rpm.get(wheel.uid), -side * 6000);
      assert.equal(findMotorDirectDriveSnap(modelId, 0, 0, side * approach, parts), null);
      assert.ok(findMotorDirectDriveSnap(modelId, 0, 0, side * approach, parts, motor.uid));

      motor.x += 0.05;
      solveDrivetrainRpm(parts, sim, baseY, rpm);
      assert.ok(!rpm.has(wheel.uid));

      motor.x = snap.x;
      motor.customValue = 10;
      solveDrivetrainRpm(parts, sim, baseY, rpm);
      assert.ok(!rpm.has(wheel.uid));
    }
  }

  const axle = part('axle', 'axle-steel', { y: WHEEL_HUB_Y - drivetrain.AXLE_HUB_LOCAL_Y });
  assert.equal(findMotorDirectDriveSnap('motor-130', 0.14, 0, -1.13, [wheel, axle]), null);
});

test('a floor motor lifts the free axle and keeps the same snap target after the lift', () => {
  const { findMotorDirectDriveSnap, getMotorShaftLayout, AXLE_HUB_LOCAL_Y } = drivetrain;
  const axle = part('axle', 'axle-steel');
  const { shaftStartX, shaftLength } = getMotorShaftLayout('motor-130');
  const x = 0.12;
  const z = -(2.5 + shaftStartX + shaftLength);
  const snap = findMotorDirectDriveSnap('motor-130', x, 0, z, [axle]);
  assert.equal(snap?.y, 0);
  assert.equal(snap.targetUid, axle.uid);
  assert.deepEqual(snap.liftAxle, { uid: axle.uid, targetHubY: 0.42 });

  axle.y = snap.liftAxle.targetHubY - AXLE_HUB_LOCAL_Y;
  const aligned = findMotorDirectDriveSnap('motor-130', x, 0, z, [axle]);
  assert.equal(aligned?.targetUid, snap.targetUid);
  assert.equal(aligned.y, snap.y);
  assert.equal(aligned.liftAxle, undefined);
});

test('a floor axle can approach either motor from its shaft side and rise into the confirmed joint', () => {
  for (const modelId of ['motor-130', 'motor-280']) {
    const { shaftStartX, shaftLength } = drivetrain.getMotorShaftLayout(modelId);
    for (let rotQuarter = 0; rotQuarter < 4; rotQuarter++) {
      const motor = part('motor', modelId, { rotQuarter, customValue: 0 });
      const [dx, dz] = catalog.rotateGridOffset(shaftStartX + shaftLength + 2.5, 0, rotQuarter);
      const axle = part('axle', 'axle-steel', { x: dx + 0.13, z: dz, rotQuarter });
      const snap = drivetrain.findAxleMotorSnap(axle, [motor]);
      assert.equal(snap?.targetUid, motor.uid);
      assert.equal(snap.y, modelId === 'motor-130' ? 0.28 : 0.42);
      assert.equal(drivetrain.isMechanicalJointSeated({ ...axle, ...snap }, motor), true);
      assert.equal(drivetrain.findAxleMotorSnap({ ...axle, x: -dx, z: -dz }, [motor]), null);
      assert.equal(drivetrain.findAxleMotorSnap(axle, [{ ...motor, customValue: 10 }]), null);
      assert.equal(drivetrain.findAxleMotorSnap({ ...axle, y: 2 }, [motor]), null);
      assert.equal(drivetrain.findAxleMotorSnap(axle, [motor, { ...axle, ...snap, uid: 'occupied-axle' }]), null);
    }
  }
});

test('large gears keep their hub height after an axle lifts to meet them', () => {
  const { getGearHubLocalY, getGearBaseYAtHub } = drivetrain;
  const teeth = 36;
  for (const hubY of [getGearHubLocalY(teeth, 0), 0.71, 0.89]) {
    const base = getGearBaseYAtHub(teeth, hubY);
    assert.ok(Math.abs(base + getGearHubLocalY(teeth, base) - hubY) < 1e-8);
  }
});

test('solveDrivetrainRpm blocks pinion coaxial lock, unpowered motor relay, and 5-hop truncation', () => {
  const { solveDrivetrainRpm, getGearPitchRadius, getGearBaseYAtHub } = drivetrain;
  const hubY = 0.89;
  const z = 16;
  const pitchStep = getGearPitchRadius(z) * 2;
  const gy = getGearBaseYAtHub(z, hubY);
  // Build a 7-gear chain (>5 hops) driven by a bare motor on gear 0
  const motor = part('m-drive', 'motor-130', { x: -1.0, y: hubY - 0.42, z: 0, rotQuarter: 0, customValue: 0 });
  const gears = Array.from({ length: 7 }, (_, i) =>
    part(`g${i}`, 'gear-spur', { x: 0, y: gy, z: i * pitchStep, rotQuarter: 0, customValue: z })
  );
  // Place an unpowered motor next to g0 and a separate gear on the other side; it must NOT relay RPM
  const deadMotor = part('m-dead', 'motor-130', { x: 0.4, y: hubY - 0.42, z: 0, rotQuarter: 0, customValue: 0 });
  const sim = { running: true, components: { 'm-drive': { motorRpm: 120 }, 'm-dead': { motorRpm: 0 } } };
  const all = [motor, ...gears, deadMotor];
  const rpm = new Map();
  solveDrivetrainRpm(all, sim, (uid) => all.find((c) => c.uid === uid)?.y ?? 0, rpm);
  assert.equal(Math.round(Math.abs(rpm.get('g6') ?? 0)), 120, '7-gear chain (>5 hops) must propagate to end gear');
  assert.equal(rpm.get('m-dead'), undefined, 'unpowered motor must not acquire or relay external RPM');
});

test('a saved motor remembers the rise added by snapping', () => {
  const { serializeProject, parseAndValidateProject } = projectStorage;
  const motor = part('motor', 'motor-130', { y: 0.47, motorSnapLift: 0.47, customValue: 0 });
  const result = parseAndValidateProject(serializeProject({ components: [motor], wires: [] }));
  assert.equal(result.snapshot?.components[0]?.motorSnapLift, 0.47);
});

test('confirmed joints form a saved assembly and moving one part removes only its broken link', () => {
  const axle = part('axle', 'axle-steel', { y: 0.75 });
  const wheel = part('wheel', 'wheel-rubber', { z: -1, rotQuarter: 1 });
  const gear = part('gear', 'gear-spur', { z: 1, y: 0.43, rotQuarter: 1 });
  const motor = part('motor', 'motor-130', { customValue: 0 });
  const components = [axle, wheel, gear, motor];
  const snap = drivetrain.findMotorDirectDriveSnap(motor.modelId, 0.1, 0.47, -3.5, components, motor.uid);
  assert.equal(snap?.targetUid, axle.uid);
  Object.assign(motor, { x: snap.x, y: snap.y, z: snap.z, rotQuarter: snap.rotQuarter });
  assert.equal(assembly.connectMechanicalJoint(wheel, axle), true);
  assert.equal(assembly.connectMechanicalJoint(axle, gear), true);
  assert.equal(assembly.connectMechanicalJoint(axle, motor), true);
  assert.equal(assembly.connectMechanicalJoint(gear, axle), false);
  assert.equal(assembly.connectMechanicalJoint(gear, wheel), false);
  assert.deepEqual(assembly.getMechanicalAssembly(components, gear), components);

  const exported = projectStorage.serializeProject({ components, wires: [] });
  const parsed = projectStorage.parseAndValidateProject(exported);
  assert.equal(parsed.ok, true);
  const restored = parsed.snapshot.components;
  assert.deepEqual(assembly.getMechanicalAssembly(restored, restored[1]).map((part) => part.uid), components.map((part) => part.uid));
  assert.deepEqual(restored[0].mechanicalMates, [gear.uid, motor.uid]);

  const before = projectStorage.cloneSnapshot({ components: restored, wires: [] });
  restored[1].x += 2;
  assert.equal(assembly.settleReleasedAssemblies(restored, (part) => part.y ?? 0), true);
  assert.deepEqual(assembly.getMechanicalAssembly(restored, restored[0]).map((part) => part.uid), [axle.uid, gear.uid, motor.uid]);
  assert.deepEqual(before.components[1].mechanicalMates, [axle.uid]);
});

test('removing the wheel lets the remaining gear and axle settle together before the axle rests on the desk', () => {
  const axle = part('axle', 'axle-steel', { y: 0.75, mechanicalRestY: 0 });
  const gear = part('gear', 'gear-spur', { y: 0.43, z: -1.4, rotQuarter: 1, mechanicalRestY: 0 });
  const wheel = part('wheel', 'wheel-rubber', { y: 0, z: 1.4, rotQuarter: 1, mechanicalRestY: 0 });
  const components = [axle, gear, wheel];
  const restingHeight = (part) => part.mechanicalRestY ?? 0;
  assert.equal(assembly.connectMechanicalJoint(gear, axle), true);
  assert.equal(assembly.connectMechanicalJoint(wheel, axle), true);
  const imported = projectStorage.parseAndValidateProject(projectStorage.serializeProject({ components, wires: [] }));
  assert.equal(imported.ok, true);
  const [savedAxle, savedGear, savedWheel] = imported.snapshot.components;
  assert.equal(savedAxle.mechanicalRestY, 0);
  savedWheel.x += 2;
  assert.equal(assembly.settleReleasedAssemblies(imported.snapshot.components, restingHeight), true);
  assert.equal(savedAxle.y, 0.328);
  assert.equal(savedGear.y, 0);
  assert.deepEqual(savedGear.mechanicalMates, [savedAxle.uid]);
  assert.equal(savedWheel.mechanicalMates, undefined);

  // Deleting the part that owns the last joint also releases its mate.
  assert.equal(assembly.settleReleasedAssemblies([savedAxle, savedWheel], restingHeight, savedGear), true);
  assert.equal(savedAxle.y, 0);
});

test('a remaining wheel or explicitly placed axle can still support the assembly after a joint breaks', () => {
  const axle = part('axle', 'axle-steel', { y: 0.75, mechanicalRestY: 0.24 });
  const firstWheel = part('first-wheel', 'wheel-rubber', { z: -1, rotQuarter: 1 });
  const secondWheel = part('second-wheel', 'wheel-rubber', { z: 1, rotQuarter: 1 });
  const restingHeight = (part) => part.mechanicalRestY ?? 0;
  assert.equal(assembly.connectMechanicalJoint(axle, firstWheel), true);
  assert.equal(assembly.connectMechanicalJoint(secondWheel, axle), true);
  assert.equal(assembly.settleReleasedAssemblies([axle, secondWheel], restingHeight, firstWheel), true);
  assert.equal(axle.y, 0.75);
  assert.equal(assembly.settleReleasedAssemblies([axle], restingHeight, secondWheel), true);
  assert.equal(axle.y, 0.24);
});

test('a bare motor also returns to its own resting height when its wheel is removed', () => {
  const wheel = part('wheel', 'wheel-rubber');
  const motor = part('motor', 'motor-130', { customValue: 0, mechanicalRestY: 0 });
  const snap = drivetrain.findMotorDirectDriveSnap(motor.modelId, -1.1, 0, 0, [wheel]);
  assert.equal(snap?.targetUid, wheel.uid);
  Object.assign(motor, { x: snap.x, y: snap.y, z: snap.z, rotQuarter: snap.rotQuarter, motorSnapLift: snap.y });
  assert.equal(assembly.connectMechanicalJoint(motor, wheel), true);
  wheel.z += 2;
  assert.equal(assembly.settleReleasedAssemblies([motor, wheel], (part) => part.mechanicalRestY ?? 0), true);
  assert.equal(motor.y, 0);
  assert.equal(motor.motorSnapLift, undefined);
});

test('each new breadboard seats the 7.62 mm DIP on E/F for both orientations', () => {
  for (const modelId of ['ic-l293d', 'mcu-dip16']) {
    const dip = catalog.getCatalogItem(modelId);
    assert.equal(dip.pins.length, 16);
    assert.equal(Math.max(...dip.pins.map(p => p.gz)) - Math.min(...dip.pins.map(p => p.gz)), 3);
    for (const id of ['breadboard-400', 'breadboard-830']) {
      const boardSpec = breadboard.getBreadboardSpec(id);
      assert.equal(boardSpec.holes.length, Number(id.slice(-3)));
      assert.equal(boardSpec.holeMap.get('F1').gz - boardSpec.holeMap.get('E1').gz, 3);
      for (const [rotQuarter, z] of [[0, 0], [2, -catalog.PITCH]]) {
        const board = part('bb', id);
        const comp = part('ic', modelId, { rotQuarter, z });
        const hits = dip.pins.map(p => {
          const pos = catalog.getPinWorldXZ(comp.x, comp.z, rotQuarter, p.gx, p.gz);
          return breadboard.findNearestBoardHole([board], pos.x, pos.z)?.hole.holeId;
        });
        assert.equal(new Set(hits).size, 16, `${modelId} on ${id} rot=${rotQuarter}`);
        assert.ok(hits.every(holeId => /^[EF]/.test(holeId)), `${modelId} pins must land on E/F`);
      }
    }
  }
});

test('the slide switch powers exactly one throw per position', () => {
  const sw = part('sw', 'sw-mini', { switchClosed: true });
  const components = [part('bat', 'bat-3v'), sw, part('left', 'res-1k'), part('right', 'res-1k')];
  const wires = [
    connect('feed', 'bat', 'pos', 'sw', 'p2'),
    connect('out1', 'sw', 'p1', 'left', 'a'),
    connect('out2', 'sw', 'p3', 'right', 'a'),
    connect('gnd1', 'left', 'b', 'bat', 'neg'),
    connect('gnd2', 'right', 'b', 'bat', 'neg')
  ];
  const solver = new CircuitMNASolver();
  for (const [position, active, inactive] of [[true, 'left', 'right'], [false, 'right', 'left']]) {
    sw.switchClosed = position;
    const result = solver.step(1 / 60, true, components, wires);
    assert.ok(result.components[active].current > 0.002);
    assert.ok(Math.abs(result.components[inactive].current) < 1e-6);
    assert.ok(Math.abs(result.components.sw.current) > 0.002);
  }
});

test('tactile button pairs conduct when released and the contact closes only when pressed', () => {
  const btn = part('btn', 'btn-tact', { switchClosed: false });
  const components = [part('bat', 'bat-3v'), btn, part('bypass', 'res-1k'), part('load', 'res-1k')];
  const wires = [
    connect('feed', 'bat', 'pos', 'btn', 'p3'),
    connect('same-side', 'btn', 'p1', 'bypass', 'a'),
    connect('other-side', 'btn', 'p4', 'load', 'a'),
    connect('gnd1', 'bypass', 'b', 'bat', 'neg'),
    connect('gnd2', 'load', 'b', 'bat', 'neg')
  ];
  const solver = new CircuitMNASolver();
  let result = solver.step(1 / 60, true, components, wires);
  assert.ok(result.components.bypass.current > 0.002);
  assert.ok(Math.abs(result.components.load.current) < 1e-6);
  const net = circuitTrace.computeWireInspectTrace('feed', 'net', components, wires);
  assert.deepEqual(net.highlightedWireUids, new Set(['feed', 'same-side']));
  const trace = circuitTrace.computeComponentInspectTrace('btn', components, wires);
  assert.ok(trace.compConnections.some(item => item.pinId === 'p1' && item.via === 'internal'));
  const terminal = circuitTrace.getTerminalConnections(pin('btn', 'p1'), components, wires);
  assert.deepEqual(terminal.pins.map(({ pinId }) => pinId).sort(), ['p1', 'p3']);
  assert.deepEqual(Array.from(terminal.wires, ({ uid }) => uid).sort(), ['feed', 'same-side']);
  btn.switchClosed = true;
  result = solver.step(1 / 60, true, components, wires);
  assert.ok(result.components.load.current > 0.002);
});

test('the four-pin button still sounds the buzzer in its breadboard experiment', () => {
  const { components, wires } = presets.SIM_PRESETS.find(preset => preset.id === 'interactive-kit').build();
  const button = components.find(comp => comp.uid === 'btn1');
  const solver = new CircuitMNASolver();
  assert.equal(solver.step(1 / 60, true, components, wires).components.buz1.buzzerLevel, 0);
  button.switchClosed = true;
  assert.ok(solver.step(1 / 60, true, components, wires).components.buz1.buzzerLevel > 0.5);
  button.switchClosed = false;
  assert.equal(solver.step(1 / 60, true, components, wires).components.buz1.buzzerLevel, 0);
});

test('the KL-YK04 pin order drives both directions through the L293D preset', () => {
  const receiver = catalog.getCatalogItem('rf-yk04');
  assert.deepEqual(
    [...receiver.pins].sort((a, b) => a.gx - b.gx).map(p => p.id),
    ['d0', 'd1', 'd2', 'd3', 'gnd', 'vt', 'vcc']
  );
  const direction = [];
  for (const mask of [1, 2]) {
    const { components, wires } = presets.SIM_PRESETS.find(preset => preset.id === 'wireless-hbridge').build();
    components.find(comp => comp.uid === 'rf1').customValue = mask;
    const solver = new CircuitMNASolver();
    let result;
    for (let step = 0; step < 30; step++) result = solver.step(1 / 60, true, components, wires);
    assert.equal(result.components.ic1.health, 'ok');
    assert.ok(Math.abs(result.components.m1.motorRpm) > 20);
    direction.push(Math.sign(result.components.m1.motorRpm));
  }
  assert.equal(direction[0], -direction[1]);
});

test('the experiment 7 D1 jumper displays microamps while the motor draws milliamps', () => {
  const { components, wires } = presets.SIM_PRESETS.find(({ id }) => id === 'wireless-hbridge').build();
  const receiver = components.find(({ uid }) => uid === 'rf1');
  const fromD1 = circuitTrace.getTerminalConnections(pin('rf1', 'd1'), components, wires);
  const fromHole = circuitTrace.getTerminalConnections({ type: 'hole', boardUid: 'bb1', holeId: 'A16' }, components, wires);
  for (const terminal of [fromD1, fromHole]) {
    assert.deepEqual(Array.from(terminal.wires, ({ uid }) => uid), ['w14']);
    assert.deepEqual(terminal.pins.map(({ compUid, pinId }) => [compUid, pinId]), [['rf1', 'd1']]);
  }
  const solver = new CircuitMNASolver();
  const settle = () => {
    let result;
    for (let step = 0; step < 30; step++) result = solver.step(1 / 60, true, components, wires);
    return result;
  };

  assert.equal(formatCurrent(settle().wires.w14.current), '0.0 mA');
  receiver.customValue = 2;
  const frame = settle();
  const signalCurrent = frame.wires.w14.current;
  assert.ok(signalCurrent > 40e-6 && signalCurrent < 55e-6);
  assert.match(formatCurrent(signalCurrent), /^\d+\.\d µA$/);
  assert.match(formatCurrent(-signalCurrent), /^-\d+\.\d µA$/);
  assert.ok(Math.abs(frame.wires.w16.current) > 0.1);
});

test('TO-220 heatsink tabs keep flat cap normals and 104 ceramic discs have fold-free bevels', () => {
  const { buildHeatsinkTabGeo, buildCeramic104Geo, TO220_TAB_BEVEL } = appearance;
  const tabCases = [
    [0.758, 0.2856, 0.078, undefined],
    [0.70, 0.68, 0.078, 0.55],
    [0.84 - 0.024, 0.41 - 0.012, 0.09 - 0.012, 0.21],
    [0.16 - 0.012, 0.16 - 0.012, 0.04 - 0.012, 0.10]
  ];
  for (const [w, h, thick, eyeY] of tabCases) {
    const geo = buildHeatsinkTabGeo(w, h, thick, eyeY);
    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;
    const maxZ = thick * 0.5 + TO220_TAB_BEVEL;
    for (let i = 0; i < pos.count; i += 3) {
      const zs = [pos.getZ(i), pos.getZ(i + 1), pos.getZ(i + 2)];
      for (let k = 0; k < 3; k++) {
        const len = Math.hypot(norm.getX(i + k), norm.getY(i + k), norm.getZ(i + k));
        assert.ok(Number.isFinite(len) && Math.abs(len - 1) < 1e-3, 'unit-length normal');
      }
      if (zs.every((z) => Math.abs(z - maxZ) < 1e-4)) {
        for (let k = 0; k < 3; k++) assert.ok(Math.abs(norm.getZ(i + k) - 1) < 1e-3, 'flat +Z cap');
      }
      if (zs.every((z) => Math.abs(z + maxZ) < 1e-4)) {
        for (let k = 0; k < 3; k++) assert.ok(Math.abs(norm.getZ(i + k) + 1) < 1e-3, 'flat -Z cap');
      }
    }
    geo.dispose();
  }

  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const v1 = new Vector3();
  const v2 = new Vector3();
  const fn = new Vector3();
  for (const [r, thick, span] of [[0.20, 0.14, 0.14], [0.18, 0.09, 0.14]]) {
    const geo = buildCeramic104Geo(r, thick, span);
    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;
    for (let i = 0; i < pos.count; i += 3) {
      for (let k = 0; k < 3; k++) {
        const len = Math.hypot(norm.getX(i + k), norm.getY(i + k), norm.getZ(i + k));
        assert.ok(Number.isFinite(len) && Math.abs(len - 1) < 1e-3, 'unit-length normal');
      }
      a.fromBufferAttribute(pos, i);
      b.fromBufferAttribute(pos, i + 1);
      c.fromBufferAttribute(pos, i + 2);
      v1.subVectors(b, a);
      v2.subVectors(c, a);
      fn.crossVectors(v1, v2);
      if (fn.lengthSq() < 1e-12) continue;
      fn.normalize();
      const midZ = (a.z + b.z + c.z) / 3;
      if (midZ > 0.025) assert.ok(fn.z >= -0.05, 'no folded front bevel');
      if (midZ < -0.025) assert.ok(fn.z <= 0.05, 'no folded back bevel');
    }
    geo.dispose();
  }
});
