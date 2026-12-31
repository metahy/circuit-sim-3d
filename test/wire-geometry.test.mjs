import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Vector3 } from 'three';
import { createServer } from 'vite';

let vite;
let geometry;
let router;
let deckWireNotches;
let ledModels;
let catalog;

before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null } });
  geometry = await vite.ssrLoadModule('/src/simulator/wireGeometry.ts');
  router = await vite.ssrLoadModule('/src/simulator/wireRouter.ts');
  deckWireNotches = await vite.ssrLoadModule('/src/simulator/deckWireNotches.ts');
  ledModels = await vite.ssrLoadModule('/src/simulator/partMeshFactory.ts');
  catalog = await vite.ssrLoadModule('/src/simulator/catalog.ts');
});

after(async () => { await vite?.close(); });

test('long straight wires use two rings and a changed preview can reuse its buffers', () => {
  const { sampleWirePath, WireTubeGeometry, WIRE_RADIUS } = geometry;
  const straight = [new Vector3(), new Vector3(20, 0, 0)];
  const bend = [straight[0], new Vector3(4, 0, 0), new Vector3(4, 0, 2)];
  const tube = new WireTubeGeometry(true);

  tube.updatePath(sampleWirePath(router.buildFilletedPath(straight)), WIRE_RADIUS);
  assert.equal(tube.drawRange.count / 3, 16);
  const position = tube.getAttribute('position');
  const index = tube.getIndex();

  const points = sampleWirePath(router.buildFilletedPath(bend));
  tube.updatePath(points, WIRE_RADIUS);
  assert.ok(tube.drawRange.count / 3 > 16);
  assert.equal(tube.getAttribute('position'), position);
  assert.equal(tube.getIndex(), index);
  assert.ok(position.array.slice(0, points.length * 8 * 3).every(Number.isFinite));
  assert.ok(tube.boundingSphere.containsPoint(bend[2]));

  tube.updatePath(sampleWirePath(router.buildFilletedPath(straight)), WIRE_RADIUS);
  assert.equal(tube.drawRange.count / 3, 16);
  tube.dispose();
});

test('zero-radius fallback keeps the corner without adding a zero-length curve', () => {
  const start = new Vector3();
  const corner = new Vector3(2, 0, 0);
  const end = new Vector3(2, 0, 4);
  const path = router.buildWirePlanCurve({ corners: [start, corner, end], filletRadius: 0 });
  assert.deepEqual(geometry.sampleWirePath(path), [start, corner, end]);
  assert.equal(path.getLength(), 6);
});

test('crossing wires can find a clear layer and an enclosed route reports a conflict', () => {
  const a = { pA: new Vector3(-2, 0, 0), pB: new Vector3(2, 0, 0) };
  const b = { pA: new Vector3(0, 0, -2), pB: new Vector3(0, 0, 2) };
  const solved = router.assignWireLayersWithPlans([a, b]);
  assert.ok(!solved.get(a).plan.clearanceConflict && !solved.get(b).plan.clearanceConflict);
  assert.notEqual(solved.get(a).layer, solved.get(b).layer);

  const throughSolid = { pA: new Vector3(-1, 1, 0), pB: new Vector3(1, 2, 0), underEntryHigh: true };
  const slab = { uid: 'slab', minX: -7, maxX: 7, minY: 0.75, maxY: 1.25, minZ: -7, maxZ: 7 };
  assert.equal(router.assignWireLayersWithPlans([throughSolid], [slab]).get(throughSolid).plan.clearanceConflict, true);
});

test('a DuPont lead leaves its boot vertically before turning under an overhang', () => {
  const exit = new Vector3(0, geometry.DUPONT_WIRE_EXIT_Y, 0);
  const wire = { pA: exit, pB: new Vector3(1, exit.y, 0), plugA: true, plugB: true };
  const overhang = { uid: 'dome', minX: -0.15, maxX: 0.15, minY: 0.49, maxY: 0.9, minZ: -0.23, maxZ: 0.23 };
  const committed = router.assignWireLayersWithPlans([wire], [overhang]).get(wire).plan;
  const preview = router.createPreviewWireRouter([], [overhang])(wire).plan;

  for (const plan of [committed, preview]) {
    assert.ok(!plan.clearanceConflict);
    const points = geometry.sampleWirePath(router.buildWirePlanCurve(plan));
    assert.ok(points[0].distanceTo(exit) < 1e-6);
    assert.ok(points[1].y - exit.y >= 0.04);
    assert.ok(Math.hypot(points[1].x - exit.x, points[1].z - exit.z) < 1e-6);
    assert.ok(points.at(-2).y - wire.pB.y >= 0.04);
    assert.ok(Math.hypot(points.at(-2).x - wire.pB.x, points.at(-2).z - wire.pB.z) < 1e-6);
  }
});

