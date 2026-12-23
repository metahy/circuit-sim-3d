import * as THREE from 'three';
import type { BreadboardSpec } from './breadboard';
import { PITCH } from './catalog';

export const SOCKET_RIM_WIDTH = 0.136;
export const SOCKET_OPENING_WIDTH = SOCKET_RIM_WIDTH * 0.72;
const DETAIL_FOOTPRINT_LIMIT = 0.055;
const DETAIL_MIN_VIEW_SLOPE = 0.35;

const socketMasks = new WeakMap<BreadboardSpec, { texture: THREE.DataTexture; bounds: THREE.Vector4 }>();

function getSocketMask(spec: BreadboardSpec) {
  let mask = socketMasks.get(spec);
  if (!mask) {
    const width = spec.maxGx - spec.minGx + 1;
    const height = spec.maxGz - spec.minGz + 1;
    const pixels = new Uint8Array(width * height);
    for (const { gx, gz } of spec.holes) {
      pixels[(gz - spec.minGz) * width + gx - spec.minGx] = 255;
    }
    const texture = new THREE.DataTexture(pixels, width, height, THREE.RedFormat);
    texture.needsUpdate = true;
    mask = { texture, bounds: new THREE.Vector4(spec.minGx, spec.minGz, width, height) };
    socketMasks.set(spec, mask);
  }
  return mask;
}

function createSocketMaterial(base: THREE.MeshStandardMaterial, spec: BreadboardSpec) {
  const material = base.clone();
  const mask = getSocketMask(spec);
  material.customProgramCacheKey = () => 'breadboard-socket-parallax';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.socketMask = { value: mask.texture };
    shader.uniforms.socketMaskBounds = { value: mask.bounds };
    shader.vertexShader = `varying vec3 vSocketFace;
varying vec3 vSocketView;
${shader.vertexShader.replace('#include <project_vertex>', `
  #include <project_vertex>
  vSocketFace = vec3(position.xz, normal.y);
  // The homogeneous view direction also handles the camera's perspective/orthographic blend.
  vec3 socketView = vec3(0.0, 0.0, projectionMatrix[3][3]) + projectionMatrix[2][3] * mvPosition.xyz;
  vSocketView = transpose(mat3(modelViewMatrix)) * socketView;
`)}`;
    shader.fragmentShader = `uniform sampler2D socketMask;
uniform vec4 socketMaskBounds;
varying vec3 vSocketFace;
varying vec3 vSocketView;
${shader.fragmentShader.replace('#include <map_fragment>', `
  #include <map_fragment>
  vec2 socketXZ = vSocketFace.xy;
  vec2 socketFootprint = fwidth(socketXZ);
  float socketPixel = max(socketFootprint.x, socketFootprint.y);
  float socketDetail = 1.0 - smoothstep(0.025, ${DETAIL_FOOTPRINT_LIMIT}, socketPixel);
  if (vSocketFace.z > 0.99 && vSocketView.y > 0.0 && socketDetail > 0.0) {
    vec2 grid = socketXZ / ${PITCH};
    vec2 cell = floor(grid + 0.5);
    vec2 local = (grid - cell) * ${PITCH};
    vec2 maskCell = cell - socketMaskBounds.xy;
    float opening = max(abs(local.x), abs(local.y));
    float aa = clamp(socketPixel * 0.48, 0.0025, 0.013);
    const float halfOpening = ${(SOCKET_OPENING_WIDTH * 0.5).toFixed(6)};
    if (opening < halfOpening + aa && all(greaterThanEqual(maskCell, vec2(0.0))) &&
        all(lessThan(maskCell, socketMaskBounds.zw)) && texelFetch(socketMask, ivec2(maskCell), 0).r > 0.5) {
      vec2 slope = vSocketView.xz / max(vSocketView.y, 0.001 * length(vSocketView));
      float tilt = length(slope);
      float detail = socketDetail * smoothstep(${DETAIL_MIN_VIEW_SLOPE}, 1.05, tilt);
      float entry = 1.0 - smoothstep(halfOpening - aa, halfOpening + aa, opening);

      // Offset the recessed floor, with the aperture and its trim anchored to the original texture.
      vec2 floorPos = local - slope * (0.042 / max(1.0, tilt * 0.65));
      float floorDist = max(abs(floorPos.x), abs(floorPos.y));
      float seeFloor = 1.0 - smoothstep(0.042 - aa, 0.042 + aa, floorDist);
      float wallShade = smoothstep(-0.035, 0.045, dot(local, slope / max(tilt, 0.001)));
      vec3 wall = mix(vec3(0.115, 0.102, 0.083), vec3(0.025, 0.021, 0.018), wallShade);
      float bladeDistance = abs(abs(floorPos.x) - 0.022);
      float blade = (1.0 - smoothstep(0.006, 0.006 + aa, bladeDistance)) *
        (1.0 - smoothstep(0.026, 0.028 + aa, abs(floorPos.y)));
      vec3 floorColor = mix(vec3(0.018, 0.017, 0.016), vec3(0.19, 0.155, 0.115), blade);
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * mix(wall, floorColor, seeFloor), entry * detail);
    }
  }
