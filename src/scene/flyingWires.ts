import * as THREE from 'three';
import { ComponentId, ControlState, WIRE_SPECS, WireCategory, WireSpec } from '../circuit/circuitData';
import { PinAnchor, pinKey } from './components3d';

interface Seg2D {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
}

export interface WireEndpointInfo {
  spec: WireSpec;
  fromPin: PinAnchor;
  toPin: PinAnchor;
  resolvedHeight: number;
}

interface WireRuntime {
  spec: WireSpec;
  fromPin: PinAnchor;
  toPin: PinAnchor;
  curve: THREE.CurvePath<THREE.Vector3>;
  curveLength: number;
  mesh: THREE.Mesh;
  normalMat: THREE.MeshStandardMaterial;
  highlightMat: THREE.MeshStandardMaterial;
  particles: THREE.InstancedMesh;
  particleMat: THREE.MeshStandardMaterial;
  phase: number;
  phaseSpeed: number;
  particleScale: number;
  resolvedHeight: number;
}

export interface FlyingWiresRig {
  root: THREE.Group;
  hitMeshes: THREE.Object3D[];
  getWireInfo: (wireId: string) => WireEndpointInfo | null;
  getWiresForPin: (pKey: string) => WireEndpointInfo[];
  getWiresForComponent: (compId: ComponentId) => WireEndpointInfo[];
  updateFlow: (
    dt: number,
    state: Readonly<ControlState>,
    highlightedWireIds: ReadonlySet<string> | null,
    focusedCategory: WireCategory | null
  ) => void;
  getCrossingAudit: () => { totalWires: number; sameLayerCrossings: number };
}

function segmentsCrossOrTooClose2D(a: Seg2D, b: Seg2D, tol = 0.075): boolean {
  const minAx = Math.min(a.x1, a.x2) - tol;
  const maxAx = Math.max(a.x1, a.x2) + tol;
  const minAz = Math.min(a.z1, a.z2) - tol;
  const maxAz = Math.max(a.z1, a.z2) + tol;
  const minBx = Math.min(b.x1, b.x2) - tol;
  const maxBx = Math.max(b.x1, b.x2) + tol;
  const minBz = Math.min(b.z1, b.z2) - tol;
  const maxBz = Math.max(b.z1, b.z2) + tol;

  if (maxAx < minBx || maxBx < minAx || maxAz < minBz || maxBz < minAz) {
    return false;
  }

  const cross = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    (qx - px) * (rz - pz) - (qz - pz) * (rx - px);

  const d1 = cross(a.x1, a.z1, a.x2, a.z2, b.x1, b.z1);
  const d2 = cross(a.x1, a.z1, a.x2, a.z2, b.x2, b.z2);
  const d3 = cross(b.x1, b.z1, b.x2, b.z2, a.x1, a.z1);
  const d4 = cross(b.x1, b.z1, b.x2, b.z2, a.x2, a.z2);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }

  const nearSegmentInterior = (px: number, pz: number, s: Seg2D) => {
    const dx = s.x2 - s.x1;
    const dz = s.z2 - s.z1;
    const l2 = dx * dx + dz * dz;
    if (l2 < 1e-6) return false;
    const t = Math.max(0, Math.min(1, ((px - s.x1) * dx + (pz - s.z1) * dz) / l2));
    return Math.hypot(px - s.x1, pz - s.z1) >= 0.03 &&
      Math.hypot(px - s.x2, pz - s.z2) >= 0.03 &&
      Math.hypot(px - (s.x1 + t * dx), pz - (s.z1 + t * dz)) < tol;
  };

  return (
    nearSegmentInterior(a.x1, a.z1, b) ||
    nearSegmentInterior(a.x2, a.z2, b) ||
    nearSegmentInterior(b.x1, b.z1, a) ||
    nearSegmentInterior(b.x2, b.z2, a) ||
    nearSegmentInterior((a.x1 + a.x2) * 0.5, (a.z1 + a.z2) * 0.5, b)
  );
}

