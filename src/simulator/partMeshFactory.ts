import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BREADBOARD_400_HOLES, BREADBOARD_TOP_Y } from './breadboard';
import { PITCH } from './catalog';
import {
  AXLE_HUB_LOCAL_Y,
  GEAR_MODULE,
  getGearHubLocalY,
  getGearPitchRadius,
  getGearTeeth,
  MOTOR_PINION_TEETH
} from './drivetrain';
import { SimComponentInstance, SimPartCatalogItem, SimWireInstance, WireEndpoint } from './types';
import { buildOrthogonalWireCurve, WireObstacleBox } from './wireRouter';

const _xrayHsl: THREE.HSL = { h: 0, s: 0, l: 0 };

/** Lift low-luminance wire colors (e.g. dark slate GND) so occluded X-Ray silhouettes read clearly over black housings */
export function liftXrayColor(
  hex: number,
  out: THREE.Color,
  minL = 0.62,
  scratchHsl: THREE.HSL = _xrayHsl
): THREE.Color {
  out.setHex(hex);
  out.getHSL(scratchHsl);
  if (scratchHsl.l < 0.52) {
    out.setHSL(scratchHsl.h, Math.min(1, scratchHsl.s + 0.08), minL);
  }
  return out;
}

function buildSpurGearGeometry(teeth: number, thick: number): THREE.BufferGeometry {
  const rPitch = getGearPitchRadius(teeth);
  const rTip = rPitch + GEAR_MODULE;
  const rRoot = Math.max(0.08, rPitch - 1.15 * GEAR_MODULE);
  const gs = new THREE.Shape();
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2;
    const a1 = ((i + 0.22) / teeth) * Math.PI * 2;
    const a2 = ((i + 0.48) / teeth) * Math.PI * 2;
    const a3 = ((i + 0.72) / teeth) * Math.PI * 2;
    const pts: [number, number][] = [
      [Math.cos(a0) * rRoot, Math.sin(a0) * rRoot],
      [Math.cos(a1) * rTip, Math.sin(a1) * rTip],
      [Math.cos(a2) * rTip, Math.sin(a2) * rTip],
      [Math.cos(a3) * rRoot, Math.sin(a3) * rRoot]
    ];
    pts.forEach(([x, y], idx) => {
      if (i === 0 && idx === 0) gs.moveTo(x, y);
      else gs.lineTo(x, y);
    });
  }
  gs.closePath();
  const g = new THREE.ExtrudeGeometry(gs, { depth: thick, bevelEnabled: false });
  g.translate(0, 0, -thick * 0.5);
  g.rotateY(Math.PI / 2);
  return g;
}

export interface Comp3DNode {
  uid: string;
  modelId: string;
  group: THREE.Group;
  bodyMeshes: THREE.Mesh[];
  obstacleMeshes: THREE.Mesh[];
  originalColors: Map<THREE.Material, number>;
  pinAnchors: Map<
    string,
    {
      worldPos: THREE.Vector3;
      mesh: THREE.Mesh;
      padFrame: THREE.Mesh;
    }
  >;
  ledDomeMat?: THREE.MeshStandardMaterial;
  ledCoreMat?: THREE.MeshBasicMaterial;
  ledCoreMesh?: THREE.Mesh;
  ledGlowSprite?: THREE.Sprite;
  ledBaseHex?: number;
  ledOffHex?: number;
  ledLight?: THREE.PointLight;
  switchActuator?: THREE.Object3D;
  motorShaft?: THREE.Group;
  rotorGroup?: THREE.Group;
  rotorAxis?: 'x' | 'z';
  breadboardHolesMat?: THREE.MeshStandardMaterial;
  baseY: number;
  /** True only when at least one pin is physically plugged into a same-layer breadboard hole */
  isPluggedOnBoard: boolean;
}

export interface WirePlug3D {
  kind: 'dupont' | 'solder';
  group: THREE.Group;
  basePos: THREE.Vector3;
  hitCenter: THREE.Vector3;
  housingMat: THREE.MeshStandardMaterial;
  bootMat: THREE.MeshStandardMaterial;
  ring?: THREE.Mesh;
  liftY: number;
  hoverScale: number;
}

export interface Wire3DNode {
  uid: string;
  spec: SimWireInstance;
  curve: THREE.CurvePath<THREE.Vector3>;
  curveLength: number;
  fromPlug: WirePlug3D;
  toPlug: WirePlug3D;
  normalMesh: THREE.Mesh;
  normalMat: THREE.MeshStandardMaterial;
  xrayMesh: THREE.Mesh;
  xrayMat: THREE.MeshBasicMaterial;
  hitMesh: THREE.Mesh;
  particles: THREE.Mesh[];
  particleMat: THREE.MeshStandardMaterial;
  phase: number;
}

export interface SharedSceneAssets {
  breadboardTopTex: THREE.CanvasTexture;
  probeHaloTex: THREE.CanvasTexture;
  ledGlowTex: THREE.CanvasTexture;
  socketFrameGeo: THREE.BufferGeometry;
  ledCoreGeo: THREE.BufferGeometry;
  pinUnitCylGeo: THREE.BufferGeometry;
  pinElbowGeo: THREE.BufferGeometry;
  pinHitGeo: THREE.BufferGeometry;
  pinHitMat: THREE.Material;
  wireHitMat: THREE.Material;
  plugHitGeo: THREE.BufferGeometry;
  plugHitMat: THREE.Material;
  arrowGeo: THREE.BufferGeometry;
  dupontPlugGeo: THREE.BufferGeometry;
  dupontFemaleGeo: THREE.BufferGeometry;
  dupontPinGeo: THREE.BufferGeometry;
  dupontBootGeo: THREE.BufferGeometry;
  solderBeadGeo: THREE.BufferGeometry;
  solderSleeveGeo: THREE.BufferGeometry;
  dupontPinMat: THREE.Material;
  breadboardHoleGeo: THREE.BufferGeometry;
  breadboardHoleMat: THREE.Material;
  geoCache: Map<string, THREE.BufferGeometry>;
  texCache: Map<string, THREE.CanvasTexture>;
  sharedSet: Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>;
}

function getCachedGeo(
  assets: SharedSceneAssets,
  key: string,
  factory: () => THREE.BufferGeometry
): THREE.BufferGeometry {
  let geo = assets.geoCache.get(key);
  if (!geo) {
    geo = factory();
    assets.geoCache.set(key, geo);
    assets.sharedSet.add(geo);
  }
  return geo;
}

function getCachedTex(
  assets: SharedSceneAssets,
  key: string,
  factory: () => THREE.CanvasTexture
): THREE.CanvasTexture {
  let tex = assets.texCache.get(key);
  if (!tex) {
    tex = factory();
    assets.texCache.set(key, tex);
    assets.sharedSet.add(tex);
  }
  return tex;
}

/**
 * Single-shell dumbbell ceramic resistor body via LatheGeometry (zero internal end-cap disks!).
 * V coordinate is normalized linearly along the axial Y span [-halfL, +halfL] -> [0, 1]
 * so color bands paint onto exact axial positions with 360-degree symmetrical translucency.
 */
function buildResistorLatheGeo(rBody: number, bodyLen: number): THREE.BufferGeometry {
  const halfL = bodyLen * 0.47;
  const rCap = rBody * 1.12;
  const rLead = 0.024;
  const yNeck = bodyLen * 0.27;
  const yCapStart = bodyLen * 0.34;
  const yCapEnd = bodyLen * 0.43;

  const pts: THREE.Vector2[] = [
    new THREE.Vector2(rLead, -halfL),
    new THREE.Vector2(rCap * 0.72, -halfL),
    new THREE.Vector2(rCap * 0.96, -halfL + 0.015),
    new THREE.Vector2(rCap, -yCapEnd),
    new THREE.Vector2(rCap, -yCapStart),
    new THREE.Vector2((rCap + rBody) * 0.5, -(yCapStart + yNeck) * 0.5),
    new THREE.Vector2(rBody, -yNeck),
    new THREE.Vector2(rBody, 0),
    new THREE.Vector2(rBody, yNeck),
    new THREE.Vector2((rCap + rBody) * 0.5, (yCapStart + yNeck) * 0.5),
    new THREE.Vector2(rCap, yCapStart),
    new THREE.Vector2(rCap, yCapEnd),
    new THREE.Vector2(rCap * 0.96, halfL - 0.015),
    new THREE.Vector2(rCap * 0.72, halfL),
    new THREE.Vector2(rLead, halfL)
  ];

  const geo = new THREE.LatheGeometry(pts, 20);
  const posAttr = geo.attributes.position;
  const uvAttr = geo.attributes.uv;
  const invSpan = 1 / (halfL * 2);
  for (let i = 0; i < posAttr.count; i++) {
    const y = posAttr.getY(i);
    uvAttr.setY(i, Math.max(0, Math.min(1, (y + halfL) * invSpan)));
  }
  uvAttr.needsUpdate = true;
  return geo;
}

