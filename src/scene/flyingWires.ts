import * as THREE from 'three';
import { ComponentId, ControlState, WIRE_SPECS, WireSpec } from '../circuit/circuitData';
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
  normalMesh: THREE.Mesh;
  normalMat: THREE.MeshStandardMaterial;
  thickMesh: THREE.Mesh;
  thickMat: THREE.MeshStandardMaterial;
  particles: THREE.Mesh[];
  particleMat: THREE.MeshStandardMaterial;
  phase: number;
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
    state: ControlState,
    highlightedWireIds: Set<string> | null
  ) => void;
  getCrossingAudit: () => { totalWires: number; sameLayerCrossings: number };
}

function segmentsCrossOrTooClose2D(a: Seg2D, b: Seg2D, tol = 0.075): boolean {
  const shareEndpoint =
    Math.hypot(a.x1 - b.x1, a.z1 - b.z1) < 0.03 ||
    Math.hypot(a.x1 - b.x2, a.z1 - b.z2) < 0.03 ||
    Math.hypot(a.x2 - b.x1, a.z2 - b.z1) < 0.03 ||
    Math.hypot(a.x2 - b.x2, a.z2 - b.z2) < 0.03;
  if (shareEndpoint) return false;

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

  const ptSegDist = (px: number, pz: number, s: Seg2D) => {
    const dx = s.x2 - s.x1;
    const dz = s.z2 - s.z1;
    const l2 = dx * dx + dz * dz;
    if (l2 < 1e-6) return Math.hypot(px - s.x1, pz - s.z1);
    const t = Math.max(0, Math.min(1, ((px - s.x1) * dx + (pz - s.z1) * dz) / l2));
    return Math.hypot(px - (s.x1 + t * dx), pz - (s.z1 + t * dz));
  };

  return (
    ptSegDist(a.x1, a.z1, b) < tol ||
    ptSegDist(a.x2, a.z2, b) < tol ||
    ptSegDist(b.x1, b.z1, a) < tol ||
    ptSegDist(b.x2, b.z2, a) < tol
  );
}

