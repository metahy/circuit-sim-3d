import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Box3, Matrix4, Ray, Vector3 } from 'three';
import { createServer } from 'vite';

let vite;
let circuit;
let harness;
let electronics;
let createCarChassis;
let getHarnessCeiling;

before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null } });
  circuit = await vite.ssrLoadModule('/src/circuit/circuitData.ts');
  ({ getHarnessCeiling } = await vite.ssrLoadModule('/src/scene/carShellProfile.ts'));
  const { createElectronicComponents } = await vite.ssrLoadModule('/src/scene/components3d.ts');
  const { createFlyingWires } = await vite.ssrLoadModule('/src/scene/flyingWires.ts');
  ({ createCarChassis } = await vite.ssrLoadModule('/src/scene/carChassis.ts'));

  const originalDocument = globalThis.document;
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, {
    get: (_, key) => key === 'createLinearGradient' || key === 'createRadialGradient' ? () => gradient : () => {}
  });
  globalThis.document = { createElement: () => ({ getContext: () => context }) };
  try {
    electronics = createElectronicComponents();
    electronics.root.updateMatrixWorld(true);
    harness = createFlyingWires(electronics.pinRegistry);
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

after(async () => { await vite?.close(); });

function trianglesIn(mesh, transform, limit) {
  const position = mesh.geometry.attributes.position;
  const index = mesh.geometry.index;
  const vertex = (i) => new Vector3().fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(transform);
  const triangles = [];
  for (let i = 0; i < (index?.count ?? position.count); i += 3) {
    const vertices = [vertex(i), vertex(i + 1), vertex(i + 2)];
    const bounds = new Box3().setFromPoints(vertices);
    if (bounds.intersectsBox(limit)) triangles.push({ vertices, bounds });
  }
  return triangles;
}

function meshesCross(pin, other) {
  const pinBounds = new Box3().setFromObject(pin);
  const matrix = new Matrix4();
  const transform = new Matrix4();
  const ray = new Ray();
  const hit = new Vector3();
  const instanceCount = other.isInstancedMesh ? other.count : 1;
  other.geometry.computeBoundingBox();
  for (let i = 0; i < instanceCount; i++) {
    transform.copy(other.matrixWorld);
    if (other.isInstancedMesh) {
      other.getMatrixAt(i, matrix);
      transform.multiply(matrix);
    }
    const limit = other.geometry.boundingBox.clone().applyMatrix4(transform).intersect(pinBounds);
    if (limit.isEmpty()) continue;
    const pinFaces = trianglesIn(pin, pin.matrixWorld, limit);
    const otherFaces = trianglesIn(other, transform, limit);
    for (const a of pinFaces) for (const b of otherFaces) {
      if (!a.bounds.intersectsBox(b.bounds)) continue;
      for (const [from, to] of [[a, b], [b, a]]) for (let edge = 0; edge < 3; edge++) {
        ray.origin.copy(from.vertices[edge]);
        ray.direction.subVectors(from.vertices[(edge + 1) % 3], ray.origin);
        const length = ray.direction.length();
        if (length < 1e-6) continue;
        ray.direction.divideScalar(length);
        if (!ray.intersectTriangle(...to.vertices, false, hit)) continue;
        const distance = ray.origin.distanceTo(hit);
        if (distance > 0.0004 && distance < length - 0.0004) return true;
      }
    }
  }
  return false;
}

test('rear and steering gears stay in mesh without surface crossings throughout travel', () => {
  const chassis = createCarChassis();
  const rear = electronics.components.driveMotor;
  const rearPinion = rear.group.getObjectByName('rear-pinion');
  const steeringPinion = electronics.components.steerMotor.group.getObjectByName('steering-pinion');
  const crown = chassis.rearSpurGear.getObjectByName('crown-teeth');
  const disc = chassis.rearSpurGear.getObjectByName('crown-disc');
  const rack = chassis.steeringRack.children.find((mesh) => mesh.isInstancedMesh);
  for (const direction of [-1, 1, 0]) {
    for (let sample = 0; sample < 34; sample++) {
      const { steerAngle, wheelAngularVel } = chassis.updateMechanics(0.021, direction, direction);
      electronics.updateAnimations(0.021, 0, false, direction, direction, wheelAngularVel, steerAngle);
      chassis.root.updateMatrixWorld(true);
      electronics.root.updateMatrixWorld(true);
      const wheel = new Box3().setFromObject(disc, true);
      for (const motorShell of rear.highlightMeshes) {
        assert.ok(new Box3().setFromObject(motorShell, true).min.x - wheel.max.x > 0.05);
        assert.ok(!meshesCross(motorShell, crown), 'the crown teeth enter the motor casing');
      }
      assert.ok(!meshesCross(rearPinion, crown), 'the pinion cuts through the crown teeth');
      assert.ok(!meshesCross(steeringPinion, rack), 'the pinion cuts through the steering rack teeth');
    }
  }
});

test('the open differential drives both half-shafts and splits signed speed in turns', () => {
  const chassis = createCarChassis();
  const { carrier, left, right, upperPlanet } = chassis.rearDifferential;
  const before = upperPlanet.rotation.z;
  const straight = chassis.updateMechanics(0.15, 1, 0);
  assert.equal(straight.leftRearAngularVel, straight.rightRearAngularVel);
  assert.equal(upperPlanet.rotation.z, before);

  for (const [direction, steering] of [[1, -1], [1, 1], [-1, -1], [-1, 1]]) {
    const c = carrier.rotation.z;
    const a = left.rotation.z;
    const b = right.rotation.z;
    const planet = upperPlanet.rotation.z;
    const state = chassis.updateMechanics(0.15, direction, steering);
    const leftRpm = Math.abs(state.leftRearAngularVel);
    const rightRpm = Math.abs(state.rightRearAngularVel);
    assert.equal(Math.sign(state.leftRearAngularVel), direction);
    assert.equal(Math.sign(state.rightRearAngularVel), direction);
    assert.equal(Math.sign(rightRpm - leftRpm), -steering);
    assert.ok(Math.abs((state.leftRearAngularVel + state.rightRearAngularVel) / 2 - state.wheelAngularVel) < 1e-10);
    assert.ok(Math.abs((left.rotation.z - a + right.rotation.z - b) / 2 - (carrier.rotation.z - c)) < 1e-10);
    assert.ok(Math.abs(upperPlanet.rotation.z - planet - (carrier.rotation.z - c - (right.rotation.z - b))) < 1e-10);
    assert.equal(left.rotation.z, chassis.rearWheels[0].rotation.z);
    assert.equal(right.rotation.z, chassis.rearWheels[1].rotation.z);
  }
});

test('the bevel planets clear both side gears through a full tooth cycle', () => {
  const chassis = createCarChassis();
  const diff = chassis.rearDifferential;
  const sides = [diff.left.getObjectByName('left-side-gear'), diff.right.getObjectByName('right-side-gear')];
  const planets = [diff.upperPlanet, diff.lowerPlanet];
  const step = Math.PI * 2 / (12 * 32);
  for (let frame = 0; frame <= 32; frame++) {
    chassis.root.updateMatrixWorld(true);
    for (const side of sides) for (const planet of planets) {
      assert.ok(!meshesCross(side, planet), `${planet.name} cuts through ${side.name}`);
    }
    diff.rotate(step, 0, 2 * step);
  }
});

test('the lighting controller has clearance from the rack and tie rods throughout steering travel', () => {
  const chassis = createCarChassis();
  const controller = new Box3().setFromObject(electronics.components.lampController.group);
  const moving = [chassis.steeringRack, chassis.tieRodLeft, chassis.tieRodRight];
  const swept = moving.map(() => new Box3());
  const bounds = new Box3();
  for (const direction of [0, -1, 1, 0]) {
    for (let sample = 0; sample < 36; sample++) {
      chassis.updateMechanics(0.025, 0, direction);
      chassis.root.updateMatrixWorld(true);
      moving.forEach((part, index) => swept[index].union(bounds.setFromObject(part)));
    }
  }
  for (const range of swept) assert.ok(!range.expandByScalar(0.015).intersectsBox(controller));
});

test('the front steering keeps both tie rods rigid and the tires clear of the shell', () => {
  const chassis = createCarChassis();
  const sockets = chassis.root.getObjectByName('steering-link-sockets');
  const shell = chassis.shellGroup.getObjectByName('rc-car-shell');
  const rods = [chassis.tieRodLeft, chassis.tieRodRight];
  const matrix = new Matrix4();
  const joint = new Vector3();
  const rodAxis = new Vector3(0, 0, 1);
  const expected = new Vector3();
  for (const turn of [-1, 1, 0]) {
    for (let sample = 0; sample < 24; sample++) {
      chassis.updateMechanics(0.03, 0, turn);
      chassis.root.updateMatrixWorld(true);
      for (const [i, rod] of rods.entries()) {
        const halfSpan = (rod.geometry.parameters.height + 0.164) / 2;
        for (const side of [-1, 1]) {
          sockets.getMatrixAt(i * 2 + Number(side > 0), matrix);
          joint.setFromMatrixPosition(matrix);
          expected.copy(rodAxis).applyQuaternion(rod.quaternion).multiplyScalar(side * halfSpan).add(rod.position);
          assert.ok(joint.distanceTo(expected) < 1e-6);
        }
        assert.ok(!meshesCross(chassis.frontWheelSpinners[i].children[0], shell), 'a front tire intersects the shell');
      }
    }
  }
});

test('the VCC1 lead takes one elbow and clears the unwired MCU pin it passes over', () => {
  const id = 'v5-mcu-drv';
  const wire = harness.getWireInfo(id);
  const path = harness.hitMeshes.find((hit) => hit.userData.wireId === id).geometry.parameters.path;
  const bends = path.curves.filter((curve) => curve.type === 'QuadraticBezierCurve3' &&
    Math.abs(curve.v0.y - curve.v1.y) < 1e-6 && Math.abs(curve.v1.y - curve.v2.y) < 1e-6);
  assert.equal(bends.length, 1);
  assert.ok(bends[0].v1.distanceTo({
    x: wire.toPin.tipWorld.x,
    y: wire.resolvedHeight,
    z: wire.fromPin.tipWorld.z
  }) < 1e-6);

  const spare = electronics.pinRegistry.get('mcu:7');
  assert.equal(harness.getWiresForPin(spare.key).length, 0);
  const bridge = path.curves.find((curve) => curve.type === 'LineCurve3' &&
    curve.v1.x < spare.tipWorld.x && curve.v2.x > spare.tipWorld.x);
  assert.ok(bridge);
  assert.ok(Math.abs(bridge.v1.z - spare.tipWorld.z) < 1e-6);
  assert.ok(bridge.v1.y - new Box3().setFromObject(spare.mesh).max.y > 0.07);
});

test('all routed wire tubes fit under the mesh shell, including highlighted wires', () => {
  assert.deepEqual(harness.getCrossingAudit(), { totalWires: circuit.WIRE_SPECS.length, sameLayerCrossings: 0 });
  for (const mesh of harness.root.children) {
    if (mesh.geometry.type !== 'TubeGeometry') continue;
    const vertices = mesh.geometry.attributes.position;
    for (let i = 0; i < vertices.count; i++) {
      const x = vertices.getX(i);
      const y = vertices.getY(i);
      const z = vertices.getZ(i);
      if (y + 0.02 > getHarnessCeiling(x, z)) {
        const hit = harness.hitMeshes.find((hit) => hit.geometry.parameters.path === mesh.geometry.parameters.path);
        assert.fail(`${hit.userData.wireId} reaches the car shell at ${[x, y, z]}`);
      }
    }
  }
});

test('only ground returns run underneath and shared pin sides get one solder post', () => {
  const off = { powerOn: false, w: false, a: false, s: false, d: false, headlights: false, indicator: null, blinkOn: false };
  const pinUse = new Map();
  for (const wire of circuit.WIRE_SPECS) {
    for (const endpoint of [wire.from, wire.to]) {
      const joint = `${wire.plane}:${endpoint.comp}:${endpoint.pin}`;
      pinUse.set(joint, (pinUse.get(joint) ?? 0) + 1);
      if (wire.plane === 'below') {
        const pin = circuit.COMPONENT_SPECS[endpoint.comp].pins.find((pin) => pin.num === endpoint.pin);
        assert.equal(pin.getLiveState(off).cssClass, 'st-gnd', `${wire.id} has a non-ground endpoint below the frame`);
      }
    }
  }
  const shared = [...pinUse.values()].filter((count) => count > 1).length;
  assert.ok(shared > 0);
  assert.equal(harness.root.getObjectByName('wire-solder-beads').count, pinUse.size);
  assert.equal(harness.root.getObjectByName('wire-solder-posts').count, shared);

  for (const hit of harness.hitMeshes) {
    const info = harness.getWireInfo(hit.userData.wireId);
    const path = hit.geometry.parameters.path;
    if (info.spec.category === 'rf') {
      assert.ok(info.resolvedHeight < 1.65 && path.getLength() < 1.5, `${info.spec.id} should stay beside the headers`);
    }
    for (const [pin, t] of [[info.fromPin, 0], [info.toPin, 1]]) {
      const key = `${info.spec.plane}:${pin.key}`;
      if (pinUse.get(key) < 2) continue;
      const branch = path.getPoint(t);
      const anchor = info.spec.plane === 'above' ? pin.tipWorld : pin.bottomWorld;
      assert.ok(Math.hypot(branch.x - anchor.x, branch.z - anchor.z) < 1e-6);
      assert.ok(Math.abs(branch.y - info.resolvedHeight) < 1e-6);
    }
  }
});

test('headlights and same-side turn lamps have complete, independently switched circuits', () => {
  const state = { powerOn: true, headlights: true, indicator: 'left', blinkOn: true };
  const flows = (id, pin) => harness.getWireInfo(`light-${id}-${pin}`).spec.getFlow(state).direction;
  assert.equal(flows('frontLeftLamps', 1), 1);
  assert.equal(flows('frontRightLamps', 1), 1);
  assert.equal(flows('frontLeftLamps', 2), 1);
  assert.equal(flows('rearLeftLamps', 1), 1);
  assert.equal(flows('rearLeftLamps', 2), 1);
  assert.equal(flows('frontRightLamps', 2), 0);
  assert.equal(flows('rearRightLamps', 1), 0);
  assert.equal(flows('rearRightLamps', 2), 0);
  state.blinkOn = false;
  assert.equal(flows('frontLeftLamps', 1), 1);
  assert.equal(flows('frontLeftLamps', 2), 0);
  assert.equal(flows('frontLeftLamps', 3), 1);
  assert.equal(flows('rearLeftLamps', 2), 0);
  state.indicator = 'right';
  state.blinkOn = true;
  assert.equal(flows('frontRightLamps', 2), 1);
  assert.equal(flows('rearRightLamps', 1), 1);
  assert.equal(flows('rearLeftLamps', 1), 0);
  state.powerOn = false;
  for (const wire of circuit.WIRE_SPECS.filter((wire) => wire.category === 'light')) {
    assert.equal(wire.getFlow(state).direction, 0, wire.id);
  }
});

test('lamp optics clear the shell and harness, and only powered outputs show light effects', () => {
  const chassis = createCarChassis();
  chassis.root.updateMatrixWorld(true);
  const shell = chassis.shellGroup.getObjectByName('rc-car-shell');
  const wires = harness.root.children.filter((mesh) => mesh.visible && mesh.geometry.type === 'TubeGeometry');
  harness.root.updateMatrixWorld(true);
  for (const { id } of circuit.LAMP_ASSEMBLIES) {
    const lamp = electronics.components[id].group.getObjectByName('lamp-optics');
    for (const mesh of lamp.children) {
      assert.ok(!meshesCross(mesh, shell), `${id} intersects the shell`);
      for (const wire of wires) {
        assert.ok(!meshesCross(mesh, wire), `${id} intersects ${wire.name}`);
      }
    }
  }

  const visibleEffects = (state) => {
    electronics.updateLamps(state);
    return electronics.lampEffects.children.filter((channel) => channel.visible).map((channel) => channel.name);
  };
  const powered = { powerOn: true, headlights: true, indicator: 'left', blinkOn: true };
  assert.deepEqual(visibleEffects(powered), ['lamp-effects:head', 'lamp-effects:left']);
  assert.deepEqual(visibleEffects({ ...powered, blinkOn: false }), ['lamp-effects:head']);
  assert.deepEqual(visibleEffects({ ...powered, headlights: false, indicator: 'right' }), ['lamp-effects:right']);
  assert.deepEqual(visibleEffects({ ...powered, powerOn: false }), []);
});

test('wire pulses keep moving between input changes and remain inside their culling bounds', () => {
  const id = 'light-rearLeftLamps-1';
  const state = { powerOn: true, headlights: false, indicator: 'left', blinkOn: true, w: false, a: false, s: false, d: false };
  const wire = harness.root.getObjectByName(`wire:${id}`);
  const pulses = harness.root.getObjectByName(`wire-flow:${id}`);
  const highlights = new Set([id]);
  harness.updateFlow(0, state, null, 'gnd');
  assert.equal(wire.material.opacity, 0.23);
  assert.ok(pulses.visible && pulses.frustumCulled);
  harness.updateFlow(0, state, highlights, 'gnd');
  assert.equal(wire.material.opacity, 1);

  const initial = new Matrix4();
  const next = new Matrix4();
  pulses.getMatrixAt(0, initial);
  const bounds = pulses.boundingSphere;
  const position = new Vector3();
  const pulseRadius = pulses.geometry.boundingSphere.radius * 1.25;
  for (let frame = 0; frame < 100; frame++) {
    harness.updateFlow(0.1, state, highlights, 'gnd');
    for (let i = 0; i < pulses.count; i++) {
      pulses.getMatrixAt(i, next);
      assert.ok(position.setFromMatrixPosition(next).distanceTo(bounds.center) + pulseRadius <= bounds.radius + 1e-6);
    }
  }
  pulses.getMatrixAt(0, next);
  assert.ok(!next.equals(initial));
  harness.updateFlow(0, { ...state, blinkOn: false }, highlights, 'gnd');
  assert.equal(pulses.visible, false);
});

test('wire runs are axis-aligned with 90 degree elbows and no C5 feed backtrack', () => {
  const axis = (a, b, id) => {
    const changed = ['x', 'y', 'z'].filter((key) => Math.abs(a[key] - b[key]) > 1e-6);
    assert.equal(changed.length, 1, `${id} has a diagonal or empty segment`);
    return changed[0];
  };

  for (const hit of harness.hitMeshes) {
    const id = hit.userData.wireId;
    const path = hit.geometry.parameters.path;
    let turnsInPlan = 0;
    for (const curve of path.curves) {
      if (curve.type === 'LineCurve3') {
        axis(curve.v1, curve.v2, id);
      } else {
        assert.equal(curve.type, 'QuadraticBezierCurve3');
        const incoming = axis(curve.v0, curve.v1, id);
        const outgoing = axis(curve.v1, curve.v2, id);
        assert.notEqual(incoming, outgoing, `${id} has a redundant bend or reversal`);
        if (incoming !== 'y' && outgoing !== 'y') turnsInPlan++;
      }
    }

    if (id.startsWith('emi-')) assert.ok(turnsInPlan <= 1, `${id} makes an unnecessary detour`);
    if (id === 'vbat-sw-c5') {
      const points = path.getPoints(12);
      assert.ok(points.every((point, i) => i === 0 || point.x >= points[i - 1].x - 1e-6));
    }
  }
});
