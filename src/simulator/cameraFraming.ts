import * as THREE from 'three';

/** Use the middle 80% of the viewport for the framed content. */
export const CAMERA_FRAME_FILL = 0.8;

/** Compute the required camera distance in the requested view basis, including object depth. */
export function perspectiveFrameDistance(
  bounds: THREE.Box3,
  target: THREE.Vector3,
  direction: THREE.Vector3,
  camera: THREE.PerspectiveCamera
): number {
  const right = new THREE.Vector3().crossVectors(camera.up, direction);
  if (right.lengthSq() === 0) right.setFromMatrixColumn(camera.matrixWorld, 0);
  right.normalize();
  const up = new THREE.Vector3().crossVectors(direction, right);
  const vertical = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) / camera.zoom * CAMERA_FRAME_FILL;
  const horizontal = vertical * camera.aspect;
  const corner = new THREE.Vector3();
  let requiredDistance = 0;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        corner.set(x, y, z).sub(target);
        requiredDistance = Math.max(
          requiredDistance,
          corner.dot(direction) + Math.max(
            Math.abs(corner.dot(right)) / horizontal,
            Math.abs(corner.dot(up)) / vertical,
            camera.near * 2
          )
        );
      }
    }
  }
  return requiredDistance;
}