function buildHorizontalWaypoints(
  start: THREE.Vector3,
  end: THREE.Vector3,
  routeXZ: [number, number][] = [[end.x, start.z]]
): { ptsXZ: [number, number][]; segs: Seg2D[] } {
  const ptsXZ: [number, number][] = [[start.x, start.z], ...routeXZ, [end.x, end.z]];

  const clean: [number, number][] = [ptsXZ[0]];
  for (let i = 1; i < ptsXZ.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(ptsXZ[i][0] - prev[0], ptsXZ[i][1] - prev[1]) > 1e-5) {
      clean.push(ptsXZ[i]);
    }
  }

  const segs: Seg2D[] = [];
  for (let i = 0; i < clean.length - 1; i++) {
    segs.push({
      x1: clean[i][0],
      z1: clean[i][1],
      x2: clean[i + 1][0],
      z2: clean[i + 1][1]
    });
  }
  return { ptsXZ: clean, segs };
}

function buildFilletedCurvePath(corners: THREE.Vector3[], filletRadius = 0.12): THREE.CurvePath<THREE.Vector3> {
  const path = new THREE.CurvePath<THREE.Vector3>();
  if (corners.length < 2) return path;

  let currentStart = corners[0].clone();

  for (let i = 1; i < corners.length - 1; i++) {
    const pPrev = corners[i - 1];
    const pCurr = corners[i];
    const pNext = corners[i + 1];

    const vIn = new THREE.Vector3().subVectors(pCurr, pPrev);
    const vOut = new THREE.Vector3().subVectors(pNext, pCurr);
    const lenIn = vIn.length();
    const lenOut = vOut.length();

    if (lenIn < 1e-4 || lenOut < 1e-4) continue;
    vIn.divideScalar(lenIn);
    vOut.divideScalar(lenOut);
    if (vIn.dot(vOut) > 1 - 1e-8) continue;

    const r = Math.min(filletRadius, lenIn * 0.42, lenOut * 0.42);
    const arcStart = pCurr.clone().addScaledVector(vIn, -r);
    const arcEnd = pCurr.clone().addScaledVector(vOut, r);

    if (currentStart.distanceTo(arcStart) > 1e-4) {
      path.add(new THREE.LineCurve3(currentStart, arcStart));
    }
    path.add(new THREE.QuadraticBezierCurve3(arcStart, pCurr.clone(), arcEnd));
    currentStart = arcEnd;
  }

  const last = corners[corners.length - 1];
  if (currentStart.distanceTo(last) > 1e-4) {
    path.add(new THREE.LineCurve3(currentStart, last.clone()));
  }
  return path;
}

