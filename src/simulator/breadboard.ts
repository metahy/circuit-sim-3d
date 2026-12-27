import { getCatalogItem, getPinWorldXZ, PITCH, rotateGridOffset } from './catalog';
import { SimComponentInstance, SimWireInstance } from './types';

/** Single source of truth for pin/hole snapping across 3D scene, UI & MNA solver */
export const HOLE_SNAP_RADIUS = PITCH * 0.45;

export interface BreadboardHoleDef {
  holeId: string;
  /** Integer grid coordinates relative to breadboard center */
  gx: number;
  gz: number;
  /** Internal copper bus identifier — all holes with same busId are electrically shorted */
  busId: string;
  group: 'rail-top-pos' | 'rail-top-neg' | 'strip-top' | 'strip-bot' | 'rail-bot-pos' | 'rail-bot-neg';
}

export const BREADBOARD_TOP_Y = 0.28;

export interface BreadboardSpec {
  modelId: string;
  cols: number;
  railBlocks: number;
  holes: BreadboardHoleDef[];
  holeMap: Map<string, BreadboardHoleDef>;
  gridMap: Map<string, BreadboardHoleDef>;
  /** Flat dense 2D lookup table indexed by (gx - minGx) * spanZ + (gz - minGz) for zero-alloc O(1) snapping */
  gridTable: (BreadboardHoleDef | undefined)[];
  spanZ: number;
  busToHoles: Map<string, BreadboardHoleDef[]>;
  minGx: number;
  maxGx: number;
  minGz: number;
  maxGz: number;
}

/**
 * Generate a standard 2.54mm breadboard hole matrix:
 * - 400-hole half-size (MB-102 half): 30 columns (gx -14..+15) + 4 rails × 25 holes (5 blocks of 5)
 * - 830-hole full-size (MB-102 full): 63 columns (gx -31..+31) + 4 rails × 50 holes (10 blocks of 5)
 */
function buildBreadboardSpec(modelId: string, cols: number, railBlocks: number): BreadboardSpec {
  const holes: BreadboardHoleDef[] = [];
  const railConfigs: { gz: number; prefix: string; group: BreadboardHoleDef['group'] }[] = [
    { gz: -9, prefix: 'TP', group: 'rail-top-pos' },
    { gz: -8, prefix: 'TN', group: 'rail-top-neg' },
    { gz: 7, prefix: 'BP', group: 'rail-bot-pos' },
    { gz: 8, prefix: 'BN', group: 'rail-bot-neg' }
  ];

  const is830 = cols >= 60;
  for (const rc of railConfigs) {
    let idx = 1;
    for (let block = 0; block < railBlocks; block++) {
      const startGx = is830
        ? block < 5
          ? -29 + block * 6
          : 1 + (block - 5) * 6
        : -14 + block * 6;
      for (let k = 0; k < 5; k++) {
        const gx = startGx + k;
        holes.push({
          holeId: `${rc.prefix}${idx}`,
          gx,
          gz: rc.gz,
          busId: `bus:${rc.prefix}`,
          group: rc.group
        });
        idx++;
      }
    }
  }

  const topRows = ['A', 'B', 'C', 'D', 'E'];
  const botRows = ['F', 'G', 'H', 'I', 'J'];
  const colOrigin = is830 ? -32 : -15; // 830: col 1..63 -> gx -31..+31; 400: col 1..30 -> gx -14..+15

  for (let col = 1; col <= cols; col++) {
    const gx = colOrigin + col;
    topRows.forEach((rowLetter, rIdx) => {
      holes.push({
        holeId: `${rowLetter}${col}`,
        gx,
        gz: -6 + rIdx,
        busId: `bus:TOP_${col}`,
        group: 'strip-top'
      });
    });
    botRows.forEach((rowLetter, rIdx) => {
      holes.push({
        holeId: `${rowLetter}${col}`,
        gx,
        gz: 1 + rIdx,
        busId: `bus:BOT_${col}`,
        group: 'strip-bot'
      });
    });
  }

  const holeMap = new Map<string, BreadboardHoleDef>(holes.map((h) => [h.holeId, h]));
  const gridMap = new Map<string, BreadboardHoleDef>(holes.map((h) => [`${h.gx},${h.gz}`, h]));
  const busToHoles = new Map<string, BreadboardHoleDef[]>();
  let minGx = Infinity;
  let maxGx = -Infinity;
  let minGz = Infinity;
  let maxGz = -Infinity;
  for (const h of holes) {
    const list = busToHoles.get(h.busId) ?? [];
    list.push(h);
    busToHoles.set(h.busId, list);
    if (h.gx < minGx) minGx = h.gx;
    if (h.gx > maxGx) maxGx = h.gx;
    if (h.gz < minGz) minGz = h.gz;
    if (h.gz > maxGz) maxGz = h.gz;
  }

  const spanX = maxGx - minGx + 1;
  const spanZ = maxGz - minGz + 1;
  const gridTable: (BreadboardHoleDef | undefined)[] = new Array(spanX * spanZ);
  for (const h of holes) {
    gridTable[(h.gx - minGx) * spanZ + (h.gz - minGz)] = h;
  }

  return { modelId, cols, railBlocks, holes, holeMap, gridMap, gridTable, spanZ, busToHoles, minGx, maxGx, minGz, maxGz };
}

