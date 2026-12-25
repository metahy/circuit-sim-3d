// Shared by the shell mesh and the harness clearance check. Positive X is the nose.
const sections = [
  // x, skirt Y, shoulder Y, roof Y, shoulder half-width, roof half-width
  [-5.78, 1.05, 1.88, 2.18, 2.27, 1.92],
  [-5.20, 1.35, 2.07, 2.45, 2.38, 1.94],
  [-4.65, 1.46, 2.26, 2.70, 2.48, 1.96],
  [-4.11, 1.22, 2.32, 3.15, 2.46, 1.80],
  [-3.05, 0.98, 2.45, 4.04, 2.43, 1.48],
  [0.95, 0.98, 2.44, 4.20, 2.31, 1.44],
  [3.02, 0.98, 2.38, 3.13, 2.43, 1.90],
  [4.12, 1.20, 2.24, 2.82, 2.45, 1.97],
  [4.65, 1.45, 2.17, 2.67, 2.46, 2.00],
  [4.92, 1.42, 2.13, 2.60, 2.46, 2.02],
  [5.23, 1.22, 1.97, 2.40, 2.36, 1.95],
  [5.80, 1.05, 1.69, 2.04, 2.19, 1.83]
];

export const shellContours = sections.map(([x, skirt, shoulder, roof, wide, narrow]) => [
  [x, skirt, -wide * 0.92], [x, shoulder, -wide], [x, roof - 0.09, -narrow], [x, roof, 0],
  [x, roof - 0.09, narrow], [x, shoulder, wide], [x, skirt, wide * 0.92]
]);

export const shellIndices: number[] = [];
const width = shellContours[0].length;
for (let row = 0; row < shellContours.length - 1; row++) {
  for (let col = 0; col < width - 1; col++) {
    const i = row * width + col;
    shellIndices.push(i, i + 1, i + width, i + 1, i + width + 1, i + width);
  }
}

// Use the same triangle diagonals as the mesh, including at the windshield.
export function getHarnessCeiling(x: number, z: number): number {
  const row = sections.findIndex((next, i) => i > 0 && x <= next[0]) - 1;
  if (row < 0 || x < sections[0][0]) return -Infinity;
  const a = shellContours[row];
  const b = shellContours[row + 1];
  const t = (x - a[0][0]) / (b[0][0] - a[0][0]);
  const lerp = (from: number, to: number) => from + (to - from) * t;
  if (Math.abs(z) > lerp(a[6][2], b[6][2])) return -Infinity;

  for (let col = 1; col < width - 2; col++) {
    const zMin = lerp(a[col][2], b[col][2]);
    const zMax = lerp(a[col + 1][2], b[col + 1][2]);
    if (z < zMin - 1e-8 || z > zMax + 1e-8) continue;
    const diagonalZ = lerp(a[col + 1][2], b[col][2]);
    const diagonalY = lerp(a[col + 1][1], b[col][1]);
    const [edgeZ, edgeY] = z < diagonalZ
      ? [zMin, lerp(a[col][1], b[col][1])]
      : [zMax, lerp(a[col + 1][1], b[col + 1][1])];
    return Math.abs(edgeZ - diagonalZ) < 1e-8
      ? diagonalY
      : diagonalY + (edgeY - diagonalY) * (z - diagonalZ) / (edgeZ - diagonalZ);
  }
  return -Infinity;
}