/** Procedural resistor ceramic + 4 color-band CanvasTexture (cached per color signature!) */
function createResistorBandTexture(bodyHex: number, bands: number[], bodyLen: number): THREE.CanvasTexture {
  const w = 64;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  const toCss = (hex: number) => `#${hex.toString(16).padStart(6, '0')}`;
  ctx.fillStyle = toCss(bodyHex);
  ctx.fillRect(0, 0, w, h);

  // Subtle axial shading near the bulbous end caps for realistic ceramic depth
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0.0, 'rgba(0,0,0,0.14)');
  grad.addColorStop(0.14, 'rgba(255,255,255,0.06)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.0)');
  grad.addColorStop(0.86, 'rgba(255,255,255,0.06)');
  grad.addColorStop(1.0, 'rgba(0,0,0,0.14)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const halfL = bodyLen * 0.47;
  const bandXs = [-0.24, -0.09, 0.06, 0.24].map((t) => t * (bodyLen / 0.62));
  const bandWidthFrac = 0.056 / (halfL * 2);

  bands.forEach((hex, idx) => {
    if (idx >= bandXs.length) return;
    const vCenter = (bandXs[idx] + halfL) / (halfL * 2);
    // CanvasTexture default flipY=true: v=0 maps to bottom (y=h), v=1 maps to top (y=0)
    const yCenter = (1 - vCenter) * h;
    const bh = Math.max(4, bandWidthFrac * h);
    ctx.fillStyle = toCss(hex);
    ctx.fillRect(0, yCenter - bh * 0.5, w, bh);
  });

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Single-shell 5mm LED epoxy body via LatheGeometry (flange + cylinder + hemisphere, zero internal seams!) */
function buildLedDomeLatheGeo(rFlange: number, rDome: number, flangeH: number, cylH: number): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0),
    new THREE.Vector2(rFlange, 0),
    new THREE.Vector2(rFlange, flangeH),
    new THREE.Vector2(rDome, flangeH),
    new THREE.Vector2(rDome, flangeH + cylH)
  ];
  const arcSteps = 12;
  for (let i = 1; i <= arcSteps; i++) {
    const theta = (i / arcSteps) * (Math.PI * 0.5);
    pts.push(new THREE.Vector2(Math.max(0.0005, rDome * Math.cos(theta)), flangeH + cylH + rDome * Math.sin(theta)));
  }
  return new THREE.LatheGeometry(pts, 22);
}

/** Electrolytic capacitor sleeve texture with built-in white negative polarity stripe aligned to +Z (u=0/1)! */
function createElectrolyticCapTexture(shortName: string): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, h);

  // White negative stripe centered right at u=0 / u=1 (+Z facing the negative lead!)
  const stripeHalfW = Math.round(w * 0.055);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, stripeHalfW, h);
  ctx.fillRect(w - stripeHalfW, 0, stripeHalfW, h);

  // Dark minus dashes down the negative stripe seam
  ctx.fillStyle = '#0f172a';
  for (const frac of [0.24, 0.5, 0.76]) {
    ctx.fillRect(0, h * frac - 4, stripeHalfW * 0.55, 8);
    ctx.fillRect(w - stripeHalfW * 0.55, h * frac - 4, stripeHalfW * 0.55, 8);
  }

  // Crisp capacitance label on the opposite face (u=0.5)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fbbf24';
  ctx.font = 'bold 28px monospace';
  ctx.fillText(shortName, w * 0.5, h * 0.38);
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '600 18px monospace';
  ctx.fillText('— 负极', w * 0.5, h * 0.68);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createTextCanvas(
  lines: string[],
  bg: string,
  fg: string,
  accent: string,
  w = 256,
  h = 128,
  assets?: SharedSceneAssets
): THREE.CanvasTexture {
  const build = () => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((line, i) => {
      ctx.fillStyle = i === 0 ? accent : fg;
      ctx.font = i === 0 ? 'bold 34px monospace' : '600 22px monospace';
      ctx.fillText(line, w / 2, ((i + 1) / (lines.length + 1)) * h);
    });
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  };
  if (!assets) return build();
  const key = `txt:${lines.join('|')}:${bg}:${fg}:${accent}:${w}x${h}`;
  return getCachedTex(assets, key, build);
}

export function createProbeHaloTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  const drawRounded = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  };

  ctx.save();
  ctx.shadowColor = 'rgba(255, 255, 255, 0.95)';
  ctx.shadowBlur = 28;
  drawRounded(42, 42, 172, 172, 30);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.stroke();
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}

export function createLedGlowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.28, 'rgba(255, 255, 255, 0.88)');
  grad.addColorStop(0.54, 'rgba(255, 255, 255, 0.36)');
  grad.addColorStop(0.78, 'rgba(255, 255, 255, 0.07)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}

export function createBreadboardTopTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 640;
  const ctx = c.getContext('2d')!;

  // Authentic warm ivory/cream matte ABS breadboard plastic (avoids fluorescent-white glare!)
  ctx.fillStyle = '#e4dfd2';
  ctx.fillRect(0, 0, 1024, 640);

  ctx.fillStyle = '#dc2626';
  ctx.fillRect(36, 22, 952, 6);
  ctx.fillRect(36, 558, 952, 6);

  ctx.fillStyle = '#2563eb';
  ctx.fillRect(36, 94, 952, 6);
  ctx.fillRect(36, 616, 952, 6);

  // Recessed center DIP channel
  ctx.fillStyle = '#cdc6b6';
  ctx.fillRect(28, 304, 968, 32);

  ctx.font = 'bold 26px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#dc2626';
  ctx.fillText('+', 18, 44);
  ctx.fillText('+', 1006, 44);
  ctx.fillText('+', 18, 566);
  ctx.fillText('+', 1006, 566);
  ctx.fillStyle = '#2563eb';
  ctx.fillText('−', 18, 86);
  ctx.fillText('−', 1006, 86);
  ctx.fillText('−', 18, 608);
  ctx.fillText('−', 1006, 608);

  // Align column labels 1..30 precisely to actual holes gx = -14..+15 on boardW = 30*PITCH + 0.5
  const boardW = 30 * PITCH + 0.5;
  ctx.fillStyle = '#57534e';
  ctx.font = 'bold 18px monospace';
  for (let col = 1; col <= 30; col++) {
    if (col === 1 || col % 5 === 0) {
      const gx = -15 + col;
      const x = ((gx * PITCH + boardW * 0.5) / boardW) * 1024;
      ctx.fillText(String(col), x, 122);
      ctx.fillText(String(col), x, 520);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export function createSocketFrameGeometry(): THREE.BufferGeometry {
  const outer = 0.098;
  const inner = 0.064;
  const sqShape = new THREE.Shape();
  sqShape.moveTo(-outer, -outer);
  sqShape.lineTo(outer, -outer);
  sqShape.lineTo(outer, outer);
  sqShape.lineTo(-outer, outer);
  sqShape.closePath();
  const sqHole = new THREE.Path();
  sqHole.moveTo(-inner, -inner);
  sqHole.lineTo(-inner, inner);
  sqHole.lineTo(inner, inner);
  sqHole.lineTo(inner, -inner);
  sqHole.closePath();
  sqShape.holes.push(sqHole);
  const geo = new THREE.ShapeGeometry(sqShape);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

export function createSharedSceneAssets(): SharedSceneAssets {
  const breadboardTopTex = createBreadboardTopTexture();
  const probeHaloTex = createProbeHaloTexture();
  const ledGlowTex = createLedGlowTexture();
  const socketFrameGeo = createSocketFrameGeometry();
  const ledCoreGeo = new THREE.SphereGeometry(0.095, 14, 10);
  // Unit-height vertical lead cylinder (scaled precisely per component pin so zero stubs stick out!)
  const pinUnitCylGeo = new THREE.CylinderGeometry(0.028, 0.028, 1.0, 10);
  const pinElbowGeo = new THREE.SphereGeometry(0.028, 8, 8);
  const pinHitGeo = new THREE.BoxGeometry(0.16, 0.28, 0.16);
  const pinHitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const wireHitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const plugHitGeo = new THREE.BoxGeometry(0.18, 0.28, 0.18);
  const plugHitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const arrowGeo = new THREE.ConeGeometry(0.048, 0.14, 8);
  const dupontPlugGeo = new THREE.BoxGeometry(0.15, 0.24, 0.15);
  const dupontFemaleGeo = new THREE.BoxGeometry(0.125, 0.18, 0.125);
  const dupontPinGeo = new THREE.BoxGeometry(0.045, 0.08, 0.045);
  const dupontBootGeo = new THREE.CylinderGeometry(0.042, 0.052, 0.05, 10);
  const solderBeadGeo = new THREE.SphereGeometry(0.048, 12, 10);
  const solderSleeveGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.072, 10);
  const dupontPinMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.22, metalness: 0.92 });
  const breadboardHoleGeo = new THREE.BoxGeometry(0.115, 0.025, 0.115);
  const breadboardHoleMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.9 });

  const sharedSet = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>([
    breadboardTopTex,
    probeHaloTex,
    ledGlowTex,
    socketFrameGeo,
    ledCoreGeo,
    pinUnitCylGeo,
    pinElbowGeo,
    pinHitGeo,
    pinHitMat,
    wireHitMat,
    plugHitGeo,
    plugHitMat,
    arrowGeo,
    dupontPlugGeo,
    dupontFemaleGeo,
    dupontPinGeo,
    dupontBootGeo,
    solderBeadGeo,
    solderSleeveGeo,
    dupontPinMat,
    breadboardHoleGeo,
    breadboardHoleMat
  ]);

  return {
    breadboardTopTex,
    probeHaloTex,
    ledGlowTex,
    socketFrameGeo,
    ledCoreGeo,
    pinUnitCylGeo,
    pinElbowGeo,
    pinHitGeo,
    pinHitMat,
    wireHitMat,
    plugHitGeo,
    plugHitMat,
    arrowGeo,
    dupontPlugGeo,
    dupontFemaleGeo,
    dupontPinGeo,
    dupontBootGeo,
    solderBeadGeo,
    solderSleeveGeo,
    dupontPinMat,
    breadboardHoleGeo,
    breadboardHoleMat,
    geoCache: new Map<string, THREE.BufferGeometry>(),
    texCache: new Map<string, THREE.CanvasTexture>(),
    sharedSet
  };
}