const BREADBOARD_SPEC_400: BreadboardSpec = buildBreadboardSpec('breadboard-400', 30, 5);
const BREADBOARD_SPEC_830: BreadboardSpec = buildBreadboardSpec('breadboard-830', 63, 10);

const BREADBOARD_SPEC_REGISTRY = new Map<string, BreadboardSpec>([
  ['breadboard-400', BREADBOARD_SPEC_400],
  ['breadboard-830', BREADBOARD_SPEC_830]
]);

export function getBreadboardSpec(modelId = 'breadboard-400'): BreadboardSpec {
  return BREADBOARD_SPEC_REGISTRY.get(modelId) ?? BREADBOARD_SPEC_400;
}

export function getBoardHoleDef(boardModelId: string, holeId: string): BreadboardHoleDef | undefined {
  return getBreadboardSpec(boardModelId).holeMap.get(holeId);
}

export function getBusHolesForHole(holeId: string, boardModelId = 'breadboard-400'): BreadboardHoleDef[] {
  const bSpec = getBreadboardSpec(boardModelId);
  const def = bSpec.holeMap.get(holeId);
  if (!def) return [];
  return bSpec.busToHoles.get(def.busId) ?? [];
}

export function getHoleWorldPos(
  board: SimComponentInstance,
  holeId: string
): { x: number; y: number; z: number } | null {
  const def = getBoardHoleDef(board.modelId, holeId);
  if (!def) return null;
  const [rx, rz] = rotateGridOffset(def.gx, def.gz, board.rotQuarter);
  return {
    x: board.x + rx * PITCH,
    y: (board.y ?? 0) + BREADBOARD_TOP_Y,
    z: board.z + rz * PITCH
  };
}

/** True when a component at base elevation compY is on the same layer as the breadboard */
export function isCompOnBoardLayer(compY: number, board: SimComponentInstance): boolean {
  const by = board.y ?? 0;
  return Math.abs(compY - by) <= 0.12 || Math.abs(compY - (by + BREADBOARD_TOP_Y)) <= 0.12;
}

/**
 * Find the closest breadboard hole within maxDist world units of (wx, wz).
 * Uses O(1) inverse-rotation grid lookup instead of scanning all 400 holes.
 * If compY is provided, ONLY considers breadboards on the same vertical layer so Layer-2 parts
 * floating above a Layer-1 breadboard never falsely plug into or short with Layer-1 holes!
 */
