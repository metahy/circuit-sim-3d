import * as THREE from 'three';
import { sampleWirePath, WIRE_RADIUS } from './wireGeometry';

export const WIRE_BASE_CLEARANCE = 0.24;
export const WIRE_LAYER_STEP = 0.085;
const ROUTE_CLEARANCE_3D = WIRE_RADIUS * 2 + 0.004;
const RISER_CLEARANCE_XZ = 0.085;
const DEFAULT_FILLET_RADIUS = 0.09;
const MIN_WIRE_STUB_HEIGHT = 0.004;
const MAX_SAFE_LAYER = 48;

interface WireRoutingInput {
  pA: THREE.Vector3;
  pB: THREE.Vector3;
  underEntryHigh?: boolean;
  directSolder?: boolean;
}

function getLastCandidateLayer(item: WireRoutingInput): number {
  const height = Math.abs(item.pA.y - item.pB.y);
  // All underside candidates have reached their ceiling by this layer.
  return item.underEntryHigh && height > 0.45
    ? Math.min(MAX_SAFE_LAYER, Math.ceil((height - 0.08) / WIRE_LAYER_STEP))
    : MAX_SAFE_LAYER;
}

export interface WireObstacleBox {
  uid: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  /** True for thin vertical component pin posts (must never be crossed horizontally by unrelated wires) */
  isPin?: boolean;
}

type Seg2D = [number, number, number, number];
type Pt2D = [number, number];

function buildSegmentsFromPts2D(pts: Pt2D[]): Seg2D[] {
  const segs: Seg2D[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[i + 1];
    if (Math.hypot(x2 - x1, z2 - z1) > 1e-4) {
      segs.push([x1, z1, x2, z2]);
    }
  }
  if (segs.length === 0 && pts.length > 0) {
    segs.push([pts[0][0], pts[0][1], pts[0][0], pts[0][1]]);
  }
  return segs;
}

function dedupePts2D(pts: Pt2D[]): Pt2D[] {
  const out: Pt2D[] = [];
  for (const p of pts) {
    if (out.length === 0 || Math.hypot(out[out.length - 1][0] - p[0], out[out.length - 1][1] - p[1]) > 1e-4) {
      out.push(p);
    }
  }
  // Remove collinear middle points
  if (out.length <= 2) return out;
  const clean: Pt2D[] = [out[0]];
  for (let i = 1; i < out.length - 1; i++) {
    const a = clean[clean.length - 1];
    const b = out[i];
    const c = out[i + 1];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) > 1e-5) clean.push(b);
  }
  clean.push(out[out.length - 1]);
  return clean;
}

function getDefaultWaypoints2D(pA: THREE.Vector3, pB: THREE.Vector3): Pt2D[] {
  const midX = (pA.x + pB.x) * 0.5;
  const eps = 1e-4;
  if (Math.abs(pA.z - pB.z) < eps || Math.abs(pA.x - pB.x) < eps) {
    return dedupePts2D([
      [pA.x, pA.z],
      [pB.x, pB.z]
    ]);
  }
  return dedupePts2D([
    [pA.x, pA.z],
    [midX, pA.z],
    [midX, pB.z],
    [pB.x, pB.z]
  ]);
}

function pointSegDistSq2D(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-10) return (px - ax) * (px - ax) + (pz - az) * (pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  const cx = ax + t * dx;
  const cz = az + t * dz;
  return (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
}

function ptEq(a: Pt2D, b: Pt2D, eps = 0.02): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) < eps;
}

/** Exact 3D segment vs expanded AABB slab intersection test (ignoring immediate pin exit neighborhood) */
function segmentIntersectsBox3D(
  a: THREE.Vector3,
  b: THREE.Vector3,
  box: WireObstacleBox,
  padXZ: number,
  padYBottom: number,
  pinA: THREE.Vector3,
  pinB: THREE.Vector3,
  padYTop = padYBottom
): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const minX = box.minX - padXZ;
  const maxX = box.maxX + padXZ;
  const minY = box.minY - padYBottom;
  const maxY = box.maxY + padYTop;
  const minZ = box.minZ - padXZ;
  const maxZ = box.maxZ + padXZ;

  let tMin = 0;
  let tMax = 1;

  const clipAxis = (origin: number, dir: number, bMin: number, bMax: number): boolean => {
    if (Math.abs(dir) < 1e-8) {
      return origin >= bMin && origin <= bMax;
    }
    let t1 = (bMin - origin) / dir;
    let t2 = (bMax - origin) / dir;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    return tMin <= tMax;
  };

  if (!clipAxis(a.x, dx, minX, maxX)) return false;
  if (!clipAxis(a.y, dy, minY, maxY)) return false;
  if (!clipAxis(a.z, dz, minZ, maxZ)) return false;

  // Verify the intersecting portion is NOT solely within the tiny exit radius of a connected pin
  const tMid = (tMin + tMax) * 0.5;
  const mx = a.x + dx * tMid;
  const my = a.y + dy * tMid;
  const mz = a.z + dz * tMid;
  const dA = Math.hypot(mx - pinA.x, my - pinA.y, mz - pinA.z);
  const dB = Math.hypot(mx - pinB.x, my - pinB.y, mz - pinB.z);
  if (dA < 0.085 || dB < 0.085) {
    const f1x = a.x + dx * tMin;
    const f1y = a.y + dy * tMin;
    const f1z = a.z + dz * tMin;
    const f2x = a.x + dx * tMax;
    const f2y = a.y + dy * tMax;
    const f2z = a.z + dz * tMax;
    const ok1 =
      Math.hypot(f1x - pinA.x, f1y - pinA.y, f1z - pinA.z) < 0.095 ||
      Math.hypot(f1x - pinB.x, f1y - pinB.y, f1z - pinB.z) < 0.095;
    const ok2 =
      Math.hypot(f2x - pinA.x, f2y - pinA.y, f2z - pinA.z) < 0.095 ||
      Math.hypot(f2x - pinB.x, f2y - pinB.y, f2z - pinB.z) < 0.095;
    if (ok1 && ok2) return false;
  }
  return true;
}

function build3DCornersFrom2D(
  pA: THREE.Vector3,
  pB: THREE.Vector3,
  travelY: number,
  pts2D: Pt2D[],
  exitA?: THREE.Vector3 | null,
  exitB?: THREE.Vector3 | null
): THREE.Vector3[] {
  const corners: THREE.Vector3[] = [pA.clone()];
  const push = (v: THREE.Vector3) => {
    if (corners[corners.length - 1].distanceTo(v) > 1e-4) corners.push(v);
  };
  if (exitA) push(exitA.clone());
  for (let i = 0; i < pts2D.length; i++) {
    const [x, z] = pts2D[i];
    // Skip tiny (< 1.5cm) vertical-only micro-steps directly above pA or pB so wires never create
    // a 3mm upward stub that flips solder sleeves vertically onto the component pin!
    if (
      i === 0 &&
      !exitA &&
      Math.hypot(x - pA.x, z - pA.z) < 1e-4 &&
      Math.abs(travelY - pA.y) < 0.015
    ) {
      continue;
    }
    if (
      i === pts2D.length - 1 &&
      !exitB &&
      Math.hypot(x - pB.x, z - pB.z) < 1e-4 &&
      Math.abs(travelY - pB.y) < 0.015
    ) {
      continue;
    }
    push(new THREE.Vector3(x, travelY, z));
  }
  if (exitB) push(exitB.clone());
  push(pB.clone());
  return corners;
}