test('an adjacent DuPont lead rises straight past the LED while a lead across its flange detours', () => {
  const boardTop = 0.28;
  for (const modelId of ['led-red', 'led-green', 'led-blue', 'led-rgb']) {
    const bounds = ledModels.getLedWireObstacleBoxes(catalog.getCatalogItem(modelId));
    const obstacles = bounds.map(({ min, max }, i) => ({
      uid: `led:${i}`,
      minX: min.x, maxX: max.x, minZ: min.z, maxZ: max.z,
      minY: min.y + boardTop, maxY: max.y + boardTop
    }));
    const exit = new Vector3(0, boardTop + geometry.DUPONT_WIRE_EXIT_Y, -catalog.PITCH);
    const adjacent = { pA: exit, pB: new Vector3(-3, exit.y, exit.z), plugA: true };
    const committed = router.assignWireLayersWithPlans([adjacent], obstacles).get(adjacent).plan;
    const preview = router.createPreviewWireRouter([], obstacles)(adjacent).plan;
    for (const plan of [committed, preview]) {
      assert.ok(!plan.clearanceConflict, modelId);
      const travel = plan.corners.findIndex(({ y }) => Math.abs(y - plan.travelY) < 1e-6);
      assert.ok(plan.travelY - exit.y > 0.1 && travel > 0, modelId);
      assert.ok(plan.corners.slice(0, travel + 1).every(({ x, z }) => x === exit.x && z === exit.z), modelId);
    }

    const height = obstacles[0].minY + 0.02;
    const acrossFlange = { pA: new Vector3(-1, height, 0), pB: new Vector3(1, height, 0), directSolder: true };
    const detour = router.assignWireLayersWithPlans([acrossFlange], obstacles).get(acrossFlange).plan;
    assert.ok(!detour.clearanceConflict, modelId);
    assert.ok(detour.corners.some(({ z }) => Math.abs(z) > catalog.PITCH), modelId);
  }
});

test('cross-deck leads use the open sides and keep clearance when a notch is blocked', () => {
  const notches = deckWireNotches.getDeckWireNotches(7.4, 4.4, { x: 0, z: 0, rotQuarter: 0 });
  const plate = {
    uid: 'deck', minX: -3.7, maxX: 3.7, minY: 1.88, maxY: 2, minZ: -2.2, maxZ: 2.2,
    isCarrierPlate: true, notches
  };
  const first = { pA: new Vector3(0.4, 0.45, -1.5), pB: new Vector3(0.4, 2.28, -0.45), underEntryHigh: true };
  const second = { pA: new Vector3(1.2, 0.62, 1.7), pB: new Vector3(1.2, 2.35, 0.49), underEntryHigh: true };
  const crossing = (plan) => {
    assert.ok(!plan.clearanceConflict);
    const points = geometry.sampleWirePath(router.buildWirePlanCurve(plan));
    const i = points.findIndex((point) => point.y > 1.94);
    assert.ok(i > 0);
    const t = (1.94 - points[i - 1].y) / (points[i].y - points[i - 1].y);
    return points[i - 1].clone().lerp(points[i], t);
  };
  const plans = router.assignWireLayersWithPlans([first, second], [plate]);
  const a = crossing(plans.get(first).plan);
  const b = crossing(plans.get(second).plan);
  assert.ok(a.z < notches[0].innerEdge && a.z > plate.minZ);
  assert.ok(b.z > notches[1].innerEdge && b.z < plate.maxZ);

  const covers = [
    { uid: 'back', minZ: -2.25, maxZ: -1.6 },
    { uid: 'front', minZ: 1.6, maxZ: 2.25 }
  ].map(box => ({ minX: -2.5, maxX: 2.5, minY: 2.01, maxY: 2.22, ...box }));
  const c = crossing(router.createPreviewWireRouter([], [plate, ...covers])(first).plan);
  assert.ok(Math.abs(c.x) > 3.7 || Math.abs(c.z) > 2.2);
});

test('the upper deck support footprint has symmetric open notches and solid mounting corners', () => {
  const isOpen = (x, z) => deckWireNotches.isPointInDeckWireNotch(7.4, 4.4, x, z);
  for (const sign of [-1, 1]) {
    assert.ok(isOpen(0, sign * 1.96));
    assert.ok(!isOpen(0, sign * 1.68));
    assert.ok(!isOpen(sign * 3, sign * 1.96));
  }
});