export function findNearestBoardHole(
  boards: SimComponentInstance[],
  wx: number,
  wz: number,
  maxDist = HOLE_SNAP_RADIUS,
  compY?: number
): { boardUid: string; hole: BreadboardHoleDef; x: number; y: number; z: number; dist: number } | null {
  let best: {
    boardUid: string;
    hole: BreadboardHoleDef;
    x: number;
    y: number;
    z: number;
    dist: number;
  } | null = null;

  const fastSingleCell = maxDist <= PITCH * 0.5;
  const rGrid = fastSingleCell ? 0 : Math.ceil(maxDist / PITCH) + 1;

  for (const board of boards) {
    if (compY !== undefined && !isCompOnBoardLayer(compY, board)) continue;
    const bSpec = getBreadboardSpec(board.modelId);
    const dx = wx - board.x;
    const dz = wz - board.z;
    // Transform world delta into breadboard local grid coordinates (inverse of rotateGridOffset)
    const [lx, lz] = rotateGridOffset(dx, dz, -board.rotQuarter);
    const gxF = lx / PITCH;
    const gzF = lz / PITCH;

    const topY = (board.y ?? 0) + BREADBOARD_TOP_Y;
    if (fastSingleCell) {
      const gx = Math.round(gxF);
      const gz = Math.round(gzF);
      if (gx < bSpec.minGx || gx > bSpec.maxGx || gz < bSpec.minGz || gz > bSpec.maxGz) continue;
      const h = bSpec.gridTable[(gx - bSpec.minGx) * bSpec.spanZ + (gz - bSpec.minGz)];
      if (!h) continue;
      const d = Math.hypot((gxF - gx) * PITCH, (gzF - gz) * PITCH);
      if (d <= maxDist && (!best || d < best.dist)) {
        const [rx, rz] = rotateGridOffset(h.gx, h.gz, board.rotQuarter);
        best = { boardUid: board.uid, hole: h, x: board.x + rx * PITCH, y: topY, z: board.z + rz * PITCH, dist: d };
      }
      continue;
    }

    const minGx = Math.max(bSpec.minGx, Math.floor(gxF - rGrid));
    const maxGx = Math.min(bSpec.maxGx, Math.ceil(gxF + rGrid));
    if (minGx > maxGx) continue;
    const minGz = Math.max(bSpec.minGz, Math.floor(gzF - rGrid));
    const maxGz = Math.min(bSpec.maxGz, Math.ceil(gzF + rGrid));
    if (minGz > maxGz) continue;

    for (let gx = minGx; gx <= maxGx; gx++) {
      const rowOff = (gx - bSpec.minGx) * bSpec.spanZ;
      for (let gz = minGz; gz <= maxGz; gz++) {
        const h = bSpec.gridTable[rowOff + (gz - bSpec.minGz)];
        if (!h) continue;
        const d = Math.hypot((gxF - gx) * PITCH, (gzF - gz) * PITCH);
        if (d <= maxDist && (!best || d < best.dist)) {
          const [rx, rz] = rotateGridOffset(h.gx, h.gz, board.rotQuarter);
          best = {
            boardUid: board.uid,
            hole: h,
            x: board.x + rx * PITCH,
            y: topY,
            z: board.z + rz * PITCH,
            dist: d
          };
        }
      }
    }
  }
  return best;
}

/** True when a world (wx, wz) point lies over a same-layer breadboard's physical plastic body */
export function findBreadboardAtXZ(
  boards: SimComponentInstance[],
  wx: number,
  wz: number,
  compY?: number
): { board: SimComponentInstance; topY: number } | null {
  for (const board of boards) {
    if (compY !== undefined && !isCompOnBoardLayer(compY, board)) continue;
    const bSpec = getCatalogItem(board.modelId);
    const [localX, localZ] = rotateGridOffset(wx - board.x, wz - board.z, -board.rotQuarter);
    if (
      Math.abs(localX - (bSpec.bodyCenter?.x ?? 0)) <= bSpec.size.w * 0.5 &&
      Math.abs(localZ - (bSpec.bodyCenter?.z ?? 0)) <= bSpec.size.d * 0.5
    ) {
      return { board, topY: (board.y ?? 0) + BREADBOARD_TOP_Y };
    }
  }
  return null;
}