`)}`;
  };
  return material;
}

export class BreadboardFace extends THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  private detailMaterial?: THREE.MeshStandardMaterial;
  private readonly surfaceBounds: THREE.Box3;

  constructor(
    geometry: THREE.BufferGeometry,
    readonly baseMaterial: THREE.MeshStandardMaterial,
    private readonly spec: BreadboardSpec
  ) {
    super(geometry, baseMaterial);
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    this.surfaceBounds = geometry.boundingBox!;
  }

  updateSocketDetail(camera: THREE.Camera, viewportHeightPx: number, origin: THREE.Vector3, rotQuarter: number) {
    const p = camera.projectionMatrix.elements;
    const view = camera.matrixWorldInverse.elements;
    const bounds = this.surfaceBounds.max;
    const halfZ = Math.max(bounds.z, -this.surfaceBounds.min.z);
    const topY = origin.y + this.position.y + bounds.y;
    const centerZ = view[2] * origin.x + view[6] * topY + view[10] * origin.z + view[14];
    const swapAxes = rotQuarter % 2 !== 0;
    const extentZ = Math.abs(view[2]) * (swapAxes ? halfZ : bounds.x) +
      Math.abs(view[10]) * (swapAxes ? bounds.x : halfZ);
    const closestW = Math.max(0.0001, p[15] + p[11] * (centerZ + extentZ));
    // Bound the scale at the nearest side, including off-axis perspective magnification.
    const scale = 0.5 * viewportHeightPx * p[5] / closestW * Math.hypot(1, p[11] / p[0], p[11] / p[5]);
    const orthographicTop = p[11] === 0 && view[6] >= 1 / Math.hypot(1, DETAIL_MIN_VIEW_SLOPE);
    const threshold = (this.material === this.baseMaterial ? 1 : 0.9) / DETAIL_FOOTPRINT_LIMIT;
    const useDetail = !orthographicTop && scale >= threshold;
    if (useDetail === (this.material !== this.baseMaterial)) return;

    const current = this.material;
    const next = useDetail ? (this.detailMaterial ??= createSocketMaterial(this.baseMaterial, this.spec)) : this.baseMaterial;
    next.opacity = current.opacity;
    if (next.transparent !== current.transparent) {
      next.transparent = current.transparent;
      next.needsUpdate = true;
    }
    next.depthWrite = current.depthWrite;
    next.color.copy(current.color);
    next.emissive.copy(current.emissive);
    next.emissiveIntensity = current.emissiveIntensity;
    this.material = next;
  }

  disposeInactiveMaterial() {
    if (this.material === this.baseMaterial) this.detailMaterial?.dispose();
    else this.baseMaterial.dispose();
  }
}
