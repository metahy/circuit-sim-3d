import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  COMPONENT_SPECS, ComponentId, isLampOn, LAMP_ASSEMBLIES, LAMP_CONNECTOR,
  LampChannel, LampControls, lampAssemblyTerminal, lampTerminalX, MOTOR_BUFFER_X
} from '../circuit/circuitData';
import {
  buildBatteryCellLatheGeo, buildCeramic104Geo, buildConcaveRockerGeo, buildDipBodyGeo, buildElectrolyticCanLatheGeo,
  buildHeatsinkTabGeo, buildMotorCanLatheGeo, buildResistorLatheGeo, buildRockerPrintGeo,
  createBatteryCellTexture, createCeramic104Texture, createElecCapTopTexture,
  createElectrolyticCapTexture, createMotorCanTexture, createResistorBandTexture, createRockerCapTexture,
  createTo220Texture, flattenMotorCan, TO220_TAB_BEVEL
} from './componentAppearance';
import { POWER_FILTER, REAR_DRIVE, STEERING } from './carLayout';

export interface PinAnchor {
  key: string;
  compId: ComponentId;
  pinNum: number;
  pinName: string;
  /** Top solder anchor (for overhead flying wires) */
  tipWorld: THREE.Vector3;
  /** Bottom solder anchor (for underside GND flying wires) */
  bottomWorld: THREE.Vector3;
  mesh: THREE.Mesh;
  baseMaterial: THREE.MeshStandardMaterial;
}

export interface Component3DHandle {
  id: ComponentId;
  group: THREE.Group;
  hitMeshes: THREE.Object3D[];
  labelAnchor: THREE.Vector3;
  highlightMeshes: THREE.Mesh[];
}

export interface ElectronicComponentsRig {
  root: THREE.Group;
  components: Record<ComponentId, Component3DHandle>;
  pinRegistry: Map<string, PinAnchor>;
  pinHitMeshes: THREE.Object3D[];
  updateAnimations: (
    dt: number,
    elapsed: number,
    powerOn: boolean,
    driveDir: -1 | 0 | 1,
    steerDir: -1 | 0 | 1,
    wheelAngularVel: number,
    steerAngle: number
  ) => void;
  setHoveredComponent: (compId: ComponentId | null) => void;
  setPinHighlights: (primaryPinKey: string | null, connectedPinKeys: string[]) => void;
  updateLamps: (state: LampControls) => void;
  getDriveMotorTagPos: () => THREE.Vector3;
  getSteerMotorTagPos: () => THREE.Vector3;
}

export function pinKey(comp: ComponentId, pin: number): string {
  return `${comp}:${pin}`;
}

interface SurfacePackage {
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  pinsPerSide?: number;
  ceramic?: boolean;
}

function mountSurfacePackages(board: THREE.Group, y: number, packages: SurfacePackage[]) {
  const housings: THREE.BufferGeometry[] = [];
  const ceramics: THREE.BufferGeometry[] = [];
  const contacts: THREE.BufferGeometry[] = [];
  for (const chip of packages) {
    const { x, z, width, depth, height, pinsPerSide = 1 } = chip;
    (chip.ceramic ? ceramics : housings).push(new THREE.BoxGeometry(width, height, depth).translate(x, y + height / 2 + 0.01, z));
    const pitch = width / pinsPerSide;
    for (let pin = 0; pin < pinsPerSide; pin++) {
      for (const side of [-1, 1]) {
        contacts.push(new THREE.BoxGeometry(pitch * 0.6, 0.018, 0.053)
          .translate(x - width / 2 + pitch * (pin + 0.5), y + 0.009, z + side * depth * 0.49));
      }
    }
  }
  for (const [geometries, color, metalness] of [
    [housings, 0x252b32, 0.08], [ceramics, 0xa98353, 0.04], [contacts, 0xc0bda9, 0.72]
  ] as const) {
    if (!geometries.length) continue;
    const geometry = mergeGeometries(geometries);
    for (const part of geometries) part.dispose();
    if (geometry) board.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, metalness, roughness: 0.48 })));
  }
}

interface PcbMarking {
  label: string;
  pad: [number, number];
  track: [number, number][];
  labelOffset: [number, number];
}