/**
 * If a vertical riser from `pin` up to `travelY` would pierce an overhanging component housing directly above
 * the pin (e.g. an LED dome, switch body, or capacitor can sitting above its own bottom leads), compute a clean
 * short horizontal "eave escape" point just outside that housing at the pin's own height before rising!
 */
function findOverheadEscapePoint(
  pin: THREE.Vector3,
  toward: THREE.Vector3,
  travelY: number,
  obstacles: WireObstacleBox[]
): THREE.Vector3 | null {
  if (travelY <= pin.y + 0.03) return null;
  let coverMinX = Infinity;
  let coverMaxX = -Infinity;
  let coverMinZ = Infinity;
  let coverMaxZ = -Infinity;
  let hasCover = false;

  for (const box of obstacles) {
    if (box.isPin) continue;
    const inXZ =
      pin.x >= box.minX - 0.035 &&
      pin.x <= box.maxX + 0.035 &&
      pin.z >= box.minZ - 0.035 &&
      pin.z <= box.maxZ + 0.035;
    // Detect BOTH overhanging housings above the pin AND tall adjacent housings grazing the vertical riser
    const blocksUpward = box.minY < travelY + 0.025 && box.maxY > pin.y + 0.03;
    if (inXZ && blocksUpward) {
      hasCover = true;
      coverMinX = Math.min(coverMinX, box.minX);
      coverMaxX = Math.max(coverMaxX, box.maxX);
      coverMinZ = Math.min(coverMinZ, box.minZ);
      coverMaxZ = Math.max(coverMaxZ, box.maxZ);
    }
  }
  if (!hasCover) return null;

  const pad = 0.085;
  const candidates = [
    new THREE.Vector3(coverMaxX + pad, pin.y, pin.z),
    new THREE.Vector3(coverMinX - pad, pin.y, pin.z),
    new THREE.Vector3(pin.x, pin.y, coverMinZ - pad),
    new THREE.Vector3(pin.x, pin.y, coverMaxZ + pad)
  ];

  let best: THREE.Vector3 | null = null;
  let bestScore = Infinity;
  for (const cand of candidates) {
    // Check both horizontal escape segment (pin -> cand) and vertical riser (cand -> travelY)
    const riserTop = new THREE.Vector3(cand.x, travelY, cand.z);
    let hits = 0;
    for (const box of obstacles) {
      if (isOwnEndpointRiser(box, pin, toward, cand, null)) continue;
      const pXZ = box.isPin ? 0.026 : 0.036;
      const pYBot = box.isPin ? 0.015 : 0.024;
      const pYTop = box.isPin ? 0.015 : 0.06;
      if (
        segmentIntersectsBox3D(pin, cand, box, pXZ, pYBot, pin, toward, pYTop) ||
        segmentIntersectsBox3D(cand, riserTop, box, pXZ, pYBot, pin, toward, pYTop)
      ) {
        hits++;
      }
    }
    const dist = pin.distanceTo(cand) + Math.hypot(cand.x - toward.x, cand.z - toward.z) * 0.25;
    const score = hits * 1000 + dist;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

function isOwnEndpointRiser(
  box: WireObstacleBox,
  pA: THREE.Vector3,
  pB: THREE.Vector3,
  exitA?: THREE.Vector3 | null,
  exitB?: THREE.Vector3 | null
): boolean {
  if (!box.isPin || !box.uid.startsWith('__riser_')) return false;
  const cx = (box.minX + box.maxX) * 0.5;
  const cz = (box.minZ + box.maxZ) * 0.5;
  const matchesAnchor = (pt: THREE.Vector3) =>
    Math.hypot(cx - pt.x, cz - pt.z) < 0.035 &&
    (Math.abs(box.minY - pt.y) < 0.25 || Math.abs(box.maxY - pt.y) < 0.25);
  return (
    matchesAnchor(pA) ||
    matchesAnchor(pB) ||
    (exitA != null && matchesAnchor(exitA)) ||
    (exitB != null && matchesAnchor(exitB))
  );
}

function appendPlanRiserObstacles(
  out: WireObstacleBox[],
  corners: THREE.Vector3[],
  prefix: string
) {
  for (let k = 0; k < corners.length - 1; k++) {
    const a = corners[k];
    const b = corners[k + 1];
    if (Math.hypot(a.x - b.x, a.z - b.z) < 0.01 && Math.abs(a.y - b.y) > 0.05) {
      out.push({
        uid: `__riser_${prefix}_${k}`,
        minX: a.x - 0.028,
        maxX: a.x + 0.028,
        minY: Math.min(a.y, b.y) + 0.03,
        maxY: Math.max(a.y, b.y) - 0.03,
        minZ: a.z - 0.028,
        maxZ: a.z + 0.028,
        isPin: true
      });
    }
  }
}

function collectHitObstacles(
  corners: THREE.Vector3[],
  obstacles: WireObstacleBox[],
  pA: THREE.Vector3,
  pB: THREE.Vector3,
  padXZ = 0.036,
  padYBottom = 0.024,
  padYTop = 0.06,
  exitA?: THREE.Vector3 | null,
  exitB?: THREE.Vector3 | null
): WireObstacleBox[] {
  const hits: WireObstacleBox[] = [];
  if (obstacles.length === 0) return hits;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const point of corners) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    minZ = Math.min(minZ, point.z);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
    maxZ = Math.max(maxZ, point.z);
  }
  for (const box of obstacles) {
    const pXZ = box.isPin ? 0.026 : padXZ;
    const pYBot = box.isPin ? 0.015 : padYBottom;
    const pYTop = box.isPin ? 0.015 : padYTop;
    if (box.maxX + pXZ < minX || box.minX - pXZ > maxX ||
        box.maxY + pYTop < minY || box.minY - pYBot > maxY ||
        box.maxZ + pXZ < minZ || box.minZ - pXZ > maxZ ||
        isOwnEndpointRiser(box, pA, pB, exitA, exitB)) continue;
    for (let i = 0; i < corners.length - 1; i++) {
      if (segmentIntersectsBox3D(corners[i], corners[i + 1], box, pXZ, pYBot, pA, pB, pYTop)) {
        hits.push(box);
        break;
      }
    }
  }
  return hits;
}

function segmentSolidOverlapLen(a: THREE.Vector3, b: THREE.Vector3, box: WireObstacleBox): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  let tMin = 0;
  let tMax = 1;
  const clip = (o: number, d: number, bMin: number, bMax: number) => {
    if (Math.abs(d) < 1e-8) return o >= bMin && o <= bMax;
    let t1 = (bMin - o) / d;
    let t2 = (bMax - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    return tMin <= tMax;
  };
  if (!clip(a.x, dx, box.minX, box.maxX)) return 0;
  if (!clip(a.y, dy, box.minY, box.maxY)) return 0;
  if (!clip(a.z, dz, box.minZ, box.maxZ)) return 0;
  return Math.max(0, tMax - tMin) * Math.hypot(dx, dy, dz);
}

function pathScore(
  corners: THREE.Vector3[],
  hits: WireObstacleBox[],
  heightPenalty: number
): number {
  let len = 0;
  for (let i = 0; i < corners.length - 1; i++) {
    len += corners[i].distanceTo(corners[i + 1]);
  }
  let solidPenetration = 0;
  for (const box of hits) {
    if (box.isPin) continue;
    for (let i = 0; i < corners.length - 1; i++) {
      solidPenetration += segmentSolidOverlapLen(corners[i], corners[i + 1], box);
    }
  }
  return hits.length * 1000 + solidPenetration * 5000 + len + corners.length * 0.08 + heightPenalty;
}