/** True only when at least one pin of the component is plugged into an actual same-layer breadboard hole */
export function hasPinPluggedOnBoard(
  comp: SimComponentInstance,
  boards: SimComponentInstance[]
): boolean {
  const spec = getCatalogItem(comp.modelId);
  if (spec.kind === 'breadboard' || spec.pins.length === 0 || boards.length === 0) return false;
  const rawY = comp.y ?? 0;
  for (const p of spec.pins) {
    const wp = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, p.gx, p.gz);
    if (findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, rawY)) return true;
  }
  return false;
}

/**
 * Compute the actual rendered base Y of a component:
 * - Seated on breadboard top whenever any pin plugs into a hole OR overlaps a same-layer breadboard body
 *   (prevents components from sinking/clipping into breadboard plastic over holeless gaps/troughs!),
 * - Also prevents pinless parts from sinking inside a same-layer breadboard when dragged across it.
 */
export function resolveComponentBaseY(
  comp: SimComponentInstance,
  boards: SimComponentInstance[]
): number {
  const rawY = comp.y ?? 0;
  const spec = getCatalogItem(comp.modelId);
  if (spec.kind === 'breadboard' || spec.kind === 'chassis' || spec.kind === 'deck' || boards.length === 0) {
    return rawY;
  }

  let fallbackTopY: number | null = null;
  for (const p of spec.pins) {
    const wp = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, p.gx, p.gz);
    const hit = findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, rawY);
    if (hit) return hit.y;
    if (fallbackTopY === null) {
      const overBoard = findBreadboardAtXZ(boards, wp.x, wp.z, rawY);
      if (overBoard) fallbackTopY = overBoard.topY;
    }
  }
  if (fallbackTopY !== null) return fallbackTopY;

  const [rbx, rbz] = spec.bodyCenter
    ? rotateGridOffset(spec.bodyCenter.x, spec.bodyCenter.z, comp.rotQuarter)
    : [0, 0];
  const centerOver = findBreadboardAtXZ(boards, comp.x + rbx, comp.z + rbz, rawY);
  if (centerOver) return centerOver.topY;

  return rawY;
}

/**
 * Compute the set of physically occupied breadboard holes (`${boardUid}:${holeId}`).
 * Includes both component pins plugged into breadboard holes and existing Dupont wire ends.
 */
export function getOccupiedBreadboardHoles(
  components: SimComponentInstance[],
  wires: SimWireInstance[],
  ignoreWireEnd?: { wireUid: string; end: 'from' | 'to' },
  ignoreCompUid?: string
): Map<string, string> {
  const occupied = new Map<string, string>();
  const boards = components.filter((c) => getCatalogItem(c.modelId).kind === 'breadboard');

  for (const comp of components) {
    if (ignoreCompUid && comp.uid === ignoreCompUid) continue;
    const spec = getCatalogItem(comp.modelId);
    if (spec.kind === 'breadboard') continue;
    const cy = comp.y ?? 0;
    for (const pin of spec.pins) {
      const wp = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, pin.gx, pin.gz);
      const hit = findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, cy);
      if (hit) {
        occupied.set(`${hit.boardUid}:${hit.hole.holeId}`, `${spec.shortName} · ${pin.name.split(' ')[0]}`);
      }
    }
  }

  for (const w of wires) {
    for (const end of ['from', 'to'] as const) {
      if (ignoreWireEnd && ignoreWireEnd.wireUid === w.uid && ignoreWireEnd.end === end) continue;
      const ep = w[end];
      if (ep.type === 'hole') {
        occupied.set(`${ep.boardUid}:${ep.holeId}`, '已有杜邦插头');
      }
    }
  }

  return occupied;
}