export function createFlyingWires(pinRegistry: Map<string, PinAnchor>): FlyingWiresRig {
  const root = new THREE.Group();
  const hitMeshes: THREE.Object3D[] = [];
  const wireMap = new Map<string, WireRuntime>();

  interface PlannedWire {
    spec: WireSpec;
    fromPin: PinAnchor;
    toPin: PinAnchor;
    start: THREE.Vector3;
    end: THREE.Vector3;
    ptsXZ: [number, number][];
    segs: Seg2D[];
    height: number;
  }

  const planned: PlannedWire[] = [];
  for (const spec of WIRE_SPECS) {
    const a = pinRegistry.get(pinKey(spec.from.comp, spec.from.pin));
    const b = pinRegistry.get(pinKey(spec.to.comp, spec.to.pin));
    if (!a || !b) {
      console.warn(`Missing pin anchor for wire ${spec.id}`);
      continue;
    }

    const isBelow = spec.plane === 'below';
    const start = isBelow ? a.bottomWorld : a.tipWorld;
    const end = isBelow ? b.bottomWorld : b.tipWorld;
    const { ptsXZ, segs } = buildHorizontalWaypoints(start, end, spec.routeXZ);

    let initialH = spec.baseHeight;
    if (!isBelow) {
      const minNeededHeight = Math.max(start.y, end.y) + 0.055;
      initialH = Math.max(initialH, minNeededHeight);
    } else {
      const maxBelowHeight = Math.min(start.y, end.y) - 0.14;
      initialH = Math.min(initialH, maxBelowHeight);
    }

    planned.push({
      spec,
      fromPin: a,
      toPin: b,
      start,
      end,
      ptsXZ,
      segs,
      height: initialH
    });
  }

  // Resolve overhead crossings above the components, then pack the underside independently.
  const aboveWires = planned.filter((p) => p.spec.plane === 'above');
  const belowWires = planned.filter((p) => p.spec.plane === 'below');

  function separateOverheadRuns(list: PlannedWire[], minGap: number) {
    for (let pass = 0; pass < 14; pass++) {
      let adjusted = false;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const wi = list[i];
          const wj = list[j];
          if (Math.abs(wi.height - wj.height) >= minGap) continue;

          let intersects = false;
          for (const sa of wi.segs) {
            for (const sb of wj.segs) {
              if (segmentsCrossOrTooClose2D(sa, sb, 0.07)) {
                intersects = true;
                break;
              }
            }
            if (intersects) break;
          }

          if (intersects) {
            if (wj.height >= wi.height) wj.height = wi.height + minGap + 0.008;
            else wi.height = wj.height + minGap + 0.008;
            adjusted = true;
          }
        }
      }
      if (!adjusted) break;
    }
  }

  separateOverheadRuns(aboveWires, 0.11);
  // Match underside lanes to the available space between the floor and cross-members.
  // Placing more constrained runs first avoids stepping every crossing down toward the floor.
  const undersideLevels = [0.46, 0.385, 0.31, 0.235, 0.16];
  const neighbours = new Map(belowWires.map((wire) => [
    wire, belowWires.filter((other) => other !== wire &&
      wire.segs.some((a) => other.segs.some((b) => segmentsCrossOrTooClose2D(a, b, 0.07))))
  ]));
  const assigned = new Set<PlannedWire>();
  for (const wire of [...belowWires].sort((a, b) => neighbours.get(b)!.length - neighbours.get(a)!.length)) {
    const used = new Set(neighbours.get(wire)!.filter((other) => assigned.has(other)).map((other) => other.height));
    const preferred = [...undersideLevels].sort((a, b) => Math.abs(a - wire.height) - Math.abs(b - wire.height));
    wire.height = preferred.find((height) => !used.has(height)) ?? preferred[0];
    assigned.add(wire);
  }

  // Audit same-layer crossings
  let sameLayerCrossings = 0;
  for (const group of [aboveWires, belowWires]) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        if (Math.abs(group[i].height - group[j].height) < 0.055) {
          for (const sa of group[i].segs) {
            for (const sb of group[j].segs) {
              if (segmentsCrossOrTooClose2D(sa, sb, 0.05)) sameLayerCrossings++;
            }
          }
        }
      }
    }
  }

  const currentArrowGeo = new THREE.ConeGeometry(0.064, 0.19, 10);
  const signalPulseGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.24, 10);
  const highlightParticleScale = 1.25;
  const solderGeo = new THREE.SphereGeometry(0.048, 10, 10);
  const solderMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.22,
    metalness: 0.92
  });

  const hitMat = new THREE.MeshBasicMaterial();

  const runtimes: WireRuntime[] = [];
  const transform = new THREE.Object3D();
  // The anchor objects are shared by all wires on a pin. Keep its top and underside joints separate.
  const joints = new Map<THREE.Vector3, { count: number; branchY: number }>();
  for (const { start, end, height } of planned) {
    for (const pin of [start, end]) {
      const joint = joints.get(pin);
      if (joint) {
        joint.count++;
        if (Math.abs(height - pin.y) > Math.abs(joint.branchY - pin.y)) joint.branchY = height;
      } else {
        joints.set(pin, { count: 1, branchY: height });
      }
    }
  }
  const sharedJoints = [...joints].filter(([, joint]) => joint.count > 1);
  const solder = new THREE.InstancedMesh(solderGeo, solderMat, joints.size);
  solder.name = 'wire-solder-beads';
  root.add(solder);
  let index = 0;
  for (const pin of joints.keys()) {
    transform.position.copy(pin);
    transform.updateMatrix();
    solder.setMatrixAt(index++, transform.matrix);
  }

  const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.037, 0.037, 1, 10), solderMat, sharedJoints.length);
  posts.name = 'wire-solder-posts';
  sharedJoints.forEach(([pin, joint], i) => {
    transform.position.set(pin.x, (pin.y + joint.branchY) / 2, pin.z);
    transform.scale.set(1, Math.abs(joint.branchY - pin.y), 1);
    transform.updateMatrix();
    posts.setMatrixAt(i, transform.matrix);
  });
  root.add(posts);

  for (const pw of planned) {
    const corners: THREE.Vector3[] = [];
    if (joints.get(pw.start)!.count === 1) corners.push(pw.start);
    for (const [x, z] of pw.ptsXZ) {
      corners.push(new THREE.Vector3(x, pw.height, z));
    }
    if (joints.get(pw.end)!.count === 1) corners.push(pw.end);

    const curve = buildFilletedCurvePath(corners, 0.075);
    const curveLength = curve.getLength();

    const baseRadius = pw.spec.heavyGauge
      ? 0.035
      : pw.spec.kind === 'signal'
        ? 0.022
        : 0.027;

    const tubularSegments = Math.max(26, Math.round(curveLength * 12));

    // Normal wire mesh (clean matte-satin insulation, NO glow!)
    const normalGeo = new THREE.TubeGeometry(curve, tubularSegments, baseRadius, 8, false);
    const normalMat = new THREE.MeshStandardMaterial({
      color: pw.spec.color,
      roughness: 0.48,
      metalness: 0.12,
      transparent: false,
      opacity: 1
    });
    const mesh = new THREE.Mesh(normalGeo, normalMat);
    mesh.name = `wire:${pw.spec.id}`;
    root.add(mesh);

    // A brighter finish highlights the wire while keeping its physical clearance.
    const highlightColor = new THREE.Color(pw.spec.color).lerp(new THREE.Color(pw.spec.pulseColor), 0.45);
    const highlightMat = new THREE.MeshStandardMaterial({
      color: highlightColor,
      roughness: 0.35,
      metalness: 0.15
    });

    // Invisible wider raycast hit tube for smooth hovering
    const hitGeo = new THREE.TubeGeometry(curve, Math.max(20, Math.round(curveLength * 9)), 0.065, 6, false);
    const hitMesh = new THREE.Mesh(hitGeo, hitMat);
    hitMesh.visible = false;
    hitMesh.userData.wireId = pw.spec.id;
    root.add(hitMesh);
    hitMeshes.push(hitMesh);

    const particleCount = Math.max(2, Math.min(8, Math.floor(curveLength / 1.15)));
    const particleMat = new THREE.MeshStandardMaterial({
      color: pw.spec.pulseColor,
      emissive: pw.spec.pulseColor,
      emissiveIntensity: 1.1,
      roughness: 0.25,
      metalness: 0.1,
      transparent: false,
      opacity: 1
    });

    const pGeo = pw.spec.kind === 'current' ? currentArrowGeo : signalPulseGeo;
    const particles = new THREE.InstancedMesh(pGeo, particleMat, particleCount);
    particles.name = `wire-flow:${pw.spec.id}`;
    particles.visible = false;
    // Straight segments and fillets stay inside the box of the original corners.
    particles.boundingSphere = new THREE.Box3().setFromPoints(corners).getBoundingSphere(new THREE.Sphere());
    if (!pGeo.boundingSphere) pGeo.computeBoundingSphere();
    particles.boundingSphere.radius += pGeo.boundingSphere!.radius * highlightParticleScale;
    particles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    root.add(particles);

    const rt: WireRuntime = {
      spec: pw.spec,
      fromPin: pw.fromPin,
      toPin: pw.toPin,
      curve,
      curveLength,
      mesh,
      normalMat,
      highlightMat,
      particles,
      particleMat,
      phase: Math.random(),
      phaseSpeed: 0,
      particleScale: 1,
      resolvedHeight: pw.height
    };
    runtimes.push(rt);
    wireMap.set(pw.spec.id, rt);
  }

  const upVec = new THREE.Vector3(0, 1, 0);
  const posTmp = new THREE.Vector3();
  const tanTmp = new THREE.Vector3();
  const tangentStart = new THREE.Vector3();
  // The caller replaces these snapshots when input or selection changes.
  let previousState: Readonly<ControlState> | undefined;
  let previousHighlights: ReadonlySet<string> | null = null;
  let previousCategory: WireCategory | null = null;

  return {
    root,
    hitMeshes,
    getWireInfo(wireId: string): WireEndpointInfo | null {
      const rt = wireMap.get(wireId);
      if (!rt) return null;
      return {
        spec: rt.spec,
        fromPin: rt.fromPin,
        toPin: rt.toPin,
        resolvedHeight: rt.resolvedHeight
      };
    },
    getWiresForPin(pKey: string): WireEndpointInfo[] {
      const result: WireEndpointInfo[] = [];
      for (const rt of runtimes) {
        if (rt.fromPin.key === pKey || rt.toPin.key === pKey) {
          result.push({
            spec: rt.spec,
            fromPin: rt.fromPin,
            toPin: rt.toPin,
            resolvedHeight: rt.resolvedHeight
          });
        }
      }
      return result;
    },
    getWiresForComponent(compId: ComponentId): WireEndpointInfo[] {
      const result: WireEndpointInfo[] = [];
      for (const rt of runtimes) {
        if (rt.spec.from.comp === compId || rt.spec.to.comp === compId) {
          result.push({
            spec: rt.spec,
            fromPin: rt.fromPin,
            toPin: rt.toPin,
            resolvedHeight: rt.resolvedHeight
          });
        }
      }
      return result;
    },
    getCrossingAudit: () => ({
      totalWires: planned.length,
      sameLayerCrossings
    }),
    updateFlow(
      dt: number,
      state: Readonly<ControlState>,
      highlightedWireIds: ReadonlySet<string> | null,
      focusedCategory: WireCategory | null
    ) {
      const flowChanged = state !== previousState;
      const styleChanged = highlightedWireIds !== previousHighlights || focusedCategory !== previousCategory;
      previousState = state;
      previousHighlights = highlightedWireIds;
      previousCategory = focusedCategory;

      for (const rt of runtimes) {
        if (styleChanged) {
          const isHighlighted = highlightedWireIds?.has(rt.spec.id) ?? false;
          const matchesCategory = focusedCategory === 'gnd' ? rt.spec.plane === 'below' : rt.spec.category === focusedCategory;
          const dimmed = !isHighlighted && (highlightedWireIds !== null || (focusedCategory !== null && !matchesCategory));
          const opacity = dimmed ? 0.23 : 1;
          rt.mesh.material = isHighlighted ? rt.highlightMat : rt.normalMat;
          for (const mat of [rt.normalMat, rt.particleMat]) {
            if (mat.transparent !== dimmed) {
              mat.transparent = dimmed;
              mat.depthWrite = !dimmed;
              mat.needsUpdate = true;
            }
            mat.opacity = opacity;
          }
          rt.particleScale = isHighlighted ? highlightParticleScale : 1;
        }

        if (flowChanged) {
          const flow = rt.spec.getFlow(state);
          rt.particles.visible = flow.direction !== 0;
          const baseSpeed = rt.spec.kind === 'signal' ? 0.42 : 0.55;
          rt.phaseSpeed = flow.direction * flow.speed * baseSpeed / rt.curveLength;
          const color = flow.overridePulseColor ?? rt.spec.pulseColor;
          rt.particleMat.color.setHex(color);
          rt.particleMat.emissive.setHex(color);
        }
        if (!rt.particles.visible) continue;

        rt.phase = (rt.phase + rt.phaseSpeed * dt) % 1;
        if (rt.phase < 0) rt.phase += 1;

        const n = rt.particles.count;
        transform.scale.setScalar(rt.particleScale);
        for (let i = 0; i < n; i++) {
          // CurvePath.getPoint already uses distance along the full path.
          const t = (rt.phase + i / n) % 1;
          rt.curve.getPoint(t, posTmp);
          // Sample the tangent with the same finite difference as Curve.getTangent.
          rt.curve.getPoint(Math.max(0, t - 0.0001), tangentStart);
          rt.curve.getPoint(Math.min(1, t + 0.0001), tanTmp);
          tanTmp.sub(tangentStart).normalize();
          if (rt.phaseSpeed < 0) tanTmp.negate();

          transform.position.copy(posTmp);
          transform.quaternion.setFromUnitVectors(upVec, tanTmp);
          transform.updateMatrix();
          rt.particles.setMatrixAt(i, transform.matrix);
        }
        rt.particles.instanceMatrix.needsUpdate = true;
      }
    }
  };
}