export interface WireRoutePlan {
  travelY: number;
  waypoints2D: Pt2D[];
  corners: THREE.Vector3[];
  filletRadius?: number;
  clearanceConflict?: boolean;
}

function setWireRouteBounds(bounds: THREE.Box3, plan: WireRoutePlan): THREE.Box3 {
  bounds.setFromPoints(plan.corners);
  // Fillets stay inside the corner bounds. A coincident endpoint pair can grow a short vertical stub.
  if (bounds.max.y - bounds.min.y <= 2e-4) bounds.max.y += MIN_WIRE_STUB_HEIGHT;
  return bounds;
}

export function buildWirePlanCurve(plan: WireRoutePlan, corners = plan.corners) {
  return buildFilletedPath(corners, plan.filletRadius ?? DEFAULT_FILLET_RADIUS);
}

interface WireCollisionSegment {
  from: THREE.Vector3;
  to: THREE.Vector3;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

const sampledPlans = new WeakMap<WireRoutePlan, { points: THREE.Vector3[]; segments?: WireCollisionSegment[] }>();

function getCollisionSegments(plan: WireRoutePlan): WireCollisionSegment[] {
  let sample = sampledPlans.get(plan);
  if (!sample) {
    sample = { points: sampleWirePath(buildWirePlanCurve(plan)) };
    sampledPlans.set(plan, sample);
  }
  if (sample.segments) return sample.segments;

  const { points } = sample;
  const segments: WireCollisionSegment[] = [];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const to = points[i];
    if (from.distanceToSquared(to) < 1e-8) continue;
    segments.push({
      from, to,
      minX: Math.min(from.x, to.x), maxX: Math.max(from.x, to.x),
      minY: Math.min(from.y, to.y), maxY: Math.max(from.y, to.y),
      minZ: Math.min(from.z, to.z), maxZ: Math.max(from.z, to.z)
    });
  }
  sample.segments = segments;
  return segments;
}

/**
 * Compute an obstacle-free, clean orthogonal 3D wire route between pA and pB:
 * - Same-layer direct solder wires stay flat (no unnecessary upward arch) and prefer routing cleanly around
 *   obstacles or at the lower pin's clearance height so wires never slice through switch/battery housings.
 * - Cross-layer flying wires travel cleanly in the open air gap between layers (above lower-layer obstacles
 *   and below upper-layer decks) and rise straight into the underside of upper pins.
 * - Breadboard Dupont wires keep their classic vertical exit clearance and hop neatly over tall parts when needed.
 */
