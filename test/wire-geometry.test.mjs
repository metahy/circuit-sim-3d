import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Vector3 } from 'three';
import { createServer } from 'vite';

let vite;
let geometry;
let router;

before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null } });
  geometry = await vite.ssrLoadModule('/src/simulator/wireGeometry.ts');
  router = await vite.ssrLoadModule('/src/simulator/wireRouter.ts');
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
