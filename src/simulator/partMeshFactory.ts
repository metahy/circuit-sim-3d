import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BREADBOARD_TOP_Y, getBreadboardSpec } from './breadboard';
import { BreadboardFace, SOCKET_OPENING_WIDTH, SOCKET_RIM_WIDTH } from './breadboardFace';
import { PITCH } from './catalog';
import { getDeckWireNotchProfile } from './deckWireNotches';
import {
  AXLE_HUB_LOCAL_Y,
  AXLE_RADIUS,
  CHASSIS_CLEARANCE_Y,
  CHASSIS_DECK_SURFACE_Y,
  CHASSIS_PLATE_THICK,
  GEAR_MODULE,
  getAxleWorldLength,
  getCarrierDimensions,
  getChassisLayout,
  getGearHubLocalY,
  getGearPitchRadius,
  getGearTeeth,
  getMotorPinionTeeth,
  getMotorShaftLayout,
  MOTOR_BEARING_PROJECTION,
  MOTOR_SHAFT_RADIUS,
  MOTOR_WHEEL_ADAPTER_DEPTH,
  WHEEL_HUB_WIDTH_FACTOR,
  WHEEL_HUB_Y
} from './drivetrain';
import { SimComponentInstance, SimPartCatalogItem, SimWireInstance, WireEndpoint } from './types';
import {
  DUPONT_BOOT_CENTER_Y, DUPONT_BOOT_HEIGHT, DUPONT_HOUSING_CENTER_Y, DUPONT_HOUSING_HEIGHT,
  DUPONT_HOUSING_WIDTH, DUPONT_PIN_INSERTION_DEPTH, DUPONT_WIRE_EXIT_Y, sampleWirePath, WIRE_RADIUS, WireTubeGeometry
} from './wireGeometry';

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

const AXLE_BORE_RADIUS = AXLE_RADIUS + 0.008;
const AXLE_BORE_CLEARANCE = AXLE_BORE_RADIUS + 0.007;
const GEAR_TOOTH_CREST_START = 0.22;
const GEAR_TOOTH_CREST_END = 0.48;

function buildAxialRing(radius: number, width: number, segments: number, bore = AXLE_BORE_RADIUS): THREE.BufferGeometry {
  const polygon = (r: number, sides: number) => Array.from({ length: sides }, (_, side) => {
    const angle = side * Math.PI * 2 / sides;
    return new THREE.Vector2(Math.cos(angle) * r, Math.sin(angle) * r);
  });
  const outline = new THREE.Shape(polygon(radius, segments));
  outline.holes.push(new THREE.Path(polygon(bore, 16)));
  const geometry = new THREE.ExtrudeGeometry(outline, { depth: width, bevelEnabled: false })
    .translate(0, 0, -width / 2)
    .rotateY(Math.PI / 2);
  // Smooth round walls while keeping the end faces and the hexagonal flats planar.
  return toCreasedNormals(geometry, Math.PI / 4);
}

function buildSpurGearGeometry(teeth: number, thick: number, bore = 0): THREE.BufferGeometry {
  const rPitch = getGearPitchRadius(teeth);
  const rTip = rPitch + GEAR_MODULE;
  const rRoot = Math.max(0.08, rPitch - 1.15 * GEAR_MODULE);
  const gs = new THREE.Shape();
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2;
    const a1 = ((i + GEAR_TOOTH_CREST_START) / teeth) * Math.PI * 2;
    const a2 = ((i + GEAR_TOOTH_CREST_END) / teeth) * Math.PI * 2;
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
  if (bore > 0) {
    const shaftHole = new THREE.Path();
    shaftHole.absarc(0, 0, bore, 0, 2 * Math.PI, true);
    gs.holes.push(shaftHole);
  }
  const g = new THREE.ExtrudeGeometry(gs, { depth: thick, bevelEnabled: false });
  g.translate(0, 0, -thick * 0.5);
  g.rotateY(Math.PI / 2);
  return g;
}

function buildMarkedPinionGeometry(teeth: number, thickness: number): THREE.BufferGeometry {
  const geometry = buildSpurGearGeometry(teeth, thickness);
  const tipRadius = getGearPitchRadius(teeth) + GEAR_MODULE;
  const toothAngle = Math.PI * 2 / teeth;
  const crestAngle = toothAngle * (GEAR_TOOTH_CREST_START + GEAR_TOOTH_CREST_END) * 0.5;
  const radialY = Math.sin(crestAngle);
  const radialZ = -Math.cos(crestAngle);
  const radialScale = 0.45 / tipRadius;
  const tangentScale = radialScale / Math.sin(toothAngle * 0.5);
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  // Project along the shaft so the stripe continues from both faces onto one tooth.
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i);
    const z = position.getZ(i);
    const radial = y * radialY + z * radialZ;
    const tangent = z * radialY - y * radialZ;
    uv.setXY(i, 0.5 + radial * radialScale, 0.5 + tangent * tangentScale);
  }
  return geometry;
}

function createPinionMarkTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 32;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#28718d';
  ctx.beginPath();
  ctx.roundRect(46, 10, 17, 12, 3);
  ctx.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Cross-sections from tip to body. The width runs along X; the thickness can
// rotate into Y at a DIP or tactile lead's bend.
type LeadSection = [x: number, y: number, z: number, width: number, ty: number, tz: number];

function buildStampedLead(sections: LeadSection[]): THREE.BufferGeometry {
  const vertices: number[] = [];
  const indices = [0, 1, 2, 0, 2, 3];
  for (const [x, y, z, width, ty, tz] of sections) {
    const half = width / 2;
    vertices.push(x - half, y - ty, z - tz, x + half, y - ty, z - tz,
      x + half, y + ty, z + tz, x - half, y + ty, z + tz);
  }
  for (let row = 0; row < sections.length - 1; row++) {
    for (let edge = 0; edge < 4; edge++) {
      const a = row * 4 + edge;
      const b = row * 4 + (edge + 1) % 4;
      indices.push(a, a + 4, b + 4, a, b + 4, b);
    }
  }
  const last = (sections.length - 1) * 4;
  indices.push(last, last + 2, last + 1, last, last + 3, last + 2);
  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  indexed.setIndex(indices);
  const geometry = indexed.toNonIndexed();
  indexed.dispose();
  geometry.computeVertexNormals();
  return geometry;
}

const stampedLeadKinds = new Set<SimPartCatalogItem['kind']>([
  'l293d', 'ne555', 'lm393', 'regulator', 'nmos', 'npn', 'button', 'switch', 'dpdt', 'potentiometer',
  'relay', 'rf_yk04', 'led', 'rgb_led'
]);

function buildStampedLeads(spec: SimPartCatalogItem, mounted: boolean): THREE.BufferGeometry {
  const bx = spec.bodyCenter?.x ?? 0;
  const bz = spec.bodyCenter?.z ?? 0;
  const parts = spec.pins.map((pin) => {
    const x = pin.gx * PITCH;
    const z = pin.gz * PITCH;
    const y = pin.pinY ?? 0.22;
    const tipY = mounted ? -0.027 : 0;
    switch (spec.kind) {
      case 'l293d':
      case 'ne555':
      case 'lm393': {
        const side = Math.sign(z - bz);
        const insideZ = bz + side * (spec.size.d / 2 - 0.176);
        return buildStampedLead([
          [x, tipY, z, 0.037, 0, 0.012],
          [x, y * 0.72, z, 0.046, 0, 0.012],
          [x, y + 0.041, z, 0.066, side * 0.006, 0.010],
          [x, y + 0.066, z - side * 0.024, 0.079, side * 0.012, 0.004],
          [x, y + 0.066, insideZ, 0.080, side * 0.012, 0]
        ]);
      }
      case 'regulator':
        return buildStampedLead([
          [x, tipY, z, 0.050, 0, 0.022],
          [x, y * 0.68, z, 0.063, 0, 0.022],
          [x, y - 0.015, z, 0.105, 0, 0.022],
          [x, y + 0.020, z, 0.105, 0, 0.022]
        ]);
      case 'nmos':
        return buildStampedLead([
          [x, tipY, z, 0.055, 0, 0.021],
          [x, y, z, 0.064, 0, 0.021],
          [x, y + 0.04, z - 0.02, 0.073, -0.01, 0.016],
          [x, y + 0.11, bz + 0.045, 0.104, -0.01, 0.016],
          [x, y + 0.14, bz + 0.025, 0.104, 0, 0.021]
        ]);
      case 'button': {
        const side = Math.sign(x - bx);
        // The tabs enter the left and right walls. Turn the strip so its width
        // runs across Z and its cross-sections follow the bend in X/Y.
        return buildStampedLead([
          [-z, tipY, x, 0.047, 0, 0.014],
          [-z, y - 0.041, x, 0.056, 0, 0.014],
          [-z, y + 0.009, x - side * 0.018, 0.062, side * 0.010, 0.009],
          [-z, y + 0.022, bx + side * 0.304, 0.065, side * 0.014, 0]
        ]).rotateY(Math.PI / 2);
      }
      case 'led': {
        const cathode = pin.id === 'cathode';
        const startY = !mounted && cathode ? tipY + 0.042 : tipY;
        const innerX = bx + (x - bx) * 0.64;
        const innerTop = y + (spec.size.h - y) * 0.56;
        const plateWidth = cathode ? 0.094 : 0.032;
        return buildStampedLead([
          [x, startY, z, 0.030, 0, 0.016],
          [x, startY + 0.026, z, 0.042, 0, 0.019],
          [x, y + 0.018, z, 0.042, 0, 0.019],
          [innerX, y + 0.088, z, 0.040, 0, 0.018],
          [innerX, innerTop - 0.052, z, 0.040, 0, 0.018],
          [innerX, innerTop, z, plateWidth, 0, cathode ? 0.030 : 0.015]
        ]);
      }
      case 'npn':
      case 'rgb_led': {
        const topY = y + 0.071;
        const spread = spec.kind === 'rgb_led' ? 0.31 : 0.38;
        const tipOffset = !mounted && spec.kind === 'rgb_led' && pin.id !== 'gnd' ? 0.042 : 0;
        const width = 0.050;
        const sections: LeadSection[] = [
          [x, tipY + tipOffset, z, width - 0.012, 0, 0.017],
          [x, tipY + tipOffset + 0.026, z, width, 0, 0.019],
          [x, y - 0.036, z, width, 0, 0.019],
          [bx + (x - bx) * spread, topY, z, width, 0, 0.019]
        ];
        if (spec.kind === 'rgb_led') {
          sections.push([bx + (x - bx) * spread, spec.size.h * 0.49, z, width, 0, 0.019]);
        }
        return buildStampedLead(sections);
      }
      default: {
        const blade = spec.modelId === 'sw-kcd1';
        const width = blade ? 0.20 : spec.kind === 'relay' && !pin.id.startsWith('coil') ? 0.096
          : spec.kind === 'rf_yk04' ? 0.064 : 0.070;
        const halfThickness = spec.kind === 'rf_yk04' ? width / 2 : 0.018;
        const tipWidth = blade && mounted ? 0.070 : width * 0.75;
        return buildStampedLead([
          [x, tipY, z, tipWidth, 0, halfThickness * 0.76],
          [x, tipY + 0.028, z, blade && mounted ? 0.070 : width, 0, halfThickness],
          [x, y + 0.024, z, width, 0, halfThickness]
        ]);
      }
    }
  });
  const merged = mergeGeometries(parts, false)!;
  parts.forEach(part => part.dispose());
  return merged;
}

export function getSlideActuatorX(spec: SimPartCatalogItem, firstPosition: boolean): number {
  return (spec.bodyCenter?.x ?? 0) + (firstPosition ? -1 : 1) * spec.size.w * 0.15;
}

export interface Comp3DNode {
  uid: string;
  modelId: string;
  group: THREE.Group;
  bodyMeshes: THREE.Mesh[];
  obstacleMeshes: THREE.Mesh[];
  wireObstacleBoxes?: readonly THREE.Box3[];
  hitMeshes: {
    boardHitMeshes: THREE.Object3D[];
    compHitMeshes: THREE.Object3D[];
    pinHitMeshes: THREE.Object3D[];
  };
  originalColors: Map<THREE.Material, number>;
  breadboardFace?: BreadboardFace;
  pinMeshes: THREE.Mesh[];
  pinAnchors: Map<
    string,
    {
      localPos: THREE.Vector3;
      worldPos: THREE.Vector3;
      padFrame: THREE.Mesh;
    }
  >;
  ledDomeMat?: THREE.MeshStandardMaterial;
  ledCoreMat?: THREE.MeshBasicMaterial;
  ledCoreMesh?: THREE.Mesh;
  ledGlowSprite?: THREE.Sprite;
  ledBaseHex?: number;
  ledOffHex?: number;
  ledLightLocalPos?: THREE.Vector3;
  switchActuator?: THREE.Object3D;
  buttonPlunger?: THREE.Object3D;
  buttonPlungerBaseY?: number;
  potKnobGroup?: THREE.Group;
  buzzerWaveRings?: THREE.Mesh[];
  buzzerWaveBaseY?: number;
  motorShaft?: THREE.Group;
  motorWheelAdapter?: THREE.Mesh;
  rotorGroup?: THREE.Group;
  rotorAxis?: 'x' | 'z';
  rfVtIndicatorMat?: THREE.MeshStandardMaterial;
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
  hoverScale: number;
}

export interface Wire3DNode {
  uid: string;
  spec: SimWireInstance;
  clearanceConflict: boolean;
  curve: THREE.CurvePath<THREE.Vector3>;
  curveLength: number;
  fromPlug: WirePlug3D;
  toPlug: WirePlug3D;
  normalMesh: THREE.Mesh;
  normalMat: THREE.MeshStandardMaterial;
  xrayMesh: THREE.Mesh;
  xrayMat: THREE.MeshBasicMaterial;
  hitLine: THREE.Line;
  particles: THREE.Mesh[];
  particleMat: THREE.MeshStandardMaterial;
  phase: number;
}

export interface SharedSceneAssets {
  probeHaloTex: THREE.CanvasTexture;
  ledGlowTex: THREE.CanvasTexture;
  socketFrameGeo: THREE.BufferGeometry;
  ledCoreGeo: THREE.BufferGeometry;
  pinUnitCylGeo: THREE.BufferGeometry;
  pinElbowGeo: THREE.BufferGeometry;
  pinHitGeo: THREE.BufferGeometry;
  pinHitMat: THREE.Material;
  wireHitMat: THREE.LineBasicMaterial;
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

/** Single-shell chamfered DO-41 axial diode capsule via LatheGeometry (zero internal disks!) */
function buildDiodeLatheGeo(rBody: number, bodyLen: number): THREE.BufferGeometry {
  const halfL = bodyLen * 0.48;
  const rLead = 0.028;
  const bevel = 0.022;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(rLead, -halfL),
    new THREE.Vector2(rBody - bevel, -halfL),
    new THREE.Vector2(rBody, -halfL + bevel),
    new THREE.Vector2(rBody, 0),
    new THREE.Vector2(rBody, halfL - bevel),
    new THREE.Vector2(rBody - bevel, halfL),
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

/** Procedural DO-41 charcoal epoxy + crisp silver cathode ring texture (single-shell, zero floating ring!) */
function createDiodeTexture(): THREE.CanvasTexture {
  const w = 64;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#1f2735';
  ctx.fillRect(0, 0, w, h);

  // Subtle axial bevel shading
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0.0, 'rgba(0,0,0,0.28)');
  grad.addColorStop(0.12, 'rgba(255,255,255,0.06)');
  grad.addColorStop(0.88, 'rgba(255,255,255,0.04)');
  grad.addColorStop(1.0, 'rgba(0,0,0,0.28)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Crisp metallic silver cathode ring near +X end (Lathe +Y = v near 0.78 -> canvas top y ~ 0.14..0.31)
  const bandTop = Math.round(h * 0.14);
  const bandH = Math.round(h * 0.17);
  const silverGrad = ctx.createLinearGradient(0, bandTop, 0, bandTop + bandH);
  silverGrad.addColorStop(0, '#cbd5e1');
  silverGrad.addColorStop(0.5, '#f8fafc');
  silverGrad.addColorStop(1, '#94a3b8');
  ctx.fillStyle = silverGrad;
  ctx.fillRect(0, bandTop, w, bandH);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Beveled housing and recessed acoustic port, revolved into one mesh. */
function buildBuzzerLatheGeo(r: number, h: number, passive: boolean): THREE.BufferGeometry {
  const rWell = r * (passive ? 0.12 : 0.16);
  const wellDepth = Math.min(0.055, h * 0.22);
  const bevel = 0.022;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0),
    new THREE.Vector2(r - bevel * 0.6, 0),
    new THREE.Vector2(r, bevel * 0.6),
    ...(passive ? [
      new THREE.Vector2(r, h * 0.18),
      new THREE.Vector2(r - 0.012, h * 0.20),
      new THREE.Vector2(r, h * 0.22)
    ] : []),
    new THREE.Vector2(r, h - bevel),
    new THREE.Vector2(r - bevel, h),
    new THREE.Vector2(rWell + 0.022, h),
    new THREE.Vector2(rWell, h - 0.012),
    new THREE.Vector2(rWell * 0.92, h - wellDepth),
    new THREE.Vector2(0.001, h - wellDepth)
  ];
  return new THREE.LatheGeometry(pts, 28);
}

/** Clean rounded-corner rectangular prism centered at X/Z=0, base at Y=0 */
function buildRoundedBoxGeo(w: number, h: number, d: number, radius: number): THREE.BufferGeometry {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const r = Math.min(radius, hw * 0.45, hd * 0.45);
  const s = new THREE.Shape();
  s.moveTo(-hw + r, -hd);
  s.lineTo(hw - r, -hd);
  s.quadraticCurveTo(hw, -hd, hw, -hd + r);
  s.lineTo(hw, hd - r);
  s.quadraticCurveTo(hw, hd, hw - r, hd);
  s.lineTo(-hw + r, hd);
  s.quadraticCurveTo(-hw, hd, -hw, hd - r);
  s.lineTo(-hw, -hd + r);
  s.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: h,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.012,
    bevelSegments: 2,
    curveSegments: 4
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0.012, 0);
  return toCreasedNormals(g, Math.PI * 0.42);
}