test('a lead can turn at right angles on the plate before descending into a notch', () => {
  const notches = deckWireNotches.getDeckWireNotches(7.4, 4.4, { x: 0, z: 0, rotQuarter: 1 });
  const plate = {
    uid: 'rotated', minX: -2.2, maxX: 2.2, minY: 1.88, maxY: 2, minZ: -3.7, maxZ: 3.7,
    isCarrierPlate: true, notches
  };
  const body = { uid: 'body', minX: 0.45, maxX: 1.1, minY: 2.01, maxY: 2.6, minZ: -0.28, maxZ: 0.15 };
  const wire = { pA: new Vector3(1.95, 0.85, 0.8), pB: new Vector3(0, 2.28, 0), underEntryHigh: true };
  const { plan } = router.assignWireLayersWithPlans([wire], [plate, body]).get(wire);
  assert.ok(!plan.clearanceConflict);
  const end = plan.corners.at(-1);
  const bend = plan.corners.at(-2);
  const entry = plan.corners.at(-3);
  assert.equal(bend.y, end.y);
  assert.equal(entry.y, end.y);
  assert.equal(bend.x, end.x);
  assert.equal(bend.z, entry.z);
  assert.ok(entry.x > notches[0].innerEdge && entry.x < plate.maxX);
  assert.ok(plan.filletRadius > 0);
});

test('a cross-deck solder lead changes height beyond the carrier plate', () => {
  const wire = { pA: new Vector3(-0.75, 0.4, 0), pB: new Vector3(0, 2.1, 0), underEntryHigh: true };
  const plate = {
    uid: 'deck', minX: -0.45, maxX: 0.45, minY: 1.87, maxY: 2, minZ: -0.6, maxZ: 0.6, isCarrierPlate: true
  };
  const { plan } = router.assignWireLayersWithPlans([wire], [plate]).get(wire);
  assert.ok(!plan.clearanceConflict);

  const points = geometry.sampleWirePath(router.buildWirePlanCurve(plan));
  const index = points.findIndex((point) => point.y >= plate.maxY);
  assert.ok(index > 0);
  const a = points[index - 1];
  const b = points[index];
  const atPlate = a.clone().lerp(b, (plate.maxY - a.y) / (b.y - a.y));
  assert.ok(atPlate.x < plate.minX - geometry.WIRE_RADIUS);
});

test('a DuPont lead can rise beside a wire across its takeoff column', () => {
  const crossing = { uid: 'crossing', pA: new Vector3(-1, 0.49, 0), pB: new Vector3(1, 0.49, 0) };
  const plan = router.computeWireRoutePlan(crossing.pA, crossing.pB, 0, false, true);
  const input = { pA: new Vector3(0, 0.32, 0), pB: new Vector3(0, 0.32, 2), plugA: true, plugB: true };
  const result = router.createPreviewWireRouter([{ ...crossing, plan }])(input);
  assert.ok(!result.plan.clearanceConflict);

  const points = geometry.sampleWirePath(router.buildWirePlanCurve(result.plan));
  const above = points.findIndex((point) => point.y >= crossing.pA.y);
  assert.ok(above > 0);
  const a = points[above - 1];
  const b = points[above];
  const atCrossing = a.clone().lerp(b, (crossing.pA.y - a.y) / (b.y - a.y));
  assert.ok(Math.abs(atCrossing.z) > geometry.WIRE_RADIUS * 2 || Math.abs(atCrossing.x) > 1 + geometry.WIRE_RADIUS * 2);
});

test('the preview router can omit the wire being replugged and restore it for the next preview', () => {
  const fixed = { uid: 'fixed', pA: new Vector3(-2, 0, 0), pB: new Vector3(2, 0, 0) };
  const distant = { uid: 'distant', pA: new Vector3(-2, 0, 10), pB: new Vector3(2, 0, 10) };
  const preview = router.createPreviewWireRouter([fixed, distant].map((wire) => ({
    ...wire, plan: router.computeWireRoutePlan(wire.pA, wire.pB, 0)
  })));
  const crossing = { pA: new Vector3(0, 0, -2), pB: new Vector3(0, 0, 2) };
  const initial = preview(crossing);

  assert.equal(initial.layer, 1);
  assert.equal(preview(crossing, fixed.uid).layer, 0);
  assert.deepEqual(preview(crossing, distant.uid), initial);
  assert.deepEqual(preview(crossing), initial);
});