function buildHorizontalWaypoints(
  start: THREE.Vector3,
  end: THREE.Vector3,
  viaOffset?: { x?: number; z?: number },
  routeXZ?: [number, number][]
): { ptsXZ: [number, number][]; segs: Seg2D[] } {
  const ptsXZ: [number, number][] = [[start.x, start.z]];

  if (routeXZ && routeXZ.length > 0) {
    for (const pt of routeXZ) ptsXZ.push(pt);
  } else if (viaOffset?.z !== undefined) {
    ptsXZ.push([start.x, viaOffset.z]);
    ptsXZ.push([end.x, viaOffset.z]);
  } else if (viaOffset?.x !== undefined) {
    ptsXZ.push([viaOffset.x, start.z]);
    ptsXZ.push([viaOffset.x, end.z]);
  } else {
    const midX = (start.x + end.x) * 0.5;
    ptsXZ.push([midX, start.z]);
    ptsXZ.push([midX, end.z]);
  }

  ptsXZ.push([end.x, end.z]);

  const clean: [number, number][] = [ptsXZ[0]];
  for (let i = 1; i < ptsXZ.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(ptsXZ[i][0] - prev[0], ptsXZ[i][1] - prev[1]) > 0.03) {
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

    const r = Math.min(filletRadius, lenIn * 0.42, lenOut * 0.42);
    const arcStart = pCurr.clone().addScaledVector(vIn.normalize(), -r);
    const arcEnd = pCurr.clone().addScaledVector(vOut.normalize(), r);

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
    const start = (isBelow ? a.bottomWorld : a.tipWorld).clone();
    const end = (isBelow ? b.bottomWorld : b.tipWorld).clone();
    const { ptsXZ, segs } = buildHorizontalWaypoints(start, end, spec.viaOffset, spec.routeXZ);

    let initialH = spec.baseHeight;
    if (!isBelow) {
      const minNeededHeight = Math.max(start.y, end.y) + 0.12;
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

  // Separate non-crossing solver for 'above' plane (lifting up) & 'below' plane (stepping down)
  const aboveWires = planned.filter((p) => p.spec.plane === 'above');
  const belowWires = planned.filter((p) => p.spec.plane === 'below');

  function resolvePlane(list: PlannedWire[], direction: 1 | -1, minGap: number) {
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
            if (direction === 1) {
              if (wj.height >= wi.height) wj.height = wi.height + minGap + 0.008;
              else wi.height = wj.height + minGap + 0.008;
            } else {
              if (wj.height <= wi.height) wj.height = wi.height - minGap - 0.008;
              else wi.height = wj.height - minGap - 0.008;
            }
            adjusted = true;
          }
        }
      }
      if (!adjusted) break;
    }
  }

  resolvePlane(aboveWires, 1, 0.11);
  resolvePlane(belowWires, -1, 0.09);

  // Keep overhead canopy compact below shell roof (Y <= 3.65)
  const maxAbove = Math.max(...aboveWires.map((p) => p.height));
  if (maxAbove > 3.65) {
    const minAbove = Math.min(...aboveWires.map((p) => p.height));
    const scale = (3.65 - minAbove) / (maxAbove - minAbove);
    for (const p of aboveWires) {
      p.height = minAbove + (p.height - minAbove) * scale;
    }
  }

  // Keep underside GND wires safely above studio floor (Y >= 0.16)
  const minBelow = Math.min(...belowWires.map((p) => p.height));
  if (minBelow < 0.16) {
    const maxBelow = Math.max(...belowWires.map((p) => p.height));
    const scale = (maxBelow - 0.16) / (maxBelow - minBelow);
    for (const p of belowWires) {
      p.height = maxBelow - (maxBelow - p.height) * scale;
    }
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
  const solderGeo = new THREE.SphereGeometry(0.048, 10, 10);
  const solderMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.22,
    metalness: 0.92
  });

  const hitMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false
  });

  const runtimes: WireRuntime[] = [];

  for (const pw of planned) {
    const corners: THREE.Vector3[] = [pw.start];
    for (const [x, z] of pw.ptsXZ) {
      corners.push(new THREE.Vector3(x, pw.height, z));
    }
    corners.push(pw.end);

    const curve = buildFilletedCurvePath(corners, 0.11);
    const curveLength = curve.getLength();

    const baseRadius = pw.spec.heavyGauge
      ? 0.035
      : pw.spec.kind === 'signal'
        ? 0.022
        : 0.027;

    const tubularSegments = Math.max(36, Math.round(curveLength * 18));

    // Normal wire mesh (clean matte-satin insulation, NO glow!)
    const normalGeo = new THREE.TubeGeometry(curve, tubularSegments, baseRadius, 8, false);
    const normalMat = new THREE.MeshStandardMaterial({
      color: pw.spec.color,
      roughness: 0.48,
      metalness: 0.12,
      transparent: true,
      opacity: 1
    });
    const normalMesh = new THREE.Mesh(normalGeo, normalMat);
    root.add(normalMesh);

    // Clean thickened wire mesh (shown on hover — NO glow, just noticeably thicker & crisper!)
    const thickColor = new THREE.Color(pw.spec.color).lerp(new THREE.Color(pw.spec.pulseColor), 0.45);
    const thickGeo = new THREE.TubeGeometry(curve, tubularSegments, baseRadius * 2.05, 10, false);
    const thickMat = new THREE.MeshStandardMaterial({
      color: thickColor,
      roughness: 0.35,
      metalness: 0.15
    });
    const thickMesh = new THREE.Mesh(thickGeo, thickMat);
    thickMesh.visible = false;
    root.add(thickMesh);

    // Invisible wider raycast hit tube for smooth hovering
    const hitGeo = new THREE.TubeGeometry(curve, Math.max(20, Math.round(curveLength * 9)), 0.08, 6, false);
    const hitMesh = new THREE.Mesh(hitGeo, hitMat);
    hitMesh.userData.wireId = pw.spec.id;
    root.add(hitMesh);
    hitMeshes.push(hitMesh);

    // Solder beads at both pin connection points
    const s1 = new THREE.Mesh(solderGeo, solderMat);
    s1.position.copy(pw.start);
    const s2 = new THREE.Mesh(solderGeo, solderMat);
    s2.position.copy(pw.end);
    root.add(s1, s2);

    const particleCount = Math.max(2, Math.min(8, Math.floor(curveLength / 1.15)));
    const particleMat = new THREE.MeshStandardMaterial({
      color: pw.spec.pulseColor,
      emissive: pw.spec.pulseColor,
      emissiveIntensity: 1.1,
      roughness: 0.25,
      metalness: 0.1,
      transparent: true,
      opacity: 1
    });

    const particles: THREE.Mesh[] = [];
    const pGeo = pw.spec.kind === 'current' ? currentArrowGeo : signalPulseGeo;
    for (let k = 0; k < particleCount; k++) {
      const m = new THREE.Mesh(pGeo, particleMat);
      m.visible = false;
      root.add(m);
      particles.push(m);
    }

    const rt: WireRuntime = {
      spec: pw.spec,
      fromPin: pw.fromPin,
      toPin: pw.toPin,
      curve,
      curveLength,
      normalMesh,
      normalMat,
      thickMesh,
      thickMat,
      particles,
      particleMat,
      phase: Math.random(),
      resolvedHeight: pw.height
    };
    runtimes.push(rt);
    wireMap.set(pw.spec.id, rt);
  }

  const upVec = new THREE.Vector3(0, 1, 0);
  const posTmp = new THREE.Vector3();
  const tanTmp = new THREE.Vector3();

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
      state: ControlState,
      highlightedWireIds: Set<string> | null
    ) {
      const hasFocusedSelection = highlightedWireIds !== null;

      for (const rt of runtimes) {
        const flow = rt.spec.getFlow(state);
        const isThickened = highlightedWireIds !== null && highlightedWireIds.has(rt.spec.id);

        if (isThickened) {
          rt.normalMesh.visible = false;
          rt.thickMesh.visible = true;
          rt.particleMat.opacity = 1;
        } else {
          rt.normalMesh.visible = true;
          rt.thickMesh.visible = false;
          // Dim unrelated wires slightly when focusing on a specific wire or pin
          rt.normalMat.opacity = hasFocusedSelection ? 0.25 : 1;
          rt.particleMat.opacity = hasFocusedSelection ? 0.25 : 1;
        }

        if (flow.direction === 0) {
          for (const p of rt.particles) p.visible = false;
          continue;
        }

        const activeColor = flow.overridePulseColor ?? rt.spec.pulseColor;
        rt.particleMat.color.setHex(activeColor);
        rt.particleMat.emissive.setHex(activeColor);

        const baseFactor = rt.spec.kind === 'signal' ? 0.42 : 0.55;
        const worldSpeed = baseFactor * flow.speed;
        rt.phase = (rt.phase + (flow.direction * worldSpeed * dt) / rt.curveLength) % 1;
        if (rt.phase < 0) rt.phase += 1;

        const pScale = isThickened ? 1.25 : 1.0;
        const n = rt.particles.length;
        for (let i = 0; i < n; i++) {
          const u = (rt.phase + i / n) % 1;
          rt.curve.getPointAt(u, posTmp);
          rt.curve.getTangentAt(u, tanTmp);
          if (flow.direction === -1) {
            tanTmp.negate();
          }

          const p = rt.particles[i];
          p.visible = true;
          p.position.copy(posTmp);
          p.scale.setScalar(pScale);
          p.quaternion.setFromUnitVectors(upVec, tanTmp.normalize());
        }
      }
    }
  };
}
