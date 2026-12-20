import { getCatalogItem, PITCH, rotateGridOffset } from './catalog';
import { SimComponentInstance, SimFrameResult } from './types';

/** Unified standard gear module in world units (shared by motor pinions, spur gears & drivetrain physics) */
export const GEAR_MODULE = 0.036;
export const MOTOR_PINION_TEETH = 10;
export const MIN_MOTOR_PINION_TEETH = 8;
export const MAX_MOTOR_PINION_TEETH = 18;
export const DEFAULT_SPUR_TEETH = 24;
export const MIN_GEAR_TEETH = 10;
export const MAX_GEAR_TEETH = 36;
export const GEAR_HUB_LOCAL_Y = 0.46;
export const AXLE_HUB_LOCAL_Y = 0.14;

/** Mechanical scale & parametric carrier/axle single source of truth (25mm = 1.0 world unit) */
export const MECH_MM_TO_WORLD = 0.04;
export const MIN_AXLE_MM = 60;
export const MAX_AXLE_MM = 220;
export const DEFAULT_AXLE_MM = 125; // 5.00 world units

export const WHEEL_HUB_Y = 0.89; // Ø65mm tire (h = 1.78) center height
export const CHASSIS_CLEARANCE_Y = 0.56; // Ground clearance under chassis plate (matches caster-wheel height!)
export const CHASSIS_PLATE_THICK = 0.16;
export const CHASSIS_DECK_SURFACE_Y = 0.72; // CHASSIS_CLEARANCE_Y + CHASSIS_PLATE_THICK (exact decimal)

export const MIN_CHASSIS_W_MM = 160;
export const MAX_CHASSIS_W_MM = 320;
export const DEFAULT_CHASSIS_W_MM = 210; // 8.40 world units
export const MIN_CHASSIS_D_MM = 110;
export const MAX_CHASSIS_D_MM = 200;
export const DEFAULT_CHASSIS_D_MM = 130; // 5.20 world units

export const MIN_DECK_W_MM = 120;
export const MAX_DECK_W_MM = 280;
export const DEFAULT_DECK_W_MM = 185; // 7.40 world units
export const MIN_DECK_D_MM = 80;
export const MAX_DECK_D_MM = 180;
export const DEFAULT_DECK_D_MM = 110; // 4.40 world units

/** Shared visual angular-velocity scale so real tooth ratios (10T -> 24T vs 36T) read clearly */
export const VISUAL_OMEGA_SCALE = 0.015;

export function getAxleLengthMm(comp: Pick<SimComponentInstance, 'customValue'>): number {
  const raw = comp.customValue;
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_AXLE_MM;
  return Math.max(MIN_AXLE_MM, Math.min(MAX_AXLE_MM, Math.round(raw)));
}

export function getAxleWorldLength(comp: Pick<SimComponentInstance, 'customValue'>): number {
  return Number((getAxleLengthMm(comp) * MECH_MM_TO_WORLD).toFixed(4));
}

export function clampCarrierSizeWorld(kind: 'chassis' | 'deck', w: number, d: number): { w: number; d: number } {
  const minW = (kind === 'chassis' ? MIN_CHASSIS_W_MM : MIN_DECK_W_MM) * MECH_MM_TO_WORLD;
  const maxW = (kind === 'chassis' ? MAX_CHASSIS_W_MM : MAX_DECK_W_MM) * MECH_MM_TO_WORLD;
  const minD = (kind === 'chassis' ? MIN_CHASSIS_D_MM : MIN_DECK_D_MM) * MECH_MM_TO_WORLD;
  const maxD = (kind === 'chassis' ? MAX_CHASSIS_D_MM : MAX_DECK_D_MM) * MECH_MM_TO_WORLD;
  return {
    w: Number(Math.max(minW, Math.min(maxW, w)).toFixed(4)),
    d: Number(Math.max(minD, Math.min(maxD, d)).toFixed(4))
  };
}

export function getCarrierDimensions(
  comp: Pick<SimComponentInstance, 'modelId' | 'customSize'>
): { w: number; d: number } {
  const sp = getCatalogItem(comp.modelId);
  if ((sp.kind === 'chassis' || sp.kind === 'deck') && comp.customSize) {
    const rw = comp.customSize.w;
    const rd = comp.customSize.d;
    if (Number.isFinite(rw) && Number.isFinite(rd)) {
      return clampCarrierSizeWorld(sp.kind, rw, rd);
    }
  }
  return { w: sp.size.w, d: sp.size.d };
}

export interface ChassisLayoutSpec {
  hw: number;
  hd: number;
  axleX: number;
  cutX1: number;
  cutX2: number;
  cutInZ: number;
  gearSlotX1: number;
  gearSlotX2: number;
  gearSlotHalfZ: number;
  bearingZ: number;
}

/**
 * Single-source geometric layout of a 2WD acrylic RC chassis for any valid (w, d):
 * - Wheel cutouts (2.32 × 0.80) always clear the Ø65mm rubber tire + treads (1.86 × 0.64) with generous margin.
 * - Central drivetrain slot clears spur gears mounted on the rear axle (Y = 0.89) without clipping the plate.
 * - Side bearing lugs align directly with the rear wheel hub height (Y = 0.89).
 */