export function computeWireRoutePlan(
  pA: THREE.Vector3,
  pB: THREE.Vector3,
  layer: number,
  underEntryHigh = false,
  directSolder = false,
  obstacles: WireObstacleBox[] = []
): WireRoutePlan {
  const isUnderCross = underEntryHigh && Math.abs(pA.y - pB.y) > 0.45;
  const lowY = Math.min(pA.y, pB.y);
  const highY = Math.max(pA.y, pB.y);
  const baseClearance = directSolder ? 0 : WIRE_BASE_CLEARANCE;
  const defaultTravelY = isUnderCross
    ? Math.min(highY - 0.12, lowY + baseClearance + layer * WIRE_LAYER_STEP)
    : highY + baseClearance + layer * WIRE_LAYER_STEP;

  const defaultPts2D = getDefaultWaypoints2D(pA, pB);

  // Fast path: no obstacles provided or default path is already 100% clear!
  if (obstacles.length === 0) {
    return {
      travelY: defaultTravelY,
      waypoints2D: defaultPts2D,
      corners: build3DCornersFrom2D(pA, pB, defaultTravelY, defaultPts2D)
    };
  }

  // Build prioritized candidate travelY heights
  const candidateHeights: { y: number; penalty: number }[] = [];
  const pushHeight = (y: number, penalty: number) => {
    if (!candidateHeights.some((h) => Math.abs(h.y - y) < 0.015)) {
      candidateHeights.push({ y, penalty });
    }
  };

  if (isUnderCross) {
    pushHeight(defaultTravelY, 0);
    // Check if any lower-layer obstacle sits underneath the upper pin or along the corridor —
    // if so, propose routing through the open inter-deck gap right above that obstacle!
    const upperPin = pA.y > pB.y ? pA : pB;
    let maxInterDeckObsY = -Infinity;
    for (const obs of obstacles) {
      if (obs.maxY < highY - 0.08 && obs.maxY > lowY - 0.05) {
        const underUpper =
          upperPin.x >= obs.minX - 0.12 &&
          upperPin.x <= obs.maxX + 0.12 &&
          upperPin.z >= obs.minZ - 0.12 &&
          upperPin.z <= obs.maxZ + 0.12;
        const inBBox =
          obs.maxX >= Math.min(pA.x, pB.x) - 0.12 &&
          obs.minX <= Math.max(pA.x, pB.x) + 0.12 &&
          obs.maxZ >= Math.min(pA.z, pB.z) - 0.12 &&
          obs.minZ <= Math.max(pA.z, pB.z) + 0.12;
        if (underUpper || inBBox) {
          maxInterDeckObsY = Math.max(maxInterDeckObsY, obs.maxY);
        }
      }
    }
    if (maxInterDeckObsY > -Infinity) {
      const gapY = Math.min(highY - 0.10, maxInterDeckObsY + 0.10 + layer * WIRE_LAYER_STEP);
      pushHeight(gapY, 0.12);
    }
  } else if (directSolder) {
    // Same-layer direct solder: try default highY first; if pins differ in height, also try lowY so the wire
    // can exit horizontally beneath low-profile switch/resistor bodies without piercing their side walls!
    pushHeight(defaultTravelY, 0);
    if (Math.abs(pA.y - pB.y) > 0.03) {
      pushHeight(lowY + layer * WIRE_LAYER_STEP, 0.05);
    }
  } else {
    pushHeight(defaultTravelY, 0);
  }

  // Generate clean 2D orthogonal candidate paths between horizontal start/end anchors (after any overhead escape)
  const build2DCandidates = (
    y: number,
    sA: THREE.Vector3,
    sB: THREE.Vector3,
    exitA: THREE.Vector3 | null,
    exitB: THREE.Vector3 | null
  ): Pt2D[][] => {
    const def2D = getDefaultWaypoints2D(sA, sB);
    const baseList: Pt2D[][] = [
      def2D,
      dedupePts2D([
        [sA.x, sA.z],
        [sB.x, sA.z],
        [sB.x, sB.z]
      ]),
      dedupePts2D([
        [sA.x, sA.z],
        [sA.x, sB.z],
        [sB.x, sB.z]
      ])
    ];

    // Check if any base candidate already clears obstacles cleanly
    const blockingBoxes: WireObstacleBox[] = [];
    const seenIds = new Set<string>();
    for (const cand of baseList) {
      const hits = collectHitObstacles(build3DCornersFrom2D(pA, pB, y, cand, exitA, exitB), obstacles, pA, pB, 0.036, 0.024, 0.06, exitA, exitB);
      if (hits.length === 0) return [cand];
      for (const h of hits) {
        if (!seenIds.has(h.uid)) {
          seenIds.add(h.uid);
          blockingBoxes.push(h);
        }
      }
    }

    const pushPerimeterDetours = (boxes: WireObstacleBox[], pad: number) => {
      if (boxes.length === 0) return;
      let bMinX = Infinity;
      let bMaxX = -Infinity;
      let bMinZ = Infinity;
      let bMaxZ = -Infinity;
      for (const b of boxes) {
        bMinX = Math.min(bMinX, b.minX);
        bMaxX = Math.max(bMaxX, b.maxX);
        bMinZ = Math.min(bMinZ, b.minZ);
        bMaxZ = Math.max(bMaxZ, b.maxZ);
      }
      baseList.push(
        dedupePts2D([
          [sA.x, sA.z],
          [sA.x, bMinZ - pad],
          [sB.x, bMinZ - pad],
          [sB.x, sB.z]
        ]),
        dedupePts2D([
          [sA.x, sA.z],
          [sA.x, bMaxZ + pad],
          [sB.x, bMaxZ + pad],
          [sB.x, sB.z]
        ]),
        dedupePts2D([
          [sA.x, sA.z],
          [bMinX - pad, sA.z],
          [bMinX - pad, sB.z],
          [sB.x, sB.z]
        ]),
        dedupePts2D([
          [sA.x, sA.z],
          [bMaxX + pad, sA.z],
          [bMaxX + pad, sB.z],
          [sB.x, sB.z]
        ])
      );
    };

    pushPerimeterDetours(blockingBoxes, 0.14);

    // One extra expansion pass in case a perimeter detour hits a second adjacent component (e.g. row of parts)
    const extraBoxes = [...blockingBoxes];
    const startIdx = 3;
    for (let k = startIdx; k < baseList.length; k++) {
      const hits = collectHitObstacles(build3DCornersFrom2D(pA, pB, y, baseList[k], exitA, exitB), obstacles, pA, pB, 0.036, 0.024, 0.06, exitA, exitB);
      if (hits.length === 0) return baseList;
      for (const h of hits) {
        if (!seenIds.has(h.uid)) {
          seenIds.add(h.uid);
          extraBoxes.push(h);
        }
      }
    }
    if (extraBoxes.length > blockingBoxes.length) {
      pushPerimeterDetours(extraBoxes, 0.14);
    }

    return baseList;
  };

  let bestPlan: WireRoutePlan | null = null;
  let bestScore = Infinity;
  let bestHits = Infinity;
  let maxHitObsTopY = -Infinity;
  let bestExits: [THREE.Vector3 | null, THREE.Vector3 | null] = [null, null];

  const evaluateHeight = (y: number, penalty: number) => {
    const exitA = findOverheadEscapePoint(pA, pB, y, obstacles);
    const exitB = findOverheadEscapePoint(pB, pA, y, obstacles);
    const sA = exitA ?? pA;
    const sB = exitB ?? pB;
    const cands = build2DCandidates(y, sA, sB, exitA, exitB);
    for (const pts2D of cands) {
      const corners = build3DCornersFrom2D(pA, pB, y, pts2D, exitA, exitB);
      const hits = collectHitObstacles(corners, obstacles, pA, pB, 0.036, 0.024, 0.06, exitA, exitB);
      for (const h of hits) {
        if (!h.isPin && (!isUnderCross || h.maxY < highY - 0.08)) {
          maxHitObsTopY = Math.max(maxHitObsTopY, h.maxY);
        }
      }
      const sc = pathScore(corners, hits, penalty);
      if (sc < bestScore) {
        bestScore = sc;
        bestHits = hits.length;
        bestPlan = { travelY: y, waypoints2D: pts2D, corners };
        bestExits = [exitA, exitB];
      }
    }
  };

  for (const h of candidateHeights) {
    evaluateHeight(h.y, h.penalty);
  }

  // Vertical hop-over fallback if horizontal routes still clip a tall component (e.g. tall cap/switch on breadboard)
  if (bestHits > 0 && maxHitObsTopY > -Infinity) {
    const overY = isUnderCross
      ? Math.min(highY - 0.08, maxHitObsTopY + 0.10 + layer * WIRE_LAYER_STEP)
      : maxHitObsTopY + 0.10 + layer * WIRE_LAYER_STEP;
    evaluateHeight(overY, 0.35);
    // Also try slightly higher in case another stacked component sits above the first
    if (bestHits > 0 && !isUnderCross) {
      evaluateHeight(maxHitObsTopY + 0.12 + (layer + 1) * WIRE_LAYER_STEP, 0.55);
    }
  }

  const plan: WireRoutePlan = bestPlan ?? {
    travelY: defaultTravelY,
    waypoints2D: defaultPts2D,
    corners: build3DCornersFrom2D(pA, pB, defaultTravelY, defaultPts2D)
  };
  if (bestHits > 0) {
    plan.clearanceConflict = true;
  } else if (plan.corners.length > 2) {
    for (const radius of [DEFAULT_FILLET_RADIUS, 0.035]) {
      const points = sampleWirePath(buildFilletedPath(plan.corners, radius));
      if (collectHitObstacles(points, obstacles, pA, pB, 0.036, 0.024, 0.06, ...bestExits).length === 0) {
        plan.filletRadius = radius;
        sampledPlans.set(plan, { points });
        return plan;
      }
    }
    plan.filletRadius = 0;
  }
  return plan;
}

/** True if wire A's horizontal path passes directly over one of wire B's actual vertical risers */
function wirePassesOverOtherRiser(
  segsA: Seg2D[],
  risersA: Pt2D[],
  risersB: Pt2D[],
  sharedEndpoints: Pt2D[]
): boolean {
  const riserThreshSq = RISER_CLEARANCE_XZ * RISER_CLEARANCE_XZ;
  for (const rb of risersB) {
    // Ignore if both wires legitimately share this exact riser column or wire endpoint
    if (sharedEndpoints.some((sp) => ptEq(rb, sp))) continue;
    if (risersA.some((ra) => ptEq(rb, ra))) continue;
    for (const [ax1, az1, ax2, az2] of segsA) {
      if (pointSegDistSq2D(rb[0], rb[1], ax1, az1, ax2, az2) < riserThreshSq) {
        return true;
      }
    }
  }
  return false;
}

