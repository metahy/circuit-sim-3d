import { GEAR_MODULE_MM, getCatalogItem, MAX_COMPONENT_ELEVATION, PITCH, rotateGridOffset } from './catalog';
import { getDeckWireNotchProfile } from './deckWireNotches';
import { SimComponentInstance, SimFrameResult } from './types';

export const MOTOR_PINION_TEETH = 10;
export const MIN_MOTOR_PINION_TEETH = 8;
export const MAX_MOTOR_PINION_TEETH = 18;
export const MOTOR_BEARING_PROJECTION = 0.055;
export const DEFAULT_SPUR_TEETH = 24;
export const MIN_GEAR_TEETH = 10;
export const MAX_GEAR_TEETH = 36;
export const GEAR_HUB_LOCAL_Y = 0.46;
export const AXLE_HUB_LOCAL_Y = 0.14;

/** Mechanical scale & parametric carrier/axle single source of truth (25mm = 1.0 world unit) */
export const MECH_MM_TO_WORLD = 0.04;
/** Shared by the pinions, spur gears, and drivetrain mesh calculations. */
export const GEAR_MODULE = GEAR_MODULE_MM * MECH_MM_TO_WORLD;
export const MIN_AXLE_MM = 60;
export const MAX_AXLE_MM = 220;
export const DEFAULT_AXLE_MM = 125; // 5.00 world units

export const AXLE_RADIUS = (3 * MECH_MM_TO_WORLD) / 2;
export const MOTOR_SHAFT_RADIUS = MECH_MM_TO_WORLD;
export const WHEEL_HUB_Y = getCatalogItem('wheel-rubber').size.h / 2;
export const WHEEL_HUB_WIDTH_FACTOR = 0.94;
export const MOTOR_WHEEL_ADAPTER_DEPTH = 0.18;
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
  wheelZ: number;
  gearSlotX1: number;
  gearSlotX2: number;
  gearSlotHalfZ: number;
  bearingZ: number;
}

/**
 * Single-source geometric layout of a 2WD acrylic RC chassis for any valid (w, d):
 * - Wheel cutouts clear the full tire profile, including its tread.
 * - Central drivetrain slot clears spur gears mounted on the rear axle (Y = 0.89) without clipping the plate.
 * - Side bearing lugs align directly with the rear wheel hub height (Y = 0.89).
 */