export function getChassisLayout(w: number, d: number): ChassisLayoutSpec {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const slotHalfLen = 1.16; // total wheel cutout length = 2.32 (> 1.86 tire outer dia + treads!)
  const slotDepth = 0.8; // total cutout depth = 0.80 (> 0.64 tire width!)
  const minRearMargin = 0.56;
  const minFrontMargin = 1.6;
  const rawAxleX = -Math.round((w * 0.26) / PITCH) * PITCH;
  const axleX = Math.max(
    -hw + minRearMargin + slotHalfLen,
    Math.min(hw - minFrontMargin - slotHalfLen, rawAxleX)
  );
  const cutX1 = axleX - slotHalfLen;
  const cutX2 = axleX + slotHalfLen;
  const cutInZ = Math.max(1.2, hd - slotDepth);
  const sideBeamW = 0.28;
  const gearSlotHalfX = 0.56; // 1.12 X-opening clears up to 30T spur gears cleanly while keeping front deck solid for motors
  const gearSlotHalfZ = Math.max(0.5, cutInZ - sideBeamW);
  const bearingZ = cutInZ - sideBeamW * 0.5;
  return {
    hw,
    hd,
    axleX,
    cutX1,
    cutX2,
    cutInZ,
    gearSlotX1: axleX - gearSlotHalfX,
    gearSlotX2: axleX + gearSlotHalfX,
    gearSlotHalfZ,
    bearingZ
  };
}

/** Test whether a chassis-local (cx, cz) point sits strictly on the solid acrylic plate with given edge margin */
export function isPointOnChassisSolid(
  cx: number,
  cz: number,
  w: number,
  d: number,
  margin = 0.2,
  precomputedLayout?: ChassisLayoutSpec
): boolean {
  const lay = precomputedLayout ?? getChassisLayout(w, d);
  const { hw, hd, cutX1, cutX2, cutInZ, gearSlotX1, gearSlotX2, gearSlotHalfZ } = lay;
  const az = Math.abs(cz);
  if (cx < -hw + margin || cx > hw - margin || az > hd - margin) return false;
  // Front nose chamfer clearance
  const noseX = Math.min(0.76, hw * 0.28);
  const noseZ = Math.min(0.68, hd * 0.32);
  const x0 = hw - noseX;
  const z0 = hd - noseZ;
  if (cx > x0 && az > z0) {
    const chamferInset = margin * Math.hypot(noseX, noseZ);
    if ((cx - x0) * noseZ + (az - z0) * noseX > noseX * noseZ - chamferInset) return false;
  }
  // Wheel cutouts clearance
  if (cx > cutX1 - margin && cx < cutX2 + margin && az > cutInZ - margin) return false;
  // Central spur-gear window clearance
  if (cx > gearSlotX1 - margin && cx < gearSlotX2 + margin && az < gearSlotHalfZ + margin) return false;
  return true;
}

/**
 * Compute the 4 local (x, z) brass-standoff post positions of an upper deck.
 * - On desk: symmetrical near the 4 deck corners.
 * - Seated on an elevated RC chassis: each post automatically tucks onto the solid acrylic deck area
 *   (staying strictly inside outer bounds, front nose chamfers, wheel cutouts & central drivetrain slot)
 *   so resizing/widening the upper deck NEVER leaves brass standoffs floating in mid-air!
 */