/**
 * Properly release GPU resources (BufferGeometry, Material, and dynamic CanvasTextures)
 * before clearing a scene group — eliminates WebGL memory leaks on repeated drag/rebuild!
 */
export function disposeGroupChildren(
  group: THREE.Group,
  sharedSet: Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>
) {
  const disposedGeos = new Set<THREE.BufferGeometry>();
  const disposedMats = new Set<THREE.Material>();
  const disposedTexs = new Set<THREE.Texture>();

  group.traverse((obj) => {
    // 1. Free InstancedMesh GPU instanceMatrix buffer (e.g. breadboard 400 holes)
    if (obj instanceof THREE.InstancedMesh) {
      obj.dispose();
    }
    // 2. NEVER dispose THREE.Sprite's global singleton _geometry!
    const mesh = obj as THREE.Mesh;
    if (
      !(obj instanceof THREE.Sprite) &&
      mesh.geometry &&
      !sharedSet.has(mesh.geometry) &&
      !disposedGeos.has(mesh.geometry)
    ) {
      disposedGeos.add(mesh.geometry);
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (sharedSet.has(m) || disposedMats.has(m)) continue;
        disposedMats.add(m);
        const std = m as THREE.MeshStandardMaterial;
        if (std.map && !sharedSet.has(std.map) && !disposedTexs.has(std.map)) {
          disposedTexs.add(std.map);
          std.map.dispose();
        }
        m.dispose();
      }
    }
  });
  group.clear();
}

const _thBlue = new THREE.Color(0x1d4ed8);
const _thGreen = new THREE.Color(0x10b981);
const _thYellow = new THREE.Color(0xfacc15);
const _thRed = new THREE.Color(0xef4444);
const _thScratch = new THREE.Color();

export function tempToThermalColor(tempC: number, target: THREE.Color = _thScratch): THREE.Color {
  const t = Math.max(0, Math.min(1, (tempC - 25) / 115));
  if (t < 0.33) {
    target.lerpColors(_thBlue, _thGreen, t / 0.33);
  } else if (t < 0.66) {
    target.lerpColors(_thGreen, _thYellow, (t - 0.33) / 0.33);
  } else {
    target.lerpColors(_thYellow, _thRed, (t - 0.66) / 0.34);
  }
  return target;
}

