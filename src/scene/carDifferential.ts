import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { applyCreasedNormals } from './componentAppearance';
import { REAR_DRIVE, STEERING } from './carLayout';

const BEVEL_TEETH = 12;
const TOOTH_PITCH = Math.PI * 2 / BEVEL_TEETH;
const FLANGE_OUTSIDE = 0.259;
const FLANGE_BORE = 0.116;

export function getRearWheelSpeeds(carrierSpeed: number, steerAngle: number) {
  const wheelbase = STEERING.axleX - REAR_DRIVE.axleX;
  const radiusRatio = Math.tan(steerAngle) * REAR_DRIVE.halfTrack / wheelbase;
  return {
    left: carrierSpeed * (1 - radiusRatio),
    right: carrierSpeed * (1 + radiusRatio)
  };
}

function revolve(profile: [number, number][], segments = 24) {
  // Clamp exact r=0 poles to a tiny epsilon so LatheGeometry emits zero degenerate pole triangles
  const raw = new THREE.LatheGeometry(
    profile.map(([r, z]) => new THREE.Vector2(Math.max(0.0005, r), z)),
    segments
  ).rotateX(Math.PI / 2);
  // Keep circumferential curves smooth (<=18°/step) while restoring crisp 45°/90°/135° machined gear & flange edges
  return applyCreasedNormals(raw, Math.PI * 0.22);
}

// Equal pitch cones meet at 45°. The two axial slices taper each tooth toward their common apex.
function bevelGear(bore: number) {
  const near = 0.111;
  const far = 0.200;
  const core = revolve([
    [bore, near], [near * 0.874, near], [far * 0.874, far],
    [bore + 0.024, far], [bore + 0.024, far + 0.014],
    [bore, far + 0.014], [bore, near]
  ], 36);
  core.deleteAttribute('uv');

  const positions: number[] = [];
  const quad = (vertices: number[][], a: number, b: number, c: number, d: number) => {
    for (const i of [a, b, c, a, c, d]) positions.push(...vertices[i]);
  };
  for (let tooth = 0; tooth < BEVEL_TEETH; tooth++) {
    const vertices: number[][] = [];
    for (const z of [near, far]) {
      for (const [radius, width] of [[0.861, -0.238], [1.105, -0.113], [1.105, 0.113], [0.861, 0.238]]) {
        const angle = (tooth + width) * TOOTH_PITCH;
        vertices.push([Math.cos(angle) * radius * z, Math.sin(angle) * radius * z, z]);
      }
    }
    quad(vertices, 3, 2, 1, 0);
    quad(vertices, 4, 5, 6, 7);
    for (let i = 0; i < 4; i++) {
      const next = (i + 1) % 4;
      quad(vertices, i, next, next + 4, i + 4);
    }
  }
  const teeth = new THREE.BufferGeometry();
  teeth.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  teeth.computeVertexNormals();
  const geometry = mergeGeometries([core, teeth])!;
  core.dispose();
  teeth.dispose();
  return geometry;
}

export function createRearDifferential(steel: THREE.MeshStandardMaterial) {
  const root = new THREE.Group();
  root.name = 'rear-differential';
  root.position.set(REAR_DRIVE.axleX, REAR_DRIVE.axleY, 0);

  const carrier = new THREE.Group();
  carrier.name = 'differential-carrier';
  const shellMat = new THREE.MeshStandardMaterial({ color: 0x374a60, roughness: 0.38, metalness: 0.67 });
  const flange = revolve([
    [FLANGE_BORE, -0.024], [0.240, -0.024], [FLANGE_OUTSIDE, -0.012],
    [FLANGE_OUTSIDE, 0.012], [0.240, 0.024], [FLANGE_BORE, 0.024], [FLANGE_BORE, -0.024]
  ]);
  for (const z of [-0.267, REAR_DRIVE.crownZ - 0.067]) {
    const face = new THREE.Mesh(flange, shellMat);
    face.position.z = z;
    carrier.add(face);
  }
  const ribs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.032, 0.106, 0.503), shellMat, 4);
  const part = new THREE.Object3D();
  for (let i = 0; i < ribs.count; i++) {
    const angle = i * Math.PI / 2;
    part.position.set(Math.cos(angle) * 0.243, Math.sin(angle) * 0.243, 0);
    part.rotation.z = angle;
    part.updateMatrix();
    ribs.setMatrixAt(i, part.matrix);
  }
  const crossPin = new THREE.Mesh(new THREE.CylinderGeometry(0.041, 0.041, 0.507, 16), steel);
  carrier.add(ribs, crossPin);

  const sideGeometry = bevelGear(0.067);
  const planetGeometry = bevelGear(0.044);
  const planetMat = new THREE.MeshStandardMaterial({ color: 0xd8a85e, metalness: 0.78, roughness: 0.32 });
  const shaftGeometry = revolve([
    [0, 0.112], [0.065, 0.112], [0.065, 0.219], [0.11, 0.255],
    [0.11, 2.997], [0.102, 3.0], [0, 3.0]
  ]);
  const markerGeometry = revolve([[0.109, 0.68], [0.122, 0.68], [0.122, 0.82], [0.109, 0.82], [0.109, 0.68]], 20);

  function buildOutput(side: -1 | 1, color: number) {
    const output = new THREE.Group();
    output.name = side < 0 ? 'left-differential-output' : 'right-differential-output';
    const oriented = new THREE.Group();
    if (side < 0) oriented.rotation.y = Math.PI;
    const gear = new THREE.Mesh(sideGeometry, steel);
    gear.name = side < 0 ? 'left-side-gear' : 'right-side-gear';
    const marker = new THREE.Mesh(markerGeometry, new THREE.MeshStandardMaterial({
      color, roughness: 0.33, metalness: 0.45
    }));
    const shaft = new THREE.Mesh(shaftGeometry, steel);
    shaft.name = 'differential-half-shaft';
    oriented.add(gear, shaft, marker);
    output.add(oriented);
    return output;
  }

  function buildPlanet(side: -1 | 1) {
    const pivot = new THREE.Group();
    pivot.rotation.x = -side * Math.PI / 2;
    const gear = new THREE.Mesh(planetGeometry, planetMat);
    gear.name = side < 0 ? 'lower-planet-gear' : 'upper-planet-gear';
    gear.rotation.z = TOOTH_PITCH * 0.5;
    pivot.add(gear);
    carrier.add(pivot);
    return gear;
  }

  const left = buildOutput(-1, 0xd29542);
  const right = buildOutput(1, 0x318ba9);
  const upperPlanet = buildPlanet(1);
  const lowerPlanet = buildPlanet(-1);
  root.add(carrier, left, right);

  return {
    root,
    carrier,
    left,
    right,
    upperPlanet,
    lowerPlanet,
    rotate(carrierAngle: number, leftAngle: number, rightAngle: number) {
      carrier.rotation.z += carrierAngle;
      left.rotation.z += leftAngle;
      right.rotation.z += rightAngle;
      // Equal tooth counts make the local planet phase counter the right output's motion relative to the cage.
      const planetAngle = carrierAngle - rightAngle;
      upperPlanet.rotation.z += planetAngle;
      lowerPlanet.rotation.z += planetAngle;
    }
  };
}