export function resolveDeckPostPositions(
  deck: Pick<SimComponentInstance, 'uid' | 'modelId' | 'x' | 'y' | 'z' | 'rotQuarter' | 'customSize'>,
  allComponents: SimComponentInstance[]
): { x: number; z: number }[] {
  const { w, d } = getCarrierDimensions(deck);
  const idealPx = Math.max(0.5, w * 0.5 - 0.38);
  const idealPz = Math.max(0.5, d * 0.5 - 0.38);
  const deckY = deck.y ?? 0;

  // Find supporting chassis directly beneath this upper deck (if any)
  let supportCh: SimComponentInstance | null = null;
  let bestOverlap = 0;
  for (const ch of allComponents) {
    if (ch.uid === deck.uid) continue;
    const sp = getCatalogItem(ch.modelId);
    if (sp.kind !== 'chassis') continue;
    const chTopY = (ch.y ?? 0) + CHASSIS_DECK_SURFACE_Y;
    if (Math.abs(deckY - chTopY) > 0.12) continue;
    const chDims = getCarrierDimensions(ch);
    const chOdd = ((ch.rotQuarter % 2) + 2) % 2 === 1;
    const chW = chOdd ? chDims.d : chDims.w;
    const chD = chOdd ? chDims.w : chDims.d;
    const dOdd = ((deck.rotQuarter % 2) + 2) % 2 === 1;
    const dW = dOdd ? d : w;
    const dD = dOdd ? w : d;
    const ox = Math.max(0, Math.min(deck.x + dW * 0.5, ch.x + chW * 0.5) - Math.max(deck.x - dW * 0.5, ch.x - chW * 0.5));
    const oz = Math.max(0, Math.min(deck.z + dD * 0.5, ch.z + chD * 0.5) - Math.max(deck.z - dD * 0.5, ch.z - chD * 0.5));
    const area = ox * oz;
    if (area > bestOverlap) {
      bestOverlap = area;
      supportCh = ch;
    }
  }

  const corners: { sx: number; sz: number }[] = [
    { sx: -1, sz: -1 },
    { sx: -1, sz: 1 },
    { sx: 1, sz: -1 },
    { sx: 1, sz: 1 }
  ];

  // Collect 2D world AABBs of physical components that occupy the standoff vertical clearance [deckY, deckY + legH]
  // so brass standoffs NEVER clip motors, batteries, wheels, axles, gears, etc. when resizing or moving decks!
  const deckSpec = getCatalogItem(deck.modelId);
  const legTopY = deckY + deckSpec.size.h - 0.12;
  const postClear = 0.16; // standoff radius (0.11) + clean visual gap (0.05)
  const worldBlockers: { minX: number; maxX: number; minZ: number; maxZ: number }[] = [];
  for (const other of allComponents) {
    if (other.uid === deck.uid || (supportCh && other.uid === supportCh.uid)) continue;
    const oSpec = getCatalogItem(other.modelId);
    if (oSpec.kind === 'breadboard' || oSpec.kind === 'chassis' || oSpec.kind === 'deck') continue;
    const oy = other.y ?? 0;
    let oMinY = oy;
    let oMaxY = oy + oSpec.size.h;
    let ow = oSpec.size.w;
    let od = oSpec.size.d;
    let bcx = oSpec.bodyCenter?.x ?? 0;
    let bcz = oSpec.bodyCenter?.z ?? 0;
    if (oSpec.kind === 'axle') {
      od = getAxleWorldLength(other);
      oMinY = oy + AXLE_HUB_LOCAL_Y - 0.12;
      oMaxY = oy + AXLE_HUB_LOCAL_Y + 0.12;
    } else if (oSpec.kind === 'gear') {
      const rOuter = getGearOuterRadius(getGearTeeth(other));
      const hy = oy + getGearHubLocalY(getGearTeeth(other), oy);
      od = rOuter * 2;
      oMinY = hy - rOuter;
      oMaxY = hy + rOuter;
    } else if (oSpec.kind === 'motor') {
      // Include rear endbell/lugs (-X) and front shaft+pinion (+X)
      const is280 = other.modelId === 'motor-280';
      const minLx = is280 ? -1.16 : -0.88;
      const maxLx = is280 ? 1.32 : 1.04;
      ow = maxLx - minLx;
      bcx = (minLx + maxLx) * 0.5;
    }
    if (oMaxY <= deckY + 0.02 || oMinY >= legTopY - 0.02) continue;
    const [rcx, rcz] = rotateGridOffset(bcx, bcz, other.rotQuarter);
    const oOdd = ((other.rotQuarter % 2) + 2) % 2 === 1;
    const hw = (oOdd ? od : ow) * 0.5 + postClear;
    const hd = (oOdd ? ow : od) * 0.5 + postClear;
    worldBlockers.push({
      minX: other.x + rcx - hw,
      maxX: other.x + rcx + hw,
      minZ: other.z + rcz - hd,
      maxZ: other.z + rcz + hd
    });
  }

  const hitsBlockerWorld = (wx: number, wz: number, placedWorld: { x: number; z: number }[]): boolean => {
    for (const b of worldBlockers) {
      if (wx >= b.minX && wx <= b.maxX && wz >= b.minZ && wz <= b.maxZ) return true;
    }
    for (const p of placedWorld) {
      if (Math.hypot(wx - p.x, wz - p.z) < 0.34) return true;
    }
    return false;
  };

  if (!supportCh) {
    const maxDeckX = Math.max(0.25, w * 0.5 - 0.22);
    const maxDeckZ = Math.max(0.25, d * 0.5 - 0.22);
    const placedW: { x: number; z: number }[] = [];
    return corners.map(({ sx, sz }) => {
      let lx = sx * idealPx;
      let lz = sz * idealPz;
      const [wx0, wz0] = rotateGridOffset(lx, lz, deck.rotQuarter);
      if (hitsBlockerWorld(deck.x + wx0, deck.z + wz0, placedW)) {
        let bestDist = Infinity;
        for (let r = 1; r <= 12; r++) {
          const step = r * 0.22;
          let found = false;
          for (let dx = -step; dx <= step + 1e-4; dx += 0.22) {
            for (let dz = -step; dz <= step + 1e-4; dz += 0.22) {
              if (Math.abs(Math.abs(dx) - step) > 0.05 && Math.abs(Math.abs(dz) - step) > 0.05) continue;
              const cx = Math.max(-maxDeckX, Math.min(maxDeckX, lx + dx));
              const cz = Math.max(-maxDeckZ, Math.min(maxDeckZ, lz + dz));
              const [wx, wz] = rotateGridOffset(cx, cz, deck.rotQuarter);
              if (!hitsBlockerWorld(deck.x + wx, deck.z + wz, placedW)) {
                const dist = Math.hypot(cx - lx, cz - lz);
                if (dist < bestDist) {
                  bestDist = dist;
                  lx = cx;
                  lz = cz;
                  found = true;
                }
              }
            }
          }
          if (found) break;
        }
      }
      const [fwx, fwz] = rotateGridOffset(lx, lz, deck.rotQuarter);
      placedW.push({ x: deck.x + fwx, z: deck.z + fwz });
      return { x: Number(lx.toFixed(4)), z: Number(lz.toFixed(4)) };
    });
  }

  const chDims = getCarrierDimensions(supportCh);
  const lay = getChassisLayout(chDims.w, chDims.d);
  const m = 0.22; // Standoff radius (0.11) + bevel + generous solid-deck landing margin
  const noseX = Math.min(0.76, lay.hw * 0.28);
  const noseZ = Math.min(0.68, lay.hd * 0.32);
  const maxDeckX = Math.max(0.25, w * 0.5 - 0.22);
  const maxDeckZ = Math.max(0.25, d * 0.5 - 0.22);
  const invChRot = (4 - ((supportCh.rotQuarter % 4) + 4) % 4) % 4;
  const invDeckRot = (4 - ((deck.rotQuarter % 4) + 4) % 4) % 4;
  // Express the upper deck's own legal footprint directly in supporting chassis local space
  const [deckCenterCx, deckCenterCz] = rotateGridOffset(deck.x - supportCh.x, deck.z - supportCh.z, invChRot);
  const relRotOdd = (((deck.rotQuarter - supportCh.rotQuarter) % 2) + 2) % 2 === 1;
  const deckHalfCx = relRotOdd ? maxDeckZ : maxDeckX;
  const deckHalfCz = relRotOdd ? maxDeckX : maxDeckZ;
  const minCx = Math.max(-lay.hw + m, deckCenterCx - deckHalfCx);
  const maxCx = Math.min(lay.hw - m, deckCenterCx + deckHalfCx);
  const minCz = Math.max(-lay.hd + m, deckCenterCz - deckHalfCz);
  const maxCz = Math.min(lay.hd - m, deckCenterCz + deckHalfCz);

  const isChassisLocalClear = (cx: number, cz: number, placedW: { x: number; z: number }[]): boolean => {
    if (cx < minCx - 1e-4 || cx > maxCx + 1e-4 || cz < minCz - 1e-4 || cz > maxCz + 1e-4) return false;
    if (!isPointOnChassisSolid(cx, cz, chDims.w, chDims.d, m - 0.01, lay)) return false;
    // Clear twin aluminum rear-axle bearing lugs on the chassis top deck
    if (Math.abs(cx - lay.axleX) < 0.28 && Math.abs(Math.abs(cz) - lay.bearingZ) < 0.22) return false;
    const [rwX, rwZ] = rotateGridOffset(cx, cz, supportCh!.rotQuarter);
    return !hitsBlockerWorld(supportCh!.x + rwX, supportCh!.z + rwZ, placedW);
  };

  const placedW: { x: number; z: number }[] = [];
  return corners.map(({ sx, sz }) => {
    const [wxOff, wzOff] = rotateGridOffset(sx * idealPx, sz * idealPz, deck.rotQuarter);
    const wx = deck.x + wxOff;
    const wz = deck.z + wzOff;
    // Transform into supporting chassis local coordinates
    let [cx, cz] = rotateGridOffset(wx - supportCh!.x, wz - supportCh!.z, invChRot);

    // 1) Clamp strictly inside the intersection of chassis outer plate & upper deck footprint
    cx = minCx <= maxCx ? Math.max(minCx, Math.min(maxCx, cx)) : (minCx + maxCx) * 0.5;
    cz = minCz <= maxCz ? Math.max(minCz, Math.min(maxCz, cz)) : (minCz + maxCz) * 0.5;

    // 2) Clear front nose chamfers by stepping cx cleanly back behind the bevel shoulder
    const x0 = lay.hw - noseX;
    const z0 = lay.hd - noseZ;
    if (cx > x0 && Math.abs(cz) > z0) {
      const chamferInset = m * Math.hypot(noseX, noseZ);
      const maxCxAtZ = x0 + (noseX * noseZ - chamferInset - (Math.abs(cz) - z0) * noseX) / noseZ;
      cx = Math.min(cx, Math.max(minCx, maxCxAtZ));
    }

    // 3) Clear wheel cutouts: pull Z inward onto the solid chassis waist
    if (cx > lay.cutX1 - m && cx < lay.cutX2 + m && Math.abs(cz) > lay.cutInZ - m) {
      const safeZ = (cz >= 0 ? 1 : -1) * Math.max(0, lay.cutInZ - m);
      cz = Math.max(minCz, Math.min(maxCz, safeZ));
    }

    // 4) Clear central spur-gear drivetrain slot: shift X to nearest solid fore/aft bay that stays INSIDE the deck!
    if (cx > lay.gearSlotX1 - m && cx < lay.gearSlotX2 + m && Math.abs(cz) < lay.gearSlotHalfZ + m) {
      const rearX = lay.gearSlotX1 - m;
      const frontX = lay.gearSlotX2 + m;
      const rearOk = rearX >= minCx && rearX <= maxCx;
      const frontOk = frontX >= minCx && frontX <= maxCx;
      if (rearOk && frontOk) {
        cx = Math.abs(cx - rearX) <= Math.abs(cx - frontX) ? rearX : frontX;
      } else if (rearOk) {
        cx = rearX;
      } else if (frontOk) {
        cx = frontX;
      }
      // Re-check wheel cutout if shifted X still lies in cutout X span
      if (cx > lay.cutX1 - m && cx < lay.cutX2 + m && Math.abs(cz) > lay.cutInZ - m) {
        const safeZ = (cz >= 0 ? 1 : -1) * Math.max(0, lay.cutInZ - m);
        cz = Math.max(minCz, Math.min(maxCz, safeZ));
      }
    }

    // 5) If the analytical corner collides with a lower-deck motor/battery/axle/wheel/bearing lug,
    //    snap to the nearest unobstructed solid-chassis point within the upper deck!
    if (!isChassisLocalClear(cx, cz, placedW)) {
      const anchorX = cx;
      const anchorZ = cz;
      let bestX = cx;
      let bestZ = cz;
      let bestScore = Infinity;
      const step = 0.18;
      for (let tx = minCx; tx <= maxCx + 1e-4; tx += step) {
        for (let tz = minCz; tz <= maxCz + 1e-4; tz += step) {
          if (!isChassisLocalClear(tx, tz, placedW)) continue;
          // Prefer staying in the same quadrant/side and closest to the analytical corner
          const quadPen = (tx * anchorX < 0 ? 1.2 : 0) + (tz * anchorZ < 0 ? 1.2 : 0);
          const score = Math.hypot(tx - anchorX, tz - anchorZ) + quadPen;
          if (score < bestScore) {
            bestScore = score;
            bestX = tx;
            bestZ = tz;
          }
        }
      }
      if (bestScore < Infinity) {
        cx = bestX;
        cz = bestZ;
      }
    }

    // Transform back into deck local coordinates
    const [rwX, rwZ] = rotateGridOffset(cx, cz, supportCh!.rotQuarter);
    placedW.push({ x: supportCh!.x + rwX, z: supportCh!.z + rwZ });
    const [dlX, dlZ] = rotateGridOffset(supportCh!.x + rwX - deck.x, supportCh!.z + rwZ - deck.z, invDeckRot);
    return {
      x: Number(Math.max(-maxDeckX, Math.min(maxDeckX, dlX)).toFixed(4)),
      z: Number(Math.max(-maxDeckZ, Math.min(maxDeckZ, dlZ)).toFixed(4))
    };
  });
}