function createPcbArtwork(width: number, depth: number, title: string, titleAt: [number, number], markings: PcbMarking[]) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const pixelX = (x: number) => (x / width + 0.5) * canvas.width;
  const pixelY = (z: number) => (z / depth + 0.5) * canvas.height;
  ctx.fillStyle = '#176450';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#669880';
  ctx.lineWidth = 2;
  ctx.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);
  ctx.font = '600 15px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const { label, pad, track, labelOffset } of markings) {
    const [x, z] = pad;
    ctx.strokeStyle = '#488e64';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(pixelX(x), pixelY(z));
    for (const [tx, tz] of track) ctx.lineTo(pixelX(tx), pixelY(tz));
    ctx.stroke();
    ctx.fillStyle = '#ccab63';
    ctx.beginPath();
    ctx.arc(pixelX(x), pixelY(z), 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#e2f3df';
    ctx.fillText(label, pixelX(x + labelOffset[0]), pixelY(z + labelOffset[1]));
  }
  ctx.fillStyle = '#d0e8d8';
  ctx.font = 'bold 23px monospace';
  ctx.fillText(title, pixelX(titleAt[0]), pixelY(titleAt[1]));

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function createLensOptics() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  const tint = ctx.createLinearGradient(0, 0, 0, canvas.height);
  tint.addColorStop(0, '#fff');
  tint.addColorStop(0.55, '#f0f4f8');
  tint.addColorStop(1, '#b4bdc5');
  ctx.fillStyle = tint;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let x = 12; x < canvas.width; x += 17) {
    ctx.fillStyle = '#d1d7de';
    ctx.fillRect(x, 9, 2, 78);
    ctx.fillStyle = '#fff';
    ctx.fillRect(x + 2, 9, 2, 78);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function createLabelTexture(
  lines: string[],
  bgColor = '#141923',
  textColor = '#e2e8f0',
  accentColor = '#38bdf8',
  width = 512,
  height = 256
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, width - 16, height - 16);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  lines.forEach((line, idx) => {
    const y = ((idx + 1) / (lines.length + 1)) * height;
    ctx.fillStyle = idx === 0 ? accentColor : textColor;
    ctx.font = idx === 0 ? 'bold 54px monospace' : '600 34px monospace';
    ctx.fillText(line, width / 2, y);
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createRotationArrowRing(radius: number, color: number) {
  const group = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 1.15,
    roughness: 0.25,
    transparent: true,
    opacity: 0.92
  });

  const arcGeo = new THREE.TorusGeometry(radius, 0.045, 10, 28, Math.PI * 0.72);
  const arc1 = new THREE.Mesh(arcGeo, material);
  const arc2 = new THREE.Mesh(arcGeo, material);
  arc2.rotation.z = Math.PI;
  group.add(arc1, arc2);

  const coneGeo = new THREE.ConeGeometry(0.12, 0.28, 12);
  for (const offset of [0, Math.PI]) {
    const endAngle = offset + Math.PI * 0.72;
    const cone = new THREE.Mesh(coneGeo, material);
    cone.position.set(Math.cos(endAngle) * radius, Math.sin(endAngle) * radius, 0);
    cone.rotation.z = endAngle;
    group.add(cone);
  }

  for (const mesh of group.children) mesh.userData.pickThrough = true;
  return { group, material };
}

export function createElectronicComponents(): ElectronicComponentsRig {
  const root = new THREE.Group();
  const pinRegistry = new Map<string, PinAnchor>();
  const pinHitMeshes: THREE.Object3D[] = [];
  const components = {} as Record<ComponentId, Component3DHandle>;

  const metalPinMatBase = () =>
    new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.2,
      metalness: 0.92
    });
  const brassPinMatBase = () =>
    new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      roughness: 0.25,
      metalness: 0.88
    });
  const goldPinMatBase = () =>
    new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      roughness: 0.18,
      metalness: 0.94
    });
  const mountMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.78,
    metalness: 0.15
  });

  const pinHitMat = new THREE.MeshBasicMaterial();
  const pinHitGeo = new THREE.BoxGeometry(0.15, 0.36, 0.15);

  function registerComponent(
    id: ComponentId,
    group: THREE.Group,
    labelAnchor: THREE.Vector3,
    highlightMeshes: THREE.Mesh[]
  ) {
    const hitMeshes: THREE.Object3D[] = [];
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && !obj.userData.isPinHitbox && !obj.userData.pickThrough) {
        obj.userData.componentId = id;
        hitMeshes.push(obj);
      }
    });
    components[id] = { id, group, hitMeshes, labelAnchor, highlightMeshes };
    root.add(group);
  }

  function addPin(
    compId: ComponentId,
    pinNum: number,
    parent: THREE.Group,
    mesh: THREE.Mesh,
    tipLocal: THREE.Vector3,
    mat: THREE.MeshStandardMaterial,
    bottomLocal?: THREE.Vector3
  ) {
    const key = pinKey(compId, pinNum);
    const specPin = COMPONENT_SPECS[compId].pins.find((p) => p.num === pinNum);
    const pinName = specPin ? specPin.name : `PIN${pinNum}`;
    parent.add(mesh);

    // Individual pin raycast hitbox centered on the physical metal pin
    const hitBox = new THREE.Mesh(pinHitGeo, pinHitMat);
    hitBox.visible = false;
    hitBox.position.copy(mesh.position);
    hitBox.userData.isPinHitbox = true;
    hitBox.userData.pinKey = key;
    parent.add(hitBox);
    pinHitMeshes.push(hitBox);

    parent.updateMatrixWorld(true);
    const tipWorld = tipLocal.clone().applyMatrix4(parent.matrixWorld);
    const bLocal = bottomLocal ?? new THREE.Vector3(tipLocal.x, Math.max(0.02, mesh.position.y - 0.18), tipLocal.z);
    const bottomWorld = bLocal.clone().applyMatrix4(parent.matrixWorld);

    pinRegistry.set(key, {
      key,
      compId,
      pinNum,
      pinName,
      tipWorld,
      bottomWorld,
      mesh,
      baseMaterial: mat
    });
  }

  // =========================================================================
  // 1. BATTERY PACK (7.4V 2S 2x18650 w/ Protection) at (-2.05, 0.72, -1.25)
  // =========================================================================
  {
    const g = new THREE.Group();
    g.position.set(-2.05, 0.72, -1.25);

    const cradle = new THREE.Mesh(new RoundedBoxGeometry(2.15, 0.22, 1.38, 1, 0.065), mountMat);
    cradle.position.set(0, 0.11, 0);
    cradle.castShadow = true;
    g.add(cradle);

    const endWallMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65 });
    const endRear = new THREE.Mesh(new RoundedBoxGeometry(0.12, 0.72, 1.38, 1, 0.035), endWallMat);
    endRear.position.set(-1.02, 0.44, 0);
    const endFront = new THREE.Mesh(endRear.geometry, endWallMat);
    endFront.position.set(1.02, 0.44, 0);
    g.add(endRear, endFront);

    const cellTex = createBatteryCellTexture(true);
    const cellMat = new THREE.MeshStandardMaterial({ map: cellTex, roughness: 0.35, metalness: 0.2 });
    const capMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.2, metalness: 0.9 });
    const cellGeo = buildBatteryCellLatheGeo(0.29, 1.88);
    const contactGeo = new THREE.CylinderGeometry(0.12, 0.14, 0.08, 16).rotateZ(Math.PI / 2);
    const sideRailGeo = new RoundedBoxGeometry(1.96, 0.29, 0.075, 1, 0.035);
    const cellMeshes: THREE.Mesh[] = [];

    for (const zOff of [-0.33, 0.33]) {
      const cell = new THREE.Mesh(cellGeo, cellMat);
      const polarity = zOff > 0 ? 1 : -1;
      if (polarity > 0) cell.rotation.y = Math.PI;
      cell.position.set(0, 0.5, zOff);
      cell.castShadow = true;
      g.add(cell);
      cellMeshes.push(cell);

      const contact = new THREE.Mesh(contactGeo, capMat);
      contact.position.set(polarity * 0.95, 0.5, zOff);
      const rail = new THREE.Mesh(sideRailGeo, endWallMat);
      rail.position.set(0, 0.28, polarity * 0.643);
      g.add(contact, rail);
    }

    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.18, 0.78), capMat);
    bridge.position.set(-1.08, 0.5, 0);
    g.add(bridge);

    const redCollar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.11, 0.12, 14),
      new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.4 })
    );
    redCollar.position.set(1.02, 0.78, 0.33);
    g.add(redCollar);

    const batPlusMat = brassPinMatBase();
    const batPlusPin = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.24, 12), batPlusMat);
    batPlusPin.position.set(1.02, 0.88, 0.33);
    addPin('battery', 1, g, batPlusPin, new THREE.Vector3(1.02, 1.0, 0.33), batPlusMat, new THREE.Vector3(1.02, 0.02, 0.33));

    const blkCollar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.11, 0.12, 14),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 })
    );
    blkCollar.position.set(1.02, 0.78, -0.33);
    g.add(blkCollar);

    const batMinusMat = metalPinMatBase();
    const batMinusPin = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.24, 12), batMinusMat);
    batMinusPin.position.set(1.02, 0.88, -0.33);
    addPin('battery', 2, g, batMinusPin, new THREE.Vector3(1.02, 1.0, -0.33), batMinusMat, new THREE.Vector3(1.02, 0.0, -0.33));

    registerComponent('battery', g, new THREE.Vector3(-2.05, 1.72, -1.25), cellMeshes);
  }

  // =========================================================================
  // 2. KCD1-101 6A ROCKER POWER SWITCH (2-Pin) at (-2.05, 0.72, +1.42)
  // =========================================================================
  let switchRockerGroup!: THREE.Group;
  let switchLedMat!: THREE.MeshStandardMaterial;
  {
    const g = new THREE.Group();
    g.position.set(-2.05, 0.72, 1.42);

    const mount = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.2, 0.82), mountMat);
    mount.position.set(0, 0.1, 0);
    g.add(mount);

    // Classic black plastic KCD1 bezel housing
    const bezelMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.5 });
    const body = new THREE.Mesh(new RoundedBoxGeometry(0.96, 0.42, 0.64, 1, 0.048), bezelMat);
    body.position.set(0, 0.41, 0);
    body.castShadow = true;
    g.add(body);

    const flange = new THREE.Mesh(new RoundedBoxGeometry(1.08, 0.07, 0.74, 1, 0.028),
      new THREE.MeshStandardMaterial({ color: 0x273443, roughness: 0.45 }));
    flange.position.set(0, 0.62, 0);
    g.add(flange);

    // Tilting red rocker actuator with crisp I / O markings!
    switchRockerGroup = new THREE.Group();
    switchRockerGroup.position.set(0, 0.64, 0);
    const rockerSize = [0.76, 0.16, 0.46] as const;
    const rocker = new THREE.Mesh(buildConcaveRockerGeo(...rockerSize),
      new THREE.MeshStandardMaterial({ color: 0xc92428, roughness: 0.36 }));
    const symbols = new THREE.Mesh(buildRockerPrintGeo(...rockerSize), new THREE.MeshStandardMaterial({
      map: createRockerCapTexture(0xc92428), roughness: 0.36
    }));
    switchRockerGroup.add(rocker, symbols);
    g.add(switchRockerGroup);

    // Status LED on switch mount
    switchLedMat = new THREE.MeshStandardMaterial({
      color: 0x22c55e,
      emissive: 0x22c55e,
      emissiveIntensity: 1.5
    });
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 12), switchLedMat);
    led.position.set(-0.46, 0.66, 0.24);
    g.add(led);

    // 2 wide brass spade terminals on inner (-Z) side: 1: IN (BAT+), 2: OUT (V_SW)
    const pinXs = [-0.24, 0.24];
    pinXs.forEach((px, idx) => {
      const pMat = brassPinMatBase();
      const spade = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.32, 0.06), pMat);
      spade.position.set(px, 0.44, -0.36);
      addPin('switch', idx + 1, g, spade, new THREE.Vector3(px, 0.6, -0.36), pMat, new THREE.Vector3(px, 0.1, -0.36));
    });

    registerComponent('switch', g, new THREE.Vector3(-2.05, 1.66, 1.42), [body, rocker]);
  }

  // =========================================================================
  // 2B. C1 INPUT FILTER ELECTROLYTIC CAPACITOR (100µF 16V)
  // =========================================================================
  const capTopMaterial = new THREE.MeshStandardMaterial({ map: createElecCapTopTexture(), roughness: 0.25, metalness: 0.82 });
  function buildElectrolyticCap(
    compId: 'capIn' | 'capOut' | 'capMotor',
    pos: THREE.Vector3,
    label: string,
    radius = 0.21,
    height = 0.56,
    pinOffsetZ = 0.14
  ) {
    const g = new THREE.Group();
    g.position.copy(pos);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(radius + 0.03, radius + 0.03, 0.14, 18), mountMat);
    base.position.set(0, 0.07, 0);
    g.add(base);

    const sleeveTex = createElectrolyticCapTexture(label);
    const sleeveMat = new THREE.MeshStandardMaterial({ map: sleeveTex, roughness: 0.32, metalness: 0.2 });
    const body = new THREE.Mesh(buildElectrolyticCanLatheGeo(radius, height), sleeveMat);
    body.position.y = 0.16;
    body.castShadow = true;
    g.add(body);
    const vent = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.87, 24).rotateX(-Math.PI / 2), capTopMaterial);
    vent.position.y = body.position.y + height + 0.002;
    g.add(vent);

    // 2 radial silver legs: Pin 1 (+ positive, inner -Z), Pin 2 (- cathode stripe, outer +Z)
    const matPos = metalPinMatBase();
    const legPos = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.38, 10), matPos);
    legPos.position.set(0, 0.26, -pinOffsetZ);
    addPin(compId, 1, g, legPos, new THREE.Vector3(0, 0.45, -pinOffsetZ), matPos, new THREE.Vector3(0, 0.02, -pinOffsetZ));

    const matNeg = metalPinMatBase();
    const legNeg = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.38, 10), matNeg);
    legNeg.position.set(0, 0.26, pinOffsetZ);
    addPin(compId, 2, g, legNeg, new THREE.Vector3(0, 0.45, pinOffsetZ), matNeg, new THREE.Vector3(0, 0.02, pinOffsetZ));

    registerComponent(compId, g, new THREE.Vector3(pos.x, 1.0 + height, pos.z), [body]);
  }

  buildElectrolyticCap('capIn', new THREE.Vector3(POWER_FILTER.inputCap.x, 0.72, POWER_FILTER.inputCap.z), '100µF');

  // =========================================================================
  // 3. 5V VOLTAGE REGULATOR (LM7805 TO-220, 3-Pin)
  // =========================================================================
  {
    const g = new THREE.Group();
    g.position.set(POWER_FILTER.regulator.x, 0.72, POWER_FILTER.regulator.z);
    g.rotation.y = Math.PI; // Front face faces +Z, Pin 1 (IN) on left (-X), Pin 3 (OUT) on right (+X)

    const stand = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.2, 0.65), mountMat);
    stand.position.set(0, 0.1, 0);
    g.add(stand);

    const tabMat = new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.22, metalness: 0.92 });
    const bevelAllowance = 2 * TO220_TAB_BEVEL;
    const heatsink = new THREE.Mesh(buildHeatsinkTabGeo(0.84 - bevelAllowance, 0.52 - bevelAllowance, 0.09 - bevelAllowance, 0.29), tabMat);
    heatsink.position.set(0, 0.66 + TO220_TAB_BEVEL, 0.14);
    g.add(heatsink);

    const regTex = createTo220Texture('reg-7805');
    const bodySideMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.55 });
    const bodyFaceMat = new THREE.MeshStandardMaterial({ map: regTex, roughness: 0.45 });
    const body = new THREE.Mesh(new RoundedBoxGeometry(0.84, 0.56, 0.34, 1, 0.028), [
      bodySideMat,
      bodySideMat,
      bodySideMat,
      bodySideMat,
      bodySideMat,
      bodyFaceMat
    ]);
    body.position.set(0, 0.52, 0.02);
    body.castShadow = true;
    g.add(body);

    const localPinXs = [0.26, 0.0, -0.26];
    localPinXs.forEach((lx, idx) => {
      const pMat = metalPinMatBase();
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.34, 0.07), pMat);
      leg.position.set(lx, 0.36, -0.24);
      addPin('regulator', idx + 1, g, leg, new THREE.Vector3(lx, 0.54, -0.24), pMat, new THREE.Vector3(lx, 0.02, -0.24));
    });

    registerComponent('regulator', g, new THREE.Vector3(g.position.x, 1.98, g.position.z), [body, heatsink]);
  }

  // =========================================================================
  // 3B. C2 5V OUTPUT FILTER ELECTROLYTIC CAPACITOR (100µF 16V)
  // =========================================================================
  buildElectrolyticCap('capOut', new THREE.Vector3(-0.12, 0.72, 0.95), '100µF');

  // =========================================================================
  // 4. 433MHz 4-CH RF RECEIVER MODULE (YK04 / PT2272-M4, 7-Pin + Coil Antenna)
  // =========================================================================
  let rfLedMat!: THREE.MeshStandardMaterial;
  const rfWaveRings: { mesh: THREE.Mesh; phase: number }[] = [];
  {
    const g = new THREE.Group();
    g.position.set(0.84, 0.72, 1.17);
    g.rotation.y = Math.PI / 2;

    const stand = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.2, 1.24), mountMat);
    stand.position.set(0, 0.1, 0);
    g.add(stand);

    const boardMat = new THREE.MeshStandardMaterial({ color: 0x17604e, roughness: 0.44 });
    const housing = new THREE.Mesh(new RoundedBoxGeometry(0.98, 0.18, 1.18, 2, 0.028), boardMat);
    housing.position.set(0, 0.33, 0);
    housing.castShadow = true;
    g.add(housing);

    const pcbWidth = 0.94;
    const pcbDepth = 1.14;
    const receiverPads = ['G', '5V', 'D0', 'D1', 'D2', 'D3', 'VT'].map((label, i): PcbMarking => {
      const z = -0.48 + i * 0.16;
      return { label, pad: [0.38, z], labelOffset: [-0.085, 0], track: [[0.26, z], [0.2, z * 0.58], [0.13, z * 0.58]] };
    });
    const silk = new THREE.Mesh(new THREE.PlaneGeometry(pcbWidth, pcbDepth), new THREE.MeshStandardMaterial({
      map: createPcbArtwork(pcbWidth, pcbDepth, 'YK04', [-0.19, 0.42], receiverPads), roughness: 0.46
    }));
    silk.rotation.x = -Math.PI / 2;
    silk.position.y = 0.422;
    g.add(silk);

    const header = new THREE.Mesh(
      new RoundedBoxGeometry(0.17, 0.17, 1.08, 2, 0.025),
      new THREE.MeshStandardMaterial({ color: 0x16202a, roughness: 0.65 })
    );
    header.position.set(0.43, 0.455, 0);
    g.add(header);

    const canMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.22, metalness: 0.92 });
    const sawCan = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.14, 18), canMat);
    sawCan.position.set(-0.18, 0.49, 0.26);
    g.add(sawCan);

    mountSurfacePackages(g, silk.position.y, [
      { x: 0.065, z: -0.06, width: 0.25, depth: 0.36, height: 0.069, pinsPerSide: 9 },
      { x: -0.245, z: -0.10, width: 0.15, depth: 0.15, height: 0.052, pinsPerSide: 4 },
      { x: 0.055, z: 0.29, width: 0.073, depth: 0.077, height: 0.034, ceramic: true },
      { x: 0.235, z: 0.34, width: 0.054, depth: 0.065, height: 0.023, ceramic: true },
      { x: 0.220, z: -0.39, width: 0.056, depth: 0.064, height: 0.026 },
      { x: -0.31, z: 0.067, width: 0.057, depth: 0.06, height: 0.033, ceramic: true }
    ]);

    rfLedMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x22d3ee,
      emissiveIntensity: 1.4
    });
    const rfLed = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 10), rfLedMat);
    rfLed.position.set(-0.24, 0.46, -0.36);
    g.add(rfLed);

    const helixPts: THREE.Vector3[] = [];
    const turns = 11;
    const helixSteps = 154;
    for (let i = 0; i <= helixSteps; i++) {
      const t = i / helixSteps;
      const angle = t * turns * Math.PI * 2;
      const r = 0.095;
      const y = 0.42 + t * 1.45;
      helixPts.push(new THREE.Vector3(-0.34 + Math.cos(angle) * r, y, -0.38 + Math.sin(angle) * r));
    }
    const helixCurve = new THREE.CatmullRomCurve3(helixPts);
    const antennaMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.22, metalness: 0.94 });
    const antenna = new THREE.Mesh(new THREE.TubeGeometry(helixCurve, helixSteps, 0.022, 8, false), antennaMat);
    g.add(antenna);

    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.25, 0.022, 8, 28),
        new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0 })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(-0.34, 1.55, -0.38);
      ring.userData.pickThrough = true;
      g.add(ring);
      rfWaveRings.push({ mesh: ring, phase: i / 3 });
    }

    const pinCount = 7;
    const startZ = -0.48;
    const stepZ = 0.16;
    for (let i = 0; i < pinCount; i++) {
      const pz = startZ + i * stepZ;
      const gMat = goldPinMatBase();
      const pin = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.34, 0.05), gMat);
      pin.position.set(0.43, 0.56, pz);
      addPin('receiver', i + 1, g, pin, new THREE.Vector3(0.43, 0.73, pz), gMat, new THREE.Vector3(0.43, 0.02, pz));
    }

    registerComponent('receiver', g, new THREE.Vector3(0.84, 1.66, 1.17), [housing, sawCan]);
  }

  // =========================================================================
  // 5. MCU CONTROLLER (STC8G1K08-38I-PDIP16, 16-Pin) at (+1.10, 0.72, -0.42)
  // =========================================================================
  const pinProfile = new THREE.Shape();
  const pinOutline = [
    [-0.086, 0.075], [-0.035, 0.075], [-0.021, 0.133], [0.022, 0.133],
    [0.022, -0.101], [0.008, -0.145], [-0.022, -0.145], [-0.022, -0.003], [-0.086, 0.025]
  ];
  pinOutline.forEach(([x, y], i) => i === 0 ? pinProfile.moveTo(x, y) : pinProfile.lineTo(x, y));
  pinProfile.closePath();
  const dipPinGeo = new THREE.ExtrudeGeometry(pinProfile, { depth: 0.054, bevelEnabled: false })
    .translate(0, 0, -0.027).rotateY(-Math.PI / 2);
  const dipBodyMat = new THREE.MeshStandardMaterial({ color: 0x1b222d, roughness: 0.52, metalness: 0.08 });
  const dipMarkGeo = new THREE.CircleGeometry(0.035, 16);

  function buildDip(id: 'mcu' | 'driver', x: number, z: number, lines: string[], accent: string) {
    const isDriver = id === 'driver';
    const group = new THREE.Group();
    group.position.set(x, 0.72, z);

    const width = isDriver ? 1.74 : 1.72;
    const depth = isDriver ? 0.68 : 0.66;
    const height = isDriver ? 0.30 : 0.29;
    const y = isDriver ? 0.39 : 0.38;
    const cradle = new THREE.Mesh(new RoundedBoxGeometry(width - 0.08, 0.24, depth - 0.02, 2, 0.043), mountMat);
    cradle.position.y = 0.12;
    const body = new THREE.Mesh(buildDipBodyGeo(width, height, depth), dipBodyMat.clone());
    body.position.y = y - height * 0.5;
    body.castShadow = true;
    const silk = new THREE.Mesh(
      new THREE.PlaneGeometry(width - 0.26, depth - 0.13),
      new THREE.MeshStandardMaterial({
        map: createLabelTexture(lines, '#1b222d', '#b8c6d7', accent, 512, 220),
        roughness: 0.54
      })
    );
    silk.rotation.x = -Math.PI / 2;
    silk.position.set(0.034, y + height / 2 + 0.002, 0);
    const mark = new THREE.Mesh(dipMarkGeo, new THREE.MeshBasicMaterial({ color: accent }));
    mark.rotation.x = -Math.PI / 2;
    mark.position.set(-0.73, silk.position.y + 0.002, 0.218);
    group.add(cradle, body, silk, mark);

    const pinZ = isDriver ? 0.38 : 0.37;
    const pinY = isDriver ? 0.37 : 0.36;
    for (let i = 0; i < 8; i++) {
      const pinX = -0.7 + i * 0.2;
      for (const side of [1, -1]) {
        const mat = metalPinMatBase();
        const pin = new THREE.Mesh(dipPinGeo, mat);
        pin.position.set(pinX, pinY, side * pinZ);
        if (side < 0) pin.rotation.y = Math.PI;
        addPin(id, side > 0 ? i + 1 : 16 - i, group, pin, new THREE.Vector3(pinX, pinY + (isDriver ? 0.15 : 0.145), side * pinZ), mat,
          new THREE.Vector3(pinX, 0.02, side * pinZ));
      }
    }
    registerComponent(id, group, new THREE.Vector3(x, isDriver ? 1.62 : 1.58, z), [body]);
    return group;
  }

  const mcu = buildDip('mcu', 1.10, -0.42, ['STC8G1K08', '51 MCU · DIP-16'], '#8bd5ff');
  const mcuLedMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x38bdf8, emissiveIntensity: 1.4 });
  const mcuLed = new THREE.Mesh(new THREE.SphereGeometry(0.037, 10, 10), mcuLedMat);
  mcuLed.position.set(0.67, 0.524, 0.209);
  mcu.add(mcuLed);
  buildDip('driver', 2.86, 0.18, ['L293D', 'DUAL H-BRIDGE'], '#ffd373');

  // =========================================================================
  // 6B. C5 MOTOR DRIVER BULK BUFFER CAPACITOR (1000uF 16V)
  // =========================================================================
  buildElectrolyticCap('capMotor', new THREE.Vector3(MOTOR_BUFFER_X, 0.72, 1.34), '1000µF', 0.26, 0.68, 0.16);

  // =========================================================================
  // 7. REAR DRIVE DC MOTOR (RS-280)
  // =========================================================================
  function buildPinion(rootRadius: number, tipRadius: number, depth: number, teeth: number, taper = 0) {
    const outline = new THREE.Shape();
    const pitch = Math.PI * 2 / teeth;
    for (let tooth = 0; tooth < teeth; tooth++) {
      for (const [offset, radius] of [[0, rootRadius], [0.22, tipRadius], [0.65, tipRadius], [0.87, rootRadius]]) {
        const angle = (tooth + offset) * pitch;
        const x = Math.cos(angle) * radius;
        const y = Math.sin(angle) * radius;
        if (tooth === 0 && offset === 0) outline.moveTo(x, y);
        else outline.lineTo(x, y);
      }
    }
    outline.closePath();
    const bore = new THREE.Path();
    bore.absarc(0, 0, 0.065, 0, Math.PI * 2, true);
    outline.holes.push(bore);
    const geometry = new THREE.ExtrudeGeometry(outline, {
      depth, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 1, curveSegments: 12
    }).translate(0, 0, -depth * 0.5).rotateX(-Math.PI / 2);
    if (taper) {
      const position = geometry.attributes.position;
      for (let i = 0; i < position.count; i++) {
        const x = position.getX(i);
        const z = position.getZ(i);
        const radius = Math.hypot(x, z);
        if (radius < rootRadius - 0.02) continue;
        const factor = 1 - taper * THREE.MathUtils.clamp(position.getY(i) / depth + 0.5, 0, 1);
        position.setXYZ(i, x * factor, position.getY(i), z * factor);
      }
      geometry.computeVertexNormals();
    }
    return geometry;
  }

  function addMotorTabs(id: 'driveMotor' | 'steerMotor', motor: THREE.Group, x: number, terminalZ: number, height: number, width: number, top: number) {
    const bevelAllowance = 2 * TO220_TAB_BEVEL;
    const geometry = buildHeatsinkTabGeo(width - bevelAllowance, height - bevelAllowance, 0.04 - bevelAllowance, height * 0.63)
      .translate(0, TO220_TAB_BEVEL - height * 0.5, 0).rotateY(Math.PI / 2);
    for (const side of [-1, 1]) {
      const mat = brassPinMatBase();
      const terminal = new THREE.Mesh(geometry, mat);
      const z = terminalZ * side;
      terminal.position.set(x, top - height * 0.5, z);
      addPin(id, side < 0 ? 1 : 2, motor, terminal, new THREE.Vector3(x, top, z), mat);
    }
  }

  let driveShaftGroup!: THREE.Group;
  let driveArrowRig!: ReturnType<typeof createRotationArrowRing>;
  {
    const g = new THREE.Group();
    g.position.set(REAR_DRIVE.motorX, REAR_DRIVE.axleY, 0);

    // Open saddle follows the can radius instead of placing a block through the motor.
    const saddle = new THREE.Shape();
    saddle.moveTo(-0.535, -0.545);
    saddle.lineTo(0.535, -0.545);
    saddle.lineTo(0.535, -0.18);
    const shoulder = Math.asin(-0.18 / 0.482);
    for (let step = 0; step <= 18; step++) {
      const angle = shoulder - (Math.PI + 2 * shoulder) * step / 18;
      saddle.lineTo(Math.cos(angle) * 0.482, Math.sin(angle) * 0.482);
    }
    saddle.lineTo(-0.535, -0.18);
    saddle.closePath();
    const bracket = new THREE.Mesh(
      new THREE.ExtrudeGeometry(saddle, { depth: 0.70, bevelEnabled: false })
        .translate(0, 0, -0.35).rotateY(Math.PI / 2),
      mountMat
    );
    g.add(bracket);

    const steelCanMat = new THREE.MeshStandardMaterial({
      color: 0xb9c9d6, map: createMotorCanTexture('RS-280'), roughness: 0.32, metalness: 0.8
    });
    const can = new THREE.Mesh(buildMotorCanLatheGeo(0.48, 1.15, 0.065).rotateY(Math.PI), steelCanMat);
    can.castShadow = true;
    g.add(can);

    const endbell = new THREE.Mesh(
      new THREE.CylinderGeometry(0.43, 0.46, 0.18, 24),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 })
    );
    endbell.rotation.z = Math.PI / 2;
    endbell.position.set(0.665, 0, 0);
    g.add(endbell);

    driveShaftGroup = new THREE.Group();
    driveShaftGroup.position.set(REAR_DRIVE.pinionX - REAR_DRIVE.motorX, 0, 0);
    driveShaftGroup.rotation.x = REAR_DRIVE.pinionPhase;
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.064, 0.064, 0.43, 16),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.2 })
    );
    shaft.rotation.z = Math.PI / 2;
    shaft.position.set(0.13, 0, 0);
    driveShaftGroup.add(shaft);

    const pinionMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.88, roughness: 0.25 });
    const pinion = new THREE.Mesh(buildPinion(0.174, 0.218, 0.145, REAR_DRIVE.pinionTeeth), pinionMat);
    pinion.name = 'rear-pinion';
    pinion.rotation.z = Math.PI / 2;
    driveShaftGroup.add(pinion);

    g.add(driveShaftGroup);

    const driveArrowWrap = new THREE.Group();
    driveArrowWrap.rotation.y = Math.PI / 2;
    driveArrowWrap.position.set(-0.15, 0, 0);
    driveArrowRig = createRotationArrowRing(0.76, 0xfacc15);
    driveArrowRig.group.visible = false;
    driveArrowWrap.add(driveArrowRig.group);
    g.add(driveArrowWrap);

    addMotorTabs('driveMotor', g, 0.64, 0.24, 0.34, 0.14, 0.63);

    registerComponent('driveMotor', g, new THREE.Vector3(g.position.x, 2.02, 0), [can, endbell]);
  }

  // =========================================================================
  // 7B & 8B. 104 CERAMIC DISC EMI SUPPRESSION CAPACITORS (C3 & C4)
  // =========================================================================
  const ceramicBody = buildCeramic104Geo(0.18, 0.09, 0.14).rotateY(Math.PI / 2);
  const ceramicMarking = createCeramic104Texture();
  function buildCeramicDiscCap(compId: 'capDrive' | 'capSteer', pos: THREE.Vector3) {
    const g = new THREE.Group();
    g.position.copy(pos);

    const discMat = new THREE.MeshStandardMaterial({
      map: ceramicMarking, roughness: 0.28, metalness: 0.05
    });
    const disc = new THREE.Mesh(ceramicBody, discMat);
    disc.position.set(0, 0.42, 0);
    disc.castShadow = true;
    g.add(disc);

    const mat1 = metalPinMatBase();
    const leg1 = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.26, 8), mat1);
    leg1.position.set(0, 0.24, -0.14);
    addPin(compId, 1, g, leg1, new THREE.Vector3(0, 0.36, -0.14), mat1);

    const mat2 = metalPinMatBase();
    const leg2 = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.26, 8), mat2);
    leg2.position.set(0, 0.24, 0.14);
    addPin(compId, 2, g, leg2, new THREE.Vector3(0, 0.36, 0.14), mat2);

    registerComponent(compId, g, new THREE.Vector3(pos.x, pos.y + 0.72, pos.z), [disc]);
  }

  buildCeramicDiscCap('capDrive', new THREE.Vector3(-2.36, 1.12, 0));

  // =========================================================================
  // 8A. R1 STEERING STALL-PROTECTION RESISTOR (6.8 Ohm 1W) at (+3.56, 0.72, -0.96)
  // =========================================================================
  {
    const g = new THREE.Group();
    g.position.set(3.56, 0.72, -0.96);

    const cradle = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.16, 0.34), mountMat);
    cradle.position.set(0, 0.08, 0);
    g.add(cradle);

    // Blue, gray, gold and gold: 6.8 Ω ±5%.
    const bandTex = createResistorBandTexture(0x38bdf8, [0x2563eb, 0x64748b, 0xeab308, 0xf59e0b], 0.54);
    const resBodyMat = new THREE.MeshStandardMaterial({ map: bandTex, roughness: 0.43 });
    const body = new THREE.Mesh(buildResistorLatheGeo(0.108, 0.54), resBodyMat);
    body.rotation.z = -Math.PI / 2;
    body.position.set(0, 0.34, 0);
    body.castShadow = true;
    g.add(body);

    const terminalGeo = new THREE.CylinderGeometry(0.028, 0.028, 0.28, 10);
    const axialGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.11, 10).rotateZ(Math.PI / 2);
    for (const side of [-1, 1]) {
      const mat = metalPinMatBase();
      const lead = new THREE.Mesh(terminalGeo, mat);
      lead.position.set(side * 0.34, 0.36, 0);
      const axial = new THREE.Mesh(axialGeo, mat);
      axial.position.set(side * 0.29, body.position.y, 0);
      g.add(axial);
      addPin('steerRes', side < 0 ? 1 : 2, g, lead, new THREE.Vector3(side * 0.34, 0.5, 0), mat);
    }

    registerComponent('steerRes', g, new THREE.Vector3(3.56, 1.48, -0.96), [body]);
  }

  // =========================================================================
  // 8. FRONT STEERING DC MOTOR (FA-130) at (+4.15, 1.32, 0)
  // =========================================================================
  let steerShaftGroup!: THREE.Group;
  let steerArrowRig!: ReturnType<typeof createRotationArrowRing>;
  {
    const g = new THREE.Group();
    g.position.set(STEERING.motorX, STEERING.motorY, 0);

    const carrier = new THREE.Shape();
    carrier.moveTo(-0.28, -0.28);
    carrier.lineTo(0.23, -0.28);
    carrier.lineTo(0.23, 0.28);
    carrier.lineTo(-0.28, 0.28);
    carrier.closePath();
    const bearingHole = new THREE.Path();
    bearingHole.absarc(0, 0, 0.151, 0, Math.PI * 2, true);
    carrier.holes.push(bearingHole);
    const carrierPlate = new THREE.Mesh(
      new THREE.ExtrudeGeometry(carrier, { depth: 0.044, bevelEnabled: false, curveSegments: 12 }).rotateX(-Math.PI / 2),
      mountMat
    );
    carrierPlate.position.y = -0.243;
    g.add(carrierPlate);
    const legGeo = new RoundedBoxGeometry(0.10, 0.365, 0.095, 1, 0.016);
    for (const side of [-1, 1]) {
      const leg = new THREE.Mesh(legGeo, mountMat);
      leg.position.set(-0.232, -0.435, side * 0.237);
      g.add(leg);
    }

    const canMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1, map: createMotorCanTexture('FA-130'), roughness: 0.28, metalness: 0.86
    });
    const can = new THREE.Mesh(flattenMotorCan(buildMotorCanLatheGeo(1, 0.76, 0.045)).rotateZ(-Math.PI / 2), canMat);
    can.scale.set(0.36, 1, 0.295);
    can.position.set(0, 0.18, 0);
    can.castShadow = true;
    g.add(can);

    const endbell = new THREE.Mesh(
      flattenMotorCan(new THREE.CylinderGeometry(0.94, 0.97, 0.16, 22).rotateZ(-Math.PI / 2)).rotateZ(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x354751, roughness: 0.48 })
    );
    endbell.scale.set(0.36, 1, 0.295);
    endbell.position.set(0, 0.64, 0);
    g.add(endbell);

    steerShaftGroup = new THREE.Group();
    steerShaftGroup.position.set(0, -0.36, 0);
    steerShaftGroup.rotation.y = STEERING.pinionPhase;
    const sPinionMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.88, roughness: 0.25 });
    const sPinion = new THREE.Mesh(buildPinion(0.164, 0.209, 0.166, 6), sPinionMat);
    sPinion.name = 'steering-pinion';
    steerShaftGroup.add(sPinion);
    const steeringShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.24, 12), brassPinMatBase());
    steerShaftGroup.add(steeringShaft);
    g.add(steerShaftGroup);

    const steerArrowWrap = new THREE.Group();
    steerArrowWrap.rotation.x = -Math.PI / 2;
    steerArrowWrap.position.set(0, 0.22, 0);
    steerArrowRig = createRotationArrowRing(0.62, 0x2dd4bf);
    steerArrowRig.group.visible = false;
    steerArrowWrap.add(steerArrowRig.group);
    g.add(steerArrowWrap);

    addMotorTabs('steerMotor', g, -0.18, 0.18, 0.30, 0.12, 0.93);

    registerComponent('steerMotor', g, new THREE.Vector3(4.15, 2.48, 0), [can, endbell]);
  }

  buildCeramicDiscCap('capSteer', new THREE.Vector3(3.66, 1.72, 0));

  // Mount the lighting controller behind the steering sweep, on the inner support bar.
  const terminalGeo = new THREE.BoxGeometry(0.07, 0.16, 0.07);
  const terminalMat = brassPinMatBase();
  function addLampTerminal(id: ComponentId, pin: number, group: THREE.Group, x: number, y: number, z: number) {
    const local = new THREE.Vector3(x, y, z).sub(group.position);
    const terminal = new THREE.Mesh(terminalGeo, terminalMat);
    terminal.position.copy(local);
    addPin(id, pin, group, terminal, local.clone().setY(local.y + 0.08), terminalMat, local.setY(local.y - 0.08));
  }

  {
    const board = new THREE.Group();
    board.position.set(LAMP_CONNECTOR.x, 0.72, LAMP_CONNECTOR.z - 0.31);
    const pcb = new THREE.Mesh(new RoundedBoxGeometry(1.26, 0.12, 0.75, 1, 0.045),
      new THREE.MeshStandardMaterial({ color: 0x166768, roughness: 0.65 }));
    pcb.position.y = 0.11;
    board.add(pcb);
    const standoffGeo = new THREE.CylinderGeometry(0.06, 0.07, 0.08, 10);
    for (const x of [-0.48, 0.48]) {
      const standoff = new THREE.Mesh(standoffGeo, mountMat);
      standoff.position.set(x, 0.02, 0.95 - board.position.z);
      board.add(standoff);
    }
    const pcbWidth = 1.21;
    const pcbDepth = 0.70;
    const markings = ['VIN', 'GND', 'HEAD', 'L', 'R', 'LED−'].map((label, i): PcbMarking => {
      const x = lampTerminalX(i + 1) - board.position.x;
      return { label, pad: [x, 0.31], labelOffset: [0, -0.105], track: [[x, 0.12], [x * 0.88, 0.04]] };
    });
    const top = new THREE.Mesh(new THREE.PlaneGeometry(pcbWidth, pcbDepth), new THREE.MeshStandardMaterial({
      map: createPcbArtwork(pcbWidth, pcbDepth, 'LIGHT CTRL', [0, -0.247], markings), roughness: 0.46
    }));
    top.rotation.x = -Math.PI / 2;
    top.position.y = 0.172;
    board.add(top);
    mountSurfacePackages(board, top.position.y, [
      { x: -0.36, z: -0.015, width: 0.19, depth: 0.19, height: 0.06, pinsPerSide: 3 },
      { x: -0.085, z: -0.037, width: 0.20, depth: 0.21, height: 0.075, pinsPerSide: 4 },
      { x: 0.155, z: 0.036, width: 0.091, depth: 0.115, height: 0.044, pinsPerSide: 2 },
      { x: 0.275, z: 0.036, width: 0.091, depth: 0.115, height: 0.044, pinsPerSide: 2 },
      { x: 0.395, z: 0.036, width: 0.091, depth: 0.115, height: 0.044, pinsPerSide: 2 },
      { x: -0.51, z: 0.105, width: 0.061, depth: 0.062, height: 0.03, ceramic: true },
      { x: 0.44, z: -0.155, width: 0.072, depth: 0.065, height: 0.033, ceramic: true }
    ]);
    for (let pin = 1; pin <= 6; pin++) {
      addLampTerminal('lampController', pin, board, lampTerminalX(pin), 0.82, LAMP_CONNECTOR.z);
    }
    registerComponent('lampController', board, new THREE.Vector3(LAMP_CONNECTOR.x, 1.15, board.position.z), [pcb]);
  }

  const optics = createLensOptics();
  const lensMaterial = (color: number, emissive: number) => new THREE.MeshStandardMaterial({
    color, map: optics, emissive, emissiveMap: optics, emissiveIntensity: 0, roughness: 0.25, metalness: 0.14
  });
  const lensMats: Record<LampChannel, THREE.MeshStandardMaterial> = {
    head: lensMaterial(0x91abc0, 0xd7f4ff),
    left: lensMaterial(0xb47722, 0xff9d1f),
    right: lensMaterial(0xb47722, 0xff9d1f)
  };
  const housingGeo = new RoundedBoxGeometry(0.48, 0.36, 0.9, 2, 0.075);
  const rearHousingGeo = new RoundedBoxGeometry(0.48, 0.36, 0.59, 2, 0.075);
  const lensGeo = new RoundedBoxGeometry(0.22, 0.21, 0.34, 2, 0.06);
  const bezelGeo = new RoundedBoxGeometry(0.13, 0.235, 0.39, 1, 0.044);
  const reflectorMat = new THREE.MeshStandardMaterial({ color: 0x687983, metalness: 0.83, roughness: 0.3 });
  for (const { id, end, side, turn } of LAMP_ASSEMBLIES) {
    const front = end === 1;
    const group = new THREE.Group();
    group.position.set(end * 5.42, 1.166, side * (front ? 1.52 : 1.40));
    const housing = new THREE.Mesh(front ? housingGeo : rearHousingGeo, mountMat.clone());
    group.add(housing);
    const connector = new THREE.Mesh(new RoundedBoxGeometry(0.38, 0.12, front ? 0.64 : 0.44, 1, 0.035), housing.material);
    connector.position.set(-end * 0.26, -0.09, 0);
    group.add(connector);
    const channels: LampChannel[] = front ? ['head', turn] : [turn];
    for (const channel of channels) {
      const lens = new THREE.Mesh(lensGeo, lensMats[channel]);
      lens.position.set(end * 0.205, 0.115, front ? side * (channel === 'head' ? -0.21 : 0.21) : 0);
      const bezel = new THREE.Mesh(bezelGeo, reflectorMat);
      bezel.position.set(end * 0.18, lens.position.y, lens.position.z);
      group.add(bezel, lens);
    }
    for (const pin of COMPONENT_SPECS[id].pins) {
      const { x, z } = lampAssemblyTerminal(end, side, pin.num);
      addLampTerminal(id, pin.num, group, x, 1.02, z);
    }
    registerComponent(id, group, new THREE.Vector3(group.position.x, 1.48, group.position.z), [housing]);
  }

  // =========================================================================
  // Clean Non-Neon Pin & Component Highlight Management
  // =========================================================================
  let currentHovered: ComponentId | null = null;
  let primaryPinKey: string | null = null;
  let connectedPinKeys = new Set<string>();

  const compPinHighlightMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    roughness: 0.25,
    metalness: 0.45
  });
  const primaryPinMat = new THREE.MeshStandardMaterial({
    color: 0xfacc15,
    roughness: 0.2,
    metalness: 0.3
  });
  const connectedPinMat = new THREE.MeshStandardMaterial({
    color: 0x22d3ee,
    roughness: 0.2,
    metalness: 0.3
  });

  function refreshPinMaterials() {
    pinRegistry.forEach((p, key) => {
      if (key === primaryPinKey) {
        p.mesh.material = primaryPinMat;
      } else if (connectedPinKeys.has(key)) {
        p.mesh.material = connectedPinMat;
      } else if (currentHovered && p.compId === currentHovered) {
        p.mesh.material = compPinHighlightMat;
      } else {
        p.mesh.material = p.baseMaterial;
      }
    });
  }

  function setPinHighlights(primary: string | null, connected: string[]) {
    primaryPinKey = primary;
    connectedPinKeys = new Set(connected);
    refreshPinMaterials();
  }

  function setHoveredComponent(compId: ComponentId | null) {
    if (currentHovered === compId) return;

    if (currentHovered) {
      const prev = components[currentHovered];
      for (const m of prev.highlightMeshes) {
        const mat = m.material;
        if (Array.isArray(mat)) {
          mat.forEach((sm) => {
            if ('emissive' in sm) (sm as THREE.MeshStandardMaterial).emissive.setHex(0x000000);
          });
        } else if ('emissive' in mat) {
          (mat as THREE.MeshStandardMaterial).emissive.setHex(0x000000);
        }
      }
    }

    currentHovered = compId;

    if (compId) {
      const next = components[compId];
      for (const m of next.highlightMeshes) {
        const mat = m.material;
        if (Array.isArray(mat)) {
          mat.forEach((sm) => {
            if ('emissive' in sm) (sm as THREE.MeshStandardMaterial).emissive.setHex(0x0c4a6e);
          });
        } else if ('emissive' in mat) {
          (mat as THREE.MeshStandardMaterial).emissive.setHex(0x0c4a6e);
        }
      }
    }
    refreshPinMaterials();
  }

  return {
    root,
    components,
    pinRegistry,
    pinHitMeshes,
    setHoveredComponent,
    setPinHighlights,
    updateLamps(state) {
      for (const channel of ['head', 'left', 'right'] as const) {
        lensMats[channel].emissiveIntensity = isLampOn(state, channel) ? 3.2 : 0;
      }
    },
    getDriveMotorTagPos: () => new THREE.Vector3(REAR_DRIVE.motorX, 2.28, 0),
    getSteerMotorTagPos: () => new THREE.Vector3(4.15, 2.7, 0),
    updateAnimations(dt, elapsed, powerOn, driveDir, steerDir, wheelAngularVel, steerAngle) {
      // 1. KCD1-101 Rocker switch physical tilt + indicator LED
      const targetTilt = powerOn ? 0.22 : -0.22;
      switchRockerGroup.rotation.z += (targetTilt - switchRockerGroup.rotation.z) * Math.min(1, dt * 16);
      switchLedMat.color.setHex(powerOn ? 0x22c55e : 0xef4444);
      switchLedMat.emissive.setHex(powerOn ? 0x22c55e : 0xef4444);
      switchLedMat.emissiveIntensity = powerOn ? 1.5 : 0.35;

      // 2. RF & MCU status LEDs
      const anyCommand = powerOn && (driveDir !== 0 || steerDir !== 0);
      rfLedMat.emissiveIntensity = powerOn ? (anyCommand ? 2.2 : 0.7 + 0.4 * Math.sin(elapsed * 4)) : 0;
      mcuLedMat.emissiveIntensity = powerOn ? (anyCommand ? 2.0 : 0.6 + 0.5 * Math.sin(elapsed * 6)) : 0;

      // 3. 433MHz Wireless RF wave rings on antenna when WASD active
      rfWaveRings.forEach((ringObj) => {
        const mat = ringObj.mesh.material as THREE.MeshBasicMaterial;
        if (!anyCommand) {
          mat.opacity = 0;
          return;
        }
        const p = (elapsed * 0.65 + ringObj.phase) % 1;
        const scale = 0.55 + (1 - p) * 2.6;
        ringObj.mesh.scale.set(scale, scale, 1);
        ringObj.mesh.position.y = 1.68 - p * 0.45;
        mat.opacity = Math.sin(p * Math.PI) * 0.85;
      });

      // 4. Drive motor shaft & 3D directional rotation arrow ring
      driveShaftGroup.rotation.x += wheelAngularVel * (REAR_DRIVE.crownTeeth / REAR_DRIVE.pinionTeeth) * dt;
      if (driveDir !== 0) {
        driveArrowRig.group.visible = true;
        const color = driveDir === 1 ? 0xfacc15 : 0xfb7185;
        driveArrowRig.material.color.setHex(color);
        driveArrowRig.material.emissive.setHex(color);
        driveArrowRig.group.scale.x = driveDir === 1 ? 1 : -1;
        driveArrowRig.group.rotation.z += driveDir * 4.5 * dt;
      } else {
        driveArrowRig.group.visible = false;
      }

      // 5. Steering motor pinion & 3D directional rotation arrow ring
      steerShaftGroup.rotation.y = STEERING.pinionPhase - steerAngle * STEERING.rackTravelPerRadian / STEERING.pitchRadius;
      if (steerDir !== 0) {
        steerArrowRig.group.visible = true;
        const color = steerDir === -1 ? 0x2dd4bf : 0xf472b6;
        steerArrowRig.material.color.setHex(color);
        steerArrowRig.material.emissive.setHex(color);
        steerArrowRig.group.scale.x = steerDir === -1 ? 1 : -1;
        steerArrowRig.group.rotation.z -= steerDir * 4.5 * dt;
      } else {
        steerArrowRig.group.visible = false;
      }
    }
  };
}