export function buildComponentNode(
  comp: SimComponentInstance,
  spec: SimPartCatalogItem,
  baseY: number,
  isPluggedOnBoard: boolean,
  assets: SharedSceneAssets,
  hitCollectors: {
    boardHitMeshes: THREE.Object3D[];
    compHitMeshes: THREE.Object3D[];
    pinHitMeshes: THREE.Object3D[];
  }
): Comp3DNode {
  const group = new THREE.Group();
  group.position.set(comp.x, baseY, comp.z);
  group.rotation.y = -(comp.rotQuarter * Math.PI) / 2;

  const bodyMeshes: THREE.Mesh[] = [];
  const obstacleMeshes: THREE.Mesh[] = [];
  const originalColors = new Map<THREE.Material, number>();
  const pinAnchors = new Map<
    string,
    { worldPos: THREE.Vector3; mesh: THREE.Mesh; padFrame: THREE.Mesh }
  >();

  const trackBody = (m: THREE.Mesh, isHit = true, isObstacle = isHit) => {
    m.castShadow = true;
    m.receiveShadow = true;
    bodyMeshes.push(m);
    if (isObstacle) obstacleMeshes.push(m);
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const rawMat of mats) {
      if (rawMat instanceof THREE.MeshStandardMaterial) {
        originalColors.set(rawMat, rawMat.color.getHex());
      }
    }
    if (isHit) {
      Object.assign(m.userData, {
        hitKind: spec.kind === 'breadboard' ? 'board' : 'comp',
        compUid: comp.uid
      });
      if (spec.kind === 'breadboard') hitCollectors.boardHitMeshes.push(m);
      else hitCollectors.compHitMeshes.push(m);
    }
    group.add(m);
  };

  let ledDomeMat: THREE.MeshStandardMaterial | undefined;
  let ledCoreMat: THREE.MeshBasicMaterial | undefined;
  let ledCoreMesh: THREE.Mesh | undefined;
  let ledGlowSprite: THREE.Sprite | undefined;
  let ledBaseHex: number | undefined;
  let ledOffHex: number | undefined;
  let ledLight: THREE.PointLight | undefined;
  let switchActuator: THREE.Object3D | undefined;
  let motorShaft: THREE.Group | undefined;
  let rotorGroup: THREE.Group | undefined;
  let rotorAxis: 'x' | 'z' | undefined;
  let breadboardHolesMat: THREE.MeshStandardMaterial | undefined;

  const bcX = spec.bodyCenter?.x ?? 0;
  const bcZ = spec.bodyCenter?.z ?? 0;

  // Per-pin vertical start Y (default 0 so breadboard parts plug straight down into holes;
  // raised-terminal batteries/motors set this to attach directly to their protruding lugs!)
  const pinBottomMap = new Map<string, number>();

  if (spec.kind === 'breadboard') {
    const { w, h, d } = spec.size;
    const sideMat = new THREE.MeshStandardMaterial({
      color: 0xd5cfc0,
      roughness: 0.68,
      metalness: 0.02,
      envMapIntensity: 0.32
    });
    const topMat = new THREE.MeshStandardMaterial({
      map: assets.breadboardTopTex,
      roughness: 0.65,
      metalness: 0.02,
      envMapIntensity: 0.3
    });
    const boardMesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), [
      sideMat,
      sideMat,
      topMat,
      sideMat,
      sideMat,
      sideMat
    ]);
    boardMesh.position.set(0, h * 0.5, 0);
    trackBody(boardMesh);

    breadboardHolesMat = assets.breadboardHoleMat.clone() as THREE.MeshStandardMaterial;
    const inst = new THREE.InstancedMesh(
      assets.breadboardHoleGeo,
      breadboardHolesMat,
      BREADBOARD_400_HOLES.length
    );
    const dummy = new THREE.Object3D();
    BREADBOARD_400_HOLES.forEach((hole, idx) => {
      dummy.position.set(hole.gx * PITCH, h + 0.002, hole.gz * PITCH);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
    });
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  } else if (spec.kind === 'battery') {
    const { w, h, d } = spec.size;
    // Center housing at x=0 and fuse protruding red/blue terminal blocks straight from right end wall to pins!
    const pinMaxX = Math.max(...spec.pins.map((p) => p.gx)) * PITCH;
    const boxW = Math.min(w, (pinMaxX - 0.16) * 2);
    const boxRightX = boxW * 0.5;

    if (spec.modelId === 'bat-9v') {
      // Classic 9V 6F22 metallic block (black lower body + brushed copper-gold top band)
      const tex = createTextCanvas(
        ['9V 6F22', `${comp.customValue ?? spec.voltage}V`],
        '#0f172a',
        '#fbbf24',
        '#f8fafc',
        256,
        128,
        assets
      );
      const sideMat = new THREE.MeshStandardMaterial({ color: 0x222c3c, roughness: 0.38, metalness: 0.25 });
      const topMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35, metalness: 0.18 });
      const goldMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.28, metalness: 0.72 });
      const mainLen = boxW * 0.72;
      const goldLen = boxW * 0.28;
      const mainBox = new THREE.Mesh(new THREE.BoxGeometry(mainLen, h, d), [
        sideMat,
        sideMat,
        topMat,
        sideMat,
        sideMat,
        sideMat
      ]);
      mainBox.position.set(-goldLen * 0.5, h * 0.5, 0);
      trackBody(mainBox);

      const goldBand = new THREE.Mesh(new THREE.BoxGeometry(goldLen, h * 0.99, d * 0.99), goldMat);
      goldBand.position.set(mainLen * 0.5, h * 0.5, 0);
      trackBody(goldBand);
    } else {
      // Open-top 2×AA (3V) or 2×18650 (7.4V) holder cradle (merged into 1 clean geometry, 6 -> 1 Draw Call!)
      const is18650 = spec.modelId === 'bat-2s';
      const trayMat = new THREE.MeshStandardMaterial({ color: 0x263143, roughness: 0.44, metalness: 0.12 });
      const wallT = 0.12;
      const trayGeoKey = `bat-tray:${boxW.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}`;
      const trayGeo = getCachedGeo(assets, trayGeoKey, () => {
        const parts: THREE.BufferGeometry[] = [];
        const addBox = (bw: number, bh: number, bd: number, tx: number, ty: number, tz: number) => {
          const g = new THREE.BoxGeometry(bw, bh, bd);
          g.translate(tx, ty, tz);
          parts.push(g);
        };
        addBox(boxW, h * 0.24, d, 0, h * 0.12, 0);
        for (const sz of [-1, 1]) {
          addBox(boxW, h * 0.76, wallT, 0, h * 0.38, sz * (d * 0.5 - wallT * 0.5));
        }
        for (const sx of [-1, 1]) {
          addBox(wallT * 1.4, h * 0.85, d, sx * (boxW * 0.5 - wallT * 0.7), h * 0.425, 0);
        }
        addBox(boxW - wallT * 2.5, h * 0.52, wallT * 0.7, 0, h * 0.32, 0);
        const merged = mergeGeometries(parts, false)!;
        parts.forEach((g) => g.dispose());
        return merged;
      });
      const trayMesh = new THREE.Mesh(trayGeo, trayMat);
      trackBody(trayMesh);

      // Two cylindrical cells nestled inside the holder, proportioned cleanly to spec.size!
      const cellR = Math.min(h * 0.34, d * 0.21);
      const cellLen = boxW - wallT * 3.8;
      const cellY = h * 0.22 + cellR;
      const cellTex = createTextCanvas(
        [is18650 ? '18650 3.7V' : 'AA 1.5V', `${comp.customValue ?? spec.voltage}V PACK`],
        is18650 ? '#1d4ed8' : '#1e293b',
        '#e2e8f0',
        '#ffffff',
        256,
        96,
        assets
      );
      const cellSideMat = new THREE.MeshStandardMaterial({ map: cellTex, roughness: 0.32, metalness: 0.18 });
      const metalCapMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 });
      const copperMat = new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.75, roughness: 0.28 });
      const cellGeo = getCachedGeo(assets, `bat-cell:${cellR.toFixed(3)}:${cellLen.toFixed(3)}`, () => {
        const g = new THREE.CylinderGeometry(cellR, cellR, cellLen, 20);
        g.rotateZ(Math.PI / 2);
        return g;
      });
      const btnGeo = getCachedGeo(assets, `bat-btn:${cellR.toFixed(3)}`, () => {
        const g = new THREE.CylinderGeometry(cellR * 0.36, cellR * 0.36, 0.06, 12);
        g.rotateZ(Math.PI / 2);
        return g;
      });
      const aaBandGeo = !is18650
        ? getCachedGeo(assets, `bat-aab:${cellR.toFixed(3)}:${cellLen.toFixed(3)}`, () => {
            // openEnded=true so no inner solid disks appear when translucent!
            const g = new THREE.CylinderGeometry(cellR + 0.005, cellR + 0.005, cellLen * 0.24, 20, 1, true);
            g.rotateZ(Math.PI / 2);
            return g;
          })
        : null;

      for (const sz of [-1, 1]) {
        const cz = sz * (d * 0.24);
        const cell = new THREE.Mesh(cellGeo, [cellSideMat, metalCapMat, metalCapMat]);
        cell.position.set(0, cellY, cz);
        trackBody(cell);

        const btn = new THREE.Mesh(btnGeo, metalCapMat);
        btn.position.set(sz * (cellLen * 0.5 + 0.025), cellY, cz);
        group.add(btn);

        if (aaBandGeo) {
          const band = new THREE.Mesh(aaBandGeo, copperMat);
          band.position.set(sz * (cellLen * 0.36), cellY, cz);
          trackBody(band, false);
        }
      }
    }

    // Protruding molded red (+) / blue (−) terminal lugs solidly attached to the battery end wall!
    for (const p of spec.pins) {
      const px = p.gx * PITCH;
      const pz = p.gz * PITCH;
      const pinTopY = p.pinY ?? 0.46;
      const lugY = pinTopY - 0.15;
      const isPos = p.polarity === '+';
      const collarColor = isPos ? 0xef4444 : 0x3b82f6;
      const lugLen = Math.max(0.18, px - boxRightX + 0.10);

      const collar = new THREE.Mesh(
        new THREE.BoxGeometry(lugLen, 0.18, 0.20),
        new THREE.MeshStandardMaterial({ color: collarColor, roughness: 0.35 })
      );
      collar.position.set(boxRightX + lugLen * 0.5 - 0.05, lugY, pz);
      trackBody(collar, false);

      // Embossed + / - top symbol on protruding terminal block
      const symMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 });
      const barH = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.02, 0.024), symMat);
      barH.position.set(boxRightX + lugLen * 0.36, lugY + 0.10, pz);
      group.add(barH);
      if (isPos) {
        const barV = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.02, 0.08), symMat);
        barV.position.set(boxRightX + lugLen * 0.36, lugY + 0.10, pz);
        group.add(barV);
      }

      // Metallic contact tab bridging straight from battery wall into the raised vertical pin post
      const tab = new THREE.Mesh(
        new THREE.BoxGeometry(lugLen + 0.04, 0.032, 0.085),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 })
      );
      tab.position.set(boxRightX + lugLen * 0.5 - 0.02, lugY + 0.04, pz);
      group.add(tab);

      // Raised terminal pin starts right inside the molded terminal lug
      pinBottomMap.set(p.id, lugY - 0.03);
    }
  } else if (spec.kind === 'regulator') {
    // Classic TO-220 LM7805 sitting directly over its 3 pins!
    const pinTopY = spec.pins[0]?.pinY ?? 0.18;
    const bodyW = spec.size.w;
    const bodyH = (spec.size.h - pinTopY) * 0.62;
    const bodyD = spec.size.d;
    const tabH = (spec.size.h - pinTopY) * 0.38;

    const regTex = createTextCanvas(['LM7805', 'IN GND 5V'], '#0f172a', '#93c5fd', '#f8fafc', 256, 128, assets);
    const bodySideMat = new THREE.MeshStandardMaterial({ color: 0x253042, roughness: 0.38, metalness: 0.12 });
    const bodyFrontMat = new THREE.MeshStandardMaterial({ map: regTex, roughness: 0.38 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(bodyW, bodyH, bodyD), [
      bodySideMat,
      bodySideMat,
      bodySideMat,
      bodySideMat,
      bodyFrontMat,
      bodySideMat
    ]);
    body.position.set(0, pinTopY + bodyH * 0.5, 0);
    trackBody(body);

    const tab = new THREE.Mesh(
      new THREE.BoxGeometry(bodyW, tabH, bodyD * 0.28),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.88, roughness: 0.22 })
    );
    tab.position.set(0, pinTopY + bodyH + tabH * 0.5 - 0.01, -bodyD * 0.35);
    trackBody(tab, false);

    const holeRing = new THREE.Mesh(
      new THREE.CylinderGeometry(tabH * 0.26, tabH * 0.26, bodyD * 0.32, 16),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.8 })
    );
    holeRing.rotation.x = Math.PI / 2;
    holeRing.position.set(0, pinTopY + bodyH + tabH * 0.52, -bodyD * 0.35);
    group.add(holeRing);

    const shoulderMat = new THREE.MeshStandardMaterial({ color: 0xdbeafe, metalness: 0.88, roughness: 0.22 });
    for (const p of spec.pins) {
      const sh = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.08, 0.042), shoulderMat);
      sh.position.set(p.gx * PITCH, pinTopY - 0.025, p.gz * PITCH);
      group.add(sh);
    }
  } else if (spec.kind === 'switch') {
    const { w, h, d } = spec.size;
    const pinTopY = spec.pins[0]?.pinY ?? 0.20;
    const isMini = spec.modelId === 'sw-mini';

    if (isMini) {
      // SS-12D00 mini slide switch: brushed steel shell + phenolic bottom plate + sliding black knob
      const basePlate = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.96, 0.07, d * 0.94),
        new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.65 })
      );
      basePlate.position.set(bcX, pinTopY + 0.035, bcZ);
      trackBody(basePlate, false);

      const shellH = h * 0.48;
      const shell = new THREE.Mesh(
        new THREE.BoxGeometry(w, shellH, d),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.78, roughness: 0.28 })
      );
      shell.position.set(bcX, pinTopY + 0.07 + shellH * 0.5, bcZ);
      trackBody(shell);

      const act = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.24, h * 0.36, d * 0.62),
        new THREE.MeshStandardMaterial({ color: 0x263143, roughness: 0.38 })
      );
      act.position.set(bcX, pinTopY + 0.07 + shellH + h * 0.16, bcZ);
      act.rotation.z = comp.switchClosed !== false ? 0.22 : -0.22;
      trackBody(act);
      switchActuator = act;
    } else {
      // KCD1-101 mini rocker switch: black flanged body + pivoting red rocker + brass spade lugs
      const bodyH = h * 0.66;
      const housing = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.92, bodyH, d * 0.9),
        new THREE.MeshStandardMaterial({ color: 0x243042, roughness: 0.42, metalness: 0.12 })
      );
      housing.position.set(bcX, pinTopY + bodyH * 0.5, bcZ);
      trackBody(housing);

      const flange = new THREE.Mesh(
        new THREE.BoxGeometry(w, 0.08, d),
        new THREE.MeshStandardMaterial({ color: 0x2d3b50, roughness: 0.4 })
      );
      flange.position.set(bcX, pinTopY + bodyH - 0.02, bcZ);
      trackBody(flange, false);

      const act = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.66, h * 0.32, d * 0.66),
        new THREE.MeshStandardMaterial({ color: spec.bodyColor ?? 0xdc2626, roughness: 0.35 })
      );
      act.position.set(bcX, pinTopY + bodyH + h * 0.12, bcZ);
      act.rotation.z = comp.switchClosed !== false ? 0.22 : -0.22;
      trackBody(act);
      switchActuator = act;

      // Wide brass terminal collars connecting switch underside straight into both pins
      const brassMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.85, roughness: 0.25 });
      for (const p of spec.pins) {
        const lug = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.10, 0.06), brassMat);
        lug.position.set(p.gx * PITCH, pinTopY - 0.02, p.gz * PITCH);
        group.add(lug);
      }
    }
  } else if (spec.kind === 'resistor') {
    const is1W = (spec.maxPower ?? 0.25) >= 1;
    const pinTopY = spec.pins[0]?.pinY ?? 0.18;
    const rBody = is1W ? 0.12 : 0.092;
    const bodyLen = is1W ? 0.68 : 0.58;
    const bodyHex = is1W ? 0x38bdf8 : 0xe7c697;
    const bands = spec.resistorBands ?? [0xdc2626, 0xdc2626, 0x92400e, 0xf59e0b];
    // On breadboard: raised with 90° bent vertical legs plugging into holes.
    // Off breadboard (desk / chassis / upper deck): lies flat on the surface with straight axial leads!
    const axisY = isPluggedOnBoard ? pinTopY : rBody * 1.12;

    // Single-shell LatheGeometry ceramic body + cached procedural color-band texture:
    // 7 meshes -> 1 mesh, ZERO internal color-band disks, 360-degree symmetrical translucency!
    const bodyGeo = getCachedGeo(assets, `res-lathe:${rBody}:${bodyLen}`, () =>
      buildResistorLatheGeo(rBody, bodyLen)
    );
    const bandTex = getCachedTex(assets, `res-tex:${bodyHex}:${bands.join(',')}:${bodyLen}`, () =>
      createResistorBandTexture(bodyHex, bands, bodyLen)
    );
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: bandTex,
      roughness: 0.44
    });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    // Rotate -90° around Z so Lathe +Y aligns with +X (bands 0..3 read left -> right!)
    body.rotation.z = -Math.PI / 2;
    body.position.set(0, axisY, 0);
    trackBody(body);

    // Exterior horizontal lead segments (exit cleanly from both ends without piercing inside the ceramic belly!)
    const wireMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 });
    const halfBody = bodyLen * 0.46;
    const pinHalfSpan = Math.abs(spec.pins[1].gx - spec.pins[0].gx) * PITCH * 0.5;
    const stubLen = Math.max(0.05, pinHalfSpan - halfBody + 0.02);
    const leadsGeo = getCachedGeo(assets, `res-leads:${pinHalfSpan.toFixed(3)}:${halfBody.toFixed(3)}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (const sx of [-1, 1]) {
        const g = new THREE.CylinderGeometry(0.026, 0.026, stubLen, 10);
        g.rotateZ(Math.PI / 2);
        g.translate(sx * (pinHalfSpan - stubLen * 0.5), 0, 0);
        parts.push(g);
      }
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    const leadMesh = new THREE.Mesh(leadsGeo, wireMat);
    leadMesh.position.set(0, axisY, 0);
    group.add(leadMesh);

    for (const p of spec.pins) {
      const elbow = new THREE.Mesh(assets.pinElbowGeo, wireMat);
      elbow.position.set(p.gx * PITCH, axisY, p.gz * PITCH);
      group.add(elbow);
    }
  } else if (spec.kind === 'capacitor') {
    const pinTopY = spec.pins[0]?.pinY ?? 0.20;
    if (spec.polarized) {
      // Single-cylinder radial electrolytic can with cached sleeve texture (built-in white negative stripe at +Z!)
      // 3 meshes -> 1 mesh, eliminating internal white-box & bottom-bung translucency artifacts!
      const r = spec.size.w * 0.5;
      const canH = spec.size.h - pinTopY;
      const capTex = getCachedTex(assets, `ecap-tex:${spec.shortName}`, () =>
        createElectrolyticCapTexture(spec.shortName)
      );
      const canGeo = getCachedGeo(assets, `ecap-geo:${r.toFixed(3)}:${canH.toFixed(3)}`, () =>
        new THREE.CylinderGeometry(r, r, canH, 24)
      );
      const body = new THREE.Mesh(canGeo, [
        new THREE.MeshStandardMaterial({ color: 0xffffff, map: capTex, roughness: 0.35 }),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.2, metalness: 0.92 }),
        new THREE.MeshStandardMaterial({ color: 0x27303e, roughness: 0.78 })
      ]);
      body.position.set(bcX, pinTopY + canH * 0.5, bcZ);
      trackBody(body);
    } else {
      // True-scale 104 ceramic disc (Ø4.8mm × 2.4mm) centered at x=+0.14 with dipped orange leg boots!
      const r = spec.size.w * 0.5;
      const thick = spec.size.d;
      const discTex = createTextCanvas(['104'], '#f59e0b', '#1e293b', '#1e293b', 128, 128, assets);
      const discMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.35 });
      const faceMat = new THREE.MeshStandardMaterial({ map: discTex, roughness: 0.35 });
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(r, r, thick, 20), [discMat, faceMat, faceMat]);
      disc.rotation.x = Math.PI / 2;
      disc.position.set(bcX, pinTopY + r + 0.05, bcZ);
      trackBody(disc);

      // Dipped ceramic epoxy "pants" seamlessly linking the orange disc down onto both vertical legs!
      for (const p of spec.pins) {
        const px = p.gx * PITCH;
        const pz = p.gz * PITCH;
        const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.036, 0.12, 10), discMat);
        boot.position.set(px, pinTopY + 0.04, pz);
        trackBody(boot, false);
      }
    }
  } else if (spec.kind === 'led') {
    // Seamless single-shell 5mm LED epoxy body via LatheGeometry (3 overlapping translucent meshes -> 1!)
    const pinTopY = spec.pins[0]?.pinY ?? 0.16;
    const rFlange = spec.size.w * 0.5;
    const rDome = rFlange * 0.86;
    const flangeH = 0.065;
    const cylH = Math.max(0.14, spec.size.h - pinTopY - flangeH - rDome);

    ledBaseHex = spec.ledColor ?? 0xe60012;
    const offScale =
      spec.modelId === 'led-red' ? 0.22 : spec.modelId === 'led-blue' ? 0.3 : 0.28;
    ledOffHex = new THREE.Color(ledBaseHex).multiplyScalar(offScale).getHex();

    ledDomeMat = new THREE.MeshStandardMaterial({
      color: ledOffHex,
      emissive: ledBaseHex,
      emissiveIntensity: 0,
      roughness: 0.24,
      transparent: true,
      opacity: 0.84
    });

    const domeGeo = getCachedGeo(
      assets,
      `led-lathe:${rFlange.toFixed(3)}:${rDome.toFixed(3)}:${flangeH.toFixed(3)}:${cylH.toFixed(3)}`,
      () => buildLedDomeLatheGeo(rFlange, rDome, flangeH, cylH)
    );
    const domeMesh = new THREE.Mesh(domeGeo, ledDomeMat);
    domeMesh.position.set(bcX, pinTopY, bcZ);
    trackBody(domeMesh);

    // Internal metallic anode/cathode lead-frame posts visible inside the translucent LED epoxy!
    const innerLeadMat = new THREE.MeshStandardMaterial({ color: 0xb8c4d4, metalness: 0.88, roughness: 0.25 });
    const innerLeadGeo = getCachedGeo(assets, `led-leads:${cylH.toFixed(3)}`, () => {
      const a = new THREE.BoxGeometry(0.045, cylH * 0.72, 0.03);
      a.translate(0, pinTopY + flangeH + cylH * 0.34, 0);
      const c = new THREE.BoxGeometry(0.085, cylH * 0.72, 0.035);
      c.translate(PITCH, pinTopY + flangeH + cylH * 0.34, 0);
      const merged = mergeGeometries([a, c], false)!;
      a.dispose();
      c.dispose();
      return merged;
    });
    group.add(new THREE.Mesh(innerLeadGeo, innerLeadMat));

    // Subtle dark cathode flat-edge indicator on the right (+X) rim
    const cathMark = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, flangeH * 0.9, rFlange * 0.95),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 })
    );
    cathMark.position.set(bcX + rFlange - 0.015, pinTopY + flangeH * 0.5, bcZ);
    trackBody(cathMark, false);

    // Stronger local PointLight casting a real colored pool onto the white breadboard when lit!
    ledLight = new THREE.PointLight(ledBaseHex, 0, 4.4, 1.45);
    ledLight.position.set(bcX, pinTopY + flangeH + cylH + 0.16, bcZ);
    group.add(ledLight);
  } else if (spec.kind === 'motor') {
    const is280 = spec.modelId === 'motor-280';
    const canLen = is280 ? 1.46 : 1.14;
    const endbellLen = is280 ? 0.22 : 0.18;
    const shaftLen = is280 ? 0.48 : 0.38;
    const cy = spec.size.h * 0.5;
    const canCenterX = 0.06;
    const steelMat = new THREE.MeshStandardMaterial({
      color: is280 ? 0x94a3b8 : 0xb8c4d4,
      roughness: 0.26,
      metalness: 0.86
    });
    const endbellMat = new THREE.MeshStandardMaterial({
      color: is280 ? 0x253042 : 0x334155,
      roughness: 0.6
    });

    if (is280) {
      const r = spec.size.h * 0.5;
      const can = new THREE.Mesh(new THREE.CylinderGeometry(r, r, canLen, 26), steelMat);
      can.rotation.z = Math.PI / 2;
      can.position.set(canCenterX, cy, 0);
      trackBody(can);

      const endbell = new THREE.Mesh(new THREE.CylinderGeometry(r - 0.015, r - 0.015, endbellLen, 24), endbellMat);
      endbell.rotation.z = Math.PI / 2;
      endbell.position.set(canCenterX - canLen * 0.5 - endbellLen * 0.5, cy, 0);
      trackBody(endbell);
    } else {
      // Iconic 130 flat-sided oval motor can
      const rZ = spec.size.d * 0.5;
      const rY = spec.size.h * 0.5;
      const can = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, canLen, 24), steelMat);
      can.rotation.z = Math.PI / 2;
      can.scale.set(rY, 1, rZ);
      can.position.set(canCenterX, cy, 0);
      trackBody(can);

      const endbell = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, endbellLen, 24), endbellMat);
      endbell.rotation.z = Math.PI / 2;
      endbell.scale.set(rY - 0.015, 1, rZ - 0.015);
      endbell.position.set(canCenterX - canLen * 0.5 - endbellLen * 0.5, cy, 0);
      trackBody(endbell);
    }

    // Solid rear brass L-shaped solder lugs emerging DIRECTLY out of the rear plastic endbell into the pins!
    const endbellBackX = canCenterX - canLen * 0.5 - endbellLen;
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.85, roughness: 0.25 });
    for (const p of spec.pins) {
      const px = p.gx * PITCH;
      const pz = p.gz * PITCH;
      const pinTopY = p.pinY ?? 0.42;
      const lugY = pinTopY - 0.14;
      const bridgeLen = Math.max(0.20, endbellBackX - px + 0.12);

      const lug = new THREE.Mesh(new THREE.BoxGeometry(bridgeLen, 0.045, 0.11), brassMat);
      lug.position.set(px + bridgeLen * 0.5 - 0.03, lugY, pz);
      trackBody(lug, false);

      const tabBack = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.15, 0.12), brassMat);
      tabBack.position.set(endbellBackX - 0.01, lugY + 0.03, pz);
      group.add(tabBack);

      pinBottomMap.set(p.id, lugY - 0.025);
    }

    motorShaft = new THREE.Group();
    motorShaft.position.set(canCenterX + canLen * 0.5 + shaftLen * 0.5, cy, 0);
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.065, 0.065, shaftLen, 12),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.2 })
    );
    shaft.rotation.z = Math.PI / 2;
    motorShaft.add(shaft);

    // Authentic 10-tooth brass drive pinion pressed onto motor shaft (meshes directly with gear-spur!)
    const pinionThick = 0.2;
    const pinionGeo = getCachedGeo(assets, `spur-gear:${MOTOR_PINION_TEETH}:${pinionThick.toFixed(3)}`, () =>
      buildSpurGearGeometry(MOTOR_PINION_TEETH, pinionThick)
    );
    const pinion = new THREE.Mesh(
      pinionGeo,
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.28, metalness: 0.78 })
    );
    pinion.position.set(shaftLen * 0.22, 0, 0);
    pinion.castShadow = true;
    motorShaft.add(pinion);

    // Subtle dark rotation index dot on the pinion face so solo motor spinning stays unmistakably visible
    const idxDot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.032, 0.032, pinionThick + 0.02, 8),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5 })
    );
    idxDot.rotation.z = Math.PI / 2;
    idxDot.position.set(shaftLen * 0.22, 0.11, 0);
    motorShaft.add(idxDot);
    group.add(motorShaft);
  } else if (spec.kind === 'chassis') {
    // True-scale 165mm × 105mm × 3mm 2WD Acrylic RC Car Chassis Deck
    const hw = spec.size.w * 0.5;
    const hd = spec.size.d * 0.5;
    const cutX1 = -hw * 0.72;
    const cutX2 = -hw * 0.20;
    const cutInZ = hd * 0.72;

    const s = new THREE.Shape();
    s.moveTo(-hw, -hd);
    s.lineTo(cutX1, -hd);
    s.lineTo(cutX1, -cutInZ);
    s.lineTo(cutX2, -cutInZ);
    s.lineTo(cutX2, -hd);
    s.lineTo(hw * 0.72, -hd);
    s.lineTo(hw, -hd * 0.62);
    s.lineTo(hw, hd * 0.62);
    s.lineTo(hw * 0.72, hd);
    s.lineTo(cutX2, hd);
    s.lineTo(cutX2, cutInZ);
    s.lineTo(cutX1, cutInZ);
    s.lineTo(cutX1, hd);
    s.lineTo(-hw, hd);
    s.closePath();

    const deckGeo = getCachedGeo(assets, `chassis-deck:${spec.modelId}`, () => {
      const g = new THREE.ExtrudeGeometry(s, {
        depth: spec.size.h,
        bevelEnabled: true,
        bevelThickness: 0.03,
        bevelSize: 0.03,
        bevelSegments: 2
      });
      g.rotateX(-Math.PI / 2);
      return g;
    });
    const deck = new THREE.Mesh(
      deckGeo,
      new THREE.MeshStandardMaterial({
        color: 0x0ea5e9,
        roughness: 0.28,
        metalness: 0.1,
        envMapIntensity: 0.45,
        transparent: true,
        opacity: 0.52,
        depthWrite: false
      })
    );
    deck.position.set(0, 0.03, 0);
    deck.userData.isAcrylicPlate = true;
    trackBody(deck);

    // Subtle mounting slot trim rails on deck
    const railMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35, metalness: 0.4 });
    for (const rz of [-hd * 0.52, hd * 0.52]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(spec.size.w * 0.68, 0.03, 0.12), railMat);
      rail.position.set(0.4, spec.size.h + 0.045, rz);
      rail.userData.isCarrierTrim = true;
      trackBody(rail, false);
    }
  } else if (spec.kind === 'deck') {
    // 2nd-tier Acrylic Standoff Deck supported by 4 gleaming brass hex standoffs!
    const { w, h, d } = spec.size;
    const plateT = 0.12;
    const legH = h - plateT;
    const plateY = legH + plateT * 0.5;

    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(w, plateT, d),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        roughness: 0.28,
        metalness: 0.1,
        envMapIntensity: 0.45,
        transparent: true,
        opacity: 0.44,
        depthWrite: false
      })
    );
    plate.position.set(0, plateY, 0);
    plate.userData.isAcrylicPlate = true;
    trackBody(plate);

    // Subtle edge trim frame around the upper deck plate so its elevation reads unmistakably in 3D
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x7dd3fc, roughness: 0.3, metalness: 0.35 });
    for (const sz of [-1, 1]) {
      const edge = new THREE.Mesh(new THREE.BoxGeometry(w, 0.035, 0.07), trimMat);
      edge.position.set(0, plateY + plateT * 0.45, sz * (d * 0.5 - 0.035));
      edge.userData.isCarrierTrim = true;
      trackBody(edge, false);
    }

    // 4 Brass M3 hexagonal standoffs (kept separate so cross-layer wires pass cleanly underneath!)
    // + 4 top stainless screw heads merged into 1 Draw Call
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.86, roughness: 0.24 });
    const screwMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.2 });
    const pxOff = w * 0.5 - 0.36;
    const pzOff = d * 0.5 - 0.32;
    const postGeo = getCachedGeo(assets, `deck-post:${legH.toFixed(3)}`, () =>
      new THREE.CylinderGeometry(0.11, 0.11, legH, 6)
    );
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const post = new THREE.Mesh(postGeo, brassMat);
        post.position.set(sx * pxOff, legH * 0.5, sz * pzOff);
        trackBody(post);
      }
    }
    const screwsGeo = getCachedGeo(assets, `deck-screws:${pxOff.toFixed(3)}:${pzOff.toFixed(3)}:${h.toFixed(3)}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const g = new THREE.CylinderGeometry(0.12, 0.12, 0.05, 12);
          g.translate(sx * pxOff, h + 0.02, sz * pzOff);
          parts.push(g);
        }
      }
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    group.add(new THREE.Mesh(screwsGeo, screwMat));
  } else if (spec.kind === 'wheel') {
    // True-scale Ø65mm × 26mm Rubber Drive Tire + Yellow 5-Spoke Rim
    // Merged spokes (5->1) and merged treads (14->1) with cached geometries: 22 -> 5 Draw Calls per wheel!
    const rOuter = spec.size.h * 0.5;
    const tireW = spec.size.w;
    rotorGroup = new THREE.Group();
    rotorGroup.position.set(0, rOuter, 0);
    rotorAxis = 'x';

    const tireGeo = getCachedGeo(assets, `wheel-tire:${rOuter.toFixed(3)}:${tireW.toFixed(3)}`, () => {
      const g = new THREE.CylinderGeometry(rOuter, rOuter, tireW, 32);
      g.rotateZ(Math.PI / 2);
      return g;
    });
    const tire = new THREE.Mesh(
      tireGeo,
      new THREE.MeshStandardMaterial({ color: 0x28313e, roughness: 0.76 })
    );
    tire.castShadow = true;
    tire.receiveShadow = true;
    tire.userData = { hitKind: 'comp', compUid: comp.uid };
    hitCollectors.compHitMeshes.push(tire);
    bodyMeshes.push(tire);
    obstacleMeshes.push(tire);
    originalColors.set(tire.material as THREE.Material, 0x28313e);
    rotorGroup.add(tire);

    const rRim = rOuter * 0.64;
    const rimGeo = getCachedGeo(assets, `wheel-rim:${rRim.toFixed(3)}:${tireW.toFixed(3)}`, () => {
      const g = new THREE.CylinderGeometry(rRim, rRim, tireW + 0.06, 24);
      g.rotateZ(Math.PI / 2);
      return g;
    });
    const rim = new THREE.Mesh(
      rimGeo,
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.35, metalness: 0.15 })
    );
    bodyMeshes.push(rim);
    originalColors.set(rim.material as THREE.Material, 0xfacc15);
    rotorGroup.add(rim);

    const spokesGeo = getCachedGeo(assets, `wheel-spokes:${rRim.toFixed(3)}:${tireW.toFixed(3)}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (let k = 0; k < 5; k++) {
        const ang = (k / 5) * Math.PI * 2;
        const g = new THREE.BoxGeometry(tireW + 0.1, rRim * 0.72, rRim * 0.18);
        g.rotateX(ang);
        g.translate(0, Math.cos(ang) * rRim * 0.44, Math.sin(ang) * rRim * 0.44);
        parts.push(g);
      }
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    rotorGroup.add(new THREE.Mesh(spokesGeo, new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5 })));

    const treadsGeo = getCachedGeo(assets, `wheel-treads:${rOuter.toFixed(3)}:${tireW.toFixed(3)}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (let k = 0; k < 14; k++) {
        const ang = (k / 14) * Math.PI * 2;
        const g = new THREE.BoxGeometry(tireW * 0.94, 0.055, 0.11);
        g.rotateX(ang);
        g.translate(0, Math.cos(ang) * (rOuter + 0.015), Math.sin(ang) * (rOuter + 0.015));
        parts.push(g);
      }
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    rotorGroup.add(new THREE.Mesh(treadsGeo, new THREE.MeshStandardMaterial({ color: 0x27272a, roughness: 0.92 })));

    const hubGeo = getCachedGeo(assets, `wheel-hub:${rOuter.toFixed(3)}:${tireW.toFixed(3)}`, () => {
      const g = new THREE.CylinderGeometry(rOuter * 0.15, rOuter * 0.15, tireW + 0.08, 14);
      g.rotateZ(Math.PI / 2);
      return g;
    });
    rotorGroup.add(new THREE.Mesh(hubGeo, new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 })));
    group.add(rotorGroup);
  } else if (spec.kind === 'axle') {
    const rodLen = spec.size.d;
    const rodR = 0.075;
    rotorGroup = new THREE.Group();
    rotorGroup.position.set(0, AXLE_HUB_LOCAL_Y, 0);
    rotorAxis = 'z';

    const rod = new THREE.Mesh(
      new THREE.CylinderGeometry(rodR, rodR, rodLen, 16),
      new THREE.MeshStandardMaterial({ color: 0xdbeafe, metalness: 0.92, roughness: 0.18 })
    );
    rod.rotation.x = Math.PI / 2;
    rod.castShadow = true;
    rod.userData = { hitKind: 'comp', compUid: comp.uid };
    hitCollectors.compHitMeshes.push(rod);
    bodyMeshes.push(rod);
    obstacleMeshes.push(rod);
    originalColors.set(rod.material as THREE.Material, 0xdbeafe);
    rotorGroup.add(rod);

    const collarsGeo = getCachedGeo(assets, `axle-collars:${rodLen.toFixed(3)}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (const cz of [-rodLen * 0.42, 0, rodLen * 0.42]) {
        const g = new THREE.CylinderGeometry(rodR * 1.6, rodR * 1.6, 0.11, 14);
        g.rotateX(Math.PI / 2);
        g.translate(0, 0, cz);
        parts.push(g);
      }
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    rotorGroup.add(new THREE.Mesh(collarsGeo, new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.82, roughness: 0.25 })));
    const keyMarker = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, rodR * 2.4, 0.45),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3 })
    );
    rotorGroup.add(keyMarker);
    group.add(rotorGroup);
  } else if (spec.kind === 'gear') {
    // Parametric nylon spur gear (10..36 teeth, unified GEAR_MODULE = 0.036; coaxial on axles, flush on desk!)
    const teeth = getGearTeeth(comp);
    const rPitch = getGearPitchRadius(teeth);
    const rTip = rPitch + GEAR_MODULE;
    const thick = spec.size.w;
    rotorGroup = new THREE.Group();
    rotorGroup.position.set(0, getGearHubLocalY(teeth, baseY), 0);
    rotorAxis = 'x';

    const gearGeo = getCachedGeo(assets, `spur-gear:${teeth}:${(thick * 0.78).toFixed(3)}`, () =>
      buildSpurGearGeometry(teeth, thick * 0.78)
    );

    const gearMesh = new THREE.Mesh(
      gearGeo,
      new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.36 })
    );
    gearMesh.castShadow = true;
    gearMesh.userData = { hitKind: 'comp', compUid: comp.uid };
    hitCollectors.compHitMeshes.push(gearMesh);
    bodyMeshes.push(gearMesh);
    obstacleMeshes.push(gearMesh);
    originalColors.set(gearMesh.material as THREE.Material, 0xf1f5f9);
    rotorGroup.add(gearMesh);

    const boss = new THREE.Mesh(
      new THREE.CylinderGeometry(Math.min(0.14, rTip * 0.3), Math.min(0.14, rTip * 0.3), thick, 16),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.82, roughness: 0.28 })
    );
    boss.rotation.z = Math.PI / 2;
    rotorGroup.add(boss);

    // Subtle radial spoke index bar so gear rotation speed & direction read clearly at a glance
    const spokeMark = new THREE.Mesh(
      new THREE.BoxGeometry(thick * 0.84, rPitch * 0.56, 0.055),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35 })
    );
    spokeMark.position.set(0, rPitch * 0.38, 0);
    rotorGroup.add(spokeMark);
    group.add(rotorGroup);
  } else if (spec.kind === 'caster') {
    // True-scale 22×22×18mm chrome ball caster wheel
    const { w, h, d } = spec.size;
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(w, h * 0.14, d),
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.85, roughness: 0.25 })
    );
    plate.position.set(0, h - h * 0.07, 0);
    trackBody(plate);

    const cup = new THREE.Mesh(
      new THREE.CylinderGeometry(w * 0.34, w * 0.42, h * 0.48, 20),
      new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.75, roughness: 0.35 })
    );
    cup.position.set(0, h * 0.58, 0);
    trackBody(cup);

    const ballR = h * 0.34;
    const ball = new THREE.Mesh(
      new THREE.SphereGeometry(ballR, 20, 16),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.96, roughness: 0.12 })
    );
    ball.position.set(0, ballR, 0);
    trackBody(ball, false);
  }

  // Automatically register EVERY non-pin body/sub-part mesh (including motor shaft/blade, resistor rod,
  // wheel spokes/treads, axle clips, gear boss, battery tabs & LED internals) so X-Ray, ghosting, thermal,
  // and burned visuals apply 100% consistently across every single sub-mesh!
  const trackedSet = new Set<THREE.Mesh>(bodyMeshes);
  group.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || obj instanceof THREE.InstancedMesh) return;
    if (trackedSet.has(obj)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    if (mats.some((m) => assets.sharedSet.has(m))) return;
    trackedSet.add(obj);
    bodyMeshes.push(obj);
    for (const rawMat of mats) {
      if (rawMat instanceof THREE.MeshStandardMaterial && !originalColors.has(rawMat)) {
        originalColors.set(rawMat, rawMat.color.getHex());
      }
    }
  });

  // Add optical LED emitter core & additive glow halo AFTER bodyMeshes traversal so they are never darkened/overwritten
  if (spec.kind === 'led' && ledBaseHex !== undefined) {
    const pinTopY = spec.pins[0]?.pinY ?? 0.16;
    const rFlange = spec.size.w * 0.5;
    const rDome = rFlange * 0.86;
    const flangeH = 0.065;
    const cylH = Math.max(0.14, spec.size.h - pinTopY - flangeH - rDome);
    const coreY = pinTopY + flangeH + cylH * 0.72;

    const coreTint = new THREE.Color(ledBaseHex).lerp(new THREE.Color(0xffffff), 0.12);
    ledCoreMat = new THREE.MeshBasicMaterial({
      color: coreTint,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false
    });
    ledCoreMesh = new THREE.Mesh(assets.ledCoreGeo, ledCoreMat);
    ledCoreMesh.position.set(bcX, coreY, bcZ);
    ledCoreMesh.visible = false;
    ledCoreMesh.renderOrder = 14;
    group.add(ledCoreMesh);

    const glowMat = new THREE.SpriteMaterial({
      map: assets.ledGlowTex,
      color: ledBaseHex,
      transparent: true,
      opacity: 0,
      blending: THREE.NormalBlending,
      depthWrite: false,
      toneMapped: false
    });
    ledGlowSprite = new THREE.Sprite(glowMat);
    ledGlowSprite.position.set(bcX, coreY + 0.09, bcZ);
    ledGlowSprite.scale.set(0.85, 0.85, 1);
    ledGlowSprite.visible = false;
    ledGlowSprite.renderOrder = 19;
    group.add(ledGlowSprite);
  }

  const isFlatAxialResistor = spec.kind === 'resistor' && !isPluggedOnBoard;
  const flatResistorAxisY = ((spec.maxPower ?? 0.25) >= 1 ? 0.12 : 0.092) * 1.12;

  group.updateMatrixWorld(true);
  for (const p of spec.pins) {
    const px = p.gx * PITCH;
    const pz = p.gz * PITCH;
    const pinTopY = isFlatAxialResistor ? flatResistorAxisY : (p.pinY ?? 0.22);
    const pinBotY = pinBottomMap.get(p.id) ?? 0;
    const pinLen = Math.max(0.12, pinTopY - pinBotY);

    const basePinColor = p.polarity === '+' ? 0xef4444 : p.polarity === '-' ? 0x3b82f6 : 0xe2e8f0;
    const pinMesh = new THREE.Mesh(
      assets.pinUnitCylGeo,
      new THREE.MeshStandardMaterial({ color: basePinColor, roughness: 0.28, metalness: 0.72 })
    );
    if (isFlatAxialResistor) {
      // Straight axial resistor lying flat off-breadboard: no downward vertical stub leg!
      pinMesh.visible = false;
    } else {
      pinMesh.scale.set(1, pinLen, 1);
      pinMesh.position.set(px, pinBotY + pinLen * 0.5, pz);
      pinMesh.renderOrder = 10;
    }
    group.add(pinMesh);

    const frameColor = p.polarity === '+' ? 0xef4444 : p.polarity === '-' ? 0x3b82f6 : 0x38bdf8;
    const padFrame = new THREE.Mesh(
      assets.socketFrameGeo,
      new THREE.MeshBasicMaterial({
        color: frameColor,
        transparent: true,
        opacity: isPluggedOnBoard ? 0.55 : 0.0,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    padFrame.position.set(px, 0.008, pz);
    padFrame.renderOrder = 18;
    group.add(padFrame);

    // Hitbox centered squarely on the actual vertical pin post (or straight axial lead tip for flat resistors)
    // visible = false eliminates invisible hitbox WebGL draw calls while Three.js Raycaster still intersects it!
    const hit = new THREE.Mesh(assets.pinHitGeo, assets.pinHitMat);
    hit.visible = false;
    hit.position.set(px, isFlatAxialResistor ? pinTopY : Math.max(0.12, pinTopY - 0.08), pz);
    hit.userData = { hitKind: 'pin', compUid: comp.uid, pinId: p.id };
    group.add(hit);
    hitCollectors.pinHitMeshes.push(hit);

    const worldPos = new THREE.Vector3(px, pinTopY, pz).applyMatrix4(group.matrixWorld);
    pinAnchors.set(p.id, { worldPos, mesh: pinMesh, padFrame });
  }

  return {
    uid: comp.uid,
    modelId: comp.modelId,
    group,
    bodyMeshes,
    obstacleMeshes,
    originalColors,
    pinAnchors,
    ledDomeMat,
    ledCoreMat,
    ledCoreMesh,
    ledGlowSprite,
    ledBaseHex,
    ledOffHex,
    ledLight,
    switchActuator,
    motorShaft,
    rotorGroup,
    rotorAxis,
    breadboardHolesMat,
    baseY,
    isPluggedOnBoard
  };
}

export function buildWirePlugNode(
  wireUid: string,
  end: 'from' | 'to',
  ep: WireEndpoint,
  pos: THREE.Vector3,
  wireColor: number,
  assets: SharedSceneAssets,
  wireRoot: THREE.Group,
  wirePlugHitMeshes: THREE.Mesh[],
  stackIndex = 0,
  outDir?: THREE.Vector3
): WirePlug3D {
  const group = new THREE.Group();
  const bootMat = new THREE.MeshStandardMaterial({ color: wireColor, roughness: 0.38 });

  if (ep.type === 'hole') {
    const housingMat = new THREE.MeshStandardMaterial({ color: 0x232e3f, roughness: 0.44, metalness: 0.15 });
    const boardTopY = Math.max(BREADBOARD_TOP_Y, pos.y - 0.31);
    const basePos = new THREE.Vector3(pos.x, boardTopY, pos.z);
    group.position.copy(basePos);

    const pinStub = new THREE.Mesh(assets.dupontPinGeo, assets.dupontPinMat);
    pinStub.position.set(0, 0.03, 0);
    group.add(pinStub);

    const housing = new THREE.Mesh(assets.dupontPlugGeo, housingMat);
    housing.position.set(0, 0.16, 0);
    housing.castShadow = true;
    group.add(housing);

    const boot = new THREE.Mesh(assets.dupontBootGeo, bootMat);
    boot.position.set(0, 0.295, 0);
    group.add(boot);

    const ring = new THREE.Mesh(
      assets.socketFrameGeo,
      new THREE.MeshBasicMaterial({ color: wireColor, side: THREE.DoubleSide })
    );
    ring.position.set(pos.x, boardTopY + 0.006, pos.z);
    ring.renderOrder = 16;
    wireRoot.add(ring);

    const hitCenter = new THREE.Vector3(pos.x, boardTopY + 0.17, pos.z);
    const plugHit = new THREE.Mesh(assets.plugHitGeo, assets.plugHitMat);
    plugHit.visible = false;
    plugHit.position.copy(hitCenter);
    plugHit.userData = { hitKind: 'wireHandle', wireUid, end };
    wireRoot.add(plugHit);
    wirePlugHitMeshes.push(plugHit);

    wireRoot.add(group);
    return { kind: 'dupont', group, basePos, hitCenter, housingMat, bootMat, ring, liftY: 0, hoverScale: 1 };
  }

  // Non-breadboard component pin: realistic bright silver solder bead + compact colored heat-shrink sleeve
  // aligned along the wire's departure direction (no bulky Dupont housing, no vertical piggyback tower!)
  const housingMat = new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.2, metalness: 0.92 });
  const basePos = pos.clone();
  group.position.copy(basePos);

  const bead = new THREE.Mesh(assets.solderBeadGeo, housingMat);
  bead.scale.set(1.0, 0.92, 1.0);
  bead.castShadow = true;
  group.add(bead);

  const dir = outDir && outDir.lengthSq() > 1e-6 ? outDir.clone().normalize() : new THREE.Vector3(0, 1, 0);
  const sleeve = new THREE.Mesh(assets.solderSleeveGeo, bootMat);
  sleeve.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  sleeve.position.copy(dir).multiplyScalar(0.052);
  group.add(sleeve);

  // Offset hit box slightly along the wire's own exit vector when multiple wires share one solder joint
  // so every wire remains individually hoverable & draggable while visually sharing one clean solder bead!
  const hitOffset = stackIndex > 0 ? 0.11 : 0.03;
  const hitCenter = basePos.clone().addScaledVector(dir, hitOffset);
  const plugHit = new THREE.Mesh(assets.plugHitGeo, assets.plugHitMat);
  plugHit.visible = false;
  plugHit.position.copy(hitCenter);
  plugHit.userData = { hitKind: 'wireHandle', wireUid, end };
  wireRoot.add(plugHit);
  wirePlugHitMeshes.push(plugHit);

  wireRoot.add(group);
  return { kind: 'solder', group, basePos, hitCenter, housingMat, bootMat, liftY: 0, hoverScale: 1 };
}

export function buildWireNode(
  w: SimWireInstance,
  pA: THREE.Vector3,
  pB: THREE.Vector3,
  layer: number,
  fromPlug: WirePlug3D,
  toPlug: WirePlug3D,
  assets: SharedSceneAssets,
  wireHitMeshes: THREE.Object3D[],
  underEntryHigh = false,
  directSolder = false,
  obstacles: WireObstacleBox[] = [],
  precomputedCurve?: THREE.CurvePath<THREE.Vector3>
): Wire3DNode {
  const curve =
    precomputedCurve ??
    buildOrthogonalWireCurve(pA, pB, layer, 0.09, underEntryHigh, directSolder, obstacles);
  const curveLength = Math.max(0.1, curve.getLength());
  const segs = Math.max(28, Math.round(curveLength * 18));

  const tubeGeo = new THREE.TubeGeometry(curve, segs, 0.026, 10, false);
  const normalMat = new THREE.MeshStandardMaterial({
    color: w.color,
    roughness: 0.38,
    metalness: 0.12,
    transparent: false,
    opacity: 1
  });
  const normalMesh = new THREE.Mesh(tubeGeo, normalMat);

  // Depth-fail X-Ray silhouette pass: shares exact tubeGeo (0 extra geometry memory!) and renders ONLY
  // occluded segments behind components/breadboards when this wire is hovered, focused, or traced.
  const xrayMat = new THREE.MeshBasicMaterial({
    color: liftXrayColor(w.color, new THREE.Color()),
    transparent: true,
    opacity: 0.44,
    depthTest: true,
    depthFunc: THREE.GreaterDepth,
    depthWrite: false
  });
  const xrayMesh = new THREE.Mesh(tubeGeo, xrayMat);
  xrayMesh.renderOrder = 32;
  xrayMesh.visible = false;

  const hitMesh = new THREE.Mesh(
    new THREE.TubeGeometry(curve, Math.max(16, Math.round(curveLength * 8)), 0.048, 6, false),
    assets.wireHitMat
  );
  hitMesh.visible = false;
  hitMesh.userData = { hitKind: 'wire', wireUid: w.uid };
  wireHitMeshes.push(hitMesh);

  const particleMat = new THREE.MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xfacc15,
    emissiveIntensity: 0.9,
    roughness: 0.25
  });
  const count = Math.max(2, Math.min(7, Math.floor(curveLength / 0.95)));
  const particles: THREE.Mesh[] = [];
  for (let k = 0; k < count; k++) {
    const m = new THREE.Mesh(assets.arrowGeo, particleMat);
    m.visible = false;
    particles.push(m);
  }

  return {
    uid: w.uid,
    spec: w,
    curve,
    curveLength,
    fromPlug,
    toPlug,
    normalMesh,
    normalMat,
    xrayMesh,
    xrayMat,
    hitMesh,
    particles,
    particleMat,
    phase: Math.random()
  };
}