export function getGearTeeth(comp: SimComponentInstance): number {
  const raw = comp.customValue;
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_SPUR_TEETH;
  return Math.max(MIN_GEAR_TEETH, Math.min(MAX_GEAR_TEETH, Math.round(raw)));
}

/** Motor shaft pinion teeth: 0 = bare shaft (direct drive), 8..18 = pressed brass pinion (default 10T) */
export function getMotorPinionTeeth(comp: Pick<SimComponentInstance, 'customValue'>): number {
  const raw = comp.customValue;
  if (raw === undefined || !Number.isFinite(raw)) return MOTOR_PINION_TEETH;
  if (raw <= 0) return 0;
  return Math.max(MIN_MOTOR_PINION_TEETH, Math.min(MAX_MOTOR_PINION_TEETH, Math.round(raw)));
}

export function getGearPitchRadius(teeth: number): number {
  return 0.5 * GEAR_MODULE * teeth;
}

export function getGearOuterRadius(teeth: number): number {
  return getGearPitchRadius(teeth) + GEAR_MODULE;
}

/**
 * Local Y hub center of a spur gear:
 * - Mounted on an elevated axle (`baseY > 0.25`): fixed `GEAR_HUB_LOCAL_Y` so resizing stays strictly coaxial.
 * - Standing on desk/chassis (`baseY <= 0.25`): lifts slightly if needed so lower teeth never sink into the surface.
 */