/** Exact minimum distance between two 3D line segments (scalar math, zero Vector3 allocations!) */
function segmentSegmentDist3D(
  a1: THREE.Vector3,
  a2: THREE.Vector3,
  b1: THREE.Vector3,
  b2: THREE.Vector3
): number {
  const ux = a2.x - a1.x;
  const uy = a2.y - a1.y;
  const uz = a2.z - a1.z;
  const vx = b2.x - b1.x;
  const vy = b2.y - b1.y;
  const vz = b2.z - b1.z;
  const wx = a1.x - b1.x;
  const wy = a1.y - b1.y;
  const wz = a1.z - b1.z;

  const a = ux * ux + uy * uy + uz * uz;
  const b = ux * vx + uy * vy + uz * vz;
  const c = vx * vx + vy * vy + vz * vz;
  const d = ux * wx + uy * wy + uz * wz;
  const e = vx * wx + vy * wy + vz * wz;
  const D = a * c - b * b;
  const EPS = 1e-8;

  let sN: number;
  let sD = D;
  let tN: number;
  let tD = D;

  if (D < EPS) {
    sN = 0;
    sD = 1;
    tN = e;
    tD = c;
  } else {
    sN = b * e - c * d;
    tN = a * e - b * d;
    if (sN < 0) {
      sN = 0;
      tN = e;
      tD = c;
    } else if (sN > sD) {
      sN = sD;
      tN = e + b;
      tD = c;
    }
  }

  if (tN < 0) {
    tN = 0;
    if (-d < 0) sN = 0;
    else if (-d > a) sN = sD;
    else {
      sN = -d;
      sD = a;
    }
  } else if (tN > tD) {
    tN = tD;
    if (-d + b < 0) sN = 0;
    else if (-d + b > a) sN = sD;
    else {
      sN = -d + b;
      sD = a;
    }
  }

  const sc = Math.abs(sN) < EPS ? 0 : sN / sD;
  const tc = Math.abs(tN) < EPS ? 0 : tN / tD;
  const dx = wx + sc * ux - tc * vx;
  const dy = wy + sc * uy - tc * vy;
  const dz = wz + sc * uz - tc * vz;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Check if two full 3D wire polylines collide anywhere in 3D space (including vertical risers piercing
 * horizontal runs, overlapping parallel spans, or lifted wires hitting higher-elevation wires),
 * while allowing legitimate fan-out / shared vertical take-off columns at truly shared solder endpoints.
 */
function wirePlansCollide3D(
  planA: WireRoutePlan,
  endsA: [THREE.Vector3, THREE.Vector3],
  planB: WireRoutePlan,
  endsB: [THREE.Vector3, THREE.Vector3]
): boolean {
  const shared3D: THREE.Vector3[] = [];
  for (const ea of endsA) {
    for (const eb of endsB) {
      if (ea.distanceTo(eb) < 0.03) shared3D.push(ea);
    }
  }
  if (shared3D.length === 0) {
    const clearance = ROUTE_CLEARANCE_3D;
    const segmentsB = getCollisionSegments(planB);
    for (const a of getCollisionSegments(planA)) {
      for (const b of segmentsB) {
        if (a.maxY + clearance < b.minY || b.maxY + clearance < a.minY ||
            a.maxX + clearance < b.minX || b.maxX + clearance < a.minX ||
            a.maxZ + clearance < b.minZ || b.maxZ + clearance < a.minZ) continue;
        if (segmentSegmentDist3D(a.from, a.to, b.from, b.to) < clearance) return true;
      }
    }
    return false;
  }
  // Shared takeoffs are trimmed into a single solder post by the scene.
  const cornersA = planA.corners;
  const cornersB = planB.corners;
  const distinctTravelY = Math.abs(planA.travelY - planB.travelY) >= 0.055;
  const isVertical = (p1: THREE.Vector3, p2: THREE.Vector3) =>
    Math.hypot(p2.x - p1.x, p2.z - p1.z) < 1e-3 && Math.abs(p2.y - p1.y) > 1e-3;

  // Identify each wire's takeoff column (the XZ of the pin or its immediate eave-escape point) for shared pins
  const getSharedTakeoffCols = (corners: THREE.Vector3[]): THREE.Vector3[] => {
    const cols: THREE.Vector3[] = [];
    if (corners.length < 2) return cols;
    const first = corners[0];
    const last = corners[corners.length - 1];
    if (shared3D.some((s) => first.distanceTo(s) < 0.03)) {
      cols.push(first);
      if (corners.length > 2 && Math.abs(corners[1].y - first.y) < 0.01 && corners[1].distanceTo(first) < 0.45) {
        cols.push(corners[1]);
      }
    }
    if (shared3D.some((s) => last.distanceTo(s) < 0.03)) {
      cols.push(last);
      const prev = corners[corners.length - 2];
      if (corners.length > 2 && Math.abs(prev.y - last.y) < 0.01 && prev.distanceTo(last) < 0.45) {
        cols.push(prev);
      }
    }
    return cols;
  };
  const sharedColsA = getSharedTakeoffCols(cornersA);
  const sharedColsB = getSharedTakeoffCols(cornersB);

  const clearance = ROUTE_CLEARANCE_3D;
  for (let i = 0; i < cornersA.length - 1; i++) {
    const a1 = cornersA[i];
    const a2 = cornersA[i + 1];
    if (a1.distanceTo(a2) < 1e-4) continue;
    const vertA = isVertical(a1, a2);
    const touchesSharedPinA =
      (i === 0 && shared3D.some((s) => a1.distanceTo(s) < 0.03)) ||
      (i === cornersA.length - 2 && shared3D.some((s) => a2.distanceTo(s) < 0.03));

    for (let j = 0; j < cornersB.length - 1; j++) {
      const b1 = cornersB[j];
      const b2 = cornersB[j + 1];
      if (b1.distanceTo(b2) < 1e-4) continue;

      // Fast 3D AABB reject
      if (
        Math.max(a1.x, a2.x) + clearance < Math.min(b1.x, b2.x) ||
        Math.max(b1.x, b2.x) + clearance < Math.min(a1.x, a2.x) ||
        Math.max(a1.y, a2.y) + clearance < Math.min(b1.y, b2.y) ||
        Math.max(b1.y, b2.y) + clearance < Math.min(a1.y, a2.y) ||
        Math.max(a1.z, a2.z) + clearance < Math.min(b1.z, b2.z) ||
        Math.max(b1.z, b2.z) + clearance < Math.min(a1.z, a2.z)
      ) {
        continue;
      }

      const dist = segmentSegmentDist3D(a1, a2, b1, b2);
      if (dist >= clearance) continue;

      const vertB = isVertical(b1, b2);
      const touchesSharedPinB =
        (j === 0 && shared3D.some((s) => b1.distanceTo(s) < 0.03)) ||
        (j === cornersB.length - 2 && shared3D.some((s) => b2.distanceTo(s) < 0.03));

      // Allow vertical stacking on the shared pin / shared eave-escape takeoff column:
      // 1) Two wires sharing a vertical takeoff column (merged into one metallic busbar post!) never collide on the post itself.
      // 2) A wire's riser passing through another wire's takeoff elbow on that same column is valid when travel heights differ
      //    (or when both wires fan out cleanly in non-collinear directions from the same busbar junction).
      if ((vertA || vertB) && shared3D.length > 0) {
        const v1 = vertA ? a1 : b1;
        const h1 = vertA ? b1 : a1;
        const h2 = vertA ? b2 : a2;
        const onSharedCol =
          sharedColsA.some((c) => Math.hypot(v1.x - c.x, v1.z - c.z) < 0.035) &&
          sharedColsB.some((c) => Math.hypot(v1.x - c.x, v1.z - c.z) < 0.035);
        if (onSharedCol) {
          if (vertA && vertB) continue;
          const hEndsAtCol =
            Math.hypot(h1.x - v1.x, h1.z - v1.z) < 0.035 || Math.hypot(h2.x - v1.x, h2.z - v1.z) < 0.035;
          if (hEndsAtCol) continue;
        }
        // Also allow a higher wire's riser emerging from a shared pin's eave-escape point right above
        // a lower wire's immediate horizontal exit segment from that exact same shared pin
        if (distinctTravelY && (!vertA || !vertB)) {
          const hIsSharedPinExit = vertA ? touchesSharedPinB : touchesSharedPinA;
          const vOnOwnSharedEave = (vertA ? sharedColsA : sharedColsB).some(
            (c) => Math.hypot(v1.x - c.x, v1.z - c.z) < 0.035
          );
          if (hIsSharedPinExit && vOnOwnSharedEave) continue;
        }
      }

      // Allow two wires sharing a low overhanging pin S to share the short eave-escape stub out of S
      // as long as their main travel corridors are on strictly distinct layers!
      if (touchesSharedPinA && touchesSharedPinB && !vertA && !vertB && distinctTravelY) {
        const lenA = a1.distanceTo(a2);
        const lenB = b1.distanceTo(b2);
        if (Math.min(lenA, lenB) < 0.45) continue;
      }

      // Allow natural non-collinear (and 180° opposite inline) fan-out when BOTH segments terminate at the
      // SAME point on a shared pin or at the same elevation on a shared busbar takeoff column!
      let sharedJunctionA: 'start' | 'end' | null = null;
      let sharedJunctionB: 'start' | 'end' | null = null;

      if (!vertA && !vertB && sharedColsA.length > 0 && sharedColsB.length > 0) {
        const aEnds: ['start' | 'end', THREE.Vector3][] = [
          ['start', a1],
          ['end', a2]
        ];
        const bEnds: ['start' | 'end', THREE.Vector3][] = [
          ['start', b1],
          ['end', b2]
        ];
        outerCol: for (const [ak, pa] of aEnds) {
          for (const [bk, pb] of bEnds) {
            if (
              pa.distanceTo(pb) < 0.03 &&
              sharedColsA.some((c) => Math.hypot(pa.x - c.x, pa.z - c.z) < 0.035) &&
              sharedColsB.some((c) => Math.hypot(pa.x - c.x, pa.z - c.z) < 0.035)
            ) {
              sharedJunctionA = ak;
              sharedJunctionB = bk;
              break outerCol;
            }
          }
        }
      }
      if (!sharedJunctionA) {
        for (const s of shared3D) {
          const aMatch = a1.distanceTo(s) < 0.03 ? 'start' : a2.distanceTo(s) < 0.03 ? 'end' : null;
          const bMatch = b1.distanceTo(s) < 0.03 ? 'start' : b2.distanceTo(s) < 0.03 ? 'end' : null;
          if (aMatch && bMatch) {
            sharedJunctionA = aMatch;
            sharedJunctionB = bMatch;
            break;
          }
        }
      }
      if (sharedJunctionA && sharedJunctionB) {
        // Orient BOTH direction vectors strictly OUTWARD from the shared junction so:
        // - 0° same-direction overlap (dot ≈ +1.0 >= 0.96) is REJECTED (collision!)
        // - 90° orthogonal (dot ≈ 0) AND 180° opposite inline (dot ≈ -1.0 < 0.96) are ALLOWED!
        const ax = sharedJunctionA === 'start' ? a2.x - a1.x : a1.x - a2.x;
        const ay = sharedJunctionA === 'start' ? a2.y - a1.y : a1.y - a2.y;
        const az = sharedJunctionA === 'start' ? a2.z - a1.z : a1.z - a2.z;
        const bx = sharedJunctionB === 'start' ? b2.x - b1.x : b1.x - b2.x;
        const by = sharedJunctionB === 'start' ? b2.y - b1.y : b1.y - b2.y;
        const bz = sharedJunctionB === 'start' ? b2.z - b1.z : b1.z - b2.z;
        const lA = Math.hypot(ax, ay, az);
        const lB = Math.hypot(bx, by, bz);
        if (lA > 1e-4 && lB > 1e-4) {
          const outwardDot = (ax * bx + ay * by + az * bz) / (lA * lB);
          if (outwardDot < 0.96) continue;
        }
      }

      return true;
    }
  }
  return false;
}

function segmentsCollide2D(a: Seg2D, b: Seg2D, sharedWireEndpoints: Pt2D[]): boolean {
  const [ax1, az1, ax2, az2] = a;
  const [bx1, bz1, bx2, bz2] = b;

  // Only treat two segments as legitimately touching at a shared vertex if that vertex is a TRUE shared wire endpoint!
  let sharedSp: Pt2D | null = null;
  for (const sp of sharedWireEndpoints) {
    if (
      (ptEq([ax1, az1], sp) || ptEq([ax2, az2], sp)) &&
      (ptEq([bx1, bz1], sp) || ptEq([bx2, bz2], sp))
    ) {
      sharedSp = sp;
      break;
    }
  }
  if (sharedSp) {
    // Orient BOTH vectors strictly OUTWARD from the shared endpoint:
    // - Same direction (outwardDot > 0.96) -> collinear overlap (collision regardless of segment lengths!)
    // - Orthogonal or 180° opposite (outwardDot <= 0.96) -> clean fan-out (no collision!)
    const aStartsAtSp = ptEq([ax1, az1], sharedSp);
    const bStartsAtSp = ptEq([bx1, bz1], sharedSp);
    const vAx = aStartsAtSp ? ax2 - ax1 : ax1 - ax2;
    const vAz = aStartsAtSp ? az2 - az1 : az1 - az2;
    const vBx = bStartsAtSp ? bx2 - bx1 : bx1 - bx2;
    const vBz = bStartsAtSp ? bz2 - bz1 : bz1 - bz2;
    const lA = Math.hypot(vAx, vAz);
    const lB = Math.hypot(vBx, vBz);
    if (lA < 1e-4 || lB < 1e-4) return false;
    const outwardDot = (vAx * vBx + vAz * vBz) / (lA * lB);
    return outwardDot > 0.96;
  }

  // Proper 2D segment-segment intersection
  const ccw = (x1: number, z1: number, x2: number, z2: number, x3: number, z3: number) =>
    (z3 - z1) * (x2 - x1) > (z2 - z1) * (x3 - x1);
  if (
    ccw(ax1, az1, bx1, bz1, bx2, bz2) !== ccw(ax2, az2, bx1, bz1, bx2, bz2) &&
    ccw(ax1, az1, ax2, az2, bx1, bz1) !== ccw(ax1, az1, ax2, az2, bx2, bz2)
  ) {
    return true;
  }

  // Minimum horizontal clearance between non-intersecting wires (also catches T-junctions!)
  const threshSq = 0.075 * 0.075;
  return (
    pointSegDistSq2D(ax1, az1, bx1, bz1, bx2, bz2) < threshSq ||
    pointSegDistSq2D(ax2, az2, bx1, bz1, bx2, bz2) < threshSq ||
    pointSegDistSq2D(bx1, bz1, ax1, az1, ax2, az2) < threshSq ||
    pointSegDistSq2D(bx2, bz2, ax1, az1, ax2, az2) < threshSq
  );
}

function wiresConflict2D(
  segsA: Seg2D[],
  endsA: [Pt2D, Pt2D],
  segsB: Seg2D[],
  endsB: [Pt2D, Pt2D]
): boolean {
  const shared: Pt2D[] = [];
  for (const ea of endsA) {
    for (const eb of endsB) {
      if (ptEq(ea, eb)) shared.push(ea);
    }
  }
  for (const sa of segsA) {
    for (const sb of segsB) {
      if (segmentsCollide2D(sa, sb, shared)) return true;
    }
  }
  return false;
}

/**
 * Assign 3D-collision-free vertical layers to wires (using obstacle-aware 2D corridors when obstacles are supplied):
 * 1. Directed riser-clearance constraints: if wire A's horizontal bar passes directly over wire B's vertical
 *    plug riser, wire A MUST sit strictly higher than wire B (`layer(A) >= layer(B) + 1`).
 * 2. Undirected 2D crossing constraints: crossing horizontal paths at similar elevation cannot share the same layer.
 * 3. Tie-breaker: shortest wires get Layer 0 priority so short jumpers stay flat & low.
 */
function assignWireLayersInternal<T extends WireRoutingInput>(
  items: T[], obstacles: WireObstacleBox[] = []
): Map<T, { layer: number; plan: WireRoutePlan }> {
  const n = items.length;
  const entries = items.map((item, idx) => {
    const plan0 = computeWireRoutePlan(
      item.pA,
      item.pB,
      0,
      Boolean(item.underEntryHigh),
      Boolean(item.directSolder),
      obstacles
    );
    // True vertical riser XZ positions are the start/end of the horizontal travel corridor (waypoints2D),
    // which accounts for overhead eave-escape offsets (e.g. LED domes / switches)!
    const wp = plan0.waypoints2D;
    const risers: Pt2D[] = [];
    if (wp.length > 0 && plan0.travelY > item.pA.y + 0.025) {
      risers.push(wp[0]);
    }
    if (wp.length > 0 && plan0.travelY > item.pB.y + 0.025) {
      const lastPt = wp[wp.length - 1];
      if (!risers.some((r) => ptEq(r, lastPt))) risers.push(lastPt);
    }
    let minX = Math.min(item.pA.x, item.pB.x);
    let maxX = Math.max(item.pA.x, item.pB.x);
    let minZ = Math.min(item.pA.z, item.pB.z);
    let maxZ = Math.max(item.pA.z, item.pB.z);
    for (const [x, z] of wp) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    return {
      idx,
      item,
      plan0,
      baseTopY: plan0.travelY,
      span: Math.hypot(item.pA.x - item.pB.x, item.pA.z - item.pB.z),
      ends: [
        [item.pA.x, item.pA.z],
        [item.pB.x, item.pB.z]
      ] as [Pt2D, Pt2D],
      risers,
      segs: buildSegmentsFromPts2D(wp),
      minX, maxX, minZ, maxZ
    };
  });

  // Build conflict graph & directed "mustBeAbove" constraints using actual vertical riser positions!
  const conflicts: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const mustBeAbove: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const dependents: number[][] = Array.from({ length: n }, () => []);
  const inDegree = new Int32Array(n);

  for (let i = 0; i < n; i++) {
    const a = entries[i];
    for (let j = i + 1; j < n; j++) {
      const b = entries[j];
      if (a.maxX + RISER_CLEARANCE_XZ < b.minX || b.maxX + RISER_CLEARANCE_XZ < a.minX ||
          a.maxZ + RISER_CLEARANCE_XZ < b.minZ || b.maxZ + RISER_CLEARANCE_XZ < a.minZ) continue;
      // Wires sitting on well-separated vertical planes rarely collide at layer 0,
      // but still allow riser checks whenever a lower wire's vertical riser reaches near a higher wire!
      const sharedEnds: Pt2D[] = [];
      for (const ea of a.ends) {
        for (const eb of b.ends) {
          if (ptEq(ea, eb)) sharedEnds.push(ea);
        }
      }

      const aOverB = wirePassesOverOtherRiser(a.segs, a.risers, b.risers, sharedEnds);
      const bOverA = wirePassesOverOtherRiser(b.segs, b.risers, a.risers, sharedEnds);
      const closeY = Math.abs(a.baseTopY - b.baseTopY) <= 0.35;
      const cross =
        aOverB ||
        bOverA ||
        (closeY && wiresConflict2D(a.segs, a.ends, b.segs, b.ends));
      if (!cross) continue;

      conflicts[i].add(j);
      conflicts[j].add(i);

      if (aOverB && !bOverA) {
        mustBeAbove[i].add(j);
        dependents[j].push(i);
        inDegree[i]++;
      } else if (bOverA && !aOverB) {
        mustBeAbove[j].add(i);
        dependents[i].push(j);
        inDegree[j]++;
      }
    }
  }

  // Kahn's topological order with shortest-span priority
  const order: number[] = [];
  const remaining = new Set<number>(entries.map((e) => e.idx));
  while (remaining.size > 0) {
    let best = -1;
    let bestSpan = Infinity;
    for (const idx of remaining) {
      if (inDegree[idx] === 0 && entries[idx].span < bestSpan) {
        best = idx;
        bestSpan = entries[idx].span;
      }
    }
    if (best === -1) {
      for (const idx of remaining) {
        if (entries[idx].span < bestSpan) {
          best = idx;
          bestSpan = entries[idx].span;
        }
      }
    }
    remaining.delete(best);
    order.push(best);
    for (const dep of dependents[best]) {
      inDegree[dep] = Math.max(0, inDegree[dep] - 1);
    }
  }

  const assignedLayer = new Int32Array(n).fill(-1);
  const committedPlans: (WireRoutePlan | null)[] = Array(n).fill(null);
  const committedBounds: THREE.Box3[] = [];
  const candidateBounds = new THREE.Box3();
  const committedRiserObs: WireObstacleBox[] = [];

  for (const i of order) {
    let minLayer = 0;
    for (const lower of mustBeAbove[i]) {
      if (assignedLayer[lower] >= 0) {
        minLayer = Math.max(minLayer, assignedLayer[lower] + 1);
      }
    }
    const used = new Set<number>();
    for (const c of conflicts[i]) {
      if (assignedLayer[c] >= 0) used.add(assignedLayer[c]);
    }

    const it = entries[i].item;
    const lastLayer = getLastCandidateLayer(it);
    let chosenLayer = minLayer;
    let chosenPlan: WireRoutePlan | null = null;
    const obsWithRisers = committedRiserObs.length > 0 ? [...obstacles, ...committedRiserObs] : obstacles;

    let fallback: { layer: number; plan: WireRoutePlan } | undefined;
    for (let cand = Math.min(minLayer, lastLayer); cand <= lastLayer; cand++) {
      if (used.has(cand) && cand < lastLayer) continue;
      const candPlan =
        cand === 0 && committedRiserObs.length === 0
          ? entries[i].plan0
          : computeWireRoutePlan(
              it.pA,
              it.pB,
              cand,
              Boolean(it.underEntryHigh),
              Boolean(it.directSolder),
              obsWithRisers
            );

      if (!fallback || (fallback.plan.clearanceConflict && !candPlan.clearanceConflict)) {
        fallback = { layer: cand, plan: candPlan };
      }
      if (candPlan.clearanceConflict) continue;
      // Exact 3D verification against every already-committed wire (catches vertical-riser piercing,
      // elevated-layer collisions with higher planes, and repeated parallel wire overlaps!)
      setWireRouteBounds(candidateBounds, candPlan).expandByScalar(ROUTE_CLEARANCE_3D);
      let collides3D = false;
      for (let other = 0; other < n; other++) {
        const otherPlan = committedPlans[other];
        if (!otherPlan || !candidateBounds.intersectsBox(committedBounds[other])) continue;
        const oIt = entries[other].item;
        if (
          wirePlansCollide3D(
            candPlan,
            [it.pA, it.pB],
            otherPlan,
            [oIt.pA, oIt.pB]
          )
        ) {
          collides3D = true;
          break;
        }
      }
      if (!collides3D) {
        chosenLayer = cand;
        chosenPlan = candPlan;
        break;
      }
    }

    chosenLayer = chosenPlan ? chosenLayer : fallback?.layer ?? Math.min(minLayer, lastLayer);
    const finalPlan = chosenPlan ?? {
      ...(fallback?.plan ?? computeWireRoutePlan(
        it.pA, it.pB, chosenLayer, Boolean(it.underEntryHigh), Boolean(it.directSolder), obsWithRisers
      )),
      clearanceConflict: true
    };
    assignedLayer[i] = chosenLayer;
    committedPlans[i] = finalPlan;
    committedBounds[i] = setWireRouteBounds(new THREE.Box3(), finalPlan);

    // Register vertical riser segments of this committed wire as thin pin-like obstacles so later wires
    // naturally choose clean non-colliding 2D L-paths instead of piercing unrelated vertical risers!
    appendPlanRiserObstacles(committedRiserObs, finalPlan.corners, String(i));
  }

  const result = new Map<T, { layer: number; plan: WireRoutePlan }>();
  for (let i = 0; i < n; i++) {
    result.set(items[i], { layer: assignedLayer[i], plan: committedPlans[i]! });
  }
  return result;
}

/**
 * Full-circuit layer assignment returning BOTH layer numbers and precomputed WireRoutePlans
 * so callers don't compute every wire's route twice!
 */
export function assignWireLayersWithPlans<T extends WireRoutingInput>(
  items: T[], obstacles: WireObstacleBox[] = []
): Map<T, { layer: number; plan: WireRoutePlan }> {
  return assignWireLayersInternal(items, obstacles);
}

/** Backwards-compatible wrapper returning only layer index per wire */
export function assignWireLayers<T extends WireRoutingInput>(items: T[], obstacles: WireObstacleBox[] = []): Map<T, number> {
  const full = assignWireLayersInternal(items, obstacles);
  const out = new Map<T, number>();
  full.forEach((v, k) => out.set(k, v.layer));
  return out;
}

interface CommittedWirePlan {
  uid: string;
  pA: THREE.Vector3;
  pB: THREE.Vector3;
  plan: WireRoutePlan;
}

/** Prepare reusable collision data for live previews of a committed circuit. */
export function createPreviewWireRouter(
  committedWires: CommittedWirePlan[],
  obstacles: WireObstacleBox[] = []
) {
  const wires = committedWires.map((wire, i) => {
    const risers: WireObstacleBox[] = [];
    appendPlanRiserObstacles(risers, wire.plan.corners, `p${i}`);
    return { ...wire, bounds: setWireRouteBounds(new THREE.Box3(), wire.plan), risers };
  });
  const allObstacles = obstacles.concat(wires.flatMap((wire) => wire.risers));
  const candidateBounds = new THREE.Box3();
  let ignoredUid: string | null = null;
  let activeWires = wires;
  let activeObstacles = allObstacles;

  return (previewItem: WireRoutingInput, ignoreWireUid: string | null = null) => {
    if (ignoreWireUid !== ignoredUid) {
      ignoredUid = ignoreWireUid;
      const ignored = ignoreWireUid === null ? undefined : wires.find((wire) => wire.uid === ignoreWireUid);
      activeWires = ignored ? wires.filter((wire) => wire !== ignored) : wires;
      activeObstacles = ignored?.risers.length
        ? obstacles.concat(activeWires.flatMap((wire) => wire.risers))
        : allObstacles;
    }
    return assignPreviewWireLayer(previewItem, activeWires, activeObstacles, candidateBounds);
  };
}

function assignPreviewWireLayer(
  previewItem: WireRoutingInput,
  committedWires: (CommittedWirePlan & { bounds: THREE.Box3 })[],
  obstacles: WireObstacleBox[],
  candidateBounds: THREE.Box3
): { layer: number; plan: WireRoutePlan } {
  let firstDistinctTravel: { layer: number; plan: WireRoutePlan } | null = null;
  const lastLayer = getLastCandidateLayer(previewItem);
  for (let cand = 0; cand <= lastLayer; cand++) {
    const candPlan = computeWireRoutePlan(
      previewItem.pA,
      previewItem.pB,
      cand,
      Boolean(previewItem.underEntryHigh),
      Boolean(previewItem.directSolder),
      obstacles
    );
    if (candPlan.clearanceConflict) continue;
    setWireRouteBounds(candidateBounds, candPlan).expandByScalar(ROUTE_CLEARANCE_3D);
    let collides3D = false;
    let sharesTravelY = false;
    for (const cw of committedWires) {
      if (Math.abs(candPlan.travelY - cw.plan.travelY) < 0.04) sharesTravelY = true;
      if (!candidateBounds.intersectsBox(cw.bounds)) continue;
      if (
        wirePlansCollide3D(
          candPlan,
          [previewItem.pA, previewItem.pB],
          cw.plan,
          [cw.pA, cw.pB]
        )
      ) {
        collides3D = true;
        break;
      }
    }
    if (!collides3D) {
      return { layer: cand, plan: candPlan };
    }
    if (!firstDistinctTravel && !sharesTravelY) {
      firstDistinctTravel = { layer: cand, plan: candPlan };
    }
  }
  if (firstDistinctTravel) return {
    layer: firstDistinctTravel.layer,
    plan: { ...firstDistinctTravel.plan, clearanceConflict: true }
  };
  const fallback = computeWireRoutePlan(
    previewItem.pA,
    previewItem.pB,
    0,
    Boolean(previewItem.underEntryHigh),
    Boolean(previewItem.directSolder),
    obstacles
  );
  return { layer: 0, plan: { ...fallback, clearanceConflict: true } };
}

/** Build a smooth orthogonal-with-fillets 3D CurvePath, deduplicating identical consecutive corners */
export function buildFilletedPath(corners: THREE.Vector3[], r = DEFAULT_FILLET_RADIUS): THREE.CurvePath<THREE.Vector3> {
  const path = new THREE.CurvePath<THREE.Vector3>();
  const pts: THREE.Vector3[] = [];
  for (const c of corners) {
    if (pts.length === 0 || pts[pts.length - 1].distanceTo(c) > 1e-4) {
      pts.push(c);
    }
  }
  if (pts.length < 2) {
    // Safe fallback for degenerate zero-length / same-pin wires so TubeGeometry & getPointAt never crash
    const base = pts[0] ? pts[0].clone() : new THREE.Vector3();
    path.add(new THREE.LineCurve3(base, base.clone().add(new THREE.Vector3(0, MIN_WIRE_STUB_HEIGHT, 0))));
    return path;
  }

  let cur = pts[0].clone();
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const p = pts[i];
    const next = pts[i + 1];
    const vIn = new THREE.Vector3().subVectors(p, prev);
    const vOut = new THREE.Vector3().subVectors(next, p);
    const lIn = vIn.length();
    const lOut = vOut.length();
    if (lIn < 1e-4 || lOut < 1e-4) continue;
    vIn.divideScalar(lIn);
    vOut.divideScalar(lOut);
    if (vIn.dot(vOut) > 0.9999) continue;
    const rad = Math.min(r, lIn * 0.4, lOut * 0.4);
    const a = p.clone().addScaledVector(vIn, -rad);
    const b = p.clone().addScaledVector(vOut, rad);
    if (cur.distanceTo(a) > 1e-4) path.add(new THREE.LineCurve3(cur, a));
    if (rad > 1e-4) path.add(new THREE.QuadraticBezierCurve3(a, p.clone(), b));
    cur = b;
  }
  const last = pts[pts.length - 1];
  if (cur.distanceTo(last) > 1e-4) path.add(new THREE.LineCurve3(cur, last.clone()));
  if (path.curves.length === 0) {
    const base = pts[0].clone();
    path.add(new THREE.LineCurve3(base, base.clone().add(new THREE.Vector3(0, MIN_WIRE_STUB_HEIGHT, 0))));
  }
  return path;
}
