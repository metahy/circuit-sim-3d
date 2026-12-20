import * as THREE from 'three';
import { BREADBOARD_400_HOLES, BREADBOARD_TOP_Y } from './breadboard';
import { PITCH } from './catalog';
import { SimComponentInstance, SimPartCatalogItem, SimWireInstance, WireEndpoint } from './types';
import { buildOrthogonalWireCurve, WireObstacleBox } from './wireRouter';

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
  sharedSet: Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>;
}

export function createTextCanvas(
  lines: string[],
  bg: string,
  fg: string,
  accent: string,
  w = 256,
  h = 128
): THREE.CanvasTexture {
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
  tex.anisotropy = 4;
  return tex;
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

  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, 1024, 640);

  ctx.fillStyle = '#ef4444';
  ctx.fillRect(36, 22, 952, 6);
  ctx.fillRect(36, 558, 952, 6);

  ctx.fillStyle = '#2563eb';
  ctx.fillRect(36, 94, 952, 6);
  ctx.fillRect(36, 616, 952, 6);

  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(28, 304, 968, 32);

  ctx.font = 'bold 26px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#dc2626';
  ctx.fillText('+', 18, 44);
  ctx.fillText('+', 1006, 44);
  ctx.fillText('+', 18, 566);
  ctx.fillStyle = '#2563eb';
  ctx.fillText('−', 18, 86);
  ctx.fillText('−', 1006, 86);
  ctx.fillText('−', 18, 608);

  ctx.fillStyle = '#475569';
  ctx.font = 'bold 18px monospace';
  for (let col = 1; col <= 30; col++) {
    if (col === 1 || col % 5 === 0) {
      const x = 62 + ((col - 1) / 29) * 900;
      ctx.fillText(String(col), x, 122);
      ctx.fillText(String(col), x, 520);
    }
  }

  const tex = new THREE.CanvasTexture(c);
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
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && !sharedSet.has(mesh.geometry) && !disposedGeos.has(mesh.geometry)) {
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

export function tempToThermalColor(tempC: number): THREE.Color {
  const t = Math.max(0, Math.min(1, (tempC - 25) / 115));
  const c = new THREE.Color();
  if (t < 0.33) {
    c.lerpColors(new THREE.Color(0x1d4ed8), new THREE.Color(0x10b981), t / 0.33);
  } else if (t < 0.66) {
    c.lerpColors(new THREE.Color(0x10b981), new THREE.Color(0xfacc15), (t - 0.33) / 0.33);
  } else {
    c.lerpColors(new THREE.Color(0xfacc15), new THREE.Color(0xef4444), (t - 0.66) / 0.34);
  }
  return c;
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
      m.userData = { hitKind: spec.kind === 'breadboard' ? 'board' : 'comp', compUid: comp.uid };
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

  const bcX = spec.bodyCenter?.x ?? 0;
  const bcZ = spec.bodyCenter?.z ?? 0;

  // Per-pin vertical start Y (default 0 so breadboard parts plug straight down into holes;
  // raised-terminal batteries/motors set this to attach directly to their protruding lugs!)
  const pinBottomMap = new Map<string, number>();

  if (spec.kind === 'breadboard') {
    const { w, h, d } = spec.size;
    const sideMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.45 });
    const topMat = new THREE.MeshStandardMaterial({ map: assets.breadboardTopTex, roughness: 0.4 });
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

    const inst = new THREE.InstancedMesh(
      assets.breadboardHoleGeo,
      assets.breadboardHoleMat,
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
        128
      );
      const sideMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.25 });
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
      // Open-top 2×AA (3V) or 2×18650 (7.4V) holder cradle with visible cylindrical cells inside!
      const is18650 = spec.modelId === 'bat-2s';
      const trayMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.55 });
      const wallT = 0.12;

      const baseTray = new THREE.Mesh(new THREE.BoxGeometry(boxW, h * 0.24, d), trayMat);
      baseTray.position.set(0, h * 0.12, 0);
      trackBody(baseTray);

      for (const sz of [-1, 1]) {
        const sideWall = new THREE.Mesh(new THREE.BoxGeometry(boxW, h * 0.76, wallT), trayMat);
        sideWall.position.set(0, h * 0.38, sz * (d * 0.5 - wallT * 0.5));
        trackBody(sideWall);
      }
      for (const sx of [-1, 1]) {
        const endWall = new THREE.Mesh(new THREE.BoxGeometry(wallT * 1.4, h * 0.85, d), trayMat);
        endWall.position.set(sx * (boxW * 0.5 - wallT * 0.7), h * 0.425, 0);
        trackBody(endWall);
      }
      const midDivider = new THREE.Mesh(new THREE.BoxGeometry(boxW - wallT * 2.5, h * 0.52, wallT * 0.7), trayMat);
      midDivider.position.set(0, h * 0.32, 0);
      trackBody(midDivider, false);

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
        96
      );
      const cellSideMat = new THREE.MeshStandardMaterial({ map: cellTex, roughness: 0.32, metalness: 0.18 });
      const metalCapMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 });
      const copperMat = new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.75, roughness: 0.28 });

      for (const sz of [-1, 1]) {
        const cz = sz * (d * 0.24);
        const cell = new THREE.Mesh(
          new THREE.CylinderGeometry(cellR, cellR, cellLen, 20),
          [cellSideMat, metalCapMat, metalCapMat]
        );
        cell.rotation.z = Math.PI / 2;
        cell.position.set(0, cellY, cz);
        trackBody(cell);

        const btn = new THREE.Mesh(new THREE.CylinderGeometry(cellR * 0.36, cellR * 0.36, 0.06, 12), metalCapMat);
        btn.rotation.z = Math.PI / 2;
        btn.position.set(sz * (cellLen * 0.5 + 0.025), cellY, cz);
        group.add(btn);

        if (!is18650) {
          const band = new THREE.Mesh(
            new THREE.CylinderGeometry(cellR + 0.006, cellR + 0.006, cellLen * 0.24, 20),
            copperMat
          );
          band.rotation.z = Math.PI / 2;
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

    const regTex = createTextCanvas(['LM7805', 'IN GND 5V'], '#0f172a', '#93c5fd', '#f8fafc', 256, 128);
    const bodySideMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.45 });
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
        new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.4 })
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
        new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.5 })
      );
      housing.position.set(bcX, pinTopY + bodyH * 0.5, bcZ);
      trackBody(housing);

      const flange = new THREE.Mesh(
        new THREE.BoxGeometry(w, 0.08, d),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45 })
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
    const bodyMat = new THREE.MeshStandardMaterial({ color: bodyHex, roughness: 0.48 });
    // On breadboard: raised with 90° bent vertical legs plugging into holes.
    // Off breadboard (desk / chassis / upper deck): lies flat on the surface with straight axial leads!
    const axisY = isPluggedOnBoard ? pinTopY : rBody * 1.12;

    // Classic axial resistor ceramic cylinder + bulbous end caps
    const body = new THREE.Mesh(new THREE.CylinderGeometry(rBody, rBody, bodyLen * 0.72, 16), bodyMat);
    body.rotation.z = Math.PI / 2;
    body.position.set(0, axisY, 0);
    trackBody(body);

    for (const sx of [-1, 1]) {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(rBody * 1.12, rBody * 1.12, bodyLen * 0.18, 16), bodyMat);
      cap.rotation.z = Math.PI / 2;
      cap.position.set(sx * (bodyLen * 0.38), axisY, 0);
      trackBody(cap, false, true);
    }

    const bands = spec.resistorBands ?? [0xdc2626, 0xdc2626, 0x92400e, 0xf59e0b];
    const bandXs = [-0.24, -0.09, 0.06, 0.24].map((t) => t * (bodyLen / 0.62));
    bands.forEach((hex, idx) => {
      const b = new THREE.Mesh(
        new THREE.CylinderGeometry(rBody + 0.006, rBody + 0.006, 0.055, 16),
        new THREE.MeshStandardMaterial({ color: hex, roughness: 0.35, metalness: idx === 3 ? 0.8 : 0.1 })
      );
      b.rotation.z = Math.PI / 2;
      b.position.set(bandXs[idx], axisY, 0);
      trackBody(b, false);
    });

    // Seamless horizontal axial wire + rounded end caps meeting both pin positions
    const wireMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 });
    const spanX = Math.abs(spec.pins[1].gx - spec.pins[0].gx) * PITCH;
    const leadBar = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, spanX, 10), wireMat);
    leadBar.rotation.z = Math.PI / 2;
    leadBar.position.set(0, axisY, 0);
    group.add(leadBar);

    for (const p of spec.pins) {
      const elbow = new THREE.Mesh(assets.pinElbowGeo, wireMat);
      elbow.position.set(p.gx * PITCH, axisY, p.gz * PITCH);
      group.add(elbow);
    }
  } else if (spec.kind === 'capacitor') {
    const pinTopY = spec.pins[0]?.pinY ?? 0.20;
    if (spec.polarized) {
      // True-scale radial electrolytic can (Ø6.3×11mm for 100µF, Ø10×16mm for 1000µF)
      // centered cleanly over its pins so BOTH vertical leads exit directly out of the bottom rubber bung!
      const r = spec.size.w * 0.5;
      const canH = spec.size.h - pinTopY;
      const capTex = createTextCanvas([spec.shortName, '— 负极'], '#0f172a', '#cbd5e1', '#fbbf24');
      const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, canH, 24), [
        new THREE.MeshStandardMaterial({ map: capTex, roughness: 0.35 }),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.2, metalness: 0.92 }),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.85 })
      ]);
      body.position.set(bcX, pinTopY + canH * 0.5, bcZ);
      trackBody(body);

      // Black rubber bottom seal disk visibly bridging the can underside into the 2 leads
      const bung = new THREE.Mesh(
        new THREE.CylinderGeometry(r * 0.9, r * 0.9, 0.05, 20),
        new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.9 })
      );
      bung.position.set(bcX, pinTopY + 0.01, bcZ);
      trackBody(bung, false);

      // Iconic white negative polarity stripe facing the negative (+Z) lead
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(r * 0.34, canH * 0.92, 0.04),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 })
      );
      stripe.position.set(bcX, pinTopY + canH * 0.5, bcZ + r - 0.005);
      trackBody(stripe, false);
    } else {
      // True-scale 104 ceramic disc (Ø4.8mm × 2.4mm) centered at x=+0.14 with dipped orange leg boots!
      const r = spec.size.w * 0.5;
      const thick = spec.size.d;
      const discTex = createTextCanvas(['104'], '#f59e0b', '#1e293b', '#1e293b', 128, 128);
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
    // Sleek 5mm LED centered directly over its 1-pitch (2.54mm) legs — with crisp ON/OFF optical contrast!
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

    // Bottom epoxy flange rim (both legs enter directly inside this base — zero gap!)
    const flange = new THREE.Mesh(new THREE.CylinderGeometry(rFlange, rFlange, flangeH, 20), ledDomeMat);
    flange.position.set(bcX, pinTopY + flangeH * 0.5, bcZ);
    trackBody(flange);

    // Cylindrical body + hemispherical lens top
    const domeCyl = new THREE.Mesh(new THREE.CylinderGeometry(rDome, rDome, cylH, 20), ledDomeMat);
    domeCyl.position.set(bcX, pinTopY + flangeH + cylH * 0.5, bcZ);
    trackBody(domeCyl);

    const domeTop = new THREE.Mesh(
      new THREE.SphereGeometry(rDome, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.5),
      ledDomeMat
    );
    domeTop.position.set(bcX, pinTopY + flangeH + cylH, bcZ);
    trackBody(domeTop);

    // Internal metallic anode/cathode lead-frame posts visible inside the translucent LED epoxy!
    const innerLeadMat = new THREE.MeshStandardMaterial({ color: 0xb8c4d4, metalness: 0.88, roughness: 0.25 });
    const postAnode = new THREE.Mesh(new THREE.BoxGeometry(0.045, cylH * 0.72, 0.03), innerLeadMat);
    postAnode.position.set(0, pinTopY + flangeH + cylH * 0.34, 0);
    group.add(postAnode);
    const anvilCathode = new THREE.Mesh(new THREE.BoxGeometry(0.085, cylH * 0.72, 0.035), innerLeadMat);
    anvilCathode.position.set(PITCH, pinTopY + flangeH + cylH * 0.34, 0);
    group.add(anvilCathode);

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
      color: is280 ? 0x0f172a : 0x1e293b,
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

    const blade = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, is280 ? 0.82 : 0.66, 0.14),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.3, metalness: 0.72 })
    );
    blade.position.set(shaftLen * 0.34, 0, 0);
    motorShaft.add(blade);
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

    const deckGeo = new THREE.ExtrudeGeometry(s, {
      depth: spec.size.h,
      bevelEnabled: true,
      bevelThickness: 0.03,
      bevelSize: 0.03,
      bevelSegments: 2
    });
    deckGeo.rotateX(-Math.PI / 2);
    const deck = new THREE.Mesh(
      deckGeo,
      new THREE.MeshStandardMaterial({
        color: 0x0ea5e9,
        roughness: 0.22,
        metalness: 0.15,
        transparent: true,
        opacity: 0.56
      })
    );
    deck.position.set(0, 0.03, 0);
    trackBody(deck);

    // Subtle mounting slot trim rails on deck
    const railMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35, metalness: 0.4 });
    for (const rz of [-hd * 0.52, hd * 0.52]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(spec.size.w * 0.68, 0.03, 0.12), railMat);
      rail.position.set(0.4, spec.size.h + 0.045, rz);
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
        roughness: 0.22,
        metalness: 0.12,
        transparent: true,
        opacity: 0.44
      })
    );
    plate.position.set(0, plateY, 0);
    trackBody(plate);

    // Subtle edge trim frame around the upper deck plate so its elevation reads unmistakably in 3D
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x7dd3fc, roughness: 0.3, metalness: 0.35 });
    for (const sz of [-1, 1]) {
      const edge = new THREE.Mesh(new THREE.BoxGeometry(w, 0.035, 0.07), trimMat);
      edge.position.set(0, plateY + plateT * 0.45, sz * (d * 0.5 - 0.035));
      trackBody(edge, false);
    }

    // 4 Brass M3 hexagonal standoffs + top stainless screw heads
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.86, roughness: 0.24 });
    const screwMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.2 });
    const pxOff = w * 0.5 - 0.36;
    const pzOff = d * 0.5 - 0.32;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, legH, 6), brassMat);
        post.position.set(sx * pxOff, legH * 0.5, sz * pzOff);
        trackBody(post);

        const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.05, 12), screwMat);
        screw.position.set(sx * pxOff, h + 0.02, sz * pzOff);
        group.add(screw);
      }
    }
  } else if (spec.kind === 'wheel') {
    // True-scale Ø65mm × 26mm Rubber Drive Tire + Yellow 5-Spoke Rim
    const rOuter = spec.size.h * 0.5;
    const tireW = spec.size.w;
    rotorGroup = new THREE.Group();
    rotorGroup.position.set(0, rOuter, 0);
    rotorAxis = 'x';

    const tire = new THREE.Mesh(
      new THREE.CylinderGeometry(rOuter, rOuter, tireW, 32),
      new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.88 })
    );
    tire.rotation.z = Math.PI / 2;
    tire.castShadow = true;
    tire.receiveShadow = true;
    tire.userData = { hitKind: 'comp', compUid: comp.uid };
    hitCollectors.compHitMeshes.push(tire);
    bodyMeshes.push(tire);
    obstacleMeshes.push(tire);
    originalColors.set(tire.material as THREE.Material, 0x18181b);
    rotorGroup.add(tire);

    const rRim = rOuter * 0.64;
    const rim = new THREE.Mesh(
      new THREE.CylinderGeometry(rRim, rRim, tireW + 0.06, 24),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.35, metalness: 0.15 })
    );
    rim.rotation.z = Math.PI / 2;
    bodyMeshes.push(rim);
    originalColors.set(rim.material as THREE.Material, 0xfacc15);
    rotorGroup.add(rim);

    const spokeMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5 });
    for (let k = 0; k < 5; k++) {
      const ang = (k / 5) * Math.PI * 2;
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(tireW + 0.1, rRim * 0.72, rRim * 0.18), spokeMat);
      spoke.position.set(0, Math.cos(ang) * rRim * 0.44, Math.sin(ang) * rRim * 0.44);
      spoke.rotation.x = ang;
      rotorGroup.add(spoke);
    }

    const treadMat = new THREE.MeshStandardMaterial({ color: 0x27272a, roughness: 0.92 });
    for (let k = 0; k < 14; k++) {
      const ang = (k / 14) * Math.PI * 2;
      const lug = new THREE.Mesh(new THREE.BoxGeometry(tireW * 0.94, 0.055, 0.11), treadMat);
      lug.position.set(0, Math.cos(ang) * (rOuter + 0.015), Math.sin(ang) * (rOuter + 0.015));
      lug.rotation.x = ang;
      rotorGroup.add(lug);
    }

    const hub = new THREE.Mesh(
      new THREE.CylinderGeometry(rOuter * 0.15, rOuter * 0.15, tireW + 0.08, 14),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 })
    );
    hub.rotation.z = Math.PI / 2;
    rotorGroup.add(hub);
    group.add(rotorGroup);
  } else if (spec.kind === 'axle') {
    const rodLen = spec.size.d;
    const rodR = 0.075;
    rotorGroup = new THREE.Group();
    rotorGroup.position.set(0, 0.26, 0);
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

    const clipMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.82, roughness: 0.25 });
    for (const cz of [-rodLen * 0.42, 0, rodLen * 0.42]) {
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(rodR * 1.6, rodR * 1.6, 0.11, 14), clipMat);
      collar.rotation.x = Math.PI / 2;
      collar.position.set(0, 0, cz);
      rotorGroup.add(collar);
    }
    const keyMarker = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, rodR * 2.4, 0.45),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3 })
    );
    rotorGroup.add(keyMarker);
    group.add(rotorGroup);
  } else if (spec.kind === 'gear') {
    // True-scale Ø17mm × 5.5mm 24-tooth nylon spur gear
    const rTip = spec.size.h * 0.5;
    const rRoot = rTip * 0.83;
    const thick = spec.size.w;
    rotorGroup = new THREE.Group();
    rotorGroup.position.set(0, rTip, 0);
    rotorAxis = 'x';

    const teeth = 24;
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

    const gearGeo = new THREE.ExtrudeGeometry(gs, { depth: thick * 0.75, bevelEnabled: false });
    gearGeo.translate(0, 0, -thick * 0.375);
    gearGeo.rotateY(Math.PI / 2);

    const gearMesh = new THREE.Mesh(
      gearGeo,
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35 })
    );
    gearMesh.castShadow = true;
    gearMesh.userData = { hitKind: 'comp', compUid: comp.uid };
    hitCollectors.compHitMeshes.push(gearMesh);
    bodyMeshes.push(gearMesh);
    obstacleMeshes.push(gearMesh);
    originalColors.set(gearMesh.material as THREE.Material, 0xf8fafc);
    rotorGroup.add(gearMesh);

    const boss = new THREE.Mesh(
      new THREE.CylinderGeometry(rTip * 0.28, rTip * 0.28, thick, 16),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.82, roughness: 0.28 })
    );
    boss.rotation.z = Math.PI / 2;
    rotorGroup.add(boss);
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
        side: THREE.DoubleSide
      })
    );
    padFrame.position.set(px, 0.008, pz);
    padFrame.renderOrder = 18;
    group.add(padFrame);

    // Hitbox centered squarely on the actual vertical pin post (or straight axial lead tip for flat resistors)
    const hit = new THREE.Mesh(assets.pinHitGeo, assets.pinHitMat);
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
    const housingMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.52, metalness: 0.15 });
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

  const normalMat = new THREE.MeshStandardMaterial({
    color: w.color,
    roughness: 0.38,
    metalness: 0.12,
    transparent: false,
    opacity: 1
  });
  const normalMesh = new THREE.Mesh(new THREE.TubeGeometry(curve, segs, 0.026, 10, false), normalMat);

  const hitMesh = new THREE.Mesh(
    new THREE.TubeGeometry(curve, Math.max(16, Math.round(curveLength * 8)), 0.048, 6, false),
    assets.wireHitMat
  );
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
    hitMesh,
    particles,
    particleMat,
    phase: Math.random()
  };
}