export function getGearHubLocalY(teeth: number, baseY: number): number {
  if (baseY > 0.25) return GEAR_HUB_LOCAL_Y;
  return Math.max(GEAR_HUB_LOCAL_Y, getGearOuterRadius(teeth));
}

/** Single source of truth for motor shaft pinion local X offset (shared by mesh factory & drivetrain solver) */
export function getMotorPinionLocalX(modelId: string): number {
  const is280 = modelId === 'motor-280';
  const canLen = is280 ? 1.46 : 1.14;
  const shaftLen = is280 ? 0.48 : 0.38;
  return 0.06 + canLen * 0.5 + shaftLen * 0.72;
}

export interface GearMeshSnapResult {
  x: number;
  z: number;
  rotQuarter: number;
  meshPoint: { x: number; y: number; z: number };
  hint: string;
}

/**
 * Pure 3D external spur-gear meshing snap between a motor pinion (8..18T) and a spur gear (10..36T).
 * - Aligns axes parallel, locks axial planes together, and snaps horizontal separation to exact sqrt((r1+r2)^2 - dy^2)
 *   so gears mesh cleanly with zero tooth-clipping and zero air-gap!
 */
export function findExternalGearMeshSnap(
  movingKind: 'motor' | 'gear',
  movingModelId: string,
  movingCustomValue: number | undefined,
  x: number,
  y: number,
  z: number,
  rotQuarter: number,
  components: SimComponentInstance[],
  ignoreCompUid?: string
): GearMeshSnapResult | null {
  const movingSpec = getCatalogItem(movingModelId);

  if (movingKind === 'motor') {
    const z1 = getMotorPinionTeeth({ customValue: movingCustomValue });
    if (z1 <= 0) return null; // Bare shaft cannot externally mesh with a spur gear
    const r1 = getGearPitchRadius(z1);
    const pinionLocalX = getMotorPinionLocalX(movingModelId);
    const motorHubY = y + movingSpec.size.h * 0.5;

    let best: GearMeshSnapResult | null = null;
    let bestErr = Infinity;

    for (const other of components) {
      if (other.uid === ignoreCompUid) continue;
      const oSpec = getCatalogItem(other.modelId);
      if (oSpec.kind !== 'gear') continue;
      const z2 = getGearTeeth(other);
      const r2 = getGearPitchRadius(z2);
      const dIdeal = r1 + r2;
      const gHubY = (other.y ?? 0) + getGearHubLocalY(z2, other.y ?? 0);
      const dy = motorHubY - gHubY;
      if (Math.abs(dy) > dIdeal - 0.04) continue;
      const dHoriz = Math.sqrt(Math.max(0, dIdeal * dIdeal - dy * dy));

      // Align motor shaft axis parallel to gear axis (keep whichever of the 2 opposite headings is closer to current rot)
      const [gAx, gAz] = rotateGridOffset(1, 0, other.rotQuarter);
      let snappedRot = ((rotQuarter % 4) + 4) % 4;
      const [mAx, mAz] = rotateGridOffset(1, 0, snappedRot);
      if (Math.abs(mAx * gAx + mAz * gAz) < 0.95) {
        const candA = (snappedRot + 1) % 4;
        const candB = (snappedRot + 3) % 4;
        const [pAx, pAz] = rotateGridOffset(pinionLocalX, 0, candA);
        const [pBx, pBz] = rotateGridOffset(pinionLocalX, 0, candB);
        const dA = Math.hypot(x + pAx - other.x, z + pAz - other.z);
        const dB = Math.hypot(x + pBx - other.x, z + pBz - other.z);
        snappedRot = dA <= dB ? candA : candB;
      }

      const [px, pz] = rotateGridOffset(pinionLocalX, 0, snappedRot);
      const pinX = x + px;
      const pinZ = z + pz;
      const dx = pinX - other.x;
      const dz = pinZ - other.z;
      const axialProj = dx * gAx + dz * gAz;
      const rx = dx - axialProj * gAx;
      const rz = dz - axialProj * gAz;
      const radHoriz = Math.hypot(rx, rz);
      const radErr = Math.abs(radHoriz - dHoriz);

      if (Math.abs(axialProj) <= 0.52 && radErr <= 0.45 && radErr < bestErr) {
        bestErr = radErr;
        // Perpendicular unit vector along horizontal meshing direction
        let perpX = -gAz;
        let perpZ = gAx;
        const sideDot = rx * perpX + rz * perpZ;
        const sideSign = sideDot >= 0 ? 1 : -1;
        perpX *= sideSign;
        perpZ *= sideSign;

        const targetPinX = other.x + perpX * dHoriz;
        const targetPinZ = other.z + perpZ * dHoriz;
        const tFrac = r2 / dIdeal;
        best = {
          x: Number((targetPinX - px).toFixed(4)),
          z: Number((targetPinZ - pz).toFixed(4)),
          rotQuarter: snappedRot,
          meshPoint: {
            x: other.x + (targetPinX - other.x) * tFrac,
            y: gHubY + dy * tFrac,
            z: other.z + (targetPinZ - other.z) * tFrac
          },
          hint: `已精准啮合 ${z2}齿齿轮（传动比 ${z1}:${z2}）`
        };
      }
    }
    return best;
  }

  // movingKind === 'gear' (free gear approaching a motor pinion)
  const z2 = getGearTeeth({ uid: '', modelId: movingModelId, x, z, rotQuarter, customValue: movingCustomValue });
  const r2 = getGearPitchRadius(z2);
  const gHubY = y + getGearHubLocalY(z2, y);

  let best: GearMeshSnapResult | null = null;
  let bestErr = Infinity;
  for (const other of components) {
    if (other.uid === ignoreCompUid) continue;
    const oSpec = getCatalogItem(other.modelId);
    if (oSpec.kind !== 'motor') continue;
    const z1 = getMotorPinionTeeth(other);
    if (z1 <= 0) continue;
    const r1 = getGearPitchRadius(z1);
    const dIdeal = r1 + r2;
    const mHubY = (other.y ?? 0) + oSpec.size.h * 0.5;
    const dy = gHubY - mHubY;
    if (Math.abs(dy) > dIdeal - 0.04) continue;
    const dHoriz = Math.sqrt(Math.max(0, dIdeal * dIdeal - dy * dy));

    const pinionLocalX = getMotorPinionLocalX(other.modelId);
    const [px, pz] = rotateGridOffset(pinionLocalX, 0, other.rotQuarter);
    const pinX = other.x + px;
    const pinZ = other.z + pz;
    const [mAx, mAz] = rotateGridOffset(1, 0, other.rotQuarter);

    const dx = x - pinX;
    const dz = z - pinZ;
    const axialProj = dx * mAx + dz * mAz;
    const rx = dx - axialProj * mAx;
    const rz = dz - axialProj * mAz;
    const radHoriz = Math.hypot(rx, rz);
    const radErr = Math.abs(radHoriz - dHoriz);

    if (Math.abs(axialProj) <= 0.52 && radErr <= 0.45 && radErr < bestErr) {
      bestErr = radErr;
      let snappedRot = ((rotQuarter % 4) + 4) % 4;
      const [gAx, gAz] = rotateGridOffset(1, 0, snappedRot);
      if (Math.abs(gAx * mAx + gAz * mAz) < 0.95) snappedRot = (snappedRot + 1) % 4;

      let perpX = -mAz;
      let perpZ = mAx;
      const sideSign = rx * perpX + rz * perpZ >= 0 ? 1 : -1;
      perpX *= sideSign;
      perpZ *= sideSign;

      const targetGX = pinX + perpX * dHoriz;
      const targetGZ = pinZ + perpZ * dHoriz;
      const tFrac = r1 / dIdeal;
      best = {
        x: Number(targetGX.toFixed(4)),
        z: Number(targetGZ.toFixed(4)),
        rotQuarter: snappedRot,
        meshPoint: {
          x: pinX + (targetGX - pinX) * tFrac,
          y: mHubY + dy * tFrac,
          z: pinZ + (targetGZ - pinZ) * tFrac
        },
        hint: `已精准啮合马达 ${z1}齿小齿（传动比 ${z1}:${z2}）`
      };
    }
  }
  return best;
}

