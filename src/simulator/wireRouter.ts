import * as THREE from 'three';

export const WIRE_BASE_CLEARANCE = 0.24;
export const WIRE_LAYER_STEP = 0.085;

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
  padY: number,
  pinA: THREE.Vector3,
  pinB: THREE.Vector3
): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const minX = box.minX - padXZ;
  const maxX = box.maxX + padXZ;
  const minY = box.minY - padY;
  const maxY = box.maxY + padY;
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
    const blocksUpward = box.minY > pin.y - 0.01 && box.minY < travelY + 0.025 && box.maxY > pin.y + 0.03;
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
      const pXZ = box.isPin ? 0.026 : 0.032;
      const pY = box.isPin ? 0.015 : 0.022;
      if (
        segmentIntersectsBox3D(pin, cand, box, pXZ, pY, pin, toward) ||
        segmentIntersectsBox3D(cand, riserTop, box, pXZ, pY, pin, toward)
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

function collectHitObstacles(
  corners: THREE.Vector3[],
  obstacles: WireObstacleBox[],
  pA: THREE.Vector3,
  pB: THREE.Vector3,
  padXZ = 0.032,
  padY = 0.022
): WireObstacleBox[] {
  const hits: WireObstacleBox[] = [];
  if (obstacles.length === 0) return hits;
  for (const box of obstacles) {
    const pXZ = box.isPin ? 0.026 : padXZ;
    const pY = box.isPin ? 0.015 : padY;
    for (let i = 0; i < corners.length - 1; i++) {
      if (segmentIntersectsBox3D(corners[i], corners[i + 1], box, pXZ, pY, pA, pB)) {
        hits.push(box);
        break;
      }
    }
  }
  return hits;
}

function pathScore(corners: THREE.Vector3[], hitCount: number, heightPenalty: number): number {
  let len = 0;
  for (let i = 0; i < corners.length - 1; i++) {
    len += corners[i].distanceTo(corners[i + 1]);
  }
  return hitCount * 1000 + len + corners.length * 0.08 + heightPenalty;
}

export interface WireRoutePlan {
  travelY: number;
  waypoints2D: Pt2D[];
  corners: THREE.Vector3[];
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
      const hits = collectHitObstacles(build3DCornersFrom2D(pA, pB, y, cand, exitA, exitB), obstacles, pA, pB);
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
      const hits = collectHitObstacles(build3DCornersFrom2D(pA, pB, y, baseList[k], exitA, exitB), obstacles, pA, pB);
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

  const evaluateHeight = (y: number, penalty: number) => {
    const exitA = findOverheadEscapePoint(pA, pB, y, obstacles);
    const exitB = findOverheadEscapePoint(pB, pA, y, obstacles);
    const sA = exitA ?? pA;
    const sB = exitB ?? pB;
    const cands = build2DCandidates(y, sA, sB, exitA, exitB);
    for (const pts2D of cands) {
      const corners = build3DCornersFrom2D(pA, pB, y, pts2D, exitA, exitB);
      const hits = collectHitObstacles(corners, obstacles, pA, pB);
      for (const h of hits) {
        if (!h.isPin && (!isUnderCross || h.maxY < highY - 0.08)) {
          maxHitObsTopY = Math.max(maxHitObsTopY, h.maxY);
        }
      }
      const sc = pathScore(corners, hits.length, penalty);
      if (sc < bestScore) {
        bestScore = sc;
        bestHits = hits.length;
        bestPlan = { travelY: y, waypoints2D: pts2D, corners };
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

  return (
    bestPlan ?? {
      travelY: defaultTravelY,
      waypoints2D: defaultPts2D,
      corners: build3DCornersFrom2D(pA, pB, defaultTravelY, defaultPts2D)
    }
  );
}

/** True if wire A's horizontal path passes directly over one of wire B's vertical plug risers (non-shared endpoint) */
function wirePassesOverOtherRiser(
  segsA: Seg2D[],
  endsA: [Pt2D, Pt2D],
  endsB: [Pt2D, Pt2D]
): boolean {
  const riserThreshSq = 0.08 * 0.08;
  for (const epB of endsB) {
    // Ignore if both wires genuinely share this exact endpoint (e.g. same free desk pin)
    if (ptEq(epB, endsA[0]) || ptEq(epB, endsA[1])) continue;
    for (const [ax1, az1, ax2, az2] of segsA) {
      if (pointSegDistSq2D(epB[0], epB[1], ax1, az1, ax2, az2) < riserThreshSq) {
        return true;
      }
    }
  }
  return false;
}

function segmentsCollide2D(a: Seg2D, b: Seg2D, sharedWireEndpoints: Pt2D[]): boolean {
  const [ax1, az1, ax2, az2] = a;
  const [bx1, bz1, bx2, bz2] = b;

  // Only treat two segments as legitimately touching at a shared vertex if that vertex is a TRUE shared wire endpoint!
  const touchesAtShared = sharedWireEndpoints.some(
    (sp) =>
      (ptEq([ax1, az1], sp) || ptEq([ax2, az2], sp)) &&
      (ptEq([bx1, bz1], sp) || ptEq([bx2, bz2], sp))
  );
  if (touchesAtShared) {
    const vAx = ax2 - ax1;
    const vAz = az2 - az1;
    const lA = Math.hypot(vAx, vAz);
    const vBx = bx2 - bx1;
    const vBz = bz2 - bz1;
    const lB = Math.hypot(vBx, vBz);
    if (lA < 1e-4 || lB < 1e-4) return false;
    const dot = (vAx * vBx + vAz * vBz) / (lA * lB);
    if (Math.abs(dot) > 0.98) {
      const mx = (ax1 + ax2) * 0.5;
      const mz = (az1 + az2) * 0.5;
      return pointSegDistSq2D(mx, mz, bx1, bz1, bx2, bz2) < 0.06 * 0.06;
    }
    return false;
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
export function assignWireLayers<
  T extends { pA: THREE.Vector3; pB: THREE.Vector3; underEntryHigh?: boolean; directSolder?: boolean }
>(items: T[], obstacles: WireObstacleBox[] = []): Map<T, number> {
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
    return {
      idx,
      item,
      baseTopY: plan0.travelY,
      span: Math.hypot(item.pA.x - item.pB.x, item.pA.z - item.pB.z),
      ends: [
        [item.pA.x, item.pA.z],
        [item.pB.x, item.pB.z]
      ] as [Pt2D, Pt2D],
      segs: buildSegmentsFromPts2D(plan0.waypoints2D)
    };
  });

  // Build conflict graph & directed "mustBeAbove" constraints
  const conflicts: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const mustBeAbove: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const dependents: number[][] = Array.from({ length: n }, () => []);
  const inDegree = new Int32Array(n);

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // Wires sitting on well-separated vertical planes never collide horizontally!
      if (Math.abs(entries[i].baseTopY - entries[j].baseTopY) > 0.35) continue;

      const aOverB = wirePassesOverOtherRiser(entries[i].segs, entries[i].ends, entries[j].ends);
      const bOverA = wirePassesOverOtherRiser(entries[j].segs, entries[j].ends, entries[i].ends);
      const cross = aOverB || bOverA || wiresConflict2D(entries[i].segs, entries[i].ends, entries[j].segs, entries[j].ends);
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
    let layer = minLayer;
    while (used.has(layer) && layer < 12) layer++;
    assignedLayer[i] = layer;
  }

  const result = new Map<T, number>();
  for (let i = 0; i < n; i++) {
    result.set(items[i], assignedLayer[i]);
  }
  return result;
}

/** Build a smooth orthogonal-with-fillets 3D CurvePath, deduplicating identical consecutive corners */
export function buildFilletedPath(corners: THREE.Vector3[], r = 0.08): THREE.CurvePath<THREE.Vector3> {
  const path = new THREE.CurvePath<THREE.Vector3>();
  const pts: THREE.Vector3[] = [];
  for (const c of corners) {
    if (pts.length === 0 || pts[pts.length - 1].distanceTo(c) > 1e-4) {
      pts.push(c);
    }
  }
  if (pts.length < 2) return path;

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
    const rad = Math.min(r, lIn * 0.4, lOut * 0.4);
    const a = p.clone().addScaledVector(vIn.normalize(), -rad);
    const b = p.clone().addScaledVector(vOut.normalize(), rad);
    if (cur.distanceTo(a) > 1e-4) path.add(new THREE.LineCurve3(cur, a));
    path.add(new THREE.QuadraticBezierCurve3(a, p.clone(), b));
    cur = b;
  }
  const last = pts[pts.length - 1];
  if (cur.distanceTo(last) > 1e-4) path.add(new THREE.LineCurve3(cur, last.clone()));
  return path;
}

/**
 * Single canonical obstacle-aware orthogonal wire curve builder shared by live previews and committed wires.
 */
export function buildOrthogonalWireCurve(
  pA: THREE.Vector3,
  pB: THREE.Vector3,
  layer: number,
  filletR = 0.09,
  underEntryHigh = false,
  directSolder = false,
  obstacles: WireObstacleBox[] = []
): THREE.CurvePath<THREE.Vector3> {
  const plan = computeWireRoutePlan(pA, pB, layer, underEntryHigh, directSolder, obstacles);
  return buildFilletedPath(plan.corners, filletR);
}