function buildDipBodyGeo(w: number, h: number, d: number): THREE.BufferGeometry {
  const bevel = 0.012;
  const x = w / 2 - bevel;
  const z = d / 2 - bevel;
  const notch = 0.092;
  const shape = new THREE.Shape();
  shape.moveTo(-x, -z);
  shape.lineTo(x, -z);
  shape.lineTo(x, z);
  shape.lineTo(-x, z);
  shape.lineTo(-x, notch);
  shape.absarc(-x, 0, notch, Math.PI / 2, -Math.PI / 2, true);
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, {
    depth: h - 2 * bevel,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 1,
    curveSegments: 5
  }).rotateX(-Math.PI / 2).translate(0, bevel, 0);
}

function buildUpperDeckPlate(w: number, d: number, thickness: number): THREE.BufferGeometry {
  const bevel = 0.022;
  const x = w * 0.5 - bevel;
  const z = d * 0.5 - bevel;
  const { halfLength, innerZ, radius } = getDeckWireNotchProfile(w, d);
  const end = halfLength + bevel;
  const inset = innerZ - bevel;
  const outline = new THREE.Shape();
  outline.moveTo(-x, -z);
  outline.lineTo(-end, -z);
  outline.lineTo(-end, -inset - radius);
  outline.quadraticCurveTo(-end, -inset, -end + radius, -inset);
  outline.lineTo(end - radius, -inset);
  outline.quadraticCurveTo(end, -inset, end, -inset - radius);
  outline.lineTo(end, -z);
  outline.lineTo(x, -z);
  outline.lineTo(x, z);
  outline.lineTo(end, z);
  outline.lineTo(end, inset + radius);
  outline.quadraticCurveTo(end, inset, end - radius, inset);
  outline.lineTo(-end + radius, inset);
  outline.quadraticCurveTo(-end, inset, -end, inset + radius);
  outline.lineTo(-end, z);
  outline.lineTo(-x, z);
  outline.closePath();
  return new THREE.ExtrudeGeometry(outline, {
    depth: thickness - 2 * bevel,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 1,
    curveSegments: 4
  }).rotateX(-Math.PI / 2).translate(0, bevel - thickness * 0.5, 0);
}

/** Procedural 270° calibration scale faceplate for rotary potentiometer top (scaled to wide 0.60×0.39 housing) */
function createPotDialTexture(): THREE.CanvasTexture {
  const w = 320;
  const h = 208;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0369a1';
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.5;
  // Subtle recessed inner ring outside the metallic collar (collar radius ≈ 63px)
  ctx.strokeStyle = 'rgba(224, 242, 254, 0.28)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, 70, 0.72 * Math.PI, 2.28 * Math.PI);
  ctx.stroke();

  // 270° calibration ticks sitting cleanly OUTSIDE the 63px bushing collar (r = 72..94px)
  for (let i = 0; i <= 10; i++) {
    const frac = i / 10;
    const ang = (0.75 + frac * 1.5) * Math.PI;
    const r0 = i % 5 === 0 ? 71 : 76;
    const r1 = 94;
    ctx.strokeStyle = i === 10 ? '#fbbf24' : '#e0f2fe';
    ctx.lineWidth = i % 5 === 0 ? 5.5 : 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
    ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
    ctx.stroke();
  }

  // Crisp unobstructed '10K' and '0' legends placed on the open left/right housing shoulders
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e0f2fe';
  ctx.font = 'bold 24px monospace';
  ctx.fillText('10K', 36, h * 0.5);
  ctx.fillStyle = '#bae6fd';
  ctx.font = 'bold 18px monospace';
  ctx.fillText('0%', 54, h - 26);
  ctx.fillStyle = '#fbbf24';
  ctx.fillText('MAX', w - 38, h - 26);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Concave saddle-curved KCD1-101 boat rocker geometry (ExtrudeGeometry along Z, centered at X=0, Z=0, base at Y=0) */
function buildConcaveRockerGeo(w: number, h: number, d: number): THREE.BufferGeometry {
  const hw = w * 0.5;
  const s = new THREE.Shape();
  s.moveTo(-hw * 0.88, 0);
  s.lineTo(hw * 0.88, 0);
  s.lineTo(hw, h);
  // Subtle concave thumb saddle across top
  s.quadraticCurveTo(0, h * 0.66, -hw, h);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: d - 0.016,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 2
  });
  g.translate(0, 0, -(d - 0.016) * 0.5);
  return toCreasedNormals(g, Math.PI * 0.36);
}

/** Crisp white 'I / O' rocker switch cap texture */
function createRockerCapTexture(bgHex: number): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = `#${bgHex.toString(16).padStart(6, '0')}`;
  ctx.fillRect(0, 0, w, h);

  // Subtle center shade to accentuate the concave curve
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, 'rgba(255,255,255,0.12)');
  grad.addColorStop(0.5, 'rgba(0,0,0,0.14)');
  grad.addColorStop(1, 'rgba(255,255,255,0.12)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  // Left 'I' (ON)
  ctx.beginPath();
  ctx.moveTo(w * 0.25, h * 0.3);
  ctx.lineTo(w * 0.25, h * 0.7);
  ctx.stroke();
  // Right 'O' (OFF)
  ctx.beginPath();
  ctx.arc(w * 0.75, h * 0.5, 22, 0, Math.PI * 2);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const TO220_TAB_BEVEL = 0.006;

/** TO-220 aluminum tab with chamfered corners and a through-hole. */
function buildHeatsinkTabGeo(w: number, h: number, thick: number, eyeY = h * 0.54): THREE.BufferGeometry {
  const hw = w * 0.5;
  const ch = Math.min(0.08, w * 0.12);
  const s = new THREE.Shape();
  s.moveTo(-hw, 0);
  s.lineTo(hw, 0);
  s.lineTo(hw, h - ch);
  s.lineTo(hw - ch, h);
  s.lineTo(-hw + ch, h);
  s.lineTo(-hw, h - ch);
  s.closePath();

  const hole = new THREE.Path();
  hole.absarc(0, eyeY, Math.min(h * 0.26, w * 0.16), 0, Math.PI * 2, true);
  s.holes.push(hole);

  const g = new THREE.ExtrudeGeometry(s, {
    depth: thick,
    bevelEnabled: true,
    bevelThickness: TO220_TAB_BEVEL,
    bevelSize: TO220_TAB_BEVEL,
    bevelSegments: 1,
    curveSegments: 12
  });
  g.translate(0, 0, -thick * 0.5);
  // Keep 45° chamfered flat plate faces crisp (no diagonal specular warping) while smoothing the 30° circular hole wall
  return toCreasedNormals(g, Math.PI * 0.21);
}

/** Front marking shared by the TO-220 packages. */
function createTo220Texture(modelId: string): THREE.CanvasTexture {
  const mosfet = modelId === 'mosfet-irlz44n';
  const w = 256;
  const h = 192;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#202a3b';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 10, w - 20, h - 20);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 42px monospace';
  ctx.fillText(mosfet ? 'IRLZ44N' : 'LM7805', w * 0.5, h * 0.32);

  ctx.fillStyle = '#38bdf8';
  ctx.font = '600 22px monospace';
  ctx.fillText(mosfet ? '55V · N-CHANNEL' : '+5.0V · 1.5A', w * 0.5, h * 0.58);

  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 20px monospace';
  ctx.fillText(mosfet ? 'G     D     S' : 'IN   GND   OUT', w * 0.5, h * 0.82);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Single-shell radial electrolytic aluminum can with rolled lower crimp groove & chamfered top rim */
function buildElectrolyticCanLatheGeo(r: number, h: number): THREE.BufferGeometry {
  const grooveY = h * 0.16;
  const grooveR = r * 0.935;
  const bevel = Math.min(0.024, r * 0.11);
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0),
    new THREE.Vector2(r - bevel, 0),
    new THREE.Vector2(r, bevel),
    new THREE.Vector2(r, grooveY - 0.025),
    new THREE.Vector2(grooveR, grooveY),
    new THREE.Vector2(r, grooveY + 0.025),
    new THREE.Vector2(r, h - bevel),
    new THREE.Vector2(r - bevel, h),
    new THREE.Vector2(0.001, h)
  ];
  const geo = new THREE.LatheGeometry(pts, 26);
  const posAttr = geo.attributes.position;
  const uvAttr = geo.attributes.uv;
  const invH = 1 / Math.max(0.001, h);
  for (let i = 0; i < posAttr.count; i++) {
    uvAttr.setY(i, Math.max(0, Math.min(1, posAttr.getY(i) * invH)));
  }
  uvAttr.needsUpdate = true;
  return geo;
}

/** Stamped aluminum top cap with authentic K-vent / X-vent safety scoring lines */
function createElecCapTopTexture(): THREE.CanvasTexture {
  const size = 192;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const cx = size * 0.5;
  const cy = size * 0.5;
  const grad = ctx.createRadialGradient(cx - 18, cy - 18, 6, cx, cy, size * 0.52);
  grad.addColorStop(0, '#f8fafc');
  grad.addColorStop(0.55, '#cbd5e1');
  grad.addColorStop(1, '#94a3b8');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle concentric spun-aluminum rings
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 2;
  for (const rr of [34, 58, 78]) {
    ctx.beginPath();
    ctx.arc(cx, cy, rr, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Authentic stamped K-vent safety relief groove
  ctx.strokeStyle = 'rgba(51, 65, 85, 0.52)';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 46, cy);
  ctx.lineTo(cx + 46, cy);
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + 34, cy - 34);
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + 34, cy + 34);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Seamless single-piece dipped-epoxy 104 ceramic disc capacitor via ExtrudeGeometry + smooth multi-segment bevel!
 * Unifies the circular coin disc and both organic teardrop lead sleeves into ONE continuous glossy shell,
 * with clean planar UVs on front/back faces so '104' prints directly onto the ceramic with ZERO sticker seam!
 */
function buildCeramic104Geo(rOuter: number, thick: number, pinHalfSpan: number): THREE.BufferGeometry {
  const bevelSize = 0.034;
  const bevelThick = Math.min(0.046, thick * 0.35);
  const depth = Math.max(0.024, thick - bevelThick * 2);
  const R = Math.max(0.12, rOuter - bevelSize);
  const legX = pinHalfSpan;
  const legTipY = -(R + 0.008);
  const hwTip = 0.004;

  const s = new THREE.Shape();
  const outerAng = Math.acos(Math.min(0.96, (legX + hwTip) / R));
  const innerAng = Math.acos(Math.min(0.96, (legX - 0.048) / R));

  // Start at right leg outer junction on the circle and sweep counter-clockwise over the top
  const startA = -outerAng;
  const endA = Math.PI + outerAng;
  const topSteps = 20;
  for (let i = 0; i <= topSteps; i++) {
    const a = startA + (i / topSteps) * (endA - startA);
    const x = Math.cos(a) * R;
    const y = Math.sin(a) * R;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }

  // Left organic teardrop lead sleeve
  s.quadraticCurveTo(-(legX + 0.012), legTipY * 0.72, -(legX + hwTip), legTipY);
  s.lineTo(-(legX - hwTip), legTipY);
  s.quadraticCurveTo(-(legX - 0.022), legTipY * 0.78, -Math.cos(innerAng) * R, -Math.sin(innerAng) * R);

  // Smooth bottom belly arc between the two dipped sleeves
  const botStart = Math.PI + innerAng;
  const botEnd = Math.PI * 2 - innerAng;
  const botSteps = 6;
  for (let i = 1; i <= botSteps; i++) {
    const a = botStart + (i / botSteps) * (botEnd - botStart);
    s.lineTo(Math.cos(a) * R, Math.sin(a) * R);
  }

  // Right organic teardrop lead sleeve back to start
  s.quadraticCurveTo(legX - 0.022, legTipY * 0.78, legX - hwTip, legTipY);
  s.lineTo(legX + hwTip, legTipY);
  s.quadraticCurveTo(legX + 0.012, legTipY * 0.72, Math.cos(startA) * R, Math.sin(startA) * R);
  s.closePath();

  const g = new THREE.ExtrudeGeometry(s, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevelThick,
    bevelSize,
    bevelSegments: 3,
    curveSegments: 6
  });
  g.translate(0, 0, -depth * 0.5);
  g.computeVertexNormals();

  // Remap UVs so front/back flat faces get crisp upright '104' text while beveled rims sample pure ceramic orange!
  const pos = g.attributes.position;
  const norm = g.attributes.normal;
  const uv = g.attributes.uv;
  const uvSpan = rOuter * 2.05;
  for (let i = 0; i < pos.count; i++) {
    const nz = norm.getZ(i);
    if (Math.abs(nz) > 0.72) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      let u = px / uvSpan + 0.5;
      const v = py / uvSpan + 0.5;
      if (nz < 0) u = 1 - u; // Upright left-to-right on back face too
      uv.setXY(i, Math.max(0.02, Math.min(0.98, u)), Math.max(0.02, Math.min(0.98, v)));
    } else {
      // Sample solid glossy ceramic corner pixel so silkscreen text never bleeds onto the rounded edge
      uv.setXY(i, 0.02, 0.02);
    }
  }
  uv.needsUpdate = true;
  // Average vertex normals across shared positions so ExtrudeGeometry's non-indexed triangles shade silky-smooth like LatheGeometry!
  return toCreasedNormals(g, Math.PI * 0.45);
}

/** Glossy dipped ceramic orange texture with laser-printed '104' & authentic ceramic underline */
function createCeramic104Texture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  // Warm authentic dipped ceramic disc ochre-orange
  ctx.fillStyle = '#e59a2d';
  ctx.fillRect(0, 0, size, size);

  // Crisp charcoal '104' marking centered cleanly on the coin face
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#1e1b18';
  ctx.font = 'bold 54px monospace';
  ctx.fillText('104', size * 0.5, size * 0.48);

  // Classic thin underline bar printed below '104' on real ceramic disc capacitors
  ctx.fillRect(size * 0.34, size * 0.62, size * 0.32, 6);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Chamfered cylindrical battery cell with rolled top/bottom shoulder crimps */
function buildBatteryCellLatheGeo(r: number, len: number): THREE.BufferGeometry {
  const hl = len * 0.5;
  const bevel = Math.min(0.032, r * 0.16);
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, -hl),
    new THREE.Vector2(r - bevel, -hl),
    new THREE.Vector2(r, -hl + bevel),
    new THREE.Vector2(r, hl - bevel),
    new THREE.Vector2(r - bevel, hl),
    new THREE.Vector2(0.001, hl)
  ];
  const g = new THREE.LatheGeometry(pts, 24);
  const posAttr = g.attributes.position;
  const uvAttr = g.attributes.uv;
  const invLen = 1 / Math.max(0.001, len);
  for (let i = 0; i < posAttr.count; i++) {
    uvAttr.setY(i, Math.max(0, Math.min(1, (posAttr.getY(i) + hl) * invLen)));
  }
  uvAttr.needsUpdate = true;
  g.rotateZ(Math.PI / 2);
  return g;
}

/** High-contrast cylindrical battery wrap texture (18650 cobalt blue or AA charcoal + copper band) */
function createBatteryCellTexture(is18650: boolean): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = is18650 ? '#1d4ed8' : '#1e293b';
  ctx.fillRect(0, 0, w, h);

  // Authentic metallic shoulder band near positive end
  ctx.fillStyle = is18650 ? '#60a5fa' : '#d97706';
  ctx.fillRect(0, 0, w, Math.round(h * 0.24));
  ctx.fillStyle = is18650 ? '#eff6ff' : '#fef3c7';
  ctx.fillRect(0, Math.round(h * 0.24), w, 6);

  // Subtle dark negative collar band
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, Math.round(h * 0.88), w, Math.round(h * 0.12));

  // Crisp printed voltage & polarity markings aligned to u=0.25 (+Y top face after rotateZ(PI/2)!)
  const topU = w * 0.25;
  ctx.save();
  ctx.translate(topU, h * 0.56);
  ctx.rotate(Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 26px monospace';
  ctx.fillText(is18650 ? '18650 Li-Ion' : 'AA ALKALINE', 0, -14);
  ctx.fillStyle = is18650 ? '#bae6fd' : '#fcd34d';
  ctx.font = 'bold 20px monospace';
  ctx.fillText(is18650 ? '3.7V' : '1.5V', 0, 14);
  ctx.restore();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 30px monospace';
  ctx.fillText('+', topU, h * 0.12);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Chamfered stamped-steel DC motor can with front bearing boss ring */
function buildMotorCanLatheGeo(r: number, len: number): THREE.BufferGeometry {
  const hl = len * 0.5;
  const ch = Math.min(0.055, r * 0.14);
  const bossR = r * 0.36;
  const bossH = MOTOR_BEARING_PROJECTION;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, -hl),
    new THREE.Vector2(r - ch * 0.5, -hl),
    new THREE.Vector2(r, -hl + ch * 0.5),
    new THREE.Vector2(r, hl - ch),
    new THREE.Vector2(r - ch, hl),
    new THREE.Vector2(bossR + 0.02, hl),
    new THREE.Vector2(bossR, hl + bossH),
    new THREE.Vector2(0.001, hl + bossH)
  ];
  const g = new THREE.LatheGeometry(pts, 28);
  const position = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < position.count; i++) {
    uv.setY(i, THREE.MathUtils.clamp((position.getY(i) + hl) / len, 0, 1));
  }
  g.rotateZ(-Math.PI / 2);
  return g;
}

function createMotorCanTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#27313d';
  for (const x of [0, canvas.width / 2, canvas.width]) {
    ctx.beginPath();
    ctx.roundRect(x - 5, 23, 10, 36, 3);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function flattenMotorCan(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const position = geometry.getAttribute('position');
  const flatSide = 0.76;
  for (let i = 0; i < position.count; i++) {
    position.setY(i, THREE.MathUtils.clamp(position.getY(i), -flatSide, flatSide) / flatSide);
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** Rounded-shoulder rubber drive tire profile with recessed wheel rim cavity */
function buildTireLatheGeo(rOuter: number, rRim: number, width: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const sh = Math.min(0.07, width * 0.14);
  const rInner = rRim * 0.96;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(rInner, -hw * 0.62),
    new THREE.Vector2(rInner, -hw + 0.02),
    new THREE.Vector2(rOuter - sh, -hw),
    new THREE.Vector2(rOuter, -hw + sh),
    new THREE.Vector2(rOuter, hw - sh),
    new THREE.Vector2(rOuter - sh, hw),
    new THREE.Vector2(rInner, hw - 0.02),
    new THREE.Vector2(rInner, hw * 0.62)
  ];
  const g = new THREE.LatheGeometry(pts, 32);
  g.rotateZ(Math.PI / 2);
  return g;
}

const LED_LENS_BEVEL = 0.014;

function getLedLensShape(spec: SimPartCatalogItem) {
  const pinY = spec.pins[0]?.pinY ?? 0.16;
  const baseY = pinY + (spec.kind === 'rgb_led' ? 0.05 : 0);
  const rFlange = spec.size.w * 0.5;
  const rDome = rFlange * 0.86;
  const flangeH = 0.065;
  const cylH = Math.max(0.14, spec.size.h - baseY - flangeH - rDome);
  return { baseY, rFlange, rDome, flangeH, cylH };
}

export function getLedWireObstacleBoxes(spec: SimPartCatalogItem): readonly THREE.Box3[] {
  const { baseY, rFlange, rDome, flangeH, cylH } = getLedLensShape(spec);
  const x = spec.bodyCenter?.x ?? 0;
  const z = spec.bodyCenter?.z ?? 0;
  // Keep the wider part of the rounded shoulder in the flange box.
  const splitY = baseY + flangeH + (spec.kind === 'led' ? LED_LENS_BEVEL : 0);
  return [
    new THREE.Box3(
      new THREE.Vector3(x - rFlange, baseY, z - rFlange),
      new THREE.Vector3(x + rFlange, splitY, z + rFlange)
    ),
    new THREE.Box3(
      new THREE.Vector3(x - rDome, splitY, z - rDome),
      new THREE.Vector3(x + rDome, baseY + flangeH + cylH + rDome, z + rDome)
    )
  ];
}

function buildLedDomeGeometry(rFlange: number, rDome: number, flangeH: number, cylH: number): THREE.BufferGeometry {
  const edge = LED_LENS_BEVEL;
  const shoulderY = flangeH + cylH;
  const profile = [
    [rFlange - edge, 0],
    [rFlange, edge],
    [rFlange, flangeH - edge],
    [rFlange - edge, flangeH],
    [rDome + edge, flangeH],
    [rDome, flangeH + edge],
    [rDome, shoulderY]
  ];
  const arcSteps = 9;
  for (let i = 1; i < arcSteps; i++) {
    const angle = i * Math.PI / (2 * arcSteps);
    profile.push([rDome * Math.cos(angle), shoulderY + rDome * Math.sin(angle)]);
  }

  // Share vertices across the wrap and close each pole with a triangle fan.
  const segments = 22;
  const positions = [0, 0, 0];
  const indices: number[] = [];
  for (const [radius, y] of profile) {
    // Recess the cathode marker into the lower bevel so the upper rim stays circular.
    const xLimit = y <= edge ? rFlange - edge : radius;
    for (let side = 0; side < segments; side++) {
      const angle = side * Math.PI * 2 / segments;
      positions.push(Math.min(radius * Math.sin(angle), xLimit), y, radius * Math.cos(angle));
    }
  }
  const top = positions.length / 3;
  positions.push(0, shoulderY + rDome, 0);
  for (let side = 0; side < segments; side++) {
    const next = (side + 1) % segments;
    indices.push(0, next + 1, side + 1);
    for (let ring = 0; ring < profile.length - 1; ring++) {
      const a = 1 + ring * segments + side;
      const b = 1 + ring * segments + next;
      indices.push(a, b, b + segments, a, b + segments, a + segments);
    }
    indices.push(top - segments + side, top - segments + next, top);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Electrolytic capacitor sleeve texture with white negative stripe + downward arrows aligned to +Z (u=0/1)! */
function createElectrolyticCapTexture(shortName: string, maxVoltage = 16): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, h);

  // White/silver negative polarity stripe centered right at u=0 / u=1 (+Z facing the negative lead!)
  const stripeHalfW = Math.round(w * 0.072);
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, stripeHalfW, h);
  ctx.fillRect(w - stripeHalfW, 0, stripeHalfW, h);

  // Bold dark minus signs + downward arrows pointing straight to the negative lead across the u=0/1 seam
  ctx.fillStyle = '#0f172a';
  const dashHalfW = Math.round(stripeHalfW * 0.62);
  for (const frac of [0.22, 0.52]) {
    ctx.fillRect(0, h * frac - 4, dashHalfW, 8);
    ctx.fillRect(w - dashHalfW, h * frac - 4, dashHalfW, 8);
  }
  const aw = Math.round(stripeHalfW * 0.58);
  const ayTop = Math.round(h * 0.72);
  const ayBot = Math.round(h * 0.88);
  ctx.beginPath();
  ctx.moveTo(0, ayTop);
  ctx.lineTo(aw, ayTop);
  ctx.lineTo(0, ayBot);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(w, ayTop);
  ctx.lineTo(w - aw, ayTop);
  ctx.lineTo(w, ayBot);
  ctx.closePath();
  ctx.fill();

  // Repeat the rating on both flanks, leaving the negative stripe clear.
  const capLabel = shortName.replace(/\s*电容$/, '');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const x of [w * 0.29, w * 0.71]) {
    ctx.fillStyle = '#fbbf24';
    ctx.font = 'bold 26px monospace';
    ctx.fillText(capLabel, x, h * 0.36, w * 0.37);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 20px monospace';
    ctx.fillText(`${maxVoltage}V`, x, h * 0.68);
  }

  // The bottom face shares v = 0 across the full radius.
  ctx.fillStyle = '#23262b';
  ctx.fillRect(0, h - 5, w, 5);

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

function createBreadboardTopTexture(modelId: string, boardW: number, boardD: number, centerZ: number): THREE.CanvasTexture {
  const { cols, holes, holeMap } = getBreadboardSpec(modelId);
  const is830 = cols >= 60;
  const texW = is830 ? 2048 : 1024;
  const texH = 640;
  const c = document.createElement('canvas');
  c.width = texW;
  c.height = texH;
  const ctx = c.getContext('2d')!;

  // Authentic warm ivory/cream matte ABS breadboard plastic (avoids fluorescent-white glare!)
  ctx.fillStyle = '#e4dfd2';
  ctx.fillRect(0, 0, texW, texH);

  // Subtle top/bottom molded perimeter line
  ctx.strokeStyle = 'rgba(120, 113, 108, 0.25)';
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, texW - 16, texH - 16);

  const railPad = is830 ? 54 : 36;
  ctx.font = 'bold 26px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textureY = (gz: number) => (0.5 + (gz * PITCH - centerZ) / boardD) * texH;
  const railMarks = [
    { id: 'TP1', offset: -0.56, color: '#dc2626', sign: '+' },
    { id: 'TN1', offset: 0.53, color: '#2563eb', sign: '−' },
    { id: 'BP1', offset: -0.53, color: '#dc2626', sign: '+' },
    { id: 'BN1', offset: 0.56, color: '#2563eb', sign: '−' }
  ];
  for (const { id, offset, color, sign } of railMarks) {
    const y = textureY(holeMap.get(id)!.gz + offset);
    ctx.fillStyle = color;
    ctx.fillRect(railPad, y - 2, texW - railPad * 2, 4);
    ctx.fillText(sign, 20, y);
    ctx.fillText(sign, texW - 20, y);
  }

  // Row letters a-e / f-j along left & right ends (authentic MB-102 silkscreen)
  ctx.fillStyle = '#64748b';
  ctx.font = 'bold 17px monospace';
  for (const ltr of 'ABCDEFGHIJ') {
    const y = textureY(holeMap.get(`${ltr}1`)!.gz);
    ctx.fillText(ltr, 18, y);
    ctx.fillText(ltr, texW - 18, y);
  }

  // The same hole coordinates drive the artwork, picking, and electrical connections.
  const xScale = texW / boardW;
  const yScale = texH / boardD;
  const rimW = SOCKET_RIM_WIDTH * xScale;
  const rimH = SOCKET_RIM_WIDTH * yScale;
  const openingW = SOCKET_OPENING_WIDTH * xScale;
  const openingH = SOCKET_OPENING_WIDTH * yScale;
  for (const { gx, gz } of holes) {
    const x = texW * 0.5 + gx * PITCH * xScale;
    const y = textureY(gz);
    ctx.fillStyle = '#ada798';
    ctx.fillRect(x - rimW * 0.5, y - rimH * 0.5, rimW, rimH);
    ctx.fillStyle = '#f4f0e7';
    ctx.fillRect(x - rimW * 0.5, y + rimH * 0.32, rimW, rimH * 0.18);
    ctx.fillStyle = '#302f31';
    ctx.fillRect(x - openingW * 0.5, y - openingH * 0.5, openingW, openingH);
    ctx.fillStyle = '#746959';
    ctx.fillRect(x - rimW * 0.16, y + rimH * 0.16, rimW * 0.32, rimH * 0.13);
  }

  ctx.fillStyle = '#57534e';
  ctx.font = 'bold 18px monospace';
  for (const { holeId, gx } of holes) {
    if (!holeId.startsWith('A')) continue;
    const col = Number(holeId.slice(1));
    if (col !== 1 && col !== cols && col % 5 !== 0) continue;
    const x = texW * 0.5 + gx * PITCH * xScale;
    ctx.fillText(String(col), x, textureY(holeMap.get('A1')!.gz - 0.52));
    ctx.fillText(String(col), x, textureY(holeMap.get('J1')!.gz + 0.52));
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function buildBreadboardFace(w: number, d: number, depth: number, centerZ: number): THREE.BufferGeometry {
  const outline = new THREE.Shape([
    new THREE.Vector2(-w / 2, -d / 2), new THREE.Vector2(w / 2, -d / 2),
    new THREE.Vector2(w / 2, d / 2), new THREE.Vector2(-w / 2, d / 2)
  ]);
  const halfSlot = w / 2 - 0.15;
  const groove = new THREE.Path([
    new THREE.Vector2(-halfSlot, -0.105), new THREE.Vector2(-halfSlot, 0.105),
    new THREE.Vector2(halfSlot, 0.105), new THREE.Vector2(halfSlot, -0.105)
  ]);
  outline.holes.push(groove);
  const geometry = new THREE.ExtrudeGeometry(outline, { depth, bevelEnabled: false });
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, position.getX(i) / w + 0.5, position.getY(i) / d + 0.5);
  }
  geometry.rotateX(-Math.PI / 2).translate(0, 0, centerZ);
  return geometry;
}