/** Check if an already-coaxial gear on an axle can slide axially to align with a nearby motor pinion */
export function findAxleGearMeshPoint(
  gearModelId: string,
  gearCustomValue: number | undefined,
  gx: number,
  gy: number,
  gz: number,
  gearRotQuarter: number,
  components: SimComponentInstance[],
  ignoreCompUid?: string
): { x: number; z: number; meshPoint: { x: number; y: number; z: number }; hint: string } | null {
  const z2 = getGearTeeth({ uid: '', modelId: gearModelId, x: gx, z: gz, rotQuarter: gearRotQuarter, customValue: gearCustomValue });
  const r2 = getGearPitchRadius(z2);
  const gHubY = gy + getGearHubLocalY(z2, gy);
  const [gAx, gAz] = rotateGridOffset(1, 0, gearRotQuarter);

  for (const other of components) {
    if (other.uid === ignoreCompUid) continue;
    const oSpec = getCatalogItem(other.modelId);
    if (oSpec.kind !== 'motor') continue;
    const z1 = getMotorPinionTeeth(other);
    if (z1 <= 0) continue;
    const [mAx, mAz] = rotateGridOffset(1, 0, other.rotQuarter);
    if (Math.abs(gAx * mAx + gAz * mAz) < 0.95) continue;

    const r1 = getGearPitchRadius(z1);
    const dIdeal = r1 + r2;
    const mHubY = (other.y ?? 0) + oSpec.size.h * 0.5;
    const pinionLocalX = getMotorPinionLocalX(other.modelId);
    const [px, pz] = rotateGridOffset(pinionLocalX, 0, other.rotQuarter);
    const pinX = other.x + px;
    const pinZ = other.z + pz;

    const dx = gx - pinX;
    const dz = gz - pinZ;
    const axialProj = dx * gAx + dz * gAz;
    const rx = dx - axialProj * gAx;
    const rz = dz - axialProj * gAz;
    const dy = gHubY - mHubY;
    const radDist = Math.hypot(rx, dy, rz);
    if (Math.abs(axialProj) <= 0.45 && Math.abs(radDist - dIdeal) <= 0.18) {
      const snappedX = gx - axialProj * gAx;
      const snappedZ = gz - axialProj * gAz;
      const tFrac = r1 / dIdeal;
      return {
        x: Number(snappedX.toFixed(4)),
        z: Number(snappedZ.toFixed(4)),
        meshPoint: {
          x: pinX + (snappedX - pinX) * tFrac,
          y: mHubY + dy * tFrac,
          z: pinZ + (snappedZ - pinZ) * tFrac
        },
        hint: `已同轴套入车轴并精准啮合马达（${z1}:${z2}）`
      };
    }
  }
  return null;
}