export function getChassisLayout(w: number, d: number): ChassisLayoutSpec {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const slotHalfLen = WHEEL_HUB_Y + 0.27;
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
    wheelZ: cutInZ + 0.44,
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
  const { halfLength, innerZ } = getDeckWireNotchProfile(w, d);
  const overlapsNotch = (x: number, z: number) =>
    Math.abs(x) < halfLength + postClear && Math.abs(z) > innerZ - postClear;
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
      const anchorX = sx * idealPx;
      const anchorZ = sz * idealPz;
      let bestX = anchorX;
      let bestZ = anchorZ;
      const [wx0, wz0] = rotateGridOffset(anchorX, anchorZ, deck.rotQuarter);
      if (overlapsNotch(anchorX, anchorZ) || hitsBlockerWorld(deck.x + wx0, deck.z + wz0, placedW)) {
        let bestDist = Infinity;
        for (let r = 1; r <= 12; r++) {
          const step = r * 0.22;
          let found = false;
          for (let dx = -step; dx <= step + 1e-4; dx += 0.22) {
            for (let dz = -step; dz <= step + 1e-4; dz += 0.22) {
              if (Math.abs(Math.abs(dx) - step) > 0.05 && Math.abs(Math.abs(dz) - step) > 0.05) continue;
              const cx = Math.max(-maxDeckX, Math.min(maxDeckX, anchorX + dx));
              const cz = Math.max(-maxDeckZ, Math.min(maxDeckZ, anchorZ + dz));
              const [wx, wz] = rotateGridOffset(cx, cz, deck.rotQuarter);
              if (!overlapsNotch(cx, cz) && !hitsBlockerWorld(deck.x + wx, deck.z + wz, placedW)) {
                const dist = Math.hypot(cx - anchorX, cz - anchorZ);
                if (dist < bestDist) {
                  bestDist = dist;
                  bestX = cx;
                  bestZ = cz;
                  found = true;
                }
              }
            }
          }
          if (found) break;
        }
      }
      const [fwx, fwz] = rotateGridOffset(bestX, bestZ, deck.rotQuarter);
      placedW.push({ x: deck.x + fwx, z: deck.z + fwz });
      return { x: Number(bestX.toFixed(4)), z: Number(bestZ.toFixed(4)) };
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
    const wx = supportCh!.x + rwX;
    const wz = supportCh!.z + rwZ;
    const [lx, lz] = rotateGridOffset(wx - deck.x, wz - deck.z, invDeckRot);
    return !overlapsNotch(lx, lz) && !hitsBlockerWorld(wx, wz, placedW);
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

export function getGearTeeth(comp: Pick<SimComponentInstance, 'customValue'>): number {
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

export function getGearBaseYAtHub(teeth: number, hubY: number): number {
  const mountedBaseY = hubY - GEAR_HUB_LOCAL_Y;
  if (mountedBaseY > 0.25005) return mountedBaseY;
  return Math.max(0, hubY - getGearHubLocalY(teeth, 0));
}

export function getMechanicalHubY(part: SimComponentInstance, baseY = part.y ?? 0): number {
  const spec = getCatalogItem(part.modelId);
  if (spec.kind === 'axle') return baseY + AXLE_HUB_LOCAL_Y;
  if (spec.kind === 'gear') return baseY + getGearHubLocalY(getGearTeeth(part), baseY);
  return baseY + spec.size.h * 0.5;
}

export function getMechanicalBaseYAtHub(part: SimComponentInstance, hubY: number): number {
  const y = part.y ?? 0;
  const translatedY = y + hubY - getMechanicalHubY(part, y);
  if (getCatalogItem(part.modelId).kind === 'gear' && Math.abs(getMechanicalHubY(part, translatedY) - hubY) > 1e-4) {
    return getGearBaseYAtHub(getGearTeeth(part), hubY);
  }
  return translatedY;
}

function makeMotorShaftLayout(canLength: number, shaftLength: number) {
  const canCenterX = 0.06;
  const shaftStartX = canCenterX + canLength * 0.5;
  return { canCenterX, canLength, shaftLength, shaftStartX, pinionX: shaftStartX + shaftLength * 0.72 };
}

const MOTOR_130_SHAFT = makeMotorShaftLayout(1.14, 0.38);
const MOTOR_280_SHAFT = makeMotorShaftLayout(1.46, 0.48);

export function getMotorShaftLayout(modelId: string) {
  return modelId === 'motor-280' ? MOTOR_280_SHAFT : MOTOR_130_SHAFT;
}

export function getMotorPinionLocalX(modelId: string): number {
  return getMotorShaftLayout(modelId).pinionX;
}

export interface GearMeshSnapResult {
  x: number;
  z: number;
  rotQuarter: number;
  meshPoint: { x: number; y: number; z: number };
  hint: string;
}

interface DirectDriveSnap extends GearMeshSnapResult {
  y: number;
  targetUid: string;
}

interface MotorDirectDriveSnap extends DirectDriveSnap {
  liftAxle?: { uid: string; targetHubY: number };
}

const DIRECT_DRIVE_SNAP_RADIUS = 0.8;
const DIRECT_DRIVE_MAX_HEIGHT_DELTA = 0.78;

function getCoaxialHubOffset(
  axle: SimComponentInstance,
  hub: SimComponentInstance,
  hubY: number,
  axleBaseY = axle.y ?? 0
): number | null {
  const [ax, az] = rotateGridOffset(0, 1, axle.rotQuarter);
  const [hx, hz] = rotateGridOffset(1, 0, hub.rotQuarter);
  if (Math.abs(ax * hx + az * hz) < 0.95) return null;
  const dx = hub.x - axle.x;
  const dz = hub.z - axle.z;
  const dy = hubY - (axleBaseY + AXLE_HUB_LOCAL_Y);
  if (Math.hypot(dx * az - dz * ax, dy) > 0.04) return null;
  return dx * ax + dz * az;
}

function hasAxleInHub(
  axles: readonly SimComponentInstance[],
  part: SimComponentInstance,
  hubY: number,
  halfWidth: number,
  getBaseY?: (uid: string) => number | undefined
): boolean {
  return axles.some((axle) => {
    const offset = getCoaxialHubOffset(axle, part, hubY, getBaseY?.(axle.uid) ?? axle.y ?? 0);
    return offset !== null && Math.abs(offset) <= getAxleWorldLength(axle) * 0.5 + halfWidth;
  });
}

function isMotorSeatedInWheel(
  motor: SimComponentInstance,
  motorBaseY: number,
  wheel: SimComponentInstance,
  wheelBaseY: number
): boolean {
  if ((motor.rotQuarter - wheel.rotQuarter) % 2 !== 0) return false;
  const [ax, az] = rotateGridOffset(1, 0, motor.rotQuarter);
  const dx = wheel.x - motor.x;
  const dz = wheel.z - motor.z;
  const wheelSize = getCatalogItem(wheel.modelId).size;
  const motorHubY = motorBaseY + getCatalogItem(motor.modelId).size.h * 0.5;
  const wheelHubY = wheelBaseY + wheelSize.h * 0.5;
  const { shaftStartX, shaftLength } = getMotorShaftLayout(motor.modelId);
  const seatedDistance = shaftStartX + shaftLength - MOTOR_WHEEL_ADAPTER_DEPTH + wheelSize.w * WHEEL_HUB_WIDTH_FACTOR * 0.5;
  return Math.abs(dx * ax + dz * az - seatedDistance) <= 1e-3 &&
    Math.hypot(dx * az - dz * ax, wheelHubY - motorHubY) <= 1e-3;
}

/** Check whether a confirmed coaxial joint still fits after either part changes. */
export function isMechanicalJointSeated(a: SimComponentInstance, b: SimComponentInstance): boolean {
  const aKind = getCatalogItem(a.modelId).kind;
  const bKind = getCatalogItem(b.modelId).kind;
  if ((bKind === 'motor' && aKind !== 'motor') || (bKind === 'axle' && (aKind === 'gear' || aKind === 'wheel'))) {
    return isMechanicalJointSeated(b, a);
  }
  const spec = getCatalogItem(b.modelId);
  const ay = a.y ?? 0;
  const by = b.y ?? 0;
  const hubY = bKind === 'gear' ? by + getGearHubLocalY(getGearTeeth(b), by) : by + spec.size.h * 0.5;
  if (aKind === 'axle' && (bKind === 'gear' || bKind === 'wheel')) {
    const axial = getCoaxialHubOffset(a, b, hubY);
    return axial !== null && Math.abs(axial) <= getAxleWorldLength(a) * 0.5 + spec.size.w * 0.5 + 1e-3;
  }
  if (aKind !== 'motor' || getMotorPinionTeeth(a) !== 0) return false;
  if (bKind === 'wheel') return isMotorSeatedInWheel(a, ay, b, by);
  if (bKind !== 'gear' && bKind !== 'axle') return false;
  const [ax, az] = rotateGridOffset(1, 0, a.rotQuarter);
  const [bx, bz] = bKind === 'axle' ? rotateGridOffset(0, 1, b.rotQuarter) : rotateGridOffset(1, 0, b.rotQuarter);
  if (Math.abs(ax * bx + az * bz) < 0.95) return false;
  const { shaftStartX, shaftLength } = getMotorShaftLayout(a.modelId);
  const seat = bKind === 'gear' ? shaftStartX + shaftLength * 0.5 :
    shaftStartX + shaftLength + getAxleWorldLength(b) * 0.5;
  const motorHubY = ay + getCatalogItem(a.modelId).size.h * 0.5;
  const otherHubY = bKind === 'axle' ? by + AXLE_HUB_LOCAL_Y : hubY;
  return Math.hypot(a.x + ax * seat - b.x, motorHubY - otherHubY, a.z + az * seat - b.z) <= 1e-3;
}

/** Find running gear seated in the chassis bearings, wheel cutouts or underside. */
export function getChassisRunningGear(
  chassis: SimComponentInstance,
  components: readonly SimComponentInstance[]
): SimComponentInstance[] {
  const { w, d } = getCarrierDimensions(chassis);
  const layout = getChassisLayout(w, d);
  const baseY = chassis.y ?? 0;
  const mounted: SimComponentInstance[] = [];
  const axles: SimComponentInstance[] = [];
  const wheelsAndGears: SimComponentInstance[] = [];

  for (const part of components) {
    const spec = getCatalogItem(part.modelId);
    const { kind } = spec;
    if (kind === 'gear') {
      wheelsAndGears.push(part);
      continue;
    }
    if (kind !== 'axle' && kind !== 'wheel' && kind !== 'caster') continue;
    const [x, z] = rotateGridOffset(part.x - chassis.x, part.z - chassis.z, -chassis.rotQuarter);
    const relativeY = (part.y ?? 0) - baseY;
    const parallel = (part.rotQuarter - chassis.rotQuarter) % 2 === 0;
    if (kind === 'axle') {
      if (parallel && Math.abs(x - layout.axleX) <= 0.04 &&
          Math.abs(relativeY + AXLE_HUB_LOCAL_Y - WHEEL_HUB_Y) <= 0.04 &&
          Math.abs(Math.abs(z) - layout.bearingZ) <= getAxleWorldLength(part) * 0.5) {
        axles.push(part);
        mounted.push(part);
      }
    } else if (kind === 'wheel') {
      if (!parallel && Math.abs(relativeY) <= 0.04 && Math.abs(x - layout.axleX) <= 0.04 &&
          Math.abs(Math.abs(z) - layout.wheelZ) <= 0.04) {
        mounted.push(part);
      } else {
        wheelsAndGears.push(part);
      }
    } else if (Math.abs(relativeY + spec.size.h - CHASSIS_CLEARANCE_Y) <= 0.04 &&
        isPointOnChassisSolid(x, z, w, d, Math.max(spec.size.w, spec.size.d) * 0.5, layout)) {
      mounted.push(part);
    }
  }

  for (const part of wheelsAndGears) {
    if (axles.some((axle) => isMechanicalJointSeated(axle, part))) mounted.push(part);
  }
  return mounted;
}

/** Derive installed reducers from exact hub seating whenever the layout changes. */
export function collectMotorWheelAdapters(
  components: readonly SimComponentInstance[],
  getBaseY: (uid: string) => number | undefined,
  adapters: Map<string, string>
): void {
  adapters.clear();
  const bareMotors = components.filter((part) =>
    getCatalogItem(part.modelId).kind === 'motor' && getMotorPinionTeeth(part) === 0
  );
  if (bareMotors.length === 0) return;
  const axles = components.filter((part) => getCatalogItem(part.modelId).kind === 'axle');
  for (const wheel of components) {
    const spec = getCatalogItem(wheel.modelId);
    if (spec.kind !== 'wheel') continue;
    const baseY = getBaseY(wheel.uid);
    if (baseY === undefined) continue;
    for (const motor of bareMotors) {
      const motorY = getBaseY(motor.uid);
      if (motorY !== undefined && isMotorSeatedInWheel(motor, motorY, wheel, baseY)) {
        if (hasAxleInHub(axles, wheel, baseY + spec.size.h * 0.5, spec.size.w * 0.5, getBaseY)) break;
        adapters.set(motor.uid, wheel.uid);
      }
    }
  }
}

/** A bare motor shaft aligns with a free hub or with the end of an axle. */
export function findMotorDirectDriveSnap(
  modelId: string,
  x: number,
  y: number,
  z: number,
  components: SimComponentInstance[],
  ignoreMotorUid?: string
): MotorDirectDriveSnap | null {
  const motorHalfHeight = getCatalogItem(modelId).size.h * 0.5;
  const { shaftStartX, shaftLength } = getMotorShaftLayout(modelId);
  const tipX = shaftStartX + shaftLength;
  const axles: SimComponentInstance[] = [];
  const bareMotors: SimComponentInstance[] = [];
  const hubs: { part: SimComponentInstance; y: number; halfWidth: number; kind: 'gear' | 'wheel' }[] = [];
  for (const part of components) {
    const spec = getCatalogItem(part.modelId);
    const base = part.y ?? 0;
    if (spec.kind === 'axle') axles.push(part);
    else if (spec.kind === 'gear') {
      hubs.push({ part, y: base + getGearHubLocalY(getGearTeeth(part), base), halfWidth: spec.size.w * 0.5, kind: 'gear' });
    } else if (spec.kind === 'wheel') {
      hubs.push({ part, y: base + spec.size.h * 0.5, halfWidth: spec.size.w * 0.5, kind: 'wheel' });
    } else if (spec.kind === 'motor' && part.uid !== ignoreMotorUid && getMotorPinionTeeth(part) === 0) {
      bareMotors.push(part);
    }
  }

  let best: MotorDirectDriveSnap | null = null;
  let bestError = DIRECT_DRIVE_SNAP_RADIUS;
  const consider = (
    centerX: number, hubY: number, centerZ: number, rot: number, shaftX: number, hint: string,
    targetUid: string, liftAxle?: MotorDirectDriveSnap['liftAxle']
  ) => {
    const targetY = hubY - motorHalfHeight;
    if (targetY < 0 || Math.abs(targetY - y) > DIRECT_DRIVE_MAX_HEIGHT_DELTA) return;
    const [dx, dz] = rotateGridOffset(shaftX, 0, rot);
    const targetX = centerX - dx;
    const targetZ = centerZ - dz;
    const error = Math.hypot(targetX - x, targetZ - z, (targetY - y) * 0.4);
    if (error >= bestError) return;
    bestError = error;
    best = {
      x: Number(targetX.toFixed(4)),
      y: Number(targetY.toFixed(4)),
      z: Number(targetZ.toFixed(4)),
      rotQuarter: rot,
      meshPoint: { x: centerX, y: hubY, z: centerZ },
      hint,
      targetUid,
      liftAxle
    };
  };

  for (const axle of axles) {
    const halfLength = getAxleWorldLength(axle) * 0.5;
    const axleBaseY = axle.y ?? 0;
    const hubY = axleBaseY + AXLE_HUB_LOCAL_Y;
    const raiseAxle = axleBaseY <= 1e-4 && y <= 1e-4 && hubY < motorHalfHeight;
    const [ax, az] = rotateGridOffset(0, 1, axle.rotQuarter);
    for (const end of [-1, 1]) {
      const reach = end * (halfLength + tipX);
      if (Math.hypot(axle.x + reach * ax - x, axle.z + reach * az - z) >= bestError) continue;
      const endX = axle.x + end * halfLength * ax;
      const endZ = axle.z + end * halfLength * az;
      const rot = (axle.rotQuarter + (end === -1 ? 1 : 3)) % 4;
      // Reject if another bare motor is already seated on this same axle end
      if (bareMotors.some((motor) => (motor.rotQuarter - rot + 4) % 4 === 0 && isMechanicalJointSeated(motor, axle))) {
        continue;
      }
      // The output shaft can enter a hub; the bearing nose needs to stay outside it.
      if (hubs.some((hub) => {
        const offset = getCoaxialHubOffset(axle, hub.part, hub.y);
        return offset !== null && Math.abs(offset) <= halfLength + hub.halfWidth &&
          end * offset + hub.halfWidth > halfLength + shaftLength - MOTOR_BEARING_PROJECTION;
      })) continue;
      const lift = raiseAxle ? { uid: axle.uid, targetHubY: motorHalfHeight } : undefined;
      consider(endX, lift?.targetHubY ?? hubY, endZ, rot, tipX,
        lift ? '车轴将抬升至电机轴心' : '已对准轴高并同轴对接车轴端', axle.uid, lift);
    }
  }

  for (const hub of hubs) {
    const { part, y: hubY, halfWidth } = hub;
    const isWheel = hub.kind === 'wheel';
    const hubFace = isWheel ? halfWidth * WHEEL_HUB_WIDTH_FACTOR : 0;
    const shaftAtSeat = isWheel ? tipX - MOTOR_WHEEL_ADAPTER_DEPTH : shaftStartX + shaftLength * 0.5;
    if (Math.hypot(part.x - x, part.z - z) > shaftAtSeat + hubFace + bestError) continue;
    if (hasAxleInHub(axles, part, hubY, halfWidth)) continue;
    for (const turn of [0, 2]) {
      const rot = (part.rotQuarter + turn) % 4;
      if (isWheel && bareMotors.some((motor) =>
        (motor.rotQuarter - rot) % 4 === 0 && isMotorSeatedInWheel(motor, motor.y ?? 0, part, part.y ?? 0)
      )) continue;
      if (!isWheel && bareMotors.some((motor) => isMechanicalJointSeated(motor, part))) continue;
      const [dx, dz] = rotateGridOffset(hubFace, 0, rot);
      consider(part.x - dx, hubY, part.z - dz, rot, shaftAtSeat,
        isWheel ? '已通过 2 转 3 mm 转接套对准轮毂' : '已同轴对准齿轮中心', part.uid);
    }
  }
  return best;
}

/** Fit the moving axle's end to the exposed shaft of a stationary motor. */
export function findAxleMotorSnap(
  axle: SimComponentInstance,
  components: readonly SimComponentInstance[]
): DirectDriveSnap | null {
  const axleY = axle.y ?? 0;
  const halfLength = getAxleWorldLength(axle) * 0.5;
  let best: DirectDriveSnap | null = null;
  let bestError = DIRECT_DRIVE_SNAP_RADIUS;
  for (const motor of components) {
    if (getCatalogItem(motor.modelId).kind !== 'motor' || getMotorPinionTeeth(motor) !== 0) continue;
    const hubY = getMechanicalHubY(motor);
    const y = hubY - AXLE_HUB_LOCAL_Y;
    if (y < 0 || y > MAX_COMPONENT_ELEVATION || Math.abs(y - axleY) > DIRECT_DRIVE_MAX_HEIGHT_DELTA) continue;
    const [ax, az] = rotateGridOffset(1, 0, motor.rotQuarter);
    const { shaftStartX, shaftLength } = getMotorShaftLayout(motor.modelId);
    const tipX = shaftStartX + shaftLength;
    const x = motor.x + ax * (tipX + halfLength);
    const z = motor.z + az * (tipX + halfLength);
    const error = Math.hypot(x - axle.x, z - axle.z, (y - axleY) * 0.4);
    if (error >= bestError) continue;
    if (components.some((part) => part.uid !== axle.uid && part.uid !== motor.uid &&
        isMechanicalJointSeated(motor, part))) continue;
    const rotQuarter = (axle.rotQuarter + ((axle.rotQuarter - motor.rotQuarter) % 2 === 0 ? 1 : 0)) % 4;
    bestError = error;
    best = {
      x: Number(x.toFixed(4)),
      y: Number(y.toFixed(4)),
      z: Number(z.toFixed(4)),
      rotQuarter,
      meshPoint: { x: motor.x + ax * tipX, y: hubY, z: motor.z + az * tipX },
      hint: '已对准电机光轴并同轴对接',
      targetUid: motor.uid
    };
  }
  return best;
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
  const z2 = getGearTeeth({ customValue: movingCustomValue });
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
  gearCustomValue: number | undefined,
  gx: number,
  gy: number,
  gz: number,
  gearRotQuarter: number,
  components: SimComponentInstance[],
  ignoreCompUid?: string
): { x: number; z: number; meshPoint: { x: number; y: number; z: number }; hint: string } | null {
  const z2 = getGearTeeth({ customValue: gearCustomValue });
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
  kind: 'motor' | 'gear' | 'axle' | 'wheel';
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
  outRpm: Map<string, number>,
  wheelAdapters?: ReadonlyMap<string, string>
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
      const { shaftStartX, shaftLength, pinionX } = getMotorShaftLayout(c.modelId);
      const driveLocalX = pinionTeeth > 0 ? pinionX : shaftStartX + shaftLength * 0.5;
      const [px, pz] = rotateGridOffset(driveLocalX, 0, c.rotQuarter);
      const [ax, az] = rotateGridOffset(1, 0, c.rotQuarter);
      elems.push({
        uid: c.uid,
        cx: c.x + px,
        cy: baseY + sp.size.h * 0.5,
        cz: c.z + pz,
        ax,
        az,
        halfLen: pinionTeeth > 0 ? 0.14 : shaftLength * 0.5,
        kind: sp.kind,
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
        kind: sp.kind,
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
        kind: sp.kind,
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
        kind: sp.kind,
        teeth: 0,
        rPitch: sp.size.h * 0.5
      });
    }
  }

  if (elems.length < 2) return;

  if (!wheelAdapters && elems.some((e) => e.kind === 'motor' && e.teeth === 0) && elems.some((e) => e.kind === 'wheel')) {
    const resolved = new Map<string, string>();
    collectMotorWheelAdapters(components, getBaseY, resolved);
    wheelAdapters = resolved;
  }

  // BFS propagation: supports arbitrary compound gear-train depth (no 5-hop truncation),
  // blocks pinion motors from fake 1:1 coaxial lock, and prevents unpowered motors from relaying external RPM.
  const queue: MechElem[] = [];
  for (const elem of elems) {
    if (outRpm.has(elem.uid)) queue.push(elem);
  }
  let head = 0;
  while (head < queue.length) {
    const src = queue[head++];
    const srcRpm = outRpm.get(src.uid);
    if (srcRpm === undefined) continue;
    for (const dst of elems) {
      if (outRpm.has(dst.uid) || dst.kind === 'motor') continue;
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

      // Case 1: Coaxial shaft coupling (bare motors only — pinion motors mesh radially in Case 2!)
      const pinionMotorBlock = src.kind === 'motor' && src.teeth > 0;
      if (!pinionMotorBlock && radDist <= 0.18 && axialDist <= src.halfLen + dst.halfLen + 0.14) {
        if (src.kind === 'motor' && dst.kind === 'wheel' && wheelAdapters?.get(src.uid) !== dst.uid) continue;
        outRpm.set(dst.uid, srcRpm * axisSign);
        queue.push(dst);
        continue;
      }
      // Case 2: External radial spur-gear meshing (opposite direction & exact Z1/Z2 ratio)
      if (
        src.teeth > 0 &&
        dst.teeth > 0 &&
        axialDist <= src.halfLen + dst.halfLen + 0.16 &&
        Math.abs(radDist - (src.rPitch + dst.rPitch)) <= 0.18
      ) {
        outRpm.set(dst.uid, -srcRpm * (src.teeth / dst.teeth) * axisSign);
        queue.push(dst);
      }
    }
  }
}