/** Procedural CdS photoresistor (GL5528) top face with authentic dark-red serpentine photo-track */
function createLdrFaceTexture(): THREE.CanvasTexture {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#f5e6c8';
  ctx.fillRect(0, 0, s, s);
  // Subtle ceramic rim
  ctx.strokeStyle = '#d6be96';
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.arc(s * 0.5, s * 0.5, s * 0.44, 0, Math.PI * 2);
  ctx.stroke();
  // Iconic dark crimson serpentine CdS track
  ctx.strokeStyle = '#991b1b';
  ctx.lineWidth = 11;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  const rows = [-64, -38, -12, 14, 40, 66];
  rows.forEach((ry, idx) => {
    const span = Math.sqrt(Math.max(100, 92 * 92 - ry * ry)) * 0.86;
    const xL = s * 0.5 - span;
    const xR = s * 0.5 + span;
    const y = s * 0.5 + ry;
    if (idx === 0) ctx.moveTo(xL, y);
    if (idx % 2 === 0) {
      ctx.lineTo(xR, y);
      if (idx + 1 < rows.length) ctx.lineTo(xR, s * 0.5 + rows[idx + 1]);
    } else {
      ctx.lineTo(xL, y);
      if (idx + 1 < rows.length) ctx.lineTo(xL, s * 0.5 + rows[idx + 1]);
    }
  });
  ctx.stroke();
  // Silver metallic end electrodes
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(s * 0.24, s * 0.12, s * 0.52, 14);
  ctx.fillRect(s * 0.24, s * 0.82, s * 0.52, 14);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Procedural Songle SRD-05VDC-SL-C 5V blue relay top silkscreen */
function createRelayTopTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 384;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0284c7';
  ctx.fillRect(0, 0, 512, 384);
  ctx.strokeStyle = 'rgba(224, 242, 254, 0.35)';
  ctx.lineWidth = 6;
  ctx.strokeRect(18, 18, 476, 348);

  ctx.fillStyle = '#f0f9ff';
  ctx.font = 'bold 42px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('SONGLE', 38, 72);
  ctx.font = 'bold 28px monospace';
  ctx.fillStyle = '#bae6fd';
  ctx.fillText('SRD-05VDC-SL-C', 38, 122);
  ctx.font = 'bold 24px monospace';
  ctx.fillStyle = '#e0f2fe';
  ctx.fillText('COIL: 5V DC · 7A 28VDC', 38, 168);

  // Mini schematic diagram on top face showing isolated coil vs SPDT contacts
  ctx.strokeStyle = '#e0f2fe';
  ctx.lineWidth = 5;
  ctx.strokeRect(48, 224, 88, 96);
  ctx.beginPath();
  ctx.moveTo(48, 320);
  ctx.lineTo(136, 224);
  ctx.stroke();
  ctx.font = 'bold 22px monospace';
  ctx.fillText('COIL', 62, 348);

  // SPDT contact symbol
  ctx.beginPath();
  ctx.moveTo(240, 272);
  ctx.lineTo(310, 272);
  ctx.lineTo(390, 236);
  ctx.moveTo(390, 228);
  ctx.lineTo(448, 228);
  ctx.moveTo(390, 314);
  ctx.lineTo(448, 314);
  ctx.stroke();
  ctx.fillText('COM', 226, 306);
  ctx.fillText('NC', 416, 210);
  ctx.fillText('NO', 416, 342);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Molded DIP top marking with the pin-one index dot. */
function createDipTopTexture(kind: SimPartCatalogItem['kind']): THREE.CanvasTexture {
  const wide = kind === 'l293d';
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = wide ? 192 : 288;
  const h = c.height;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#181c24';
  ctx.fillRect(0, 0, 512, h);
  // Pin 1 index dot (bottom-left)
  ctx.fillStyle = '#cbd5e1';
  ctx.beginPath();
  ctx.arc(46, h * 152 / 192, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#e2e8f0';
  ctx.font = `bold ${wide ? 54 : 66}px monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(kind.toUpperCase(), 268, h * 76 / 192);
  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 24px monospace';
  ctx.fillText(wide ? 'DUAL H-BRIDGE · 16-DIP' : kind === 'ne555' ? 'PRECISION TIMER' : 'DUAL COMPARATOR', 268, h * 134 / 192);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createPiezoMarkTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.font = 'bold 36px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#d6dce0';
  ctx.fillText('PT-1245P', 128, 32);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Procedural TO-92 S8050 NPN front-face laser marking */
function createTo92FaceTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#171b22';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#e2e8f0';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 56px monospace';
  ctx.fillText('S8050', 128, 76);
  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 34px monospace';
  ctx.fillText('NPN', 128, 136);
  ctx.fillStyle = '#38bdf8';
  ctx.font = 'bold 42px monospace';
  ctx.fillText('E  B  C', 128, 206);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Procedural YK04 433MHz green solder-mask PCB front silkscreen */
function createYk04PcbTexture(spec: SimPartCatalogItem): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 320;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#15803d';
  ctx.fillRect(0, 0, 512, 320);
  // Subtle copper ground-plane trace sheen
  ctx.strokeStyle = 'rgba(74, 222, 128, 0.24)';
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 10, 492, 300);
  // Top title
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 34px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('KL-YK04 · 433MHz', 22, 38);
  ctx.fillStyle = '#fde047';
  ctx.font = 'bold 20px monospace';
  ctx.fillText('5V', 420, 38);
  // Match the pin legend to the physical connector, independently of solver pin order.
  ctx.font = 'bold 22px monospace';
  ctx.textAlign = 'center';
  for (const pin of spec.pins) {
    const x = c.width * (0.5 + pin.gx * PITCH / spec.size.w);
    ctx.fillStyle = pin.polarity === '+' ? '#fca5a5' : pin.polarity === '-' ? '#93c5fd' : '#f8fafc';
    ctx.fillText(pin.name.split(' ')[0], x, 294);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Low-poly coiled brass 433MHz helical spring antenna geometry (cached once, < 360 tris!) */
function buildHelicalAntennaGeo(): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  const turns = 5.5;
  const steps = 44;
  const r = 0.068;
  const totalH = 0.52;
  pts.push(new THREE.Vector3(0, 0, 0));
  pts.push(new THREE.Vector3(r, 0.06, 0));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = t * turns * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(ang) * r, 0.08 + t * totalH, Math.sin(ang) * r));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, 52, 0.014, 5, false);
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
  const probeHaloTex = createProbeHaloTexture();
  const ledGlowTex = createLedGlowTexture();
  const socketFrameGeo = createSocketFrameGeometry();
  const ledCoreGeo = new THREE.SphereGeometry(0.095, 14, 10);
  // Unit-height vertical lead cylinder (scaled precisely per component pin so zero stubs stick out!)
  const pinUnitCylGeo = new THREE.CylinderGeometry(0.028, 0.028, 1.0, 10);
  const pinElbowGeo = new THREE.SphereGeometry(0.028, 8, 8);
  const pinHitGeo = new THREE.BoxGeometry(0.16, 0.28, 0.16);
  const pinHitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const wireHitMat = new THREE.LineBasicMaterial();
  const plugHitGeo = new THREE.BoxGeometry(0.18, 0.28, 0.18);
  const plugHitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const arrowGeo = new THREE.ConeGeometry(0.048, 0.14, 8);
  const dupontPlugGeo = new THREE.BoxGeometry(DUPONT_HOUSING_WIDTH, DUPONT_HOUSING_HEIGHT, DUPONT_HOUSING_WIDTH);
  const dupontFemaleGeo = new THREE.BoxGeometry(0.125, 0.18, 0.125);
  const pinTop = DUPONT_HOUSING_CENTER_Y - DUPONT_HOUSING_HEIGHT / 2 + 0.012;
  const dupontPinGeo = buildStampedLead([
    [0, -DUPONT_PIN_INSERTION_DEPTH, 0, 0.025, 0, 0.0125],
    [0, -DUPONT_PIN_INSERTION_DEPTH + 0.028, 0, 0.045, 0, 0.0225],
    [0, pinTop, 0, 0.045, 0, 0.0225]
  ]);
  const dupontBootGeo = new THREE.CylinderGeometry(0.042, 0.052, DUPONT_BOOT_HEIGHT, 10);
  const solderBeadGeo = new THREE.SphereGeometry(0.048, 12, 10);
  const solderSleeveGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.072, 10);
  const dupontPinMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.22, metalness: 0.92 });

  const sharedSet = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>([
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
    dupontPinMat
  ]);

  return {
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
    if (obj instanceof BreadboardFace) obj.disposeInactiveMaterial();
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
  deckPosts?: { x: number; z: number }[]
): Comp3DNode {
  const group = new THREE.Group();
  group.position.set(comp.x, baseY, comp.z);
  group.rotation.y = -(comp.rotQuarter * Math.PI) / 2;

  const bodyMeshes: THREE.Mesh[] = [];
  const obstacleMeshes: THREE.Mesh[] = [];
  const hitMeshes: Comp3DNode['hitMeshes'] = { boardHitMeshes: [], compHitMeshes: [], pinHitMeshes: [] };
  const originalColors = new Map<THREE.Material, number>();
  const pinAnchors: Comp3DNode['pinAnchors'] = new Map();
  let breadboardFace: BreadboardFace | undefined;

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
        compUid: comp.uid,
        isCarrier: spec.kind === 'breadboard' || spec.deckSurfaceY !== undefined
      });
      if (spec.kind === 'breadboard') hitMeshes.boardHitMeshes.push(m);
      else hitMeshes.compHitMeshes.push(m);
    }
    group.add(m);
  };

  let ledDomeMat: THREE.MeshStandardMaterial | undefined;
  let ledCoreMat: THREE.MeshBasicMaterial | undefined;
  let ledCoreMesh: THREE.Mesh | undefined;
  let ledGlowSprite: THREE.Sprite | undefined;
  let ledBaseHex: number | undefined;
  let ledOffHex: number | undefined;
  let ledLightLocalPos: THREE.Vector3 | undefined;
  let switchActuator: THREE.Object3D | undefined;
  let buttonPlunger: THREE.Object3D | undefined;
  let buttonPlungerBaseY: number | undefined;
  let potKnobGroup: THREE.Group | undefined;
  let buzzerWaveRings: THREE.Mesh[] | undefined;
  let buzzerWaveBaseY: number | undefined;
  let motorShaft: THREE.Group | undefined;
  let motorWheelAdapter: THREE.Mesh | undefined;
  let rotorGroup: THREE.Group | undefined;
  let rotorAxis: 'x' | 'z' | undefined;
  let rfVtIndicatorMat: THREE.MeshStandardMaterial | undefined;

  const bcX = spec.bodyCenter?.x ?? 0;
  const bcZ = spec.bodyCenter?.z ?? 0;

  // Per-pin vertical start Y (default 0 so breadboard parts plug straight down into holes;
  // raised-terminal batteries/motors set this to attach directly to their protruding lugs!)
  const pinBottomMap = new Map<string, number>();

  if (spec.kind === 'breadboard') {
    const { w, h, d } = spec.size;
    const bSpec = getBreadboardSpec(spec.modelId);
    const sideMat = new THREE.MeshStandardMaterial({
      color: 0xd5cfc0,
      roughness: 0.68,
      metalness: 0.02,
      envMapIntensity: 0.32
    });
    const faceW = w - 0.025;
    const faceD = d - 0.025;
    const grooveDepth = 0.045;
    const topTex = getCachedTex(assets, `bb-top:${bSpec.modelId}`, () =>
      createBreadboardTopTexture(bSpec.modelId, faceW, faceD, bcZ)
    );
    const topMat = new THREE.MeshStandardMaterial({
      map: topTex,
      roughness: 0.65,
      metalness: 0.02,
      envMapIntensity: 0.3
    });

    // Beveled warm-ivory ABS breadboard shell (1 low-poly draw call) + crisp silkscreen top face
    const shellGeo = getCachedGeo(assets, `bb-shell:${bSpec.modelId}`, () =>
      buildRoundedBoxGeo(w - 0.024, h - grooveDepth - 0.023, d - 0.024, 0.06)
    );
    const shellMesh = new THREE.Mesh(shellGeo, sideMat);
    shellMesh.position.z = bcZ;
    trackBody(shellMesh);

    const faceGeo = getCachedGeo(assets, `bb-face:${bSpec.modelId}`, () =>
      buildBreadboardFace(faceW, faceD, grooveDepth, bcZ)
    );
    breadboardFace = new BreadboardFace(faceGeo, topMat, bSpec);
    breadboardFace.position.y = h - grooveDepth;
    trackBody(breadboardFace, true, false);

  } else if (spec.kind === 'battery') {
    const { w, h, d } = spec.size;
    // Center housing at x=0 and fuse protruding red/blue terminal blocks straight from right end wall to pins!
    const pinMaxX = Math.max(...spec.pins.map((p) => p.gx)) * PITCH;
    const boxW = Math.min(w, (pinMaxX - (spec.modelId === 'bat-9v' ? 0.056 : 0.16)) * 2);
    const boxRightX = boxW * 0.5;

    if (spec.modelId === 'bat-9v') {
      // IEC 6LR61 alkaline 9 V battery with a male and a recessed female snap contact.
      const volts = comp.customValue ?? spec.voltage ?? 9;
      const mainLen = boxW * 0.72;
      const goldLen = boxW * 0.28;
      const mainGeo = getCachedGeo(assets, `bat9v-main:${mainLen.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}`, () =>
        buildRoundedBoxGeo(mainLen - 0.024, h - 0.024, d - 0.024, 0.09)
      );
      const mainBox = new THREE.Mesh(
        mainGeo,
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.36, metalness: 0.28 })
      );
      mainBox.position.set(-goldLen * 0.5, 0, 0);
      trackBody(mainBox);

      const goldGeo = getCachedGeo(assets, `bat9v-gold:${goldLen.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}`, () =>
        buildRoundedBoxGeo(goldLen - 0.016, h - 0.028, d - 0.028, 0.06)
      );
      const goldBand = new THREE.Mesh(
        goldGeo,
        new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.26, metalness: 0.76 })
      );
      goldBand.position.set(mainLen * 0.5, 0.002, 0);
      trackBody(goldBand);

      const labelTex = createTextCanvas(['9V 6LR61', `${volts}V ALKALINE`], '#151e2d', '#fbbf24', '#f8fafc', 256, 128, assets);
      const labelPlate = new THREE.Mesh(
        new THREE.PlaneGeometry(mainLen * 0.84, d * 0.78),
        new THREE.MeshStandardMaterial({ map: labelTex, roughness: 0.34, metalness: 0.14 })
      );
      labelPlate.rotation.x = -Math.PI / 2;
      labelPlate.position.set(-goldLen * 0.5, h + 0.002, 0);
      trackBody(labelPlate, false);

      const snapMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.18 });
      for (const p of spec.pins) {
        const snapGeo = p.polarity === '+'
          ? getCachedGeo(assets, 'pp3-stud', () => new THREE.CylinderGeometry(0.085, 0.072, 0.12, 16).rotateZ(-Math.PI / 2))
          : getCachedGeo(assets, 'pp3-socket', () => buildAxialRing(0.135, 0.12, 6, 0.083));
        const snap = new THREE.Mesh(snapGeo, snapMat);
        snap.position.set(p.gx * PITCH, p.pinY! - 0.038, p.gz * PITCH);
        trackBody(snap, false);
      }
    } else {
      // Refined open-top 2×AA (3V) or 2×18650 (7.4V) holder cradle with chamfered cells & internal contact springs!
      const is18650 = spec.modelId === 'bat-2s';
      const trayMat = new THREE.MeshStandardMaterial({ color: 0x222c3e, roughness: 0.44, metalness: 0.14 });
      const wallT = 0.12;
      const trayGeoKey = `bat-tray2:${boxW.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}`;
      const trayGeo = getCachedGeo(assets, trayGeoKey, () => {
        const parts: THREE.BufferGeometry[] = [];
        const addBox = (bw: number, bh: number, bd: number, tx: number, ty: number, tz: number) => {
          const g = new THREE.BoxGeometry(bw, bh, bd);
          g.translate(tx, ty, tz);
          parts.push(g);
        };
        addBox(boxW, h * 0.22, d, 0, h * 0.11, 0);
        for (const sz of [-1, 1]) {
          addBox(boxW, h * 0.78, wallT, 0, h * 0.39, sz * (d * 0.5 - wallT * 0.5));
        }
        for (const sx of [-1, 1]) {
          addBox(wallT * 1.4, h * 0.86, d, sx * (boxW * 0.5 - wallT * 0.7), h * 0.43, 0);
        }
        addBox(boxW - wallT * 2.5, h * 0.54, wallT * 0.7, 0, h * 0.33, 0);
        const merged = mergeGeometries(parts, false)!;
        parts.forEach((g) => g.dispose());
        return merged;
      });
      const trayMesh = new THREE.Mesh(trayGeo, trayMat);
      trackBody(trayMesh);

      const cellR = Math.min(h * 0.34, d * 0.21);
      const cellLen = boxW - wallT * 4.2;
      const cellY = h * 0.22 + cellR;
      const cellTex = getCachedTex(assets, `bat-cell:${is18650 ? '18650' : 'aa'}`, () =>
        createBatteryCellTexture(is18650)
      );
      const cellSideMat = new THREE.MeshStandardMaterial({ map: cellTex, roughness: 0.28, metalness: 0.2 });
      const metalCapMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.18 });
      const cellGeo = getCachedGeo(assets, `bat-cell-lathe:${cellR.toFixed(3)}:${cellLen.toFixed(3)}`, () =>
        buildBatteryCellLatheGeo(cellR, cellLen)
      );
      const btnGeo = getCachedGeo(assets, `bat-btn:${cellR.toFixed(3)}`, () => {
        const g = new THREE.CylinderGeometry(cellR * 0.34, cellR * 0.38, 0.06, 16);
        g.rotateZ(Math.PI / 2);
        return g;
      });
      const springGeo = getCachedGeo(assets, `bat-spring:${cellR.toFixed(3)}`, () => {
        const parts: THREE.BufferGeometry[] = [];
        for (let k = 0; k < 3; k++) {
          const g = new THREE.TorusGeometry(cellR * (0.46 - k * 0.09), 0.018, 5, 10);
          g.rotateY(Math.PI / 2);
          g.translate(k * 0.032, 0, 0);
          parts.push(g);
        }
        const merged = mergeGeometries(parts, false)!;
        parts.forEach((g) => g.dispose());
        return merged;
      });

      for (const sz of [-1, 1]) {
        const cz = sz * (d * 0.24);
        const cell = new THREE.Mesh(cellGeo, cellSideMat);
        cell.position.set(0, cellY, cz);
        // Orient cell wrap so opposite bay faces head-to-tail like real series battery holders!
        cell.rotation.y = sz > 0 ? Math.PI : 0;
        trackBody(cell);

        const btn = new THREE.Mesh(btnGeo, metalCapMat);
        btn.position.set(sz * (cellLen * 0.5 + 0.025), cellY, cz);
        group.add(btn);

        // Coiled negative spring nestled at the opposite end of each bay
        const spr = new THREE.Mesh(springGeo, metalCapMat);
        spr.position.set(-sz * (cellLen * 0.5 + 0.01), cellY, cz);
        if (sz > 0) spr.rotation.y = Math.PI;
        group.add(spr);
      }
    }

    // Rounded molded red (+) / blue (−) terminal lugs solidly attached to the battery end wall!
    for (const p of spec.modelId === 'bat-9v' ? [] : spec.pins) {
      const px = p.gx * PITCH;
      const pz = p.gz * PITCH;
      const pinTopY = p.pinY ?? 0.46;
      const lugY = pinTopY - 0.15;
      const isPos = p.polarity === '+';
      const collarColor = isPos ? 0xef4444 : 0x3b82f6;
      const lugLen = Math.max(0.18, px - boxRightX + 0.10);
      const collarGeo = getCachedGeo(assets, `bat-lug:${lugLen.toFixed(3)}`, () =>
        buildRoundedBoxGeo(lugLen - 0.02, 0.16, 0.18, 0.035)
      );
      const collar = new THREE.Mesh(
        collarGeo,
        new THREE.MeshStandardMaterial({ color: collarColor, roughness: 0.34, metalness: 0.08 })
      );
      collar.position.set(boxRightX + lugLen * 0.5 - 0.05, lugY - 0.09, pz);
      trackBody(collar, false);

      // Embossed + / - top symbol on protruding terminal block
      const symMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.28 });
      const barH = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.016, 0.024), symMat);
      barH.position.set(boxRightX + lugLen * 0.36, lugY + 0.098, pz);
      group.add(barH);
      if (isPos) {
        const barV = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.016, 0.08), symMat);
        barV.position.set(boxRightX + lugLen * 0.36, lugY + 0.098, pz);
        group.add(barV);
      }

      // Metallic contact tab bridging straight from battery wall into the raised vertical pin post
      const tab = new THREE.Mesh(
        new THREE.BoxGeometry(lugLen + 0.04, 0.032, 0.085),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 })
      );
      tab.position.set(boxRightX + lugLen * 0.5 - 0.02, lugY + 0.04, pz);
      group.add(tab);

      pinBottomMap.set(p.id, lugY - 0.03);
    }
  } else if (spec.kind === 'regulator' || spec.kind === 'nmos') {
    const mosfet = spec.kind === 'nmos';
    const pinTopY = spec.pins[0]?.pinY ?? 0.18;
    const shellY = pinTopY + (mosfet ? 0.11 : 0);
    const bodyW = spec.size.w;
    const bodyH = (spec.size.h - shellY) * 0.58;
    const packageD = spec.size.d;
    const tabH = (spec.size.h - shellY) * 0.42;
    const tabThick = packageD * 0.26;
    const plateDepth = tabThick + 2 * TO220_TAB_BEVEL;
    // Keep a small internal bond while separating the visible side and rear faces.
    const bodyD = mosfet ? packageD - plateDepth + 0.014 : packageD;
    const bodyZ = bcZ + (packageD - bodyD) * 0.5;

    const bodyGeo = getCachedGeo(assets, `to220-body:${bodyW}:${bodyH.toFixed(3)}:${bodyD}`, () =>
      buildRoundedBoxGeo(bodyW - 0.024, bodyH - 0.024, bodyD - 0.024, 0.035)
    );
    const body = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshStandardMaterial({ color: 0x202a3b, roughness: 0.4, metalness: 0.14 })
    );
    body.position.set(bcX, shellY, bodyZ);
    trackBody(body);

    const frontTex = getCachedTex(assets, `to220-front:${spec.modelId}`, () => createTo220Texture(spec.modelId));
    const labelPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(bodyW * 0.9, bodyH * 0.88),
      new THREE.MeshStandardMaterial({ map: frontTex, roughness: 0.38, metalness: 0.06 })
    );
    labelPlane.position.set(bcX, shellY + bodyH * 0.5, bodyZ + bodyD * 0.5 + 0.002);
    trackBody(labelPlane, false);

    const plateW = bodyW - (mosfet ? 0.08 : 0.012);
    const plateY = mosfet ? shellY + 0.014 : shellY + bodyH - 0.012;
    const plateZ = mosfet ? bcZ - (packageD - plateDepth) * 0.5 : bcZ - packageD * 0.34;
    const plateH = mosfet ? spec.size.h - plateY - TO220_TAB_BEVEL : tabH;
    const holeY = mosfet ? shellY + bodyH + tabH * 0.55 - plateY : undefined;
    const tabGeo = getCachedGeo(assets, `to220-tab:${spec.modelId}:${plateW}:${plateH.toFixed(3)}`, () =>
      buildHeatsinkTabGeo(plateW, plateH, tabThick, holeY)
    );
    const tab = new THREE.Mesh(
      tabGeo,
      new THREE.MeshStandardMaterial({ color: 0xd1dce8, metalness: 0.9, roughness: 0.22 })
    );
    tab.position.set(bcX, plateY, plateZ);
    trackBody(tab, true, true);
  } else if (spec.kind === 'switch') {
    const { w, h, d } = spec.size;
    const pinTopY = spec.pins[0]?.pinY ?? 0.20;
    const isMini = spec.modelId === 'sw-mini';

    if (isMini) {
      // Refined SS-12D00 mini slide switch: rounded phenolic base, brushed steel shell, recessed slide track & ribbed knob!
      const availH = Math.max(0.24, h - pinTopY);
      const baseH = availH * 0.16;
      const baseGeo = getCachedGeo(assets, `swmini-base:${w}:${baseH.toFixed(3)}:${d}`, () =>
        buildRoundedBoxGeo(w * 0.94 - 0.02, baseH - 0.014, d * 0.92 - 0.02, 0.03)
      );
      const basePlate = new THREE.Mesh(
        baseGeo,
        new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.6 })
      );
      basePlate.position.set(bcX, pinTopY, bcZ);
      trackBody(basePlate, false);

      const shellH = availH * 0.46;
      const shellGeo = getCachedGeo(assets, `swmini-shell:${w}:${shellH.toFixed(3)}:${d}`, () =>
        buildRoundedBoxGeo(w - 0.024, shellH - 0.02, d - 0.024, 0.035)
      );
      const shell = new THREE.Mesh(
        shellGeo,
        new THREE.MeshStandardMaterial({ color: 0xb0becf, metalness: 0.84, roughness: 0.24 })
      );
      shell.position.set(bcX, pinTopY + baseH - 0.004, bcZ);
      trackBody(shell);

      // Recessed dark guide slot on top of the steel shell
      const slot = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.62, 0.014, d * 0.36),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.85 })
      );
      slot.position.set(bcX, pinTopY + baseH + shellH - 0.002, bcZ);
      trackBody(slot, false);

      // Ribbed matte-black slider actuator (normalize non-indexed attributes before merging Extrude + Box!)
      const actH = availH * 0.38;
      const actGeo = getCachedGeo(assets, `swmini-act:${w}:${actH.toFixed(3)}:${d}`, () => {
        const parts: THREE.BufferGeometry[] = [];
        const core = buildRoundedBoxGeo(w * 0.24 - 0.012, actH - 0.012, d * 0.56 - 0.012, 0.022);
        core.translate(0, -actH * 0.5, 0);
        parts.push(core.index ? core.toNonIndexed() : core);
        for (const rx of [-0.032, 0, 0.032]) {
          const raw = new THREE.BoxGeometry(0.016, 0.014, d * 0.52);
          raw.translate(rx, actH * 0.5 + 0.004, 0);
          parts.push(raw.toNonIndexed());
          raw.dispose();
        }
        const merged = mergeGeometries(parts, false)!;
        parts.forEach((g) => g.dispose());
        return merged;
      });
      const act = new THREE.Mesh(
        actGeo,
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.42, metalness: 0.1 })
      );
      act.position.set(getSlideActuatorX(spec, comp.switchClosed !== false), pinTopY + baseH + shellH + actH * 0.44, bcZ);
      trackBody(act);
      switchActuator = act;
    } else {
      // Refined KCD1-101 boat rocker switch: rounded nylon housing, beveled bezel, recessed concave saddle rocker w/ 'I / O' print!
      const bodyH = h * 0.5;
      const bodyBaseY = pinTopY - 0.005;
      const housingGeo = getCachedGeo(assets, `kcd-house:${w}:${bodyH.toFixed(3)}:${d}`, () =>
        buildRoundedBoxGeo(w * 0.9 - 0.024, bodyH - 0.024, d * 0.88 - 0.024, 0.045)
      );
      const housing = new THREE.Mesh(
        housingGeo,
        new THREE.MeshStandardMaterial({ color: 0x202b3d, roughness: 0.42, metalness: 0.14 })
      );
      housing.position.set(bcX, bodyBaseY, bcZ);
      trackBody(housing);

      const flangeGeo = getCachedGeo(assets, `kcd-flange:${w}:${d}`, () =>
        buildRoundedBoxGeo(w - 0.024, 0.055, d - 0.024, 0.05)
      );
      const flange = new THREE.Mesh(
        flangeGeo,
        new THREE.MeshStandardMaterial({ color: 0x2c3a50, roughness: 0.38, metalness: 0.15 })
      );
      flange.position.set(bcX, bodyBaseY + bodyH - 0.032, bcZ);
      trackBody(flange, true, true);

      // Authentic concave curved rocker seated slightly inside the bezel + curved 'I / O' power print!
      const rockerH = h * 0.25;
      const rockerW = w * 0.66;
      const rockerD = d * 0.64;
      const rockerGeo = getCachedGeo(assets, `kcd-rocker:${rockerW.toFixed(3)}:${rockerH.toFixed(3)}:${rockerD.toFixed(3)}`, () =>
        buildConcaveRockerGeo(rockerW, rockerH, rockerD)
      );
      const rockerColor = spec.bodyColor ?? 0xdc2626;
      const rockerTex = getCachedTex(assets, `kcd-tex:${rockerColor}`, () => createRockerCapTexture(rockerColor));
      const actGroup = new THREE.Group();
      actGroup.position.set(bcX, bodyBaseY + bodyH - 0.02, bcZ);
      actGroup.rotation.z = comp.switchClosed !== false ? 0.2 : -0.2;

      const rockerMesh = new THREE.Mesh(
        rockerGeo,
        new THREE.MeshStandardMaterial({ color: rockerColor, roughness: 0.32, metalness: 0.08 })
      );
      rockerMesh.castShadow = true;
      Object.assign(rockerMesh.userData, { hitKind: 'comp', compUid: comp.uid });
    hitMeshes.compHitMeshes.push(rockerMesh);
      bodyMeshes.push(rockerMesh);
      obstacleMeshes.push(rockerMesh);
      originalColors.set(rockerMesh.material as THREE.Material, rockerColor);
      actGroup.add(rockerMesh);

      const ioCapGeo = getCachedGeo(
        assets,
        `kcd-iocap:${rockerW.toFixed(3)}:${rockerH.toFixed(3)}:${rockerD.toFixed(3)}`,
        () => {
          const g = new THREE.PlaneGeometry(rockerW * 0.86, rockerD * 0.78, 12, 1);
          g.rotateX(-Math.PI / 2);
          const pos = g.attributes.position;
          const hw = rockerW * 0.5;
          for (let i = 0; i < pos.count; i++) {
            const px = pos.getX(i);
            const u = Math.min(1, Math.abs(px) / Math.max(0.001, hw));
            // Exact quadratic saddle curve matching buildConcaveRockerGeo top + 0.012 clearance above bevel
            pos.setY(i, rockerH * (0.83 + 0.17 * u * u) + 0.012);
          }
          g.computeVertexNormals();
          return g;
        }
      );
      const ioCap = new THREE.Mesh(
        ioCapGeo,
        new THREE.MeshStandardMaterial({ map: rockerTex, roughness: 0.34 })
      );
      bodyMeshes.push(ioCap);
      originalColors.set(ioCap.material as THREE.Material, 0xffffff);
      actGroup.add(ioCap);

      group.add(actGroup);
      switchActuator = actGroup;

    }
  } else if (spec.kind === 'button') {
    // 6 mm tactile pushbutton with a steel retaining plate and stepped plunger.
    const pinTopY = spec.pins[0]?.pinY ?? 0.21;
    const bodyW = 0.66;
    const bodyD = 0.66;
    const bodyH = 0.16;
    const bodyBaseY = 0.155;

    const baseGeo = getCachedGeo(assets, `btn-body:${bodyW}:${bodyH}:${bodyD}`, () =>
      buildRoundedBoxGeo(bodyW - 0.024, bodyH - 0.024, bodyD - 0.024, 0.045)
    );
    const baseBody = new THREE.Mesh(
      baseGeo,
      new THREE.MeshStandardMaterial({ color: spec.bodyColor ?? 0x263142, roughness: 0.46, metalness: 0.12 })
    );
    baseBody.position.set(bcX, bodyBaseY, bcZ);
    trackBody(baseBody);

    const coverY = bodyBaseY + bodyH;
    const metalCover = new THREE.Mesh(
      new THREE.BoxGeometry(bodyW * 0.92, 0.024, bodyD * 0.92),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.84, roughness: 0.26 })
    );
    metalCover.position.set(bcX, coverY + 0.012, bcZ);
    trackBody(metalCover, true, true);

    // Molded circular center guide collar around the plunger stem
    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.132, 0.142, 0.024, 20),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.42, metalness: 0.25 })
    );
    collar.position.set(bcX, coverY + 0.032, bcZ);
    trackBody(collar, false);

    // 4 crisp corner heat-stake dots merged into 1 draw call
    const rivetGeo = getCachedGeo(assets, `btn-rivets:${bodyW}:${bodyD}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const g = new THREE.CylinderGeometry(0.026, 0.028, 0.022, 10);
          g.translate(sx * bodyW * 0.34, 0, sz * bodyD * 0.34);
          parts.push(g);
        }
      }
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    const rivets = new THREE.Mesh(rivetGeo, new THREE.MeshStandardMaterial({ color: 0x18202c, roughness: 0.55 }));
    rivets.position.set(bcX, coverY + 0.026, bcZ);
    trackBody(rivets, false);

    // Depressible matte red tactile plunger with subtle top chamfer
    const plungerH = 0.095;
    buttonPlungerBaseY = coverY + 0.036 + plungerH * 0.5;
    const plungerGeo = getCachedGeo(assets, `btn-plunger:${plungerH}`, () => {
      const pts = [
        new THREE.Vector2(0.112, -plungerH * 0.5),
        new THREE.Vector2(0.112, plungerH * 0.36),
        new THREE.Vector2(0.096, plungerH * 0.5),
        new THREE.Vector2(0.001, plungerH * 0.5)
      ];
      return new THREE.LatheGeometry(pts, 20);
    });
    const plunger = new THREE.Mesh(
      plungerGeo,
      new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.32, metalness: 0.08 })
    );
    plunger.position.set(bcX, buttonPlungerBaseY - (comp.switchClosed === true ? 0.055 : 0), bcZ);
    trackBody(plunger);
    buttonPlunger = plunger;
  } else if (spec.kind === 'potentiometer') {
    // Refined 10kΩ rotary potentiometer: rounded blue body cleanly enclosing ALL 3 pins (±0.28 inside ±0.34!),
    // 270° calibrated scale faceplate, metallic collar, knurled dial knob & flush amber pointer!
    const pinTopY = spec.pins[0]?.pinY ?? 0.16;
    const bodyW = 0.68;
    const bodyD = 0.46;
    const baseH = 0.19;
    const bodyBaseY = pinTopY - 0.005;

    const bodyGeo = getCachedGeo(assets, `pot-body:${bodyW}:${baseH}:${bodyD}`, () =>
      buildRoundedBoxGeo(bodyW - 0.024, baseH - 0.024, bodyD - 0.024, 0.05)
    );
    const body = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshStandardMaterial({ color: spec.bodyColor ?? 0x0369a1, roughness: 0.38, metalness: 0.1 })
    );
    body.position.set(bcX, bodyBaseY, bcZ);
    trackBody(body);

    // Wide flush 270° calibration dial plate on top of housing (keeps ticks & '10K' 100% outside collar!)
    const dialTex = getCachedTex(assets, 'pot-dial-tex2', createPotDialTexture);
    const dialPlate = new THREE.Mesh(
      new THREE.PlaneGeometry(bodyW * 0.88, bodyD * 0.84),
      new THREE.MeshStandardMaterial({ map: dialTex, roughness: 0.42, metalness: 0.05 })
    );
    dialPlate.rotation.x = -Math.PI / 2;
    dialPlate.position.set(bcX, bodyBaseY + baseH + 0.002, bcZ);
    trackBody(dialPlate, false);

    // Compact metallic threaded bushing collar (r=0.118 sits cleanly inside the 270° tick ring)
    const collarH = 0.036;
    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.106, 0.118, collarH, 20),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.86, roughness: 0.24 })
    );
    collar.position.set(bcX, bodyBaseY + baseH + collarH * 0.5, bcZ);
    trackBody(collar, true, true);

    // Rotary dial group (0% -> +135° CCW, 50% -> 0° straight, 100% -> -135° CW)
    const knobH = 0.155;
    const knobR = 0.102;
    const pct =
      comp.customValue !== undefined && Number.isFinite(comp.customValue)
        ? Math.max(0, Math.min(100, comp.customValue))
        : 50;
    potKnobGroup = new THREE.Group();
    potKnobGroup.position.set(bcX, bodyBaseY + baseH + collarH, bcZ);
    potKnobGroup.rotation.y = (0.5 - pct / 100) * Math.PI * 1.5;

    const knobGeo = getCachedGeo(assets, `pot-knob:${knobR}:${knobH}`, () => {
      const pts = [
        new THREE.Vector2(knobR, 0),
        new THREE.Vector2(knobR, knobH * 0.82),
        new THREE.Vector2(knobR * 0.86, knobH),
        new THREE.Vector2(0.001, knobH)
      ];
      return new THREE.LatheGeometry(pts, 20);
    });
    const knobShaft = new THREE.Mesh(
      knobGeo,
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.34, metalness: 0.22 })
    );
    knobShaft.castShadow = true;
    Object.assign(knobShaft.userData, { hitKind: 'comp', compUid: comp.uid });
    hitMeshes.compHitMeshes.push(knobShaft);
    bodyMeshes.push(knobShaft);
    obstacleMeshes.push(knobShaft);
    originalColors.set(knobShaft.material as THREE.Material, 0xe2e8f0);
    potKnobGroup.add(knobShaft);

    // Flush amber pointer bar kept cleanly inside knobR so AABB stays exact at every rotation angle!
    const ptr = new THREE.Mesh(
      new THREE.BoxGeometry(0.036, 0.024, knobR * 0.92),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.3 })
    );
    ptr.position.set(0, knobH + 0.006, -knobR * 0.36);
    ptr.castShadow = true;
    Object.assign(ptr.userData, { hitKind: 'comp', compUid: comp.uid });
    hitMeshes.compHitMeshes.push(ptr);
    bodyMeshes.push(ptr);
    obstacleMeshes.push(ptr);
    originalColors.set(ptr.material as THREE.Material, 0xf59e0b);
    potKnobGroup.add(ptr);
    group.add(potKnobGroup);
  } else if (spec.kind === 'diode') {
    // Seamless single-shell DO-41 1N4007 silicon diode via LatheGeometry + procedural silver-band texture!
    const pinTopY = spec.pins[0]?.pinY ?? 0.18;
    const rBody = 0.082;
    const bodyLen = 0.48;
    const axisY = isPluggedOnBoard ? pinTopY : rBody * 1.12;

    const bodyGeo = getCachedGeo(assets, `diode-lathe:${rBody}:${bodyLen}`, () =>
      buildDiodeLatheGeo(rBody, bodyLen)
    );
    const diodeTex = getCachedTex(assets, 'diode-1n4007-tex', createDiodeTexture);
    const body = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshStandardMaterial({ color: 0xffffff, map: diodeTex, roughness: 0.4, metalness: 0.12 })
    );
    body.rotation.z = -Math.PI / 2;
    body.position.set(0, axisY, 0);
    trackBody(body);

    // Seamless exterior horizontal leads (r=0.028 exact match to pinElbowGeo & pinUnitCylGeo!)
    const wireMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 });
    const halfBody = bodyLen * 0.47;
    const pinHalfSpan = Math.abs(spec.pins[1].gx - spec.pins[0].gx) * PITCH * 0.5;
    const stubLen = Math.max(0.05, pinHalfSpan - halfBody + 0.015);
    const leadsGeo = getCachedGeo(assets, `axial-leads-28:${pinHalfSpan.toFixed(3)}:${halfBody.toFixed(3)}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (const sx of [-1, 1]) {
        const g = new THREE.CylinderGeometry(0.028, 0.028, stubLen, 10);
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
  } else if (spec.kind === 'buzzer' || spec.kind === 'piezo') {
    const passive = spec.kind === 'piezo';
    const pinTopY = spec.pins[0]?.pinY ?? 0.16;
    const r = spec.size.w / 2;
    const bodyBaseY = pinTopY - 0.005;
    const drumH = spec.size.h - bodyBaseY;

    const drumGeo = getCachedGeo(assets, `buzzer-lathe:${spec.modelId}:${r.toFixed(3)}:${drumH.toFixed(3)}`, () =>
      buildBuzzerLatheGeo(r, drumH, passive)
    );
    const drum = new THREE.Mesh(
      drumGeo,
      new THREE.MeshStandardMaterial({ color: spec.bodyColor ?? 0x1e2634, roughness: 0.4, metalness: 0.14 })
    );
    drum.position.set(bcX, bodyBaseY, bcZ);
    trackBody(drum);

    // Single printed polarity mark on the shoulder nearest the positive lead.
    const plusGeo = getCachedGeo(assets, 'buzzer-positive-mark', () => {
      const outline = new THREE.Shape();
      outline.moveTo(-0.011, -0.042);
      for (const [x, y] of [
        [0.011, -0.042], [0.011, -0.011], [0.042, -0.011], [0.042, 0.011],
        [0.011, 0.011], [0.011, 0.042], [-0.011, 0.042], [-0.011, 0.011],
        [-0.042, 0.011], [-0.042, -0.011], [-0.011, -0.011]
      ]) outline.lineTo(x, y);
      outline.closePath();
      return new THREE.ShapeGeometry(outline).rotateX(-Math.PI / 2);
    });
    const plusMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 });
    const plus = new THREE.Mesh(plusGeo, plusMat);
    plus.position.set(bcX - r * 0.65, spec.size.h + 0.003, bcZ);
    group.add(plus);
    if (passive) {
      const label = new THREE.Mesh(
        getCachedGeo(assets, 'piezo-top-label', () => new THREE.PlaneGeometry(0.61, 0.16).rotateX(-Math.PI / 2)),
        new THREE.MeshStandardMaterial({
          map: getCachedTex(assets, 'piezo-top-mark', createPiezoMarkTexture),
          transparent: true,
          depthWrite: false,
          roughness: 0.7
        })
      );
      label.position.set(bcX, spec.size.h + 0.003, bcZ + r * 0.46);
      trackBody(label, false);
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

    // Exterior horizontal lead segments (r=0.028 exact match to pinElbowGeo & pinUnitCylGeo!)
    const wireMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 });
    const halfBody = bodyLen * 0.46;
    const pinHalfSpan = Math.abs(spec.pins[1].gx - spec.pins[0].gx) * PITCH * 0.5;
    const stubLen = Math.max(0.05, pinHalfSpan - halfBody + 0.02);
    const leadsGeo = getCachedGeo(assets, `res-leads:${pinHalfSpan.toFixed(3)}:${halfBody.toFixed(3)}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (const sx of [-1, 1]) {
        const g = new THREE.CylinderGeometry(0.028, 0.028, stubLen, 10);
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
      // Refined radial electrolytic can: single-shell LatheGeometry with rolled neck crimp groove + stamped K-vent aluminum top!
      const r = spec.size.w * 0.5;
      const canH = spec.size.h - pinTopY;
      const capTex = getCachedTex(assets, `ecap-tex:${spec.shortName}:${spec.maxVoltage ?? 16}`, () =>
        createElectrolyticCapTexture(spec.shortName, spec.maxVoltage ?? 16)
      );
      const topTex = getCachedTex(assets, 'ecap-top-vent', createElecCapTopTexture);
      const canGeo = getCachedGeo(assets, `ecap-lathe:${r.toFixed(3)}:${canH.toFixed(3)}`, () =>
        buildElectrolyticCanLatheGeo(r, canH)
      );
      const body = new THREE.Mesh(
        canGeo,
        new THREE.MeshStandardMaterial({ color: 0xffffff, map: capTex, roughness: 0.32, metalness: 0.12 })
      );
      body.position.set(bcX, pinTopY, bcZ);
      trackBody(body);

      const topCap = new THREE.Mesh(
        getCachedGeo(assets, `ecap-top:${r.toFixed(3)}`, () => {
          const g = new THREE.CircleGeometry(r * 0.87, 24);
          g.rotateX(-Math.PI / 2);
          return g;
        }),
        new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.22, metalness: 0.86 })
      );
      topCap.position.set(bcX, pinTopY + canH + 0.002, bcZ);
      trackBody(topCap, false);
    } else {
      // Seamless single-shell organic dipped-epoxy 104 ceramic disc (coin body + teardrop sleeves + baked '104' UV!)
      const r = spec.size.w * 0.5;
      const thick = spec.size.d;
      const pinHalfSpan = Math.abs(spec.pins[1].gx - spec.pins[0].gx) * PITCH * 0.5;
      const discY = 0.36;
      const discGeo = getCachedGeo(
        assets,
        `cer104-uni:${r.toFixed(3)}:${thick.toFixed(3)}:${pinHalfSpan.toFixed(3)}`,
        () => buildCeramic104Geo(r, thick, pinHalfSpan)
      );
      const discTex = getCachedTex(assets, 'cer104-tex', createCeramic104Texture);
      const discMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: discTex,
        roughness: 0.24,
        metalness: 0.05
      });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.position.set(bcX, discY, bcZ);
      trackBody(disc);
    }
  } else if (spec.kind === 'led') {
    // Molded epoxy dome and base collar share one transparent surface.
    const { baseY: domeBaseY, rFlange, rDome, flangeH, cylH } = getLedLensShape(spec);

    ledBaseHex = spec.ledColor ?? 0xe60012;
    const offScale =
      spec.modelId === 'led-red' ? 0.22 : spec.modelId === 'led-blue' ? 0.3 : 0.28;
    ledOffHex = new THREE.Color(ledBaseHex).multiplyScalar(offScale).getHex();

    ledDomeMat = new THREE.MeshStandardMaterial({
      color: ledOffHex,
      emissive: ledBaseHex,
      emissiveIntensity: 0,
      roughness: 0.22,
      transparent: true,
      opacity: 0.84
    });

    const domeGeo = getCachedGeo(
      assets,
      `led-dome:${rFlange.toFixed(3)}:${rDome.toFixed(3)}:${flangeH.toFixed(3)}:${cylH.toFixed(3)}`,
      () => buildLedDomeGeometry(rFlange, rDome, flangeH, cylH)
    );
    const domeMesh = new THREE.Mesh(domeGeo, ledDomeMat);
    domeMesh.position.set(bcX, domeBaseY, bcZ);
    trackBody(domeMesh);

  } else if (spec.kind === 'motor') {
    const is280 = spec.modelId === 'motor-280';
    const endbellLen = is280 ? 0.22 : 0.18;
    const { canCenterX, canLength: canLen, shaftLength: shaftLen, shaftStartX, pinionX } =
      getMotorShaftLayout(spec.modelId);
    const cy = spec.size.h * 0.5;
    const steelMat = new THREE.MeshStandardMaterial({
      color: is280 ? 0x9fb0c4 : 0xc0ccd9,
      map: getCachedTex(assets, 'motor-can-vents', createMotorCanTexture),
      roughness: 0.24,
      metalness: 0.88
    });
    const endbellMat = new THREE.MeshStandardMaterial({
      color: is280 ? 0x202b3d : 0x334155,
      roughness: 0.52,
      metalness: 0.1
    });

    if (is280) {
      const r = spec.size.h * 0.5;
      const canGeo = getCachedGeo(assets, `m280-can:${r.toFixed(3)}:${canLen.toFixed(3)}`, () =>
        buildMotorCanLatheGeo(r, canLen)
      );
      const can = new THREE.Mesh(canGeo, steelMat);
      can.position.set(canCenterX, cy, 0);
      trackBody(can);

      const ebGeo = getCachedGeo(assets, `m280-eb:${r.toFixed(3)}:${endbellLen.toFixed(3)}`, () => {
        const g = new THREE.CylinderGeometry(r - 0.02, r - 0.035, endbellLen, 26);
        g.rotateZ(Math.PI / 2);
        return g;
      });
      const endbell = new THREE.Mesh(ebGeo, endbellMat);
      endbell.position.set(canCenterX - canLen * 0.5 - endbellLen * 0.5 + 0.01, cy, 0);
      trackBody(endbell);
    } else {
      // Iconic 130 flat-sided oval motor can with chamfered stamped shoulders & front bearing boss!
      const rZ = spec.size.d * 0.5;
      const rY = spec.size.h * 0.5;
      const canGeo = getCachedGeo(assets, `m130-can:${canLen.toFixed(3)}`, () =>
        flattenMotorCan(buildMotorCanLatheGeo(1, canLen))
      );
      const can = new THREE.Mesh(canGeo, steelMat);
      can.scale.set(1, rY, rZ);
      can.position.set(canCenterX, cy, 0);
      trackBody(can);

      const ebGeo = getCachedGeo(assets, `m130-eb:${endbellLen.toFixed(3)}`, () => {
        const g = new THREE.CylinderGeometry(0.96, 0.94, endbellLen, 24);
        g.rotateZ(Math.PI / 2);
        return flattenMotorCan(g);
      });
      const endbell = new THREE.Mesh(ebGeo, endbellMat);
      endbell.scale.set(1, rY, rZ);
      endbell.position.set(canCenterX - canLen * 0.5 - endbellLen * 0.5 + 0.01, cy, 0);
      trackBody(endbell);
    }

    // Embossed red '+' polarity dot on the rear endbell beside M+ terminal
    const endbellBackX = canCenterX - canLen * 0.5 - endbellLen;
    const plusDot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.055, 0.055, 0.018, 12),
      new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.35 })
    );
    plusDot.rotation.z = Math.PI / 2;
    plusDot.position.set(endbellBackX - 0.004, cy + spec.size.h * 0.16, -PITCH);
    group.add(plusDot);
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.85, roughness: 0.25 });
    for (const p of spec.pins) {
      const px = p.gx * PITCH;
      const pz = p.gz * PITCH;
      const pinTopY = p.pinY ?? 0.42;
      const lugY = pinTopY - 0.14;
      const bridgeLen = Math.max(0.24, endbellBackX - px + 0.16);

      const lug = new THREE.Mesh(new THREE.BoxGeometry(bridgeLen, 0.045, 0.11), brassMat);
      lug.position.set(px + bridgeLen * 0.5 - 0.065, lugY, pz);
      trackBody(lug, false);

      const tabBack = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.15, 0.12), brassMat);
      tabBack.position.set(endbellBackX - 0.01, lugY + 0.03, pz);
      group.add(tabBack);

      pinBottomMap.set(p.id, lugY - 0.025);
    }

    motorShaft = new THREE.Group();
    motorShaft.position.set(shaftStartX + shaftLen * 0.5, cy, 0);
    const shaft = new THREE.Mesh(
      getCachedGeo(assets, `motor-shaft:${shaftLen}`, () =>
        new THREE.CylinderGeometry(MOTOR_SHAFT_RADIUS, MOTOR_SHAFT_RADIUS, shaftLen, 14)
      ),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.2 })
    );
    shaft.rotation.z = Math.PI / 2;
    obstacleMeshes.push(shaft);
    motorShaft.add(shaft);

    // Optional pressed brass pinion over the motor's 2 mm round shaft.
    const pinionTeeth = getMotorPinionTeeth(comp);
    if (pinionTeeth > 0) {
      const pinionThick = 0.2;
      const pinionGeo = getCachedGeo(assets, `motor-pinion:${pinionTeeth}`, () =>
        buildMarkedPinionGeometry(pinionTeeth, pinionThick)
      );
      const pinion = new THREE.Mesh(
        pinionGeo,
        new THREE.MeshStandardMaterial({
          map: getCachedTex(assets, 'motor-pinion-mark', createPinionMarkTexture),
          roughness: 0.28,
          metalness: 0.78
        })
      );
      pinion.position.x = pinionX - motorShaft.position.x;
      pinion.castShadow = true;
      obstacleMeshes.push(pinion);
      motorShaft.add(pinion);
    } else {
      const reducer = getCachedGeo(assets, 'motor-wheel-adapter', () => {
        const inner = MOTOR_SHAFT_RADIUS + 0.001;
        const outer = AXLE_BORE_RADIUS - 0.002;
        const flange = outer + 0.025;
        return new THREE.LatheGeometry([
          new THREE.Vector2(inner, -0.04),
          new THREE.Vector2(flange - 0.008, -0.04),
          new THREE.Vector2(flange, -0.032),
          new THREE.Vector2(flange, 0),
          new THREE.Vector2(outer, 0),
          new THREE.Vector2(outer, MOTOR_WHEEL_ADAPTER_DEPTH),
          new THREE.Vector2(inner, MOTOR_WHEEL_ADAPTER_DEPTH),
          new THREE.Vector2(inner, -0.04)
        ], 20).rotateZ(-Math.PI / 2);
      });
      motorWheelAdapter = new THREE.Mesh(
        reducer,
        new THREE.MeshStandardMaterial({ color: 0xc18a4b, metalness: 0.72, roughness: 0.31 })
      );
      motorWheelAdapter.position.x = shaftLen * 0.5 - MOTOR_WHEEL_ADAPTER_DEPTH;
      motorWheelAdapter.visible = false;
      motorShaft.add(motorWheelAdapter);
    }
    group.add(motorShaft);
  } else if (spec.kind === 'chassis') {
    // Elevated parametric 2WD Acrylic RC Car Chassis Deck (bottom Y = 0.56 matching caster-wheel, top Y = 0.72)
    // Wheel cutouts clear the full tire profile; the central slot clears rear-axle spur gears.
    const { w, d } = getCarrierDimensions(comp);
    const lay = getChassisLayout(w, d);
    const { hw, hd, axleX, cutX1, cutX2, cutInZ, gearSlotX1, gearSlotX2, gearSlotHalfZ, bearingZ } = lay;
    const noseChamferX = Math.min(0.76, hw * 0.28);
    const noseChamferZ = Math.min(0.68, hd * 0.32);

    const deckGeo = getCachedGeo(assets, `chassis-deck2:${w.toFixed(2)}:${d.toFixed(2)}`, () => {
      const s = new THREE.Shape();
      s.moveTo(-hw, -hd);
      s.lineTo(cutX1, -hd);
      s.lineTo(cutX1, -cutInZ);
      s.lineTo(cutX2, -cutInZ);
      s.lineTo(cutX2, -hd);
      s.lineTo(hw - noseChamferX, -hd);
      s.lineTo(hw, -(hd - noseChamferZ));
      s.lineTo(hw, hd - noseChamferZ);
      s.lineTo(hw - noseChamferX, hd);
      s.lineTo(cutX2, hd);
      s.lineTo(cutX2, cutInZ);
      s.lineTo(cutX1, cutInZ);
      s.lineTo(cutX1, hd);
      s.lineTo(-hw, hd);
      s.closePath();

      // Central drivetrain clearance window so rear-axle spur gears pass cleanly through the elevated plate
      const hole = new THREE.Path();
      hole.moveTo(gearSlotX1, -gearSlotHalfZ);
      hole.lineTo(gearSlotX2, -gearSlotHalfZ);
      hole.lineTo(gearSlotX2, gearSlotHalfZ);
      hole.lineTo(gearSlotX1, gearSlotHalfZ);
      hole.closePath();
      s.holes.push(hole);

      const bevel = 0.02;
      const g = new THREE.ExtrudeGeometry(s, {
        depth: CHASSIS_PLATE_THICK - bevel * 2,
        bevelEnabled: true,
        bevelThickness: bevel,
        bevelSize: bevel,
        bevelSegments: 2
      });
      g.rotateX(-Math.PI / 2);
      // Straight-edged acrylic deck with cutouts: keep flat top/bottom faces crisp without diagonal normal blending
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
    deck.position.set(0, CHASSIS_CLEARANCE_Y + 0.02, 0);
    deck.userData.isAcrylicPlate = true;
    trackBody(deck);

    // Subtle mounting slot trim rails along the solid forward bay (clear of wheel cutouts & drivetrain window)
    const railStartX = cutX2 + 0.28;
    const railEndX = hw - noseChamferX - 0.16;
    const railLen = railEndX - railStartX;
    if (railLen > 0.6) {
      const railMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35, metalness: 0.4 });
      const railZ = Math.min(hd * 0.56, cutInZ - 0.24);
      for (const rz of [-railZ, railZ]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(railLen, 0.026, 0.11), railMat);
        rail.position.set((railStartX + railEndX) * 0.5, CHASSIS_DECK_SURFACE_Y + 0.013, rz);
        rail.userData.isCarrierTrim = true;
        trackBody(rail, false);
      }
    }

    // Twin brushed-aluminum rear axle pillow-block bearing lugs aligned to WHEEL_HUB_Y (0.89)
    const lugH = WHEEL_HUB_Y - CHASSIS_DECK_SURFACE_Y; // 0.17
    const lugMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.28, metalness: 0.84 });
    const lugGeo = getCachedGeo(assets, `chassis-bearing-lug:${lugH.toFixed(3)}`, () => {
      const outerR = 0.145;
      const boreR = 0.088;
      const ls = new THREE.Shape();
      ls.moveTo(-outerR, 0);
      ls.lineTo(outerR, 0);
      ls.lineTo(outerR, lugH);
      ls.absarc(0, lugH, outerR, 0, Math.PI, false);
      ls.closePath();
      const bore = new THREE.Path();
      bore.absarc(0, lugH, boreR, 0, Math.PI * 2, true);
      ls.holes.push(bore);
      const thick = 0.16;
      const g = new THREE.ExtrudeGeometry(ls, {
        depth: thick,
        bevelEnabled: true,
        bevelThickness: 0.01,
        bevelSize: 0.01,
        bevelSegments: 1,
        curveSegments: 12
      });
      g.translate(0, 0, -thick * 0.5);
      // Smooth 15° outer arc & 30° axle bore while preserving crisp 45° chamfered flat plate faces
      return toCreasedNormals(g, Math.PI * 0.21);
    });
    for (const sz of [-1, 1]) {
      const lug = new THREE.Mesh(lugGeo, lugMat);
      lug.position.set(axleX, CHASSIS_DECK_SURFACE_Y, sz * bearingZ);
      lug.userData.isCarrierTrim = true;
      trackBody(lug, false);
    }
  } else if (spec.kind === 'deck') {
    // 2nd-tier Acrylic Standoff Deck supported by 4 gleaming brass hex standoffs (supports custom W × D!)
    const { w, d } = getCarrierDimensions(comp);
    const h = spec.size.h;
    const plateT = 0.12;
    const legH = h - plateT;
    const plateY = legH + plateT * 0.5;

    const plate = new THREE.Mesh(
      buildUpperDeckPlate(w, d, plateT),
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
    trackBody(plate, true, false);

    // 4 Brass M3 hexagonal standoffs (auto-tucked onto supporting chassis solid plate when mounted on a car!)
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.86, roughness: 0.24 });
    const screwMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.2 });
    const defPx = Math.max(0.5, w * 0.5 - 0.38);
    const defPz = Math.max(0.5, d * 0.5 - 0.38);
    const posts =
      deckPosts && deckPosts.length > 0
        ? deckPosts
        : [
            { x: -defPx, z: -defPz },
            { x: -defPx, z: defPz },
            { x: defPx, z: -defPz },
            { x: defPx, z: defPz }
          ];
    const postGeo = getCachedGeo(assets, `deck-post:${legH.toFixed(3)}`, () =>
      new THREE.CylinderGeometry(0.11, 0.11, legH, 6)
    );
    const screwGeo = getCachedGeo(assets, 'deck-screw-cap', () =>
      new THREE.CylinderGeometry(0.12, 0.12, 0.05, 12)
    );
    for (const pt of posts) {
      const post = new THREE.Mesh(postGeo, brassMat);
      post.position.set(pt.x, legH * 0.5, pt.z);
      trackBody(post);
      const screw = new THREE.Mesh(screwGeo, screwMat);
      screw.position.set(pt.x, h + 0.02, pt.z);
      group.add(screw);
    }
  } else if (spec.kind === 'wheel') {
    // The catalog diameter includes the tread, so the rotor can turn at its specified hub height.
    const rOuter = spec.size.h * 0.5;
    const rRim = rOuter * 0.64;
    const tireW = spec.size.w;
    rotorGroup = new THREE.Group();
    rotorGroup.position.set(0, rOuter, 0);
    rotorAxis = 'x';

    const tireGeo = getCachedGeo(assets, `wheel-tire2:${rOuter.toFixed(3)}:${rRim.toFixed(3)}:${tireW.toFixed(3)}`, () =>
      buildTireLatheGeo(rOuter - 0.029, rRim, tireW)
    );
    const tire = new THREE.Mesh(
      tireGeo,
      new THREE.MeshStandardMaterial({ color: 0x262f3d, roughness: 0.78 })
    );
    tire.castShadow = true;
    tire.receiveShadow = true;
    tire.userData = { hitKind: 'comp', compUid: comp.uid };
    hitMeshes.compHitMeshes.push(tire);
    bodyMeshes.push(tire);
    obstacleMeshes.push(tire);
    originalColors.set(tire.material as THREE.Material, 0x262f3d);
    rotorGroup.add(tire);

    const rimGeo = getCachedGeo(assets, `wheel-rim:${rRim}:${tireW}`, () =>
      buildAxialRing(rRim, tireW * 0.76, 24, AXLE_BORE_CLEARANCE)
    );
    const rim = new THREE.Mesh(
      rimGeo,
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.3, metalness: 0.16 })
    );
    bodyMeshes.push(rim);
    originalColors.set(rim.material as THREE.Material, 0xfacc15);
    rotorGroup.add(rim);

    // Outer recessed yellow lip ring + 5 sculpted spokes
    const spokesGeo = getCachedGeo(assets, `wheel-spokes2:${rRim.toFixed(3)}:${tireW.toFixed(3)}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (const sx of [-1, 1]) {
        const lip = new THREE.TorusGeometry(rRim * 0.94, 0.042, 6, 20);
        lip.rotateY(Math.PI / 2);
        lip.translate(sx * (tireW * 0.42), 0, 0);
        parts.push(lip);
      }
      const inner = AXLE_BORE_RADIUS + 0.018;
      const outer = rRim * 0.82;
      for (let k = 0; k < 5; k++) {
        const ang = (k / 5) * Math.PI * 2;
        const g = new THREE.BoxGeometry(tireW * 0.88, outer - inner, rRim * 0.16);
        g.rotateX(ang);
        g.translate(0, Math.cos(ang) * (outer + inner) / 2, Math.sin(ang) * (outer + inner) / 2);
        parts.push(g);
      }
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    rotorGroup.add(new THREE.Mesh(spokesGeo, new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45 })));

    const treadsGeo = getCachedGeo(assets, `wheel-treads2:${rOuter.toFixed(3)}:${tireW.toFixed(3)}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      const depth = 0.040;
      const width = 0.095;
      const center = Math.sqrt(rOuter ** 2 - (width / 2) ** 2) - depth / 2;
      for (let k = 0; k < 16; k++) {
        const ang = (k / 16) * Math.PI * 2;
        const g = new THREE.BoxGeometry(tireW * 0.82, depth, width);
        g.rotateX(ang);
        g.translate(0, Math.cos(ang) * center, Math.sin(ang) * center);
        parts.push(g);
      }
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    rotorGroup.add(new THREE.Mesh(treadsGeo, new THREE.MeshStandardMaterial({ color: 0x1f252f, roughness: 0.9 })));

    // Stainless-steel hex locknut with a round hole for the axle.
    const hubGeo = getCachedGeo(assets, `wheel-hub:${rOuter}:${tireW}`, () =>
      buildAxialRing(rOuter * 0.17, tireW * WHEEL_HUB_WIDTH_FACTOR, 6)
    );
    rotorGroup.add(new THREE.Mesh(hubGeo, new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.82, roughness: 0.25 })));
    group.add(rotorGroup);
  } else if (spec.kind === 'axle') {
    const rodLen = getAxleWorldLength(comp);
    rotorGroup = new THREE.Group();
    rotorGroup.position.set(0, AXLE_HUB_LOCAL_Y, 0);
    rotorAxis = 'z';

    const rodGeo = getCachedGeo(assets, `axle-rod:${rodLen.toFixed(3)}`, () => {
      const g = new THREE.CylinderGeometry(AXLE_RADIUS, AXLE_RADIUS, rodLen, 16);
      g.rotateX(Math.PI / 2);
      return g;
    });
    const rod = new THREE.Mesh(
      rodGeo,
      new THREE.MeshStandardMaterial({ color: 0xdbeafe, metalness: 0.92, roughness: 0.18 })
    );
    rod.castShadow = true;
    rod.userData = { hitKind: 'comp', compUid: comp.uid };
    hitMeshes.compHitMeshes.push(rod);
    bodyMeshes.push(rod);
    obstacleMeshes.push(rod);
    originalColors.set(rod.material as THREE.Material, 0xdbeafe);
    rotorGroup.add(rod);

    const collarsGeo = getCachedGeo(assets, `axle-collars:${rodLen.toFixed(3)}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (const cz of [-rodLen * 0.44, 0, rodLen * 0.44]) {
        const g = new THREE.CylinderGeometry(AXLE_RADIUS * 1.6, AXLE_RADIUS * 1.6, 0.11, 14);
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
      new THREE.BoxGeometry(0.05, AXLE_RADIUS * 2.4, 0.45),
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
      buildSpurGearGeometry(teeth, thick * 0.78, AXLE_BORE_CLEARANCE)
    );

    const gearMesh = new THREE.Mesh(
      gearGeo,
      new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.36 })
    );
    gearMesh.castShadow = true;
    gearMesh.userData = { hitKind: 'comp', compUid: comp.uid };
    hitMeshes.compHitMeshes.push(gearMesh);
    bodyMeshes.push(gearMesh);
    obstacleMeshes.push(gearMesh);
    originalColors.set(gearMesh.material as THREE.Material, 0xf1f5f9);
    rotorGroup.add(gearMesh);

    const bossRadius = Math.max(AXLE_BORE_RADIUS + 0.025, Math.min(0.14, rTip * 0.3));
    const boss = new THREE.Mesh(
      getCachedGeo(assets, `spur-boss:${teeth}:${thick}`, () => buildAxialRing(bossRadius, thick, 16)),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.82, roughness: 0.28 })
    );
    rotorGroup.add(boss);

    // Subtle radial spoke index bar so gear rotation speed & direction read clearly at a glance
    const markStart = AXLE_BORE_RADIUS + 0.015;
    const markEnd = rPitch * 0.78;
    const spokeMark = new THREE.Mesh(
      new THREE.BoxGeometry(thick * 0.84, markEnd - markStart, 0.055),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35 })
    );
    spokeMark.position.y = (markStart + markEnd) * 0.5;
    rotorGroup.add(spokeMark);
    group.add(rotorGroup);
  } else if (spec.kind === 'caster') {
    // Refined 22×22×18mm chrome ball caster: rounded steel plate w/ 4 mounting rivets, beveled shroud & mirror chrome ball!
    const { w, h, d } = spec.size;
    const plateH = h * 0.14;
    const plateGeo = getCachedGeo(assets, `caster-plate:${w}:${plateH.toFixed(3)}:${d}`, () =>
      buildRoundedBoxGeo(w - 0.024, plateH - 0.016, d - 0.024, 0.08)
    );
    const plate = new THREE.Mesh(
      plateGeo,
      new THREE.MeshStandardMaterial({ color: 0xb0becf, metalness: 0.88, roughness: 0.22 })
    );
    plate.position.set(0, h - plateH, 0);
    trackBody(plate);

    // 4 corner screw rivets merged into 1 draw call
    const rivetsGeo = getCachedGeo(assets, `caster-rivets:${w}:${d}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const g = new THREE.CylinderGeometry(0.055, 0.055, 0.026, 12);
          g.translate(sx * w * 0.34, 0, sz * d * 0.34);
          parts.push(g);
        }
      }
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    const rivets = new THREE.Mesh(rivetsGeo, new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.8, roughness: 0.3 }));
    rivets.position.set(0, h - plateH - 0.008, 0);
    trackBody(rivets, false);

    // Rolled lip cradles the ball with clearance for free rotation.
    const ballR = h * 0.34;
    const cupGeo = getCachedGeo(assets, `caster-cup:${w}:${h}`, () => {
      const lipY = ballR * 0.72;
      const lipRadius = Math.sqrt(ballR ** 2 - (ballR - lipY) ** 2) + 0.009;
      const cupTop = plate.position.y - plateH * 0.5 + 0.012;
      const pts = [
        new THREE.Vector2(lipRadius, lipY),
        new THREE.Vector2(lipRadius + 0.027, lipY),
        new THREE.Vector2(w * 0.36, h * 0.36),
        new THREE.Vector2(w * 0.42, h * 0.53),
        new THREE.Vector2(w * 0.31, cupTop),
        new THREE.Vector2(ballR + 0.022, cupTop),
        new THREE.Vector2(ballR + 0.018, ballR),
        new THREE.Vector2(lipRadius, lipY)
      ];
      return new THREE.LatheGeometry(pts, 24);
    });
    const cup = new THREE.Mesh(
      cupGeo,
      new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.82, roughness: 0.28 })
    );
    trackBody(cup);

    const ballGeo = getCachedGeo(assets, `caster-ball:${ballR.toFixed(3)}`, () =>
      new THREE.SphereGeometry(ballR, 18, 12)
    );
    const ball = new THREE.Mesh(
      ballGeo,
      new THREE.MeshStandardMaterial({ color: 0xf1f5f9, metalness: 0.96, roughness: 0.1 })
    );
    ball.position.set(0, ballR, 0);
    trackBody(ball, false, true);
  } else if (spec.kind === 'dpdt') {
    // Classic 6-pin ON-OFF-ON industrial blue DPDT toggle switch with chrome threaded bushing & tilting metal bat!
    const { w, h, d } = spec.size;
    const pinTopY = spec.pins[0]?.pinY ?? 0.16;
    const bodyH = 0.28;
    const bodyGeo = getCachedGeo(assets, `dpdt-body:${w}:${bodyH}:${d}`, () =>
      buildRoundedBoxGeo(w - 0.024, bodyH - 0.024, d - 0.024, 0.05)
    );
    const body = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.42, metalness: 0.08 })
    );
    body.position.set(bcX, pinTopY, bcZ);
    trackBody(body);

    // Brushed steel top bezel plate + hex mounting nut collar (merged 1 draw call!)
    const collarGeo = getCachedGeo(assets, `dpdt-collar:${w}:${d}`, () => {
      const parts: THREE.BufferGeometry[] = [];
      const plate = new THREE.BoxGeometry(w * 0.88, 0.035, d * 0.86);
      plate.translate(0, pinTopY + bodyH + 0.015, 0);
      parts.push(plate.toNonIndexed());
      const bushing = new THREE.CylinderGeometry(0.115, 0.125, 0.11, 14);
      bushing.translate(0, pinTopY + bodyH + 0.08, 0);
      parts.push(bushing.toNonIndexed());
      const nut = new THREE.CylinderGeometry(0.165, 0.165, 0.045, 6);
      nut.translate(0, pinTopY + bodyH + 0.055, 0);
      parts.push(nut.toNonIndexed());
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    const collar = new THREE.Mesh(
      collarGeo,
      new THREE.MeshStandardMaterial({ color: 0xd1d5db, roughness: 0.22, metalness: 0.9 })
    );
    collar.position.set(bcX, 0, bcZ);
    trackBody(collar, false, true);

    // Pivoting chrome metal toggle bat (rotates around Z: +0.42 left / 0 center / -0.42 right)
    const batGroup = new THREE.Group();
    batGroup.position.set(bcX, pinTopY + bodyH + 0.10, bcZ);
    const batGeo = getCachedGeo(assets, 'dpdt-bat', () => {
      const pts = [
        new THREE.Vector2(0.038, 0),
        new THREE.Vector2(0.044, 0.14),
        new THREE.Vector2(0.068, 0.25),
        new THREE.Vector2(0.052, 0.29),
        new THREE.Vector2(0.001, 0.305)
      ];
      return new THREE.LatheGeometry(pts, 14);
    });
    const bat = new THREE.Mesh(
      batGeo,
      new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.16, metalness: 0.94 })
    );
    bat.castShadow = true;
    bat.userData = { hitKind: 'comp', compUid: comp.uid };
    hitMeshes.compHitMeshes.push(bat);
    bodyMeshes.push(bat);
    obstacleMeshes.push(bat);
    originalColors.set(bat.material as THREE.Material, 0xf1f5f9);
    batGroup.add(bat);
    const initPos = Math.round(comp.customValue ?? 0);
    batGroup.rotation.z = initPos < 0 ? 0.42 : initPos > 0 ? -0.42 : 0;
    group.add(batGroup);
    switchActuator = batGroup;
    void h;
  } else if (spec.kind === 'rgb_led') {
    // 5 mm common-cathode RGB LED with a milky diffuser and reflector.
    const { baseY: domeBaseY, rFlange, rDome, flangeH, cylH } = getLedLensShape(spec);
    ledBaseHex = 0xffffff;
    ledOffHex = 0xa3bfd3;

    const domeGeo = getCachedGeo(assets, `rgb-dome:${rFlange.toFixed(3)}:${cylH.toFixed(3)}`, () => {
      const pts: THREE.Vector2[] = [
        new THREE.Vector2(0.001, 0),
        new THREE.Vector2(rFlange, 0),
        new THREE.Vector2(rFlange, flangeH),
        new THREE.Vector2(rDome, flangeH),
        new THREE.Vector2(rDome, flangeH + cylH)
      ];
      for (let i = 1; i <= 9; i++) {
        const a = (i / 9) * (Math.PI / 2);
        pts.push(new THREE.Vector2(Math.max(0.001, Math.cos(a) * rDome), flangeH + cylH + Math.sin(a) * rDome));
      }
      return new THREE.LatheGeometry(pts, 22);
    });
    ledDomeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.28,
      metalness: 0.02,
      transparent: true,
      opacity: 0.88
    });
    const dome = new THREE.Mesh(domeGeo, ledDomeMat);
    dome.position.set(bcX, domeBaseY, bcZ);
    trackBody(dome);
    const reflector = new THREE.Mesh(
      getCachedGeo(assets, 'rgb-reflector', () => new THREE.CylinderGeometry(0.075, 0.045, 0.06, 10)),
      new THREE.MeshStandardMaterial({ color: 0xdbeafe, metalness: 0.9, roughness: 0.2 })
    );
    reflector.position.set(bcX, domeBaseY + flangeH + cylH * 0.45, bcZ);
    trackBody(reflector, false);
  } else if (spec.kind === 'npn') {
    // Authentic TO-92 D-shaped black epoxy S8050 NPN transistor with crisp laser-etched E-B-C front face!
    const pinTopY = spec.pins[0]?.pinY ?? 0.16;
    const bodyH = 0.34;
    const r = 0.185;
    const bodyGeo = getCachedGeo(assets, `to92-body:${r}:${bodyH}`, () => {
      const s = new THREE.Shape();
      // Flat face on +Z (y = -r*0.48 in 2D shape before -90° X rotation) and rounded back on -Z
      const flatY = -r * 0.48;
      const halfSpan = Math.sqrt(r * r - flatY * flatY);
      const startAng = Math.atan2(flatY, halfSpan);
      const endAng = Math.PI - startAng;
      s.moveTo(halfSpan, flatY);
      s.absarc(0, 0, r, startAng, endAng, false);
      s.lineTo(halfSpan, flatY);
      s.closePath();
      const g = new THREE.ExtrudeGeometry(s, {
        depth: bodyH - 0.024,
        bevelEnabled: true,
        bevelThickness: 0.012,
        bevelSize: 0.012,
        bevelSegments: 2
      });
      g.rotateX(-Math.PI / 2);
      g.translate(0, 0.012, 0);
      return toCreasedNormals(g, Math.PI * 0.36);
    });
    const body = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshStandardMaterial({ color: 0x171b22, roughness: 0.44, metalness: 0.08 })
    );
    const to92BaseY = pinTopY + 0.05;
    body.position.set(0, to92BaseY, 0);
    trackBody(body);

    // Crisp front laser marking label ("S8050 / NPN / E B C")
    const faceTex = getCachedTex(assets, 'to92-s8050-face', createTo92FaceTexture);
    const faceGeo = getCachedGeo(assets, 'to92-face-plane', () => new THREE.PlaneGeometry(0.28, 0.28));
    const facePlane = new THREE.Mesh(
      faceGeo,
      new THREE.MeshStandardMaterial({ map: faceTex, roughness: 0.45, metalness: 0.05 })
    );
    facePlane.position.set(0, to92BaseY + bodyH * 0.5, r * 0.48 + 0.015);
    trackBody(facePlane, false);
  } else if (spec.kind === 'ldr') {
    // Authentic GL5528 CdS photoresistor: ceramic disc seated directly on continuous full-height pins (zero step, zero obstacle gap!)
    const pinTopY = spec.pins[0]?.pinY ?? 0.28;
    const discR = 0.185;
    const discH = 0.12;
    const headY = pinTopY - 0.01;
    const sideMat = new THREE.MeshStandardMaterial({ color: 0xe7d6b5, roughness: 0.55, metalness: 0.02 });
    const faceTex = getCachedTex(assets, 'ldr-gl5528-face', createLdrFaceTexture);
    const topMat = new THREE.MeshStandardMaterial({ map: faceTex, roughness: 0.16, metalness: 0.04 });
    const discGeo = getCachedGeo(assets, `ldr-disc:${discR}:${discH}`, () =>
      new THREE.CylinderGeometry(discR, discR * 0.96, discH, 22)
    );
    const disc = new THREE.Mesh(discGeo, [sideMat, topMat, sideMat]);
    disc.position.set(bcX, headY + discH * 0.5, bcZ);
    trackBody(disc);
  } else if (spec.kind === 'relay') {
    // Sealed Songle relay with the terminal diagram printed on its case.
    const { w, h, d } = spec.size;
    const pinTopY = spec.pins[0]?.pinY ?? 0.16;
    const bodyH = h - pinTopY;
    const bodyGeo = getCachedGeo(assets, `relay-body:${w}:${bodyH.toFixed(3)}:${d}`, () =>
      buildRoundedBoxGeo(w - 0.024, bodyH - 0.024, d - 0.024, 0.055)
    );
    const body = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.34, metalness: 0.06 })
    );
    body.position.set(bcX, pinTopY, bcZ);
    trackBody(body);

    const topTex = getCachedTex(assets, 'relay-5v-top', createRelayTopTexture);
    const topLabelGeo = getCachedGeo(assets, `relay-top:${w}:${d}`, () => new THREE.PlaneGeometry(w - 0.1, d - 0.1));
    const topLabel = new THREE.Mesh(
      topLabelGeo,
      new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.35, metalness: 0.04 })
    );
    topLabel.rotation.x = -Math.PI / 2;
    topLabel.position.set(bcX, pinTopY + bodyH + 0.002, bcZ);
    trackBody(topLabel, false);

  } else if (spec.kind === 'rf_yk04') {
    // KL-YK04 receiver with a seven-pin header.
    const { w } = spec.size;
    const pinTopY = spec.pins[0]?.pinY ?? 0.16;
    const pcbH = 1.06;
    const pcbT = 0.085;
    const pcbBottomY = pinTopY + 0.14;

    // 7-pin black male header shroud seated cleanly across all 7 straight pins
    const hdrGeo = getCachedGeo(assets, 'yk04-hdr', () => new THREE.BoxGeometry(7 * PITCH + 0.04, 0.14, 0.18));
    const hdr = new THREE.Mesh(
      hdrGeo,
      new THREE.MeshStandardMaterial({ color: 0x181c24, roughness: 0.55 })
    );
    hdr.position.set(0, pinTopY + 0.07, 0);
    trackBody(hdr);

    // Vertical green solder-mask PCB board
    const pcbSideMat = new THREE.MeshStandardMaterial({ color: 0x166534, roughness: 0.44, metalness: 0.08 });
    const pcbFrontTex = getCachedTex(assets, 'yk04-pcb-front', () => createYk04PcbTexture(spec));
    const pcbFrontMat = new THREE.MeshStandardMaterial({ map: pcbFrontTex, roughness: 0.4, metalness: 0.12 });
    const pcbGeo = getCachedGeo(assets, `yk04-pcb:${w.toFixed(2)}:${pcbH}:${pcbT}`, () => new THREE.BoxGeometry(w, pcbH, pcbT));
    const pcbMesh = new THREE.Mesh(pcbGeo, [
      pcbSideMat,
      pcbSideMat,
      pcbSideMat,
      pcbSideMat,
      pcbFrontMat,
      pcbSideMat
    ]);
    pcbMesh.position.set(0, pcbBottomY + pcbH * 0.5, 0);
    trackBody(pcbMesh);

    // The decoder and RF front end share one mesh.
    const icGeo = getCachedGeo(assets, 'yk04-ic', () => {
      const parts: THREE.BufferGeometry[] = [];
      const pt = new THREE.BoxGeometry(0.68, 0.24, 0.065);
      pt.translate(0.18, pcbBottomY + 0.64, pcbT * 0.5 + 0.03);
      parts.push(pt.toNonIndexed());
      const rf = new THREE.BoxGeometry(0.42, 0.24, 0.07);
      rf.translate(-0.56, pcbBottomY + 0.64, pcbT * 0.5 + 0.032);
      parts.push(rf.toNonIndexed());
      const merged = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      return merged;
    });
    trackBody(new THREE.Mesh(icGeo, new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.42 })), false);

    // Leave clearance between the crystal can, RF package, and board edge.
    const xtalGeo = getCachedGeo(assets, 'yk04-xtal', () => {
      const g = new THREE.CylinderGeometry(0.085, 0.085, 0.07, 14);
      g.rotateX(Math.PI / 2);
      return g;
    });
    const xtal = new THREE.Mesh(
      xtalGeo,
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.18 })
    );
    xtal.position.set(-0.92, pcbBottomY + 0.72, pcbT * 0.5 + 0.032);
    trackBody(xtal, false);

    // Brass helical antenna at the ANT pad on the right side.
    const antGeo = getCachedGeo(assets, 'yk04-helical-ant', buildHelicalAntennaGeo);
    const ant = new THREE.Mesh(
      antGeo,
      new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.88, roughness: 0.24 })
    );
    ant.position.set(w * 0.42, pcbBottomY + pcbH - 0.02, 0);
    trackBody(ant);

    // Flat simulation overlays above the corresponding pin labels.
    const markerY = pcbBottomY + 0.22;
    const markerZ = pcbT * 0.5 + 0.004;
    const vtPin = spec.pins.find(p => p.id === 'vt')!;
    rfVtIndicatorMat = new THREE.MeshStandardMaterial({
      color: 0x1e3a5f,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.25
    });
    const vtIndicator = new THREE.Mesh(
      getCachedGeo(assets, 'yk04-vt-indicator', () => new THREE.PlaneGeometry(0.082, 0.06)),
      rfVtIndicatorMat
    );
    vtIndicator.position.set(vtPin.gx * PITCH, markerY, markerZ);
    trackBody(vtIndicator, false);
    vtIndicator.castShadow = false;

    // Flat simulation controls aligned to the four data pins.
    const initRfMask = Math.round(comp.customValue ?? 0) & 0x0f;
    const btnColors = [0xef4444, 0xf59e0b, 0x22c55e, 0x38bdf8];
    const btnGeo = getCachedGeo(assets, 'yk04-channel', () => new THREE.PlaneGeometry(0.18, 0.11));
    for (let ch = 0; ch < 4; ch++) {
      const pin = spec.pins.find(p => p.id === `d${ch}`)!;
      const btnMat = new THREE.MeshStandardMaterial({
        color: btnColors[ch],
        emissive: btnColors[ch],
        emissiveIntensity: (initRfMask & (1 << ch)) !== 0 ? 0.85 : 0,
        roughness: 0.65
      });
      const btn = new THREE.Mesh(btnGeo, btnMat);
      btn.position.set(pin.gx * PITCH, markerY, markerZ);
      btn.userData.rfChannel = ch;
      trackBody(btn, true, false);
      btn.castShadow = false;
    }
  } else if (spec.kind === 'l293d' || spec.kind === 'ne555' || spec.kind === 'lm393') {
    const { w, h, d } = spec.size;
    const pinTopY = spec.pins[0]?.pinY ?? 0.16;
    const bodyH = h - pinTopY;
    const bodyD = Math.max(0.42, d - 0.30);
    const bodyGeo = getCachedGeo(assets, `dip-body:${w.toFixed(2)}:${bodyH.toFixed(2)}:${bodyD.toFixed(2)}`, () =>
      buildDipBodyGeo(w, bodyH, bodyD)
    );
    const body = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshStandardMaterial({ color: 0x181c24, roughness: 0.42, metalness: 0.1 })
    );
    body.position.set(bcX, pinTopY, bcZ);
    trackBody(body);

    const topTex = getCachedTex(assets, `dip-top-silk:${spec.modelId}`, () => createDipTopTexture(spec.kind));
    const topFaceGeo = getCachedGeo(assets, `dip-top:${w.toFixed(2)}:${bodyD.toFixed(2)}`, () =>
      new THREE.PlaneGeometry(w - 0.25, bodyD - 0.06)
    );
    const topFace = new THREE.Mesh(
      topFaceGeo,
      new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.42, metalness: 0.06 })
    );
    topFace.rotation.x = -Math.PI / 2;
    topFace.position.set(bcX, pinTopY + bodyH + 0.002, bcZ);
    trackBody(topFace, false);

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
  if ((spec.kind === 'led' || spec.kind === 'rgb_led') && ledBaseHex !== undefined) {
    const pinTopY = spec.pins[0]?.pinY ?? 0.16;
    const domeBaseY = spec.kind === 'rgb_led' ? pinTopY + 0.05 : pinTopY;
    const rFlange = spec.size.w * 0.5;
    const rDome = rFlange * 0.86;
    const flangeH = 0.065;
    const cylH = Math.max(0.14, spec.size.h - domeBaseY - flangeH - rDome);
    const coreY = domeBaseY + flangeH + cylH * 0.72;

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

    // Local emitter position consumed by SimScene's fixed PointLight pool (zero shader recompiles when placing LEDs!)
    ledLightLocalPos = new THREE.Vector3(bcX, domeBaseY + flangeH + cylH + 0.16, bcZ);
  }

  // Add acoustic sound-wave ripple rings AFTER bodyMeshes traversal so they stay vivid even in X-Ray
  if (spec.kind === 'buzzer' || spec.kind === 'piezo') {
    buzzerWaveBaseY = spec.size.h + 0.05;
    buzzerWaveRings = [];
    const ringGeo = getCachedGeo(assets, 'buzzer-wave-ring', () => {
      const g = new THREE.TorusGeometry(0.18, 0.015, 8, 28);
      g.rotateX(Math.PI / 2);
      return g;
    });
    for (let i = 0; i < 2; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        toneMapped: false
      });
      const ring = new THREE.Mesh(ringGeo, mat);
      ring.position.set(bcX, buzzerWaveBaseY, bcZ);
      ring.visible = false;
      ring.renderOrder = 19;
      group.add(ring);
      buzzerWaveRings.push(ring);
    }
  }

  const isFlatAxialPart = (spec.kind === 'resistor' || spec.kind === 'diode') && !isPluggedOnBoard;
  const flatAxialAxisY =
    (spec.kind === 'diode' ? 0.082 : (spec.maxPower ?? 0.25) >= 1 ? 0.12 : 0.092) * 1.12;
  const hasStampedLeads = stampedLeadKinds.has(spec.kind);
  const pinMeshes: THREE.Mesh[] = [];
  const hasExposedLeads = spec.pins.length > 0 && !isFlatAxialPart && spec.modelId !== 'bat-9v';
  const pinMaterial = hasExposedLeads
    ? new THREE.MeshStandardMaterial({ color: 0xdfe6ec, roughness: 0.30, metalness: 0.82 })
    : undefined;
  if (hasStampedLeads) {
    const leads = new THREE.Mesh(
      getCachedGeo(assets, `stamped-leads:${spec.modelId}:${isPluggedOnBoard}`, () => buildStampedLeads(spec, isPluggedOnBoard)),
      pinMaterial
    );
    leads.renderOrder = 10;
    group.add(leads);
    pinMeshes.push(leads);
  }

  group.updateMatrixWorld(true);
  for (const p of spec.pins) {
    const px = p.gx * PITCH;
    const pz = p.gz * PITCH;
    const pinTopY = isFlatAxialPart ? flatAxialAxisY : (p.pinY ?? 0.22);
    if (!hasStampedLeads && hasExposedLeads) {
      const pinBotY = pinBottomMap.get(p.id) ?? 0;
      const pinLen = Math.max(0.12, pinTopY - pinBotY);
      const pinMesh = new THREE.Mesh(assets.pinUnitCylGeo, pinMaterial);
      pinMesh.scale.set(1, pinLen, 1);
      pinMesh.position.set(px, pinBotY + pinLen * 0.5, pz);
      pinMesh.renderOrder = 10;
      group.add(pinMesh);
      pinMeshes.push(pinMesh);
    }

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

    // Hitbox centered squarely on the actual vertical pin post (or straight axial lead tip for flat axial parts)
    // visible = false eliminates invisible hitbox WebGL draw calls while Three.js Raycaster still intersects it!
    const hit = new THREE.Mesh(assets.pinHitGeo, assets.pinHitMat);
    hit.visible = false;
    hit.position.set(px, isFlatAxialPart ? pinTopY : Math.max(0.12, pinTopY - 0.08), pz);
    hit.userData = { hitKind: 'pin', compUid: comp.uid, pinId: p.id };
    group.add(hit);
    hitMeshes.pinHitMeshes.push(hit);

    const localPos = new THREE.Vector3(px, pinTopY, pz);
    const worldPos = localPos.clone().applyMatrix4(group.matrixWorld);
    pinAnchors.set(p.id, { localPos, worldPos, padFrame });
  }

  return {
    uid: comp.uid,
    modelId: comp.modelId,
    group,
    bodyMeshes,
    obstacleMeshes,
    wireObstacleBoxes: spec.kind === 'led' || spec.kind === 'rgb_led' ? getLedWireObstacleBoxes(spec) : undefined,
    hitMeshes,
    originalColors,
    breadboardFace,
    pinMeshes,
    pinAnchors,
    ledDomeMat,
    ledCoreMat,
    ledCoreMesh,
    ledGlowSprite,
    ledBaseHex,
    ledOffHex,
    ledLightLocalPos,
    switchActuator,
    buttonPlunger,
    buttonPlungerBaseY,
    potKnobGroup,
    buzzerWaveRings,
    buzzerWaveBaseY,
    motorShaft,
    motorWheelAdapter,
    rotorGroup,
    rotorAxis,
    rfVtIndicatorMat,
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
    const boardTopY = pos.y - DUPONT_WIRE_EXIT_Y;
    const basePos = new THREE.Vector3(pos.x, boardTopY, pos.z);
    group.position.copy(basePos);

    group.add(new THREE.Mesh(assets.dupontPinGeo, assets.dupontPinMat));

    const housing = new THREE.Mesh(assets.dupontPlugGeo, housingMat);
    housing.position.set(0, DUPONT_HOUSING_CENTER_Y, 0);
    housing.castShadow = true;
    group.add(housing);

    const boot = new THREE.Mesh(assets.dupontBootGeo, bootMat);
    boot.position.set(0, DUPONT_BOOT_CENTER_Y, 0);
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
    return { kind: 'dupont', group, basePos, hitCenter, housingMat, bootMat, ring, hoverScale: 1 };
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
  return { kind: 'solder', group, basePos, hitCenter, housingMat, bootMat, hoverScale: 1 };
}

export function buildWireNode(
  w: SimWireInstance,
  curve: THREE.CurvePath<THREE.Vector3>,
  fromPlug: WirePlug3D,
  toPlug: WirePlug3D,
  assets: SharedSceneAssets,
  clearanceConflict: boolean
): Wire3DNode {
  const curveLength = Math.max(0.1, curve.getLength());
  const points = sampleWirePath(curve);
  const tubeGeo = new WireTubeGeometry();
  tubeGeo.updatePath(points, WIRE_RADIUS);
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

  const hitLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), assets.wireHitMat);
  hitLine.visible = false;
  hitLine.userData = { hitKind: 'wire', wireUid: w.uid };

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
    clearanceConflict,
    curve,
    curveLength,
    fromPlug,
    toPlug,
    normalMesh,
    normalMat,
    xrayMesh,
    xrayMat,
    hitLine,
    particles,
    particleMat,
    phase: Math.random()
  };
}