interface MechElem {
  uid: string;
  cx: number;
  cy: number;
  cz: number;
  ax: number;
  az: number;
  halfLen: number;
  teeth: number;
  rPitch: number;
}

/**
 * Physically grounded 3D parallel-axis drivetrain solver:
 * - Zero work & zero allocations when no motor is spinning
 * - Coaxial shaft parts (gear/wheel/axle on same axis line) spin at identical RPM & direction
 * - Externally meshing parallel spur gears spin in OPPOSITE directions with exact ratio ω2 = -ω1 * (Z1 / Z2)
 */
export function solveDrivetrainRpm(
  components: SimComponentInstance[],
  sim: SimFrameResult,
  getBaseY: (uid: string) => number | undefined,
  outRpm: Map<string, number>
): void {
  outRpm.clear();

  // Fast exit when no motor is actively spinning (zero per-frame heap churn in static/pure-circuit scenes!)
  let anyActiveMotor = false;
  for (const c of components) {
    const sp = getCatalogItem(c.modelId);
    if (sp.kind === 'motor') {
      const rpm = sim.components[c.uid]?.motorRpm;
      if (rpm && Math.abs(rpm) > 5) {
        anyActiveMotor = true;
        break;
      }
    }
  }
  if (!anyActiveMotor) return;

  const elems: MechElem[] = [];
  for (const c of components) {
    const baseY = getBaseY(c.uid);
    if (baseY === undefined) continue;
    const sp = getCatalogItem(c.modelId);

    if (sp.kind === 'motor') {
      const pinionTeeth = getMotorPinionTeeth(c);
      const pinionLocalX = getMotorPinionLocalX(c.modelId);
      const [px, pz] = rotateGridOffset(pinionLocalX, 0, c.rotQuarter);
      const [ax, az] = rotateGridOffset(1, 0, c.rotQuarter);
      elems.push({
        uid: c.uid,
        cx: c.x + px,
        cy: baseY + sp.size.h * 0.5,
        cz: c.z + pz,
        ax,
        az,
        halfLen: 0.14,
        teeth: pinionTeeth,
        rPitch: pinionTeeth > 0 ? getGearPitchRadius(pinionTeeth) : 0.065
      });
      const rpm = sim.components[c.uid]?.motorRpm;
      if (rpm && Math.abs(rpm) > 5) outRpm.set(c.uid, rpm);
    } else if (sp.kind === 'gear') {
      const teeth = getGearTeeth(c);
      const [ax, az] = rotateGridOffset(1, 0, c.rotQuarter);
      elems.push({
        uid: c.uid,
        cx: c.x,
        cy: baseY + getGearHubLocalY(teeth, baseY),
        cz: c.z,
        ax,
        az,
        halfLen: sp.size.w * 0.5,
        teeth,
        rPitch: getGearPitchRadius(teeth)
      });
    } else if (sp.kind === 'axle') {
      const [ax, az] = rotateGridOffset(0, 1, c.rotQuarter);
      elems.push({
        uid: c.uid,
        cx: c.x,
        cy: baseY + AXLE_HUB_LOCAL_Y,
        cz: c.z,
        ax,
        az,
        halfLen: getAxleWorldLength(c) * 0.5,
        teeth: 0,
        rPitch: 0.075
      });
    } else if (sp.kind === 'wheel') {
      const [ax, az] = rotateGridOffset(1, 0, c.rotQuarter);
      elems.push({
        uid: c.uid,
        cx: c.x,
        cy: baseY + sp.size.h * 0.5,
        cz: c.z,
        ax,
        az,
        halfLen: sp.size.w * 0.5,
        teeth: 0,
        rPitch: sp.size.h * 0.5
      });
    }
  }

  if (elems.length < 2) return;

  for (let pass = 0; pass < 5; pass++) {
    let progressed = false;
    for (const dst of elems) {
      if (outRpm.has(dst.uid)) continue;
      for (const src of elems) {
        const srcRpm = outRpm.get(src.uid);
        if (srcRpm === undefined) continue;
        const axisDot = src.ax * dst.ax + src.az * dst.az;
        if (Math.abs(axisDot) < 0.95) continue;
        const axisSign = axisDot >= 0 ? 1 : -1;

        const dx = dst.cx - src.cx;
        const dy = dst.cy - src.cy;
        const dz = dst.cz - src.cz;
        const axialProj = dx * src.ax + dz * src.az;
        const axialDist = Math.abs(axialProj);
        const rx = dx - axialProj * src.ax;
        const rz = dz - axialProj * src.az;
        const radDist = Math.hypot(rx, dy, rz);

        // Case 1: Coaxial shaft coupling (same RPM & direction)
        if (radDist <= 0.18 && axialDist <= src.halfLen + dst.halfLen + 0.14) {
          outRpm.set(dst.uid, srcRpm * axisSign);
          progressed = true;
          break;
        }
        // Case 2: External radial spur-gear meshing (opposite direction & exact Z1/Z2 ratio)
        if (
          src.teeth > 0 &&
          dst.teeth > 0 &&
          axialDist <= src.halfLen + dst.halfLen + 0.16 &&
          Math.abs(radDist - (src.rPitch + dst.rPitch)) <= 0.18
        ) {
          outRpm.set(dst.uid, -srcRpm * (src.teeth / dst.teeth) * axisSign);
          progressed = true;
          break;
        }
      }
    }
    if (!progressed) break;
  }
}
