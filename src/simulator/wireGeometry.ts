import * as THREE from 'three';

const RADIAL_SEGMENTS = 8;
export const WIRE_RADIUS = 0.026;
export const DUPONT_HOUSING_WIDTH = 0.15;
export const DUPONT_HOUSING_HEIGHT = 0.24;
export const DUPONT_HOUSING_CENTER_Y = 0.16;
export const DUPONT_PIN_INSERTION_DEPTH = 0.17;
export const DUPONT_BOOT_HEIGHT = 0.05;
export const DUPONT_BOOT_CENTER_Y = 0.295;
export const DUPONT_WIRE_EXIT_Y = DUPONT_BOOT_CENTER_Y + DUPONT_BOOT_HEIGHT / 2;

/** Match tessellation to the path: straight runs need one span, each fillet needs five. */
export function sampleWirePath(path: THREE.CurvePath<THREE.Vector3>): THREE.Vector3[] {
  if (path.curves.length === 0) return [];
  const points = [path.curves[0].getPoint(0)];
  for (const segment of path.curves) {
    const spans = segment instanceof THREE.LineCurve3 ? 1 : 5;
    for (let i = 1; i <= spans; i++) points.push(segment.getPoint(i / spans));
  }
  return points;
}

/** A tube whose buffers grow only when a route needs more rings. */
export class WireTubeGeometry extends THREE.BufferGeometry {
  private capacity = 0;
  private readonly tangent = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly binormal = new THREE.Vector3();
  private readonly radial = new THREE.Vector3();
  private readonly bounds = new THREE.Box3();

  constructor(private readonly dynamic = false) {
    super();
    this.boundingSphere = new THREE.Sphere();
  }

  updatePath(points: THREE.Vector3[], radius: number) {
    const count = points.length;
    if (count < 2) {
      this.setDrawRange(0, 0);
      return;
    }
    if (count > this.capacity) {
      if (this.capacity > 0) this.dispose();
      this.capacity = this.dynamic ? Math.max(count, this.capacity * 2, 32) : count;
      for (const name of ['position', 'normal']) {
        const attribute = new THREE.BufferAttribute(new Float32Array(this.capacity * RADIAL_SEGMENTS * 3), 3);
        if (this.dynamic) attribute.setUsage(THREE.DynamicDrawUsage);
        this.setAttribute(name, attribute);
      }
      const faces = [];
      for (let i = 0; i < this.capacity - 1; i++) {
        for (let j = 0; j < RADIAL_SEGMENTS; j++) {
          const a = i * RADIAL_SEGMENTS + j;
          const b = i * RADIAL_SEGMENTS + (j + 1) % RADIAL_SEGMENTS;
          faces.push(a, b, a + RADIAL_SEGMENTS, b, b + RADIAL_SEGMENTS, a + RADIAL_SEGMENTS);
        }
      }
      this.setIndex(faces);
    }
    const position = this.getAttribute('position') as THREE.BufferAttribute;
    const normalAttribute = this.getAttribute('normal') as THREE.BufferAttribute;
    const { tangent, normal, binormal, radial } = this;
    let lastValidTx = 0;
    let lastValidTy = 1;
    let lastValidTz = 0;
    for (let i = 0; i < count; i++) {
      const point = points[i];
      tangent.subVectors(points[Math.min(i + 1, count - 1)], points[Math.max(0, i - 1)]);
      if (tangent.lengthSq() < 1e-10 && i + 1 < count) tangent.subVectors(points[i + 1], point);
      if (tangent.lengthSq() < 1e-10 && i > 0) tangent.subVectors(point, points[i - 1]);
      if (tangent.lengthSq() < 1e-10) {
        tangent.set(lastValidTx, lastValidTy, lastValidTz);
      } else {
        tangent.normalize();
        lastValidTx = tangent.x;
        lastValidTy = tangent.y;
        lastValidTz = tangent.z;
      }
      if (i === 0 || Math.abs(normal.dot(tangent)) > 0.99) {
        if (Math.abs(tangent.y) < 0.85) normal.set(0, 1, 0);
        else normal.set(1, 0, 0);
      }
      binormal.crossVectors(tangent, normal);
      if (binormal.lengthSq() < 1e-10) {
        normal.set(Math.abs(tangent.x) < 0.85 ? 1 : 0, 0, Math.abs(tangent.x) < 0.85 ? 0 : 1);
        binormal.crossVectors(tangent, normal);
      }
      binormal.normalize();
      normal.crossVectors(binormal, tangent).normalize();
      for (let j = 0; j < RADIAL_SEGMENTS; j++) {
        const angle = (j / RADIAL_SEGMENTS) * Math.PI * 2;
        radial.copy(normal).multiplyScalar(Math.cos(angle)).addScaledVector(binormal, Math.sin(angle));
        const vertex = i * RADIAL_SEGMENTS + j;
        normalAttribute.setXYZ(vertex, radial.x, radial.y, radial.z);
        position.setXYZ(vertex, point.x + radius * radial.x, point.y + radius * radial.y, point.z + radius * radial.z);
      }
    }
    this.setDrawRange(0, (count - 1) * RADIAL_SEGMENTS * 6);
    this.bounds.setFromPoints(points).expandByScalar(radius).getBoundingSphere(this.boundingSphere!);
    for (const attribute of [position, normalAttribute]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, count * RADIAL_SEGMENTS * 3);
      attribute.needsUpdate = true;
    }
  }
}
