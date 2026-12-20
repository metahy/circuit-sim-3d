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

/**
 * Build standard 400-hole breadboard hole map:
 * - 30 columns (gx from -14 to +15, col 1..30)
 * - Top power rails: gz = -8 (rail+ red), gz = -7 (rail- blue) — 25 holes (5 groups of 5, skipping every 6th)
 * - Upper main strips A-E: gz = -5, -4, -3, -2, -1 (each column's 5 holes shorted together!)
 * - Center DIP channel: gz = 0 (empty gap, 0.28 spacing lets DIP chips span cleanly across!)
 * - Lower main strips F-J: gz = +1, +2, +3, +4, +5 (each column's 5 holes shorted together!)
 * - Bottom power rails: gz = +7 (rail+ red), gz = +8 (rail- blue)
 */
function generate400HoleDefs(): BreadboardHoleDef[] {
  const holes: BreadboardHoleDef[] = [];

  // Power rails (5 blocks of 5 holes = 25 holes per rail, all 25 shorted on same rail bus)
  const railConfigs: { gz: number; prefix: string; group: BreadboardHoleDef['group'] }[] = [
    { gz: -8, prefix: 'TP', group: 'rail-top-pos' },
    { gz: -7, prefix: 'TN', group: 'rail-top-neg' },
    { gz: 7, prefix: 'BP', group: 'rail-bot-pos' },
    { gz: 8, prefix: 'BN', group: 'rail-bot-neg' }
  ];

  for (const rc of railConfigs) {
    let idx = 1;
    for (let block = 0; block < 5; block++) {
      const startGx = -14 + block * 6;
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

  // Main 30 columns × (A..E on top, F..J on bottom) = 300 holes
  const topRows = ['A', 'B', 'C', 'D', 'E'];
  const botRows = ['F', 'G', 'H', 'I', 'J'];

  for (let col = 1; col <= 30; col++) {
    const gx = -15 + col; // -14 .. +15
    topRows.forEach((rowLetter, rIdx) => {
      holes.push({
        holeId: `${rowLetter}${col}`,
        gx,
        gz: -5 + rIdx, // -5..-1
        busId: `bus:TOP_${col}`,
        group: 'strip-top'
      });
    });
    botRows.forEach((rowLetter, rIdx) => {
      holes.push({
        holeId: `${rowLetter}${col}`,
        gx,
        gz: 1 + rIdx, // +1..+5
        busId: `bus:BOT_${col}`,
        group: 'strip-bot'
      });
    });
  }

  return holes;
}

export const BREADBOARD_400_HOLES: BreadboardHoleDef[] = generate400HoleDefs();
export const BREADBOARD_HOLE_MAP = new Map<string, BreadboardHoleDef>(
  BREADBOARD_400_HOLES.map((h) => [h.holeId, h])
);
const BREADBOARD_GRID_MAP = new Map<string, BreadboardHoleDef>(
  BREADBOARD_400_HOLES.map((h) => [`${h.gx},${h.gz}`, h])
);
const BOARD_MIN_GX = -14;
const BOARD_MAX_GX = 15;
const BOARD_MIN_GZ = -8;
const BOARD_MAX_GZ = 8;

const BUS_TO_HOLES = new Map<string, BreadboardHoleDef[]>();
for (const h of BREADBOARD_400_HOLES) {
  const list = BUS_TO_HOLES.get(h.busId) ?? [];
  list.push(h);
  BUS_TO_HOLES.set(h.busId, list);
}

export function getBusHolesForHole(holeId: string): BreadboardHoleDef[] {
  const def = BREADBOARD_HOLE_MAP.get(holeId);
  if (!def) return [];
  return BUS_TO_HOLES.get(def.busId) ?? [];
}

export function getHoleWorldPos(
  board: SimComponentInstance,
  holeId: string
): { x: number; y: number; z: number } | null {
  const def = BREADBOARD_HOLE_MAP.get(holeId);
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

  const rGrid = Math.ceil(maxDist / PITCH) + 1;

  for (const board of boards) {
    if (compY !== undefined && !isCompOnBoardLayer(compY, board)) continue;
    const dx = wx - board.x;
    const dz = wz - board.z;
    // Transform world delta into breadboard local grid coordinates (inverse of rotateGridOffset)
    const [lx, lz] = rotateGridOffset(dx, dz, -board.rotQuarter);
    const gxF = lx / PITCH;
    const gzF = lz / PITCH;

    const minGx = Math.max(BOARD_MIN_GX, Math.floor(gxF - rGrid));
    const maxGx = Math.min(BOARD_MAX_GX, Math.ceil(gxF + rGrid));
    if (minGx > maxGx) continue;
    const minGz = Math.max(BOARD_MIN_GZ, Math.floor(gzF - rGrid));
    const maxGz = Math.min(BOARD_MAX_GZ, Math.ceil(gzF + rGrid));
    if (minGz > maxGz) continue;

    const topY = (board.y ?? 0) + BREADBOARD_TOP_Y;
    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gz = minGz; gz <= maxGz; gz++) {
        const h = BREADBOARD_GRID_MAP.get(`${gx},${gz}`);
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
    const odd = ((board.rotQuarter % 2) + 2) % 2 === 1;
    const hw = (odd ? bSpec.size.d : bSpec.size.w) * 0.5;
    const hd = (odd ? bSpec.size.w : bSpec.size.d) * 0.5;
    if (Math.abs(wx - board.x) <= hw && Math.abs(wz - board.z) <= hd) {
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

  for (const p of spec.pins) {
    const wp = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, p.gx, p.gz);
    const hit = findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, rawY);
    if (hit) return hit.y;
  }
  for (const p of spec.pins) {
    const wp = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, p.gx, p.gz);
    const overBoard = findBreadboardAtXZ(boards, wp.x, wp.z, rawY);
    if (overBoard) return overBoard.topY;
  }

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
