import * as THREE from 'three';
import { COMPONENT_SPECS, ComponentId } from '../circuit/circuitData';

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
    wheelAngularVel: number
  ) => void;
  setHoveredComponent: (compId: ComponentId | null) => void;
  setPinHighlights: (primaryPinKey: string | null, connectedPinKeys: string[]) => void;
  getDriveMotorTagPos: () => THREE.Vector3;
  getSteerMotorTagPos: () => THREE.Vector3;
}

export function pinKey(comp: ComponentId, pin: number): string {
  return `${comp}:${pin}`;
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
  tex.anisotropy = 4;
  return tex;
}

function createElectrolyticCapTexture(valueText: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 512, 256);

  // Iconic white/silver negative cathode stripe on one side
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(360, 0, 96, 256);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 56px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('—', 408, 64);
  ctx.fillText('—', 408, 128);
  ctx.fillText('—', 408, 192);

  // Value text on dark sleeve
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 42px monospace';
  ctx.fillText(valueText, 180, 98);
  ctx.fillStyle = '#93c5fd';
  ctx.font = '600 32px monospace';
  ctx.fillText('16V 105°C', 180, 162);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  return tex;
}

function createRotationArrowRing(radius: number, color: number): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  cones: THREE.Mesh[];
  material: THREE.MeshStandardMaterial;
} {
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

  const cones: THREE.Mesh[] = [];
  const coneGeo = new THREE.ConeGeometry(0.12, 0.28, 12);
  for (const offset of [0, Math.PI]) {
    const endAngle = offset + Math.PI * 0.72;
    const cone = new THREE.Mesh(coneGeo, material);
    cone.position.set(Math.cos(endAngle) * radius, Math.sin(endAngle) * radius, 0);
    cone.rotation.z = endAngle;
    group.add(cone);
    cones.push(cone);
  }

  return { group, ringMesh: arc1, cones, material };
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

  // Invisible raycast hitbox material for individual pin hovering
  const pinHitMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false
  });
  const pinHitGeo = new THREE.BoxGeometry(0.15, 0.36, 0.15);

  function registerComponent(
    id: ComponentId,
    group: THREE.Group,
    labelAnchor: THREE.Vector3,
    highlightMeshes: THREE.Mesh[]
  ) {
    const hitMeshes: THREE.Object3D[] = [];
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && !obj.userData.isPinHitbox) {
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

    const cradle = new THREE.Mesh(new THREE.BoxGeometry(2.15, 0.22, 1.38), mountMat);
    cradle.position.set(0, 0.11, 0);
    cradle.castShadow = true;
    g.add(cradle);

    const endWallMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65 });
    const endRear = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.72, 1.38), endWallMat);
    endRear.position.set(-1.02, 0.44, 0);
    const endFront = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.72, 1.38), endWallMat);
    endFront.position.set(1.02, 0.44, 0);
    g.add(endRear, endFront);

    const cellTex = createLabelTexture(['18650 3.7V', '2S 7.4V 带保护板'], '#1d4ed8', '#dbeafe', '#ffffff', 512, 256);
    const cellMat = new THREE.MeshStandardMaterial({ map: cellTex, roughness: 0.35, metalness: 0.2 });
    const capMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.2, metalness: 0.9 });
    const cellMeshes: THREE.Mesh[] = [];

    for (const zOff of [-0.33, 0.33]) {
      const cell = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.29, 1.88, 24), cellMat);
      cell.rotation.z = Math.PI / 2;
      cell.position.set(0, 0.5, zOff);
      cell.castShadow = true;
      g.add(cell);
      cellMeshes.push(cell);

      const posCap = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.08, 16), capMat);
      posCap.rotation.z = Math.PI / 2;
      posCap.position.set(zOff > 0 ? 0.95 : -0.95, 0.5, zOff);
      g.add(posCap);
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
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.42, 0.64), bezelMat);
    body.position.set(0, 0.41, 0);
    body.castShadow = true;
    g.add(body);

    const flange = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.07, 0.74), bezelMat);
    flange.position.set(0, 0.62, 0);
    g.add(flange);

    // Tilting red rocker actuator with crisp I / O markings!
    switchRockerGroup = new THREE.Group();
    switchRockerGroup.position.set(0, 0.64, 0);
    const rockerTex = createLabelTexture(['I    O'], '#dc2626', '#ffffff', '#ffffff', 256, 128);
    const rockerSideMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.35 });
    const rockerTopMat = new THREE.MeshStandardMaterial({ map: rockerTex, roughness: 0.32 });
    const rocker = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.18, 0.46), [
      rockerSideMat,
      rockerSideMat,
      rockerTopMat,
      rockerSideMat,
      rockerSideMat,
      rockerSideMat
    ]);
    rocker.position.set(0, 0.08, 0);
    switchRockerGroup.add(rocker);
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
  // 2B. C1 INPUT FILTER ELECTROLYTIC CAPACITOR (100uF 16V) at (-1.12, 0.72, +1.48)
  // =========================================================================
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
    const topAluMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.22, metalness: 0.92 });

    const body = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 24), [
      sleeveMat,
      topAluMat,
      mountMat
    ]);
    body.position.set(0, 0.16 + height * 0.5, 0);
    body.castShadow = true;
    g.add(body);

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

  buildElectrolyticCap('capIn', new THREE.Vector3(-1.12, 0.72, 1.48), '100uF C1');

  // =========================================================================
  // 3. 5V VOLTAGE REGULATOR (LM7805 TO-220, 3-Pin) at (-0.52, 0.72, +1.42)
  // =========================================================================
  {
    const g = new THREE.Group();
    g.position.set(-0.52, 0.72, 1.42);
    g.rotation.y = Math.PI; // Front face faces +Z, Pin 1 (IN) on left (-X), Pin 3 (OUT) on right (+X)

    const stand = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.2, 0.65), mountMat);
    stand.position.set(0, 0.1, 0);
    g.add(stand);

    const tabMat = new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.22, metalness: 0.92 });
    const heatsink = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.52, 0.09), tabMat);
    heatsink.position.set(0, 0.92, 0.14);
    g.add(heatsink);

    const hole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.11, 0.11, 16),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.8 })
    );
    hole.rotation.x = Math.PI / 2;
    hole.position.set(0, 0.96, 0.14);
    g.add(hole);

    const regTex = createLabelTexture(['LM7805CV', '5V 1.5A REG', '1:IN 2:GND 3:OUT'], '#111827', '#cbd5e1', '#fbbf24', 512, 320);
    const bodySideMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.55 });
    const bodyFaceMat = new THREE.MeshStandardMaterial({ map: regTex, roughness: 0.45 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.56, 0.34), [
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

    registerComponent('regulator', g, new THREE.Vector3(-0.52, 1.98, 1.42), [body, heatsink]);
  }

  // =========================================================================
  // 3B. C2 5V OUTPUT FILTER ELECTROLYTIC CAPACITOR (100uF 16V) at (+0.08, 0.72, +1.48)
  // =========================================================================
  buildElectrolyticCap('capOut', new THREE.Vector3(0.08, 0.72, 1.48), '100uF C2');

  // =========================================================================
  // 4. 433MHz 4-CH RF RECEIVER MODULE (YK04 / PT2272-M4, 7-Pin + Coil Antenna)
  // =========================================================================
  let rfLedMat!: THREE.MeshStandardMaterial;
  const rfWaveRings: { mesh: THREE.Mesh; phase: number }[] = [];
  {
    const g = new THREE.Group();
    g.position.set(-0.42, 0.72, -0.68);

    const stand = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.2, 1.24), mountMat);
    stand.position.set(0, 0.1, 0);
    g.add(stand);

    const housingTex = createLabelTexture(['YK04  433MHz', 'PT2272-M4 RX'], '#0f172a', '#94a3b8', '#22d3ee', 512, 320);
    const housingMat = new THREE.MeshStandardMaterial({ color: 0x162133, roughness: 0.5 });
    const housingTopMat = new THREE.MeshStandardMaterial({ map: housingTex, roughness: 0.4 });
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.22, 1.18), [
      housingMat,
      housingMat,
      housingTopMat,
      housingMat,
      housingMat,
      housingMat
    ]);
    housing.position.set(0, 0.31, 0);
    housing.castShadow = true;
    g.add(housing);

    const canMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.22, metalness: 0.92 });
    const sawCan = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.14, 18), canMat);
    sawCan.position.set(-0.18, 0.49, 0.26);
    g.add(sawCan);

    const ptChip = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.08, 0.52),
      new THREE.MeshStandardMaterial({ color: 0x0b0f17, roughness: 0.65 })
    );
    ptChip.position.set(0.1, 0.46, -0.05);
    g.add(ptChip);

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
    const helixSteps = 90;
    for (let i = 0; i <= helixSteps; i++) {
      const t = i / helixSteps;
      const angle = t * turns * Math.PI * 2;
      const r = 0.095;
      const y = 0.42 + t * 1.45;
      helixPts.push(new THREE.Vector3(-0.34 + Math.cos(angle) * r, y, -0.38 + Math.sin(angle) * r));
    }
    const helixCurve = new THREE.CatmullRomCurve3(helixPts);
    const antennaMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.22, metalness: 0.94 });
    const antenna = new THREE.Mesh(new THREE.TubeGeometry(helixCurve, 90, 0.022, 8, false), antennaMat);
    g.add(antenna);

    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.25, 0.022, 8, 28),
        new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0 })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(-0.34, 1.55, -0.38);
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

    registerComponent('receiver', g, new THREE.Vector3(-0.42, 2.55, -0.68), [housing, sawCan, ptChip]);
  }

  // =========================================================================
  // 5. MCU CONTROLLER (STC8G1K08-38I-PDIP16, 16-Pin) at (+1.10, 0.72, -0.42)
  // =========================================================================
  let mcuLedMat!: THREE.MeshStandardMaterial;
  {
    const g = new THREE.Group();
    g.position.set(1.1, 0.72, -0.42);

    const cradle = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.24, 0.64), mountMat);
    cradle.position.set(0, 0.12, 0);
    g.add(cradle);

    const mcuTex = createLabelTexture(['STC8G1K08', '51 MCU  DIP-16', '38I-PDIP16'], '#10141c', '#94a3b8', '#38bdf8', 512, 220);
    const sideMat = new THREE.MeshStandardMaterial({ color: 0x11151d, roughness: 0.65 });
    const topMat = new THREE.MeshStandardMaterial({ map: mcuTex, roughness: 0.5 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.29, 0.66), [
      sideMat,
      sideMat,
      topMat,
      sideMat,
      sideMat,
      sideMat
    ]);
    body.position.set(0, 0.38, 0);
    body.castShadow = true;
    g.add(body);

    const notch = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.11, 0.3, 14),
      new THREE.MeshStandardMaterial({ color: 0x05070b, roughness: 0.9 })
    );
    notch.position.set(-0.86, 0.385, 0);
    g.add(notch);

    const dimple = new THREE.Mesh(
      new THREE.CylinderGeometry(0.055, 0.055, 0.03, 12),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.4 })
    );
    dimple.position.set(-0.68, 0.53, 0.2);
    g.add(dimple);

    mcuLedMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x38bdf8,
      emissiveIntensity: 1.4
    });
    const mcuLed = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 10), mcuLedMat);
    mcuLed.position.set(0.68, 0.54, 0.2);
    g.add(mcuLed);

    const stepX = 0.2;
    const startX = -0.7;
    for (let i = 0; i < 8; i++) {
      const px = startX + i * stepX;

      const matA = metalPinMatBase();
      const pinA = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.29, 0.06), matA);
      pinA.position.set(px, 0.36, 0.37);
      addPin('mcu', i + 1, g, pinA, new THREE.Vector3(px, 0.505, 0.37), matA, new THREE.Vector3(px, 0.02, 0.37));

      const matB = metalPinMatBase();
      const pinB = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.29, 0.06), matB);
      pinB.position.set(px, 0.36, -0.37);
      addPin('mcu', 16 - i, g, pinB, new THREE.Vector3(px, 0.505, -0.37), matB, new THREE.Vector3(px, 0.02, -0.37));
    }

    registerComponent('mcu', g, new THREE.Vector3(1.1, 1.58, -0.42), [body]);
  }

  // =========================================================================
  // 6. DUAL H-BRIDGE MOTOR DRIVER (L293D DIP-16) at (+2.86, 0.72, +0.18)
  // =========================================================================
  {
    const g = new THREE.Group();
    g.position.set(2.86, 0.72, 0.18);

    const cradle = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.24, 0.66), mountMat);
    cradle.position.set(0, 0.12, 0);
    g.add(cradle);

    const drvTex = createLabelTexture(['TI  L293D', 'DUAL H-BRIDGE', 'DIP-16 DRIVER'], '#10141c', '#cbd5e1', '#facc15', 512, 220);
    const sideMat = new THREE.MeshStandardMaterial({ color: 0x11151d, roughness: 0.65 });
    const topMat = new THREE.MeshStandardMaterial({ map: drvTex, roughness: 0.48 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.3, 0.68), [
      sideMat,
      sideMat,
      topMat,
      sideMat,
      sideMat,
      sideMat
    ]);
    body.position.set(0, 0.39, 0);
    body.castShadow = true;
    g.add(body);

    const notch = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.11, 0.31, 14),
      new THREE.MeshStandardMaterial({ color: 0x05070b, roughness: 0.9 })
    );
    notch.position.set(-0.87, 0.395, 0);
    g.add(notch);

    const dimple = new THREE.Mesh(
      new THREE.CylinderGeometry(0.055, 0.055, 0.03, 12),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.4 })
    );
    dimple.position.set(-0.7, 0.545, 0.21);
    g.add(dimple);

    const stepX = 0.2;
    const startX = -0.7;
    for (let i = 0; i < 8; i++) {
      const px = startX + i * stepX;

      const matA = metalPinMatBase();
      const pinA = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.3, 0.06), matA);
      pinA.position.set(px, 0.37, 0.38);
      addPin('driver', i + 1, g, pinA, new THREE.Vector3(px, 0.52, 0.38), matA, new THREE.Vector3(px, 0.02, 0.38));

      const matB = metalPinMatBase();
      const pinB = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.3, 0.06), matB);
      pinB.position.set(px, 0.37, -0.38);
      addPin('driver', 16 - i, g, pinB, new THREE.Vector3(px, 0.52, -0.38), matB, new THREE.Vector3(px, 0.02, -0.38));
    }

    registerComponent('driver', g, new THREE.Vector3(2.86, 1.62, 0.18), [body]);
  }

  // =========================================================================
  // 6B. C5 MOTOR DRIVER BULK BUFFER CAPACITOR (1000uF 16V) at (+3.56, 0.72, +1.22)
  // =========================================================================
  buildElectrolyticCap('capMotor', new THREE.Vector3(3.56, 0.72, 1.22), '1000uF C5', 0.26, 0.68, 0.16);

  // =========================================================================
  // 7. REAR DRIVE DC MOTOR (RS-280) at (-3.72, 1.05, 0)
  // =========================================================================
  let driveShaftGroup!: THREE.Group;
  let driveArrowRig!: ReturnType<typeof createRotationArrowRing>;
  {
    const g = new THREE.Group();
    g.position.set(-3.72, 1.05, 0);

    const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.42, 0.96), mountMat);
    bracket.position.set(0, -0.26, 0);
    g.add(bracket);

    const steelCanMat = new THREE.MeshStandardMaterial({ color: 0xb8c4d4, roughness: 0.28, metalness: 0.88 });
    const can = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 1.15, 28), steelCanMat);
    can.rotation.z = Math.PI / 2;
    can.castShadow = true;
    g.add(can);

    const copperMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.35, metalness: 0.85 });
    for (const a of [0.4, -0.4, 2.7, -2.7]) {
      const vent = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.08, 0.14), copperMat);
      vent.position.set(0.15, Math.cos(a) * 0.47, Math.sin(a) * 0.47);
      vent.rotation.x = a;
      g.add(vent);
    }

    const endbell = new THREE.Mesh(
      new THREE.CylinderGeometry(0.46, 0.46, 0.18, 24),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 })
    );
    endbell.rotation.z = Math.PI / 2;
    endbell.position.set(0.62, 0, 0);
    g.add(endbell);

    driveShaftGroup = new THREE.Group();
    driveShaftGroup.position.set(-0.68, 0, 0);
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.08, 0.34, 14),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.2 })
    );
    shaft.rotation.z = Math.PI / 2;
    shaft.position.set(0.08, 0, 0);
    driveShaftGroup.add(shaft);

    const pinionMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.88, roughness: 0.25 });
    const pinion = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.23, 0.22, 14), pinionMat);
    pinion.rotation.z = Math.PI / 2;
    driveShaftGroup.add(pinion);

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const t = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.065, 0.065), pinionMat);
      t.position.set(0, Math.cos(a) * 0.21, Math.sin(a) * 0.21);
      t.rotation.x = a;
      driveShaftGroup.add(t);
    }
    g.add(driveShaftGroup);

    const driveArrowWrap = new THREE.Group();
    driveArrowWrap.rotation.y = Math.PI / 2;
    driveArrowWrap.position.set(-0.15, 0, 0);
    driveArrowRig = createRotationArrowRing(0.76, 0xfacc15);
    driveArrowRig.group.visible = false;
    driveArrowWrap.add(driveArrowRig.group);
    g.add(driveArrowWrap);

    const mPlusMat = brassPinMatBase();
    const mPlus = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.34, 0.14), mPlusMat);
    mPlus.position.set(0.64, 0.46, -0.24);
    addPin('driveMotor', 1, g, mPlus, new THREE.Vector3(0.64, 0.63, -0.24), mPlusMat);

    const mMinusMat = brassPinMatBase();
    const mMinus = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.34, 0.14), mMinusMat);
    mMinus.position.set(0.64, 0.46, 0.24);
    addPin('driveMotor', 2, g, mMinus, new THREE.Vector3(0.64, 0.63, 0.24), mMinusMat);

    registerComponent('driveMotor', g, new THREE.Vector3(-3.72, 2.02, 0), [can, endbell]);
  }

  // =========================================================================
  // 7B & 8B. 104 CERAMIC DISC EMI SUPPRESSION CAPACITORS (C3 & C4)
  // =========================================================================
  function buildCeramicDiscCap(compId: 'capDrive' | 'capSteer', pos: THREE.Vector3) {
    const g = new THREE.Group();
    g.position.copy(pos);

    const discTex = createLabelTexture(['104'], '#d97706', '#1e293b', '#1e293b', 128, 128);
    const discMat = new THREE.MeshStandardMaterial({
      map: discTex,
      color: 0xf59e0b,
      roughness: 0.35,
      metalness: 0.08
    });
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.09, 20), discMat);
    disc.rotation.z = Math.PI / 2;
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

  buildCeramicDiscCap('capDrive', new THREE.Vector3(-2.82, 1.12, 0));

  // =========================================================================
  // 8A. R1 STEERING STALL-PROTECTION RESISTOR (6.8 Ohm 1W) at (+3.56, 0.72, -0.96)
  // =========================================================================
  {
    const g = new THREE.Group();
    g.position.set(3.56, 0.72, -0.96);

    const cradle = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.16, 0.34), mountMat);
    cradle.position.set(0, 0.08, 0);
    g.add(cradle);

    // Classic blue 1W metal-film resistor cylinder along X
    const resBodyMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.42, metalness: 0.1 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.54, 18), resBodyMat);
    body.rotation.z = Math.PI / 2;
    body.position.set(0, 0.34, 0);
    body.castShadow = true;
    g.add(body);

    // Real 4-band color code for 6.8Ω ±5%: Blue (6), Gray (8), Gold (×0.1), Gold (±5%)
    const bandColors = [0x2563eb, 0x64748b, 0xeab308, 0xf59e0b];
    const bandXs = [-0.16, -0.06, 0.04, 0.16];
    bandColors.forEach((hex, idx) => {
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(0.124, 0.124, 0.045, 18),
        new THREE.MeshStandardMaterial({ color: hex, roughness: 0.35, metalness: idx >= 2 ? 0.8 : 0.1 })
      );
      band.rotation.z = Math.PI / 2;
      band.position.set(bandXs[idx], 0.34, 0);
      g.add(band);
    });

    // Two formed axial silver leads
    const p1Mat = metalPinMatBase();
    const lead1 = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.28, 10), p1Mat);
    lead1.position.set(-0.34, 0.36, 0);
    addPin('steerRes', 1, g, lead1, new THREE.Vector3(-0.34, 0.5, 0), p1Mat);

    const p2Mat = metalPinMatBase();
    const lead2 = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.28, 10), p2Mat);
    lead2.position.set(0.34, 0.36, 0);
    addPin('steerRes', 2, g, lead2, new THREE.Vector3(0.34, 0.5, 0), p2Mat);

    registerComponent('steerRes', g, new THREE.Vector3(3.56, 1.48, -0.96), [body]);
  }

  // =========================================================================
  // 8. FRONT STEERING DC MOTOR (FA-130) at (+4.15, 1.32, 0)
  // =========================================================================
  let steerShaftGroup!: THREE.Group;
  let steerArrowRig!: ReturnType<typeof createRotationArrowRing>;
  {
    const g = new THREE.Group();
    g.position.set(4.15, 1.32, 0);

    const gearbox = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.44, 0.72), mountMat);
    gearbox.position.set(0, -0.35, 0);
    g.add(gearbox);

    const canMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.26, metalness: 0.88 });
    const can = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.76, 22), canMat);
    can.scale.set(1, 1, 0.82);
    can.position.set(0, 0.18, 0);
    can.castShadow = true;
    g.add(can);

    const endbell = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.35, 0.16, 20),
      new THREE.MeshStandardMaterial({ color: 0x0f766e, roughness: 0.5 })
    );
    endbell.scale.set(1, 1, 0.82);
    endbell.position.set(0, 0.62, 0);
    g.add(endbell);

    steerShaftGroup = new THREE.Group();
    steerShaftGroup.position.set(0, -0.36, 0);
    const sPinionMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.88, roughness: 0.25 });
    const sPinion = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.2, 12), sPinionMat);
    steerShaftGroup.add(sPinion);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const t = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.19, 0.06), sPinionMat);
      t.position.set(Math.cos(a) * 0.19, 0, Math.sin(a) * 0.19);
      steerShaftGroup.add(t);
    }
    g.add(steerShaftGroup);

    const steerArrowWrap = new THREE.Group();
    steerArrowWrap.rotation.x = -Math.PI / 2;
    steerArrowWrap.position.set(0, 0.22, 0);
    steerArrowRig = createRotationArrowRing(0.62, 0x2dd4bf);
    steerArrowRig.group.visible = false;
    steerArrowWrap.add(steerArrowRig.group);
    g.add(steerArrowWrap);

    const sPlusMat = brassPinMatBase();
    const sPlus = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.3, 0.12), sPlusMat);
    sPlus.position.set(-0.18, 0.78, -0.18);
    addPin('steerMotor', 1, g, sPlus, new THREE.Vector3(-0.18, 0.93, -0.18), sPlusMat);

    const sMinusMat = brassPinMatBase();
    const sMinus = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.3, 0.12), sMinusMat);
    sMinus.position.set(-0.18, 0.78, 0.18);
    addPin('steerMotor', 2, g, sMinus, new THREE.Vector3(-0.18, 0.93, 0.18), sMinusMat);

    registerComponent('steerMotor', g, new THREE.Vector3(4.15, 2.48, 0), [can, endbell]);
  }

  buildCeramicDiscCap('capSteer', new THREE.Vector3(3.66, 1.72, 0));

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
        p.mesh.scale.set(1.9, 1.35, 1.9);
      } else if (connectedPinKeys.has(key)) {
        p.mesh.material = connectedPinMat;
        p.mesh.scale.set(1.75, 1.3, 1.75);
      } else if (currentHovered && p.compId === currentHovered) {
        p.mesh.material = compPinHighlightMat;
        p.mesh.scale.set(1.45, 1.2, 1.45);
      } else {
        p.mesh.material = p.baseMaterial;
        p.mesh.scale.set(1, 1, 1);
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
    getDriveMotorTagPos: () => new THREE.Vector3(-3.72, 2.28, 0),
    getSteerMotorTagPos: () => new THREE.Vector3(4.15, 2.7, 0),
    updateAnimations(dt, elapsed, powerOn, driveDir, steerDir, wheelAngularVel) {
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
      driveShaftGroup.rotation.x += wheelAngularVel * 2.2 * dt;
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
      if (steerDir !== 0) {
        steerShaftGroup.rotation.y -= steerDir * 6.5 * dt;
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