test('preview bounds filtering preserves clearance at a rounded corner', () => {
  const input = { pA: new Vector3(), pB: new Vector3(1, 0, 1), directSolder: true };
  const cornerWire = { uid: 'corner-wire', pA: new Vector3(0.44, -0.02, 0.06), pB: new Vector3(0.44, 0.02, 0.06) };
  const plan = router.computeWireRoutePlan(cornerWire.pA, cornerWire.pB, 0, false, true);
  const obstacle = { uid: 'corner-body', minX: 0.444, maxX: 0.452, minY: -0.04, maxY: 0.04, minZ: 0.048, maxZ: 0.056 };

  assert.equal(router.createPreviewWireRouter([])(input).layer, 0);
  assert.equal(router.createPreviewWireRouter([{ ...cornerWire, plan }])(input).layer, 1);
  const aroundBody = router.createPreviewWireRouter([], [obstacle])(input);
  assert.equal(aroundBody.layer, 0);
  assert.equal(aroundBody.plan.filletRadius, 0.035);
  assert.ok(!aroundBody.plan.clearanceConflict);
});

test('WireTubeGeometry handles coincident endpoints, <2 points, and 180-degree hairpins safely', () => {
  const tube = new geometry.WireTubeGeometry(true);
  tube.updatePath([], geometry.WIRE_RADIUS);
  assert.equal(tube.drawRange.count, 0);

  const dupPts = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 0, 0)];
  tube.updatePath(dupPts, geometry.WIRE_RADIUS);
  const normals = tube.getAttribute('normal');
  for (let i = 0; i < dupPts.length * 8; i++) {
    const len = Math.hypot(normals.getX(i), normals.getY(i), normals.getZ(i));
    assert.ok(Number.isFinite(len) && Math.abs(len - 1) < 1e-4);
  }

  const hairpin = router.buildFilletedPath([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 0, 0)]);
  const sampled = geometry.sampleWirePath(hairpin);
  tube.updatePath(sampled, geometry.WIRE_RADIUS);
  const hNormals = tube.getAttribute('normal');
  for (let i = 0; i < sampled.length * 8; i++) {
    const len = Math.hypot(hNormals.getX(i), hNormals.getY(i), hNormals.getZ(i));
    assert.ok(Number.isFinite(len) && Math.abs(len - 1) < 1e-4);
  }
  tube.dispose();
});

test('multi-wire raised terminal takeoff stays clear of adjacent opposite-polarity lug', () => {
  const batPos = new Vector3(1.2, 0.51, 0.28);
  const batNeg = new Vector3(1.2, 0.51, -0.28);
  const motPos = new Vector3(-1.2, 0.51, 0.14);
  const motNeg = new Vector3(-1.2, 0.51, -0.28);
  const obstacles = [
    { uid: 'bat', minX: 1.28, maxX: 2.8, minY: 0, maxY: 1.1, minZ: -0.7, maxZ: 0.7 },
    { uid: 'mot', minX: -2.6, maxX: -1.28, minY: 0, maxY: 0.9, minZ: -0.5, maxZ: 0.5 },
    ...[
      ['bat:pin:pos', batPos],
      ['bat:pin:neg', batNeg],
      ['mot:pin:pos', motPos],
      ['mot:pin:neg', motNeg]
    ].map(([uid, pt]) => ({
      uid,
      minX: pt.x - 0.028,
      maxX: pt.x + 0.028,
      minY: 0,
      maxY: pt.y + 0.31,
      minZ: pt.z - 0.028,
      maxZ: pt.z + 0.028,
      isPin: true
    }))
  ];
  const red1 = { pA: batPos, pB: motPos, directSolder: true };
  const red2 = { pA: batPos, pB: motPos, directSolder: true };
  const grey = { pA: batNeg, pB: motNeg, directSolder: true };
  const green = { pA: batPos, pB: motNeg, directSolder: true };
  const solved = router.assignWireLayersWithPlans([red1, red2, grey, green], obstacles);

  for (const w of [red1, red2, grey, green]) {
    assert.ok(!solved.get(w).plan.clearanceConflict);
  }
  const greenPts = geometry.sampleWirePath(router.buildWirePlanCurve(solved.get(green).plan));
  for (const pt of greenPts) {
    assert.ok(Math.hypot(pt.x - batNeg.x, pt.z - batNeg.z) > 0.08, 'green wire must not pass over battery negative lug');
  }
});
