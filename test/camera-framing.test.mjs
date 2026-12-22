import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Box3, PerspectiveCamera, Vector3 } from 'three';
import { createServer } from 'vite';

let vite;
let framing;

before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null } });
  framing = await vite.ssrLoadModule('/src/simulator/cameraFraming.ts');
});

after(async () => { await vite?.close(); });

test('perspective framing fits the nearest corners of a tall off-center circuit on narrow and wide views', () => {
  const bounds = new Box3(new Vector3(20, 0.18, -24), new Vector3(34, 6, -12));
  const target = bounds.getCenter(new Vector3());
  const direction = new Vector3(-0.4, 0.7, 0.8).normalize();

  for (const aspect of [0.35, 1.6, 3]) {
    const camera = new PerspectiveCamera(42, aspect, 0.1, 500);
    const distance = framing.perspectiveFrameDistance(bounds, target, direction, camera);
    camera.position.copy(target).addScaledVector(direction, distance);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    let edge = 0;
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) {
          const point = new Vector3(x, y, z).project(camera);
          edge = Math.max(edge, Math.abs(point.x), Math.abs(point.y));
          assert.ok(point.z >= -1 && point.z <= 1);
        }
      }
    }
    assert.ok(Math.abs(edge - framing.CAMERA_FRAME_FILL) < 0.00001, `edge at ${edge} for aspect ${aspect}`);
  }
});
