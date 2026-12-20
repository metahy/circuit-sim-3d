import { getCatalogItem, rotateGridOffset } from './catalog';
import { SimComponentInstance, SimFrameResult } from './types';

/** Unified standard gear module in world units (shared by motor pinions, spur gears & drivetrain physics) */
export const GEAR_MODULE = 0.036;
export const MOTOR_PINION_TEETH = 10;
export const DEFAULT_SPUR_TEETH = 24;
export const MIN_GEAR_TEETH = 10;
export const MAX_GEAR_TEETH = 36;
export const GEAR_HUB_LOCAL_Y = 0.46;
export const AXLE_HUB_LOCAL_Y = 0.14;

/** Shared visual angular-velocity scale so real tooth ratios (10T -> 24T vs 36T) read clearly */
export const VISUAL_OMEGA_SCALE = 0.015;

export function getGearTeeth(comp: SimComponentInstance): number {
  const raw = comp.customValue;
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_SPUR_TEETH;
  return Math.max(MIN_GEAR_TEETH, Math.min(MAX_GEAR_TEETH, Math.round(raw)));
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
        teeth: MOTOR_PINION_TEETH,
        rPitch: getGearPitchRadius(MOTOR_PINION_TEETH)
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
        halfLen: sp.size.d * 0.5,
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
