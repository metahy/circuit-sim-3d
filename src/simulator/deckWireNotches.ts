import { rotateGridOffset } from './catalog';

export interface DeckWireNotch {
  along: 'x' | 'z';
  across: 'x' | 'z';
  minAlong: number;
  maxAlong: number;
  innerEdge: number;
  outward: number;
}

/** Symmetric cutouts along the long sides, leaving the mounting corners intact. */
export function getDeckWireNotchProfile(width: number, depth: number) {
  return { halfLength: width / 3, innerZ: depth / 2 - 0.48, radius: 0.14 };
}

export function isPointInDeckWireNotch(width: number, depth: number, x: number, z: number): boolean {
  const { halfLength, innerZ, radius } = getDeckWireNotchProfile(width, depth);
  const fromEnd = halfLength - Math.abs(x);
  const fromInnerEdge = Math.abs(z) - innerZ;
  if (fromEnd <= 0 || fromInnerEdge <= 0) return false;
  // The two shoulders use the same quadratic corners as the plate outline.
  return fromEnd >= radius || fromInnerEdge >= radius ||
    Math.sqrt(fromEnd) + Math.sqrt(fromInnerEdge) >= Math.sqrt(radius);
}

/** Use the straight part between the rounded shoulders for wire clearance. */
export function getDeckWireNotches(
  width: number, depth: number, pose: { x: number; z: number; rotQuarter: number }
): DeckWireNotch[] {
  const { halfLength, innerZ, radius } = getDeckWireNotchProfile(width, depth);
  const along = pose.rotQuarter % 2 === 0 ? 'x' : 'z';
  const across = along === 'x' ? 'z' : 'x';
  const halfRun = halfLength - radius;
  return [-1, 1].map((sign) => {
    const [nx, nz] = rotateGridOffset(0, sign, pose.rotQuarter);
    const outward = across === 'x' ? nx : nz;
    return {
      along, across, outward,
      innerEdge: pose[across] + outward * innerZ,
      minAlong: pose[along] - halfRun,
      maxAlong: pose[along] + halfRun
    };
  });
}
