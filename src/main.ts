import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import './style.css';
import {
  COMPONENT_SPECS,
  ComponentId,
  ControlState,
  LAMP_ASSEMBLIES,
  LampChannel,
  TURN_BLINK_HALF_PERIOD,
  WireCategory,
  getDriveDir,
  getSteerDir,
  isLampOn
} from './circuit/circuitData';
import { createCarChassis } from './scene/carChassis';
import { createElectronicComponents, PinAnchor, pinKey } from './scene/components3d';
import { createFlyingWires, WireEndpointInfo } from './scene/flyingWires';
import { initSchematicModal } from './ui/schematicModal';
import { perspectiveFrameDistance } from './simulator/cameraFraming';

// ============================================================================
// 1. Scene, Camera, Renderer, Lighting
// ============================================================================
const container = document.getElementById('canvas-container')!;
const labelsLayer = document.getElementById('labels-layer')!;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x0a131d, 0.016);

const camera = new THREE.PerspectiveCamera(41, window.innerWidth / window.innerHeight, 0.1, 120);
camera.position.set(6, 9, 14);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
container.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.target.set(0, 1.9, 0);
controls.minDistance = 4.5;
controls.maxDistance = 44;
controls.maxPolarAngle = Math.PI * 0.78; // Allow orbiting below chassis to inspect underside GND wires

// Softbox reflections give machined metal, brushed cans, and rubber distinct finishes.
const room = new RoomEnvironment();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(room, 0.05).texture;
scene.environmentIntensity = 0.56;
room.dispose();
pmrem.dispose();

const hemiLight = new THREE.HemisphereLight(0xe4f4ff, 0x52647a, 0.9);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xf7fbff, 1.95);
keyLight.position.set(9, 15, 10);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.near = 2;
keyLight.shadow.camera.far = 36;
keyLight.shadow.camera.left = -9;
keyLight.shadow.camera.right = 9;
keyLight.shadow.camera.top = 9;
keyLight.shadow.camera.bottom = -9;
keyLight.shadow.bias = -0.0005;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0x88ccf4, 0.56);
fillLight.position.set(-10, 8, -8);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(0x9eeeff, 0.85);
rimLight.position.set(1, 5, -9);
scene.add(rimLight);

// Lab floor grid + soft shadow receiver (FrontSide only so looking from underneath is unobstructed!)
const floorGeo = new THREE.PlaneGeometry(120, 120);
const floorMat = new THREE.MeshStandardMaterial({
  color: 0x0d1926,
  roughness: 0.9,
  metalness: 0.1,
  side: THREE.FrontSide
});
const floor = new THREE.Mesh(floorGeo, floorMat);
floor.rotation.x = -Math.PI / 2;
floor.position.y = -0.012;
floor.receiveShadow = true;
scene.add(floor);

const grid = new THREE.GridHelper(26, 26, 0x28435a, 0x1b2e40);
grid.position.y = 0.005;
scene.add(grid);

const stageCorners: number[] = [];
for (const x of [-6.6, 6.6]) {
  for (const z of [-4.25, 4.25]) {
    stageCorners.push(x, 0.013, z, x - Math.sign(x) * 0.72, 0.013, z, x, 0.013, z, x, 0.013, z - Math.sign(z) * 0.72);
  }
}
const stageGeometry = new THREE.BufferGeometry();
stageGeometry.setAttribute('position', new THREE.Float32BufferAttribute(stageCorners, 3));
const stageOutline = new THREE.LineSegments(stageGeometry, new THREE.LineBasicMaterial({ color: 0x4e9bac }));
scene.add(stageOutline);

// Subtle front/rear orientation markers on the studio floor
function createFloorDirectionArrow(x: number, text: string, color: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.font = 'bold 27px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 32);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(2.35, 0.59),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.set(x, 0.02, 4.35);
  scene.add(plane);
}
createFloorDirectionArrow(5.05, '车头 →', '#85dceb');
createFloorDirectionArrow(-5.05, '← 车尾', '#829fb3');

// ============================================================================
// 2. Build RC Car Chassis, Electronic Components & Non-Crossing Flying Wires
// ============================================================================
const chassis = createCarChassis();
scene.add(chassis.root);

const componentsRig = createElectronicComponents();
scene.add(componentsRig.root, componentsRig.lampEffects);

const flyingWires = createFlyingWires(componentsRig.pinRegistry);
scene.add(flyingWires.root);

const viewDirections = {
  overview: new THREE.Vector3(0.46, 0.75, 1).normalize(),
  top: new THREE.Vector3(0, 1, 0.003).normalize(),
  under: new THREE.Vector3(0.3, -0.84, 1).normalize(),
  differential: new THREE.Vector3(-0.46, 0.92, -0.59).normalize()
};
type CameraView = keyof typeof viewDirections;
const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-camera-view]'));
const legendButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-wire-category]'));
const header = document.querySelector<HTMLElement>('.hud-header')!;
const legend = document.querySelector<HTMLElement>('.hud-legend')!;
const controlPad = document.querySelector<HTMLElement>('.wasd-panel')!;
const differentialTelemetry = document.getElementById('differential-telemetry')!;
const bounds = new THREE.Box3().setFromObject(chassis.root).expandByObject(componentsRig.root).expandByObject(flyingWires.root);
const viewTarget = bounds.getCenter(new THREE.Vector3());
const differentialTarget = chassis.rearDifferential.root.position.clone().add(new THREE.Vector3(0.19, 0, 0));
const differentialBounds = new THREE.Box3().setFromCenterAndSize(differentialTarget, new THREE.Vector3(2.15, 1.18, 2.32));
const framingCamera = new THREE.PerspectiveCamera();
let activeView: CameraView | null = 'overview';
let focusedWireCategory: WireCategory | null = null;
let framingView = false;
const defaultOrbitMinDistance = controls.minDistance;

function focusWireCategory(category: WireCategory | null) {
  focusedWireCategory = category;
  for (const button of legendButtons) button.setAttribute('aria-pressed', String(button.dataset.wireCategory === category));
}

for (const button of legendButtons) {
  button.addEventListener('click', () => {
    const category = button.dataset.wireCategory as WireCategory;
    focusWireCategory(focusedWireCategory === category ? null : category);
  });
}

function frameCamera(view: CameraView) {
  const direction = viewDirections[view];
  const isDifferential = view === 'differential';
  const target = isDifferential ? differentialTarget : viewTarget;
  const distance = perspectiveFrameDistance(isDifferential ? differentialBounds : bounds, target, direction, framingCamera);
  framingView = true;
  controls.enableDamping = false;
  controls.update();
  camera.position.copy(target).addScaledVector(direction, distance);
  controls.target.copy(target);
  controls.minDistance = isDifferential ? 1.55 : defaultOrbitMinDistance;
  controls.maxDistance = Math.max(44, distance * 1.4);
  controls.update();
  controls.enableDamping = true;
  framingView = false;
}

function refreshViewButtons() {
  for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.cameraView === activeView));
}

for (const button of viewButtons) {
  button.addEventListener('click', () => {
    activeView = button.dataset.cameraView as CameraView;
    differentialTelemetry.hidden = activeView !== 'differential';
    if (activeView === 'differential' && chassis.isShellVisible()) toggleShell(false);
    frameCamera(activeView);
    refreshViewButtons();
  });
}
controls.addEventListener('change', () => {
  if (framingView || activeView === null) return;
  activeView = null;
  refreshViewButtons();
});

function resizeScene() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (width <= 0 || height <= 0) return;
  const headerBottom = Math.ceil(header.getBoundingClientRect().bottom);
  const padRect = controlPad.getBoundingClientRect();
  document.documentElement.style.setProperty('--hud-top', `${headerBottom + 12}px`);
  document.documentElement.style.setProperty('--controls-clearance', `${Math.ceil(height - padRect.top + 8)}px`);

  // Frame inside the canvas area left visible by the interface panels.
  const compact = width <= 760;
  const left = compact ? 10 : legend.getBoundingClientRect().right + 16;
  const right = !compact && width <= 1100 ? padRect.left - 9 : width - 24;
  const top = Math.min(headerBottom + 35, height * 0.34);
  const bottom = height - Math.min(72, height * 0.12);
  const availableWidth = right - left;
  const availableHeight = bottom - top;
  if (availableWidth <= 0 || availableHeight <= 0) return;
  framingCamera.zoom = 0.84;
  framingCamera.aspect = availableWidth / availableHeight;
  framingCamera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(
    Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * availableHeight / height
  ));
  camera.setViewOffset(width, height, (width - left - right) / 2, (height - top - bottom) / 2, width, height);
  renderer.setSize(width, height);
  if (activeView) frameCamera(activeView);
}

const audit = flyingWires.getCrossingAudit();
console.info(`[FlyingWires] Routed ${audit.totalWires} wires, same-layer crossings: ${audit.sameLayerCrossings}`);

// ============================================================================
// 3. Control State (WASD + Power Switch)
// ============================================================================
let controlState: Readonly<ControlState> = {
  powerOn: true,
  headlights: false,
  indicator: null,
  blinkOn: false,
  w: false,
  s: false,
  a: false,
  d: false
};

type DriveKey = 'w' | 'a' | 's' | 'd';
const driveKeys = ['w', 'a', 's', 'd'] as const;
const oppositeKey: Record<DriveKey, DriveKey> = { w: 's', s: 'w', a: 'd', d: 'a' };
const keyButtons: Record<DriveKey, HTMLButtonElement> = {
  w: document.getElementById('key-w') as HTMLButtonElement,
  a: document.getElementById('key-a') as HTMLButtonElement,
  s: document.getElementById('key-s') as HTMLButtonElement,
  d: document.getElementById('key-d') as HTMLButtonElement
};
const latchCheckbox = document.getElementById('chk-latch') as HTMLInputElement;
const lampButtons = document.querySelectorAll<HTMLButtonElement>('[data-lamp]');
const lampShortcuts: Partial<Record<string, LampChannel>> = { KeyH: 'head', KeyQ: 'left', KeyE: 'right' };
let blinkStartedAt = 0;

function syncLampOutputs() {
  componentsRig.updateLamps(controlState);
  for (const button of lampButtons) {
    button.dataset.lit = String(isLampOn(controlState, button.dataset.lamp as LampChannel));
  }
  schematicCtrl.updateLampState(controlState);
}

function syncLampControls() {
  for (const button of lampButtons) {
    const channel = button.dataset.lamp;
    const selected = channel === 'head' ? controlState.headlights : controlState.indicator === channel;
    button.disabled = !controlState.powerOn;
    button.setAttribute('aria-pressed', String(selected));
  }
  syncLampOutputs();
}

function toggleLamp(channel: LampChannel) {
  if (!controlState.powerOn) return;
  if (channel === 'head') {
    controlState = { ...controlState, headlights: !controlState.headlights };
  } else {
    const indicator = controlState.indicator === channel ? null : channel;
    blinkStartedAt = performance.now();
    controlState = { ...controlState, indicator, blinkOn: indicator !== null };
  }
  syncLampControls();
  refreshLampInspectorReadings();
}

for (const button of lampButtons) {
  button.addEventListener('click', () => toggleLamp(button.dataset.lamp as LampChannel));
}

function syncKeycapUI() {
  for (const k of driveKeys) {
    keyButtons[k].classList.toggle('pressed', controlState[k]);
  }
  updateTelemetryUI();
  if (selectedComponent) {
    renderPinoutCardBody(selectedComponent);
  }
  schematicCtrl.updateLiveState(controlState);
  syncVisualHighlights();
}

function setDriveKeys(next: Record<DriveKey, boolean>) {
  if (driveKeys.every((key) => controlState[key] === next[key])) return;
  controlState = { ...controlState, w: next.w, a: next.a, s: next.s, d: next.d };
  syncKeycapUI();
}

// Keyboard listeners (W/A/S/D + Arrow keys)
const KEY_MAP: Partial<Record<string, DriveKey>> = {
  KeyW: 'w',
  ArrowUp: 'w',
  KeyS: 's',
  ArrowDown: 's',
  KeyA: 'a',
  ArrowLeft: 'a',
  KeyD: 'd',
  ArrowRight: 'd'
};
const heldKeyboard = new Map<string, DriveKey>();
const heldPointers = new Map<number, DriveKey>();

function syncHeldDriveKeys() {
  const next = { w: false, a: false, s: false, d: false };
  for (const key of heldKeyboard.values()) next[key] = true;
  for (const key of heldPointers.values()) next[key] = true;
  setDriveKeys(next);
}

function clearHeldDriveKeys() {
  heldKeyboard.clear();
  heldPointers.clear();
  syncHeldDriveKeys();
}

function toggleDriveKey(key: DriveKey) {
  const next = { ...controlState, [key]: !controlState[key] };
  if (next[key]) next[oppositeKey[key]] = false;
  setDriveKeys(next);
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') {
    if (schematicCtrl.isOpen()) {
      schematicCtrl.setOpen(false);
      return;
    }
    if (!bomModal.classList.contains('hidden')) {
      bomModal.classList.add('hidden');
      return;
    }
    focusWireCategory(null);
    clearAllSelections();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey ||
      (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches('input:not([type="checkbox"]), textarea, select')))) return;
  const lamp = lampShortcuts[e.code];
  if (lamp) {
    e.preventDefault();
    if (!e.repeat) toggleLamp(lamp);
    return;
  }
  const mapped = KEY_MAP[e.code];
  if (!mapped) return;
  e.preventDefault();
  if (e.repeat) return;
  if (latchCheckbox.checked) toggleDriveKey(mapped);
  else {
    heldKeyboard.set(e.code, mapped);
    syncHeldDriveKeys();
  }
});

window.addEventListener('keyup', (e) => {
  if (heldKeyboard.delete(e.code)) syncHeldDriveKeys();
});

window.addEventListener('blur', () => {
  if (!latchCheckbox.checked) clearHeldDriveKeys();
});

// Mouse / touch interaction on on-screen WASD keycaps
for (const k of driveKeys) {
  const btn = keyButtons[k];
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (latchCheckbox.checked) toggleDriveKey(k);
    else {
      btn.setPointerCapture(e.pointerId);
      heldPointers.set(e.pointerId, k);
      syncHeldDriveKeys();
    }
  });

  const release = (e: PointerEvent) => {
    if (heldPointers.delete(e.pointerId)) syncHeldDriveKeys();
  };
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
  btn.addEventListener('lostpointercapture', release);
}

latchCheckbox.addEventListener('change', clearHeldDriveKeys);

// ============================================================================
// 4. Header Buttons (Power, Shell, Labels)
// ============================================================================
const btnSchematic = document.getElementById('btn-schematic') as HTMLButtonElement;
const schematicStatusText = document.getElementById('schematic-status-text')!;
const btnBom = document.getElementById('btn-bom') as HTMLButtonElement;
const bomModal = document.getElementById('bom-modal')!;
const btnBomClose = document.getElementById('btn-bom-close') as HTMLButtonElement;
const bomTbody = document.getElementById('bom-tbody')!;
const btnPower = document.getElementById('btn-power') as HTMLButtonElement;
const powerStatusText = document.getElementById('power-status-text')!;
const btnShell = document.getElementById('btn-shell') as HTMLButtonElement;
const shellStatusText = document.getElementById('shell-status-text')!;
const btnLabels = document.getElementById('btn-labels') as HTMLButtonElement;
const labelsStatusText = document.getElementById('labels-status-text')!;

let showComponentBadges = true;

function togglePower() {
  const powerOn = !controlState.powerOn;
  blinkStartedAt = performance.now();
  controlState = { ...controlState, powerOn, blinkOn: powerOn && controlState.indicator !== null };
  syncLampControls();
  btnPower.classList.toggle('active', controlState.powerOn);
  btnPower.classList.toggle('off', !controlState.powerOn);
  powerStatusText.textContent = controlState.powerOn ? 'ON (7.4V)' : 'OFF (已断电)';
  updateTelemetryUI();
  if (selectedComponent) renderPinoutCardBody(selectedComponent);
  schematicCtrl.updateLiveState(controlState);
  syncVisualHighlights();
}

function toggleShell(force?: boolean) {
  const next = force !== undefined ? force : !chassis.isShellVisible();
  chassis.setShellVisible(next);
  shellStatusText.textContent = next ? '半透明显示' : '已隐藏';
  btnShell.classList.toggle('active', next);
  btnShell.setAttribute('aria-pressed', String(next));
}

btnPower.addEventListener('click', togglePower);
btnShell.addEventListener('click', () => toggleShell());
btnLabels.addEventListener('click', () => {
  showComponentBadges = !showComponentBadges;
  btnLabels.classList.toggle('active', showComponentBadges);
  btnLabels.setAttribute('aria-pressed', String(showComponentBadges));
  labelsStatusText.textContent = showComponentBadges ? '开启' : '隐藏';
});

function focusComponentView(id: ComponentId) {
  if (chassis.isShellVisible()) toggleShell(false);
  activeView = null;
  differentialTelemetry.hidden = true;
  controls.minDistance = defaultOrbitMinDistance;
  refreshViewButtons();
  const anchor = componentsRig.components[id].labelAnchor;
  controls.target.set(anchor.x, Math.max(1.2, anchor.y - 0.5), anchor.z);
  controls.update();
  selectComponent(id);
}

// Populate beginner-friendly BOM modal table
(Object.keys(COMPONENT_SPECS) as ComponentId[]).forEach((id) => {
  const spec = COMPONENT_SPECS[id];
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><strong>${spec.shortLabel}</strong></td>
    <td>${spec.model}</td>
    <td>${spec.pins.length} 脚</td>
    <td>${spec.plainRole}</td>
    <td class="bom-price-cell">${spec.priceText}</td>
    <td class="bom-kw-cell">${spec.searchKeyword}</td>
  `;
  tr.addEventListener('click', () => {
    bomModal.classList.add('hidden');
    focusComponentView(id);
  });
  bomTbody.appendChild(tr);
});

// Initialize interactive 2D circuit schematic switch & modal
const schematicCtrl = initSchematicModal(
  focusComponentView,
  (open) => {
    btnSchematic.classList.toggle('active', open);
    schematicStatusText.textContent = open ? '已打开' : '关闭';
  }
);
schematicCtrl.updateLiveState(controlState);
syncLampControls();

btnSchematic.addEventListener('click', () => {
  bomModal.classList.add('hidden');
  schematicCtrl.toggle();
});

btnBom.addEventListener('click', () => {
  schematicCtrl.setOpen(false);
  bomModal.classList.remove('hidden');
});
btnBomClose.addEventListener('click', () => {
  bomModal.classList.add('hidden');
});
bomModal.addEventListener('click', (e) => {
  if (e.target === bomModal) bomModal.classList.add('hidden');
});

// ============================================================================
// 5. Telemetry & Live Signal Flow Strip
// ============================================================================
const stateDriveEl = document.getElementById('state-drive')!;
const stateSteerEl = document.getElementById('state-steer')!;
const stateLogicEl = document.getElementById('state-logic')!;
const rearSpeedEl = document.getElementById('state-rear-speed')!;
const signalFlowEl = document.getElementById('signal-flow-text')!;

function updateTelemetryUI() {
  if (!controlState.powerOn) {
    stateDriveEl.textContent = '已断电';
    stateDriveEl.className = 't-val off';
    stateSteerEl.textContent = '已断电';
    stateSteerEl.className = 't-val off';
    stateLogicEl.textContent = '0V (SW1 断开)';
    stateLogicEl.className = 't-val off';
    signalFlowEl.textContent = '总开关 SW1 已断开。点击电源按钮恢复通电。';
    return;
  }

  stateLogicEl.textContent = 'LM7805 → +5.0V';
  stateLogicEl.className = 't-val on';

  const d = getDriveDir(controlState);
  const s = getSteerDir(controlState);

  if (d === 1) {
    stateDriveEl.textContent = '前进正转 (1Y→M+→M-→2Y)';
    stateDriveEl.className = 't-val active-fwd';
  } else if (d === -1) {
    stateDriveEl.textContent = '后退反转 (2Y→M-→M+→1Y)';
    stateDriveEl.className = 't-val active-rev';
  } else {
    stateDriveEl.textContent = '待机 (Hi-Z)';
    stateDriveEl.className = 't-val idle';
  }

  if (s === -1) {
    stateSteerEl.textContent = '左转 -25° (3Y→S+→S-→4Y)';
    stateSteerEl.className = 't-val active-str';
  } else if (s === 1) {
    stateSteerEl.textContent = '右转 +25° (4Y→S-→S+→3Y)';
    stateSteerEl.className = 't-val active-str';
  } else {
    stateSteerEl.textContent = '弹簧回中 (0°)';
    stateSteerEl.className = 't-val idle';
  }

  const chains: string[] = [];
  if (d === 1) {
    chains.push('[W 前进] 433MHz ➔ YK04(D0+VT) ➔ STC8G1K08(P3.5 PWM + P3.2 HIGH) ➔ L293D(1,2EN+1A) ➔ 280驱动马达正转');
  } else if (d === -1) {
    chains.push('[S 后退] 433MHz ➔ YK04(D1+VT) ➔ STC8G1K08(P3.5 PWM + P3.3 HIGH) ➔ L293D(1,2EN+2A) ➔ 280驱动马达反转');
  }
  if (s === -1) {
    chains.push('[A 左转] 433MHz ➔ YK04(D2+VT) ➔ STC8G1K08(P3.6 PWM + P3.4 HIGH) ➔ L293D(3,4EN+3A) ➔ 130转向马达左偏');
  } else if (s === 1) {
    chains.push('[D 右转] 433MHz ➔ YK04(D3+VT) ➔ STC8G1K08(P3.6 PWM + P3.7 HIGH) ➔ L293D(3,4EN+4A) ➔ 130转向马达右偏');
  }

  if (chains.length === 0) {
    signalFlowEl.textContent = '按方向键或 W/A/S/D 查看从无线接收到电机的信号与电流。';
  } else {
    signalFlowEl.textContent = chains.join(' ｜ ');
  }
}

updateTelemetryUI();

// ============================================================================
// 6. 3D Projected Labels, Pin Callouts & Floating Pinout Inspector Card
// ============================================================================
const compBadgeEls = new Map<ComponentId, HTMLButtonElement>();
const overviewBadges: Partial<Record<ComponentId, string>> = {
  battery: '电池', receiver: 'YK04', mcu: 'STC8G',
  driver: 'L293D', driveMotor: '驱动电机', steerMotor: '转向电机'
};
(Object.keys(COMPONENT_SPECS) as ComponentId[]).forEach((id) => {
  const spec = COMPONENT_SPECS[id];
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'comp-badge';
  el.textContent = overviewBadges[id] ?? spec.shortLabel;
  el.dataset.component = id;
  el.addEventListener('click', () => selectComponent(id));
  el.addEventListener('pointerleave', () => {
    if (hoverBadgeComp === id) {
      hoverBadgeComp = null;
      syncVisualHighlights();
    }
  });
  labelsLayer.appendChild(el);
  compBadgeEls.set(id, el);
});

const driveMotorTagEl = document.createElement('div');
driveMotorTagEl.className = 'motor-tag fwd';
driveMotorTagEl.style.display = 'none';
labelsLayer.appendChild(driveMotorTagEl);

const steerMotorTagEl = document.createElement('div');
steerMotorTagEl.className = 'motor-tag steer';
steerMotorTagEl.style.display = 'none';
labelsLayer.appendChild(steerMotorTagEl);

// Dynamic 3D endpoint badges for hovered wire OR hovered single pin
let activeEndpointBadges: { anchor: PinAnchor; el: HTMLDivElement; offsetY: number }[] = [];

function clearEndpointBadges() {
  for (const b of activeEndpointBadges) b.el.remove();
  activeEndpointBadges = [];
}

function addEndpointBadge(anchor: PinAnchor, tagText: string, variant: 'ep-a' | 'ep-b', offsetY = 0) {
  const comp = COMPONENT_SPECS[anchor.compId];
  const shortPin = anchor.pinName.split(' ')[0];
  const el = document.createElement('div');
  el.className = `wire-ep-badge ${variant}`;
  el.innerHTML = `<span class="ep-pill">${tagText}</span>${comp.shortLabel} · #${anchor.pinNum} ${shortPin}`;
  labelsLayer.appendChild(el);
  activeEndpointBadges.push({ anchor, el, offsetY });
}

// Floating Wire / Single-Pin Hover Inspector Card DOM
const wireCard = document.getElementById('wire-card')!;
const wcTitle = document.getElementById('wc-title')!;
const wcKind = document.getElementById('wc-kind')!;
const wcBody = document.getElementById('wc-body')!;

function renderWireCardBody(wireId: string): WireEndpointInfo | null {
  const info = flyingWires.getWireInfo(wireId);
  if (!info) return null;

  const compA = COMPONENT_SPECS[info.spec.from.comp];
  const compB = COMPONENT_SPECS[info.spec.to.comp];
  const pinA = compA.pins.find((p) => p.num === info.spec.from.pin);
  const pinB = compB.pins.find((p) => p.num === info.spec.to.pin);

  wcTitle.textContent = info.spec.label;
  wcKind.textContent =
    info.spec.category === 'light'
      ? '车灯线束'
      : info.spec.plane === 'below'
      ? '⬇ 底盘下方 GND 线'
      : info.spec.kind === 'current'
        ? '⚡ 上方电源/驱动线'
        : '📡 上方控制信号线';

  const flow = info.spec.getFlow(controlState);
  const { text: flowText, color: flowColor } = wireFlowLabel(info, flow.direction);
  wcBody.innerHTML = `
    <div class="wc-ep ep-a">
      <span class="wc-ep-tag">端点 A</span>
      <div>
        <div class="wc-ep-name">${compA.shortLabel} · #${info.spec.from.pin} ${pinA?.name ?? ''}</div>
        <div class="wc-ep-role">${pinA?.role ?? ''}</div>
      </div>
    </div>
    <div class="wc-flow" data-flow-wire="${wireId}" style="color:${flowColor}">${flowText}</div>
    <div class="wc-ep ep-b">
      <span class="wc-ep-tag">端点 B</span>
      <div>
        <div class="wc-ep-name">${compB.shortLabel} · #${info.spec.to.pin} ${pinB?.name ?? ''}</div>
        <div class="wc-ep-role">${pinB?.role ?? ''}</div>
      </div>
    </div>
  `;

  clearEndpointBadges();
  addEndpointBadge(info.fromPin, 'A', 'ep-a', 0);
  addEndpointBadge(info.toPin, 'B', 'ep-b', 0);
  return info;
}

function wireFlowLabel(info: WireEndpointInfo, direction: -1 | 0 | 1) {
  let flowText = '⏸ 当前待机 / 无电流或信号通过';
  let flowColor = '#94a3b8';
  if (direction === 1) {
    flowText =
      info.spec.kind === 'current'
        ? '⬇ 当前电流方向：端点 A ━━▶ 端点 B'
        : '⬇ 当前控制信号：端点 A ━━▶ 端点 B';
    flowColor = '#fde047';
  } else if (direction === -1) {
    flowText = '⬆ 当前电流方向（反向）：端点 B ━━▶ 端点 A';
    flowColor = '#fda4af';
  }

  return { text: flowText, color: flowColor };
}

function refreshLampInspectorReadings() {
  const updatePinReading = (cell: HTMLElement) => {
    const anchor = componentsRig.pinRegistry.get(cell.dataset.livePin!);
    if (!anchor || (anchor.compId !== 'lampController' && !LAMP_ASSEMBLIES.some((lamp) => lamp.id === anchor.compId))) return;
    const pin = COMPONENT_SPECS[anchor.compId].pins.find((spec) => spec.num === anchor.pinNum);
    if (!pin) return;
    const live = pin.getLiveState(controlState);
    cell.className = live.cssClass;
    cell.textContent = cell.tagName === 'SPAN' ? `(${live.text})` : live.text;
  };
  if (selectedComponent) pcTbody.querySelectorAll<HTMLElement>('[data-live-pin]').forEach(updatePinReading);
  if (wireCard.classList.contains('hidden')) return;
  wcBody.querySelectorAll<HTMLElement>('[data-live-pin]').forEach(updatePinReading);
  const wireReading = wcBody.querySelector<HTMLElement>('[data-flow-wire]');
  const wire = wireReading && flyingWires.getWireInfo(wireReading.dataset.flowWire!);
  if (wireReading && wire?.spec.category === 'light') {
    const { text, color } = wireFlowLabel(wire, wire.spec.getFlow(controlState).direction);
    wireReading.textContent = text;
    wireReading.style.color = color;
  }
}

function renderPinInspectCard(pKey: string) {
  const anchor = componentsRig.pinRegistry.get(pKey);
  if (!anchor) return;

  const comp = COMPONENT_SPECS[anchor.compId];
  const pinSpec = comp.pins.find((p) => p.num === anchor.pinNum);
  const live = pinSpec?.getLiveState(controlState);
  const wires = flyingWires.getWiresForPin(pKey);

  wcTitle.textContent = `${comp.shortLabel} · #${anchor.pinNum} ${anchor.pinName}`;
  wcKind.textContent = `📍 已连 ${wires.length} 根飞线`;

  clearEndpointBadges();
  addEndpointBadge(anchor, '当前', 'ep-a', -8);

  const connectedKeys: string[] = [];
  const rows: string[] = [
    `<div class="wc-ep ep-a">
      <span class="wc-ep-tag">本脚</span>
      <div>
        <div class="wc-ep-name">#${anchor.pinNum} ${anchor.pinName} <span data-live-pin="${pKey}" class="${live?.cssClass ?? ''}">(${live?.text ?? ''})</span></div>
        <div class="wc-ep-role">${pinSpec?.role ?? ''}</div>
      </div>
    </div>`
  ];

  if (wires.length === 0) {
    rows.push(`<div class="wc-flow" style="color:#94a3b8">该针脚当前未连接飞线（备用 / 空脚）</div>`);
  } else {
    wires.forEach((w, idx) => {
      const otherPin = w.fromPin.key === pKey ? w.toPin : w.fromPin;
      connectedKeys.push(otherPin.key);
      const otherComp = COMPONENT_SPECS[otherPin.compId];
      const otherSpec = otherComp.pins.find((p) => p.num === otherPin.pinNum);
      addEndpointBadge(otherPin, `连${idx + 1}`, 'ep-b', idx * -6);
      const planeLabel = w.spec.plane === 'below' ? '[底盘下方]' : '[上方飞线]';
      rows.push(`
        <div class="wc-ep ep-b">
          <span class="wc-ep-tag">连${idx + 1}</span>
          <div>
            <div class="wc-ep-name">${otherComp.shortLabel} · #${otherPin.pinNum} ${otherSpec?.name ?? otherPin.pinName}</div>
            <div class="wc-ep-role">${planeLabel} ${w.spec.label}</div>
          </div>
        </div>
      `);
    });
  }

  wcBody.innerHTML = rows.join('');
  componentsRig.setPinHighlights(pKey, connectedKeys);
}

function positionFloatingCard(el: HTMLElement, clientX: number, clientY: number, cardW: number) {
  const pad = 18;
  const cardH = Math.min(el.offsetHeight || 240, window.innerHeight * 0.7);
  let left = clientX + 22;
  let top = clientY - 24;

  if (left + cardW > window.innerWidth - pad) {
    left = clientX - cardW - 22;
  }
  if (left < pad) left = pad;
  if (top + cardH > window.innerHeight - pad) {
    top = window.innerHeight - cardH - pad;
  }
  if (top < 78) top = 78;

  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

// Dynamic 3D pin callout DOM pool for selected component
let activePinCallouts: { anchor: PinAnchor; el: HTMLDivElement; offsetY: number }[] = [];

function clearPinCallouts() {
  for (const item of activePinCallouts) item.el.remove();
  activePinCallouts = [];
}

function rebuildPinCallouts(
  compId: ComponentId | null,
  options?: { compactDotsOnly?: boolean; onlyPinNums?: Set<number> }
) {
  clearPinCallouts();
  if (!compId) return;

  const pins: PinAnchor[] = [];
  componentsRig.pinRegistry.forEach((p) => {
    if (p.compId !== compId) return;
    if (options?.onlyPinNums && !options.onlyPinNums.has(p.pinNum)) return;
    pins.push(p);
  });
  pins.sort((a, b) => a.pinNum - b.pinNum);

  pins.forEach((anchor, idx) => {
    const el = document.createElement('div');
    if (options?.compactDotsOnly) {
      el.className = 'pin-callout compact-dot';
      el.textContent = String(anchor.pinNum);
      labelsLayer.appendChild(el);
      activePinCallouts.push({ anchor, el, offsetY: -6 });
    } else {
      el.className = 'pin-callout';
      const shortName = anchor.pinName.split(' ')[0];
      el.innerHTML = `<span class="pin-num">${anchor.pinNum}</span>${shortName}`;
      labelsLayer.appendChild(el);
      const offsetY = pins.length > 4 ? (idx % 2 === 0 ? -12 : -30) : -14;
      activePinCallouts.push({ anchor, el, offsetY });
    }
  });
}

// Right-Side Pinout Drawer DOM
const pinoutCard = document.getElementById('pinout-card')!;
const btnPcClose = document.getElementById('btn-pc-close') as HTMLButtonElement;
const pcName = document.getElementById('pc-name')!;
const pcModel = document.getElementById('pc-model')!;
const pcPinCount = document.getElementById('pc-pincount')!;
const pcPrice = document.getElementById('pc-price')!;
const pcSearch = document.getElementById('pc-search')!;
const pcActions = document.getElementById('pc-actions')!;
const pcDesc = document.getElementById('pc-desc')!;
const pcFilters = document.getElementById('pc-filters')!;
const pcTbody = document.getElementById('pc-tbody')!;

type PinGroupFilter = 'all' | 'power' | 'input' | 'output';

function classifyWireForComponent(w: WireEndpointInfo, compId: ComponentId): 'power' | 'input' | 'output' {
  if (w.spec.plane === 'below' || w.spec.category === 'vbat' || w.spec.category === 'v5' ||
      (w.spec.category === 'light' && w.spec.to.comp === 'lampController')) {
    return 'power';
  }
  if (w.spec.kind === 'signal') {
    return w.spec.to.comp === compId ? 'input' : 'output';
  }
  return 'output';
}

function getFilteredComponentWires(compId: ComponentId, filter: PinGroupFilter): WireEndpointInfo[] {
  const all = flyingWires.getWiresForComponent(compId);
  if (filter === 'all') return all;
  return all.filter((w) => classifyWireForComponent(w, compId) === filter);
}

btnPcClose.addEventListener('click', () => {
  clearAllSelections();
});

function renderPinoutCardBody(compId: ComponentId) {
  const spec = COMPONENT_SPECS[compId];
  pcName.textContent = spec.name;
  pcModel.textContent = `${spec.model} · ${spec.packageName}`;
  pcPinCount.textContent = `${spec.pins.length} 引脚`;
  pcPrice.textContent = `💰 ${spec.priceText}`;
  pcSearch.textContent = `🔍 搜: ${spec.searchKeyword}`;
  pcDesc.textContent = spec.description;

  if (compId === 'switch') {
    pcActions.classList.remove('hidden');
    pcActions.innerHTML = `<button id="btn-drawer-power" class="pc-switch-btn ${controlState.powerOn ? '' : 'is-off'}">🔌 ${controlState.powerOn ? '当前已通电 (ON) · 点击断开电源' : '当前已断电 (OFF) · 点击接通电源'}</button>`;
    document.getElementById('btn-drawer-power')?.addEventListener('click', togglePower);
  } else {
    pcActions.classList.add('hidden');
    pcActions.innerHTML = '';
  }

  // Render category filter pills for multi-pin components (> 4 pins)
  const allWires = flyingWires.getWiresForComponent(compId);
  const groupCounts = { power: 0, input: 0, output: 0 };
  for (const w of allWires) {
    groupCounts[classifyWireForComponent(w, compId)]++;
  }
  const availableGroups: { id: PinGroupFilter; label: string }[] = [
    { id: 'all', label: `全部 (${allWires.length}线)` }
  ];
  if (groupCounts.power > 0) availableGroups.push({ id: 'power', label: `电源/地线 (${groupCounts.power})` });
  if (groupCounts.input > 0) availableGroups.push({ id: 'input', label: `输入信号 (${groupCounts.input})` });
  if (groupCounts.output > 0) availableGroups.push({ id: 'output', label: `输出/驱动 (${groupCounts.output})` });

  if (spec.pins.length > 4 && availableGroups.length > 2) {
    pcFilters.classList.remove('hidden');
    pcFilters.innerHTML = availableGroups
      .map(
        (g) =>
          `<button class="pc-filter-btn ${selectedCompFilter === g.id ? 'active' : ''}" data-filter="${g.id}">${g.label}</button>`
      )
      .join('');
    pcFilters.querySelectorAll<HTMLButtonElement>('.pc-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedCompFilter = (btn.dataset.filter as PinGroupFilter) || 'all';
        lockedDrawerPinKey = null;
        hoveredDrawerPinKey = null;
        renderPinoutCardBody(compId);
        syncVisualHighlights();
      });
    });
  } else {
    pcFilters.classList.add('hidden');
    pcFilters.innerHTML = '';
  }

  // Filter table rows by active group when a specific category is selected
  const filteredWires = getFilteredComponentWires(compId, selectedCompFilter);
  const activePinNums = new Set<number>();
  for (const w of filteredWires) {
    if (w.spec.from.comp === compId) activePinNums.add(w.spec.from.pin);
    if (w.spec.to.comp === compId) activePinNums.add(w.spec.to.pin);
  }
  const allWiredPinNums = new Set<number>();
  for (const w of allWires) {
    if (w.spec.from.comp === compId) allWiredPinNums.add(w.spec.from.pin);
    if (w.spec.to.comp === compId) allWiredPinNums.add(w.spec.to.pin);
  }

  const displayPins =
    selectedCompFilter === 'all'
      ? spec.pins
      : spec.pins.filter((p) => activePinNums.has(p.num));

  // Clearing pcTbody detaches any hovered <tr> before mouseleave can fire -> clear transient drawer hover first!
  hoveredDrawerPinKey = null;
  pcTbody.innerHTML = '';
  for (const pin of displayPins) {
    const pKey = pinKey(compId, pin.num);
    const live = pin.getLiveState(controlState);
    const isWired = allWiredPinNums.has(pin.num);
    const tr = document.createElement('tr');
    if (!isWired) tr.classList.add('row-unused');
    if (lockedDrawerPinKey === pKey) tr.classList.add('row-locked');

    tr.innerHTML = `
      <td>${pin.num}</td>
      <td>${pin.name}</td>
      <td>${pin.role}</td>
      <td data-live-pin="${pKey}" class="${live.cssClass}">${live.text}</td>
    `;

    // Hovering a table row immediately isolates that pin's wire(s) & full 3D endpoint names!
    tr.addEventListener('mouseenter', () => {
      hoveredDrawerPinKey = pKey;
      syncVisualHighlights();
    });
    tr.addEventListener('mouseleave', () => {
      if (hoveredDrawerPinKey === pKey) {
        hoveredDrawerPinKey = null;
        syncVisualHighlights();
      }
    });
    // Clicking a table row toggles locking that single pin's wire(s) while keeping the drawer open
    tr.addEventListener('click', () => {
      lockedDrawerPinKey = lockedDrawerPinKey === pKey ? null : pKey;
      renderPinoutCardBody(compId);
      syncVisualHighlights();
    });

    pcTbody.appendChild(tr);
  }
}

// ============================================================================
// 7. Unified Selection & Hover State Machine
//    - Click Pin: locks ONLY that pin's wires & endpoint names
//    - Click Wire: locks ONLY that wire & its 2 endpoint names
//    - Click Component: opens Right Drawer (compact dots + filters + row link)
//    - Click Empty / Esc: clears all selections & closes panels
// ============================================================================
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2(-99, -99);

let selectedComponent: ComponentId | null = null;
let selectedCompFilter: PinGroupFilter = 'all';
let lockedDrawerPinKey: string | null = null;
let hoveredDrawerPinKey: string | null = null;

let selectedPinKey: string | null = null;
let selectedWireId: string | null = null;

let hoverBadgeComp: ComponentId | null = null;
let hoveredWireId: string | null = null;
let hoveredPinKey: string | null = null;
let activeHighlightedWireIds: Set<string> | null = null;

let pointerDownPos = { x: 0, y: 0 };
let isDraggingOrbit = false;
let lastPointerClient = { x: 0, y: 0 };
const pendingHover = new THREE.Vector2();
let hoverPending = false;

const allComponentHitMeshes: THREE.Object3D[] = [];
(Object.keys(componentsRig.components) as ComponentId[]).forEach((id) => {
  allComponentHitMeshes.push(...componentsRig.components[id].hitMeshes);
});

/** Single source of truth that synchronizes 3D highlights, thickened wires, 3D labels, and floating wire card */
function syncVisualHighlights() {
  // Always keep component badge highlight synced regardless of which branch returns early
  compBadgeEls.forEach((el, id) => {
    el.classList.toggle('highlighted', id === selectedComponent || id === hoverBadgeComp);
  });

  // 1) Highest transient priority: hovering a pin row in the right drawer OR hovering a 3D pin
  const activeSinglePin = hoveredDrawerPinKey ?? hoveredPinKey;
  if (activeSinglePin) {
    const isFrom3D = hoveredDrawerPinKey === null;
    clearPinCallouts();
    const wires = flyingWires.getWiresForPin(activeSinglePin);
    activeHighlightedWireIds = new Set(wires.map((w) => w.spec.id));
    renderPinInspectCard(activeSinglePin);
    if (isFrom3D) {
      wireCard.classList.remove('hidden');
      positionFloatingCard(wireCard, lastPointerClient.x, lastPointerClient.y, 354);
    } else {
      wireCard.classList.add('hidden');
    }
    return;
  }

  // 2) Hovering a 3D flying wire
  if (hoveredWireId) {
    clearPinCallouts();
    activeHighlightedWireIds = new Set([hoveredWireId]);
    const info = renderWireCardBody(hoveredWireId);
    if (info) {
      componentsRig.setPinHighlights(info.fromPin.key, [info.toPin.key]);
      wireCard.classList.remove('hidden');
      positionFloatingCard(wireCard, lastPointerClient.x, lastPointerClient.y, 354);
    }
    return;
  }

  // 3) Locked pin row inside an open component drawer
  if (selectedComponent && lockedDrawerPinKey) {
    clearPinCallouts();
    const wires = flyingWires.getWiresForPin(lockedDrawerPinKey);
    activeHighlightedWireIds = new Set(wires.map((w) => w.spec.id));
    renderPinInspectCard(lockedDrawerPinKey);
    wireCard.classList.add('hidden');
    return;
  }

  // 4) Locked 3D single pin (clicked a pin directly — NO component selection!)
  if (selectedPinKey) {
    componentsRig.setHoveredComponent(null);
    clearPinCallouts();
    const wires = flyingWires.getWiresForPin(selectedPinKey);
    activeHighlightedWireIds = new Set(wires.map((w) => w.spec.id));
    renderPinInspectCard(selectedPinKey);
    wireCard.classList.remove('hidden');
    return;
  }

  // 5) Locked 3D single wire (clicked a wire directly!)
  if (selectedWireId) {
    componentsRig.setHoveredComponent(null);
    clearPinCallouts();
    activeHighlightedWireIds = new Set([selectedWireId]);
    const info = renderWireCardBody(selectedWireId);
    if (info) {
      componentsRig.setPinHighlights(info.fromPin.key, [info.toPin.key]);
      wireCard.classList.remove('hidden');
    }
    return;
  }

  // 6) Locked 3D component (clicked a component body — Right Drawer open!)
  if (selectedComponent) {
    wireCard.classList.add('hidden');
    componentsRig.setHoveredComponent(selectedComponent);
    const spec = COMPONENT_SPECS[selectedComponent];
    const wires = getFilteredComponentWires(selectedComponent, selectedCompFilter);
    activeHighlightedWireIds = new Set(wires.map((w) => w.spec.id));

    const selfWiredPinNums = new Set<number>();
    const oppositePinMap = new Map<string, PinAnchor>();
    for (const w of wires) {
      if (w.fromPin.compId === selectedComponent) selfWiredPinNums.add(w.fromPin.pinNum);
      else oppositePinMap.set(w.fromPin.key, w.fromPin);
      if (w.toPin.compId === selectedComponent) selfWiredPinNums.add(w.toPin.pinNum);
      else oppositePinMap.set(w.toPin.key, w.toPin);
    }

    const oppositeKeys = Array.from(oppositePinMap.keys());
    componentsRig.setPinHighlights(null, oppositeKeys);

    const isMultiPinOverview = spec.pins.length > 4 && selectedCompFilter === 'all';
    clearEndpointBadges();

    if (isMultiPinOverview) {
      // Option 1 + Option 3: ultra-clean numbered dots on wired pins, ZERO overlapping text clutter!
      rebuildPinCallouts(selectedComponent, {
        compactDotsOnly: true,
        onlyPinNums: selfWiredPinNums
      });
    } else {
      // Few pins (<=4) OR specific filter group (2~6 wires): crisp full names on BOTH ends!
      rebuildPinCallouts(selectedComponent, {
        compactDotsOnly: false,
        onlyPinNums: selectedCompFilter === 'all' ? undefined : selfWiredPinNums
      });
      let idx = 0;
      oppositePinMap.forEach((anchor) => {
        const stagger = oppositeKeys.length > 4 ? (idx % 2 === 0 ? 0 : -18) : 0;
        addEndpointBadge(anchor, '连端', 'ep-b', stagger);
        idx++;
      });
    }

    compBadgeEls.forEach((el, id) => {
      el.classList.toggle('highlighted', id === selectedComponent || id === hoverBadgeComp);
    });
    return;
  }

  // 7) Idle state — nothing selected or hovered
  activeHighlightedWireIds = null;
  componentsRig.setHoveredComponent(null);
  componentsRig.setPinHighlights(null, []);
  clearPinCallouts();
  clearEndpointBadges();
  wireCard.classList.add('hidden');
  compBadgeEls.forEach((el, id) => {
    el.classList.toggle('highlighted', id === hoverBadgeComp);
  });
}

function clearAllSelections() {
  selectedComponent = null;
  selectedCompFilter = 'all';
  lockedDrawerPinKey = null;
  hoveredDrawerPinKey = null;
  selectedPinKey = null;
  selectedWireId = null;
  pinoutCard.classList.add('hidden');
  syncVisualHighlights();
}

function selectPin(pKey: string, clientX?: number, clientY?: number) {
  selectedComponent = null;
  selectedCompFilter = 'all';
  lockedDrawerPinKey = null;
  hoveredDrawerPinKey = null;
  selectedWireId = null;
  hoveredWireId = null;
  hoveredPinKey = null;
  pinoutCard.classList.add('hidden');

  selectedPinKey = pKey;
  syncVisualHighlights();
  if (clientX !== undefined && clientY !== undefined) {
    positionFloatingCard(wireCard, clientX, clientY, 354);
  }
}

function selectWire(wireId: string, clientX?: number, clientY?: number) {
  selectedComponent = null;
  selectedCompFilter = 'all';
  lockedDrawerPinKey = null;
  hoveredDrawerPinKey = null;
  selectedPinKey = null;
  hoveredWireId = null;
  hoveredPinKey = null;
  pinoutCard.classList.add('hidden');

  selectedWireId = wireId;
  syncVisualHighlights();
  if (clientX !== undefined && clientY !== undefined) {
    positionFloatingCard(wireCard, clientX, clientY, 354);
  }
}

function selectComponent(compId: ComponentId) {
  selectedPinKey = null;
  selectedWireId = null;
  hoveredWireId = null;
  hoveredPinKey = null;
  lockedDrawerPinKey = null;
  hoveredDrawerPinKey = null;
  selectedCompFilter = 'all';
  selectedComponent = compId;
  renderPinoutCardBody(compId);
  pinoutCard.classList.remove('hidden');
  syncVisualHighlights();
}

function pickSceneTarget(clientX: number, clientY: number) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNDC.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(pointerNDC, camera);

  const pin = raycaster.intersectObjects(componentsRig.pinHitMeshes, false)[0];
  const wire = raycaster.intersectObjects(flyingWires.hitMeshes, false)[0];
  const component = raycaster.intersectObjects(allComponentHitMeshes, false)[0];
  if (!pin && !wire && !component) return null;

  // Allow inspection through the shell while accounting for the solid chassis.
  raycaster.far = Math.max(pin?.distance ?? 0, wire?.distance ?? 0, component?.distance ?? 0);
  const chassisDistance = raycaster.intersectObjects(chassis.opaqueMeshes, false)[0]?.distance ?? Infinity;
  raycaster.far = Infinity;
  const bodyDistance = component?.distance ?? Infinity;

  // Keep generous pin hitboxes from stealing clicks through a component body.
  if (pin && pin.distance <= chassisDistance && pin.distance <= Math.min(wire?.distance ?? Infinity, bodyDistance) + 0.12) {
    return { kind: 'pin', key: pin.object.userData.pinKey as string } as const;
  }
  if (wire && wire.distance <= chassisDistance && wire.distance <= bodyDistance + 0.07) {
    return { kind: 'wire', key: wire.object.userData.wireId as string } as const;
  }
  return component && bodyDistance <= chassisDistance
    ? { kind: 'component', key: component.object.userData.componentId as ComponentId } as const
    : null;
}

function updateHover(clientX: number, clientY: number) {
  if (isDraggingOrbit) return;
  lastPointerClient = { x: clientX, y: clientY };
  const hit = pickSceneTarget(clientX, clientY);
  const nextPinKey = hit?.kind === 'pin' ? hit.key : null;
  const nextWireId = hit?.kind === 'wire' ? hit.key : null;
  const nextCompBadge = hit?.kind === 'component' ? hit.key : null;

  const changed =
    nextPinKey !== hoveredPinKey ||
    nextWireId !== hoveredWireId ||
    nextCompBadge !== hoverBadgeComp;

  hoveredPinKey = nextPinKey;
  hoveredWireId = nextWireId;
  hoverBadgeComp = nextCompBadge;

  if (changed) {
    syncVisualHighlights();
  } else if (hoveredPinKey || hoveredWireId) {
    positionFloatingCard(wireCard, clientX, clientY, 354);
  }

  // Cursor feedback
  if (hit) {
    renderer.domElement.style.cursor = 'pointer';
  } else if (chassis.isShellVisible() && !selectedComponent && !selectedPinKey && !selectedWireId) {
    const shellHits = raycaster.intersectObjects(chassis.shellHitMeshes, false);
    renderer.domElement.style.cursor = shellHits.length > 0 ? 'pointer' : 'grab';
  } else {
    renderer.domElement.style.cursor = 'grab';
  }
}

renderer.domElement.addEventListener('pointermove', (e) => {
  if (isDraggingOrbit) return;
  pendingHover.set(e.clientX, e.clientY);
  hoverPending = true;
});

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  hoverPending = false;
  pointerDownPos = { x: e.clientX, y: e.clientY };
  isDraggingOrbit = true;
});

renderer.domElement.addEventListener('pointerup', (e) => {
  isDraggingOrbit = false;
  if (e.button !== 0 || !e.isPrimary || Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) > 6) return;

  const hit = pickSceneTarget(e.clientX, e.clientY);
  if (hit) {
    if (hit.kind === 'pin') selectPin(hit.key, e.clientX, e.clientY);
    else if (hit.kind === 'wire') selectWire(hit.key, e.clientX, e.clientY);
    else selectComponent(hit.key);
    return;
  }

  // 4. Clicking anywhere else cancels any active selection (component, pin, or wire) and closes panels
  if (selectedComponent || selectedPinKey || selectedWireId) {
    clearAllSelections();
    return;
  }

  // 5. When nothing is selected, clicking the translucent car shell hides it
  if (chassis.isShellVisible()) {
    const shellHits = raycaster.intersectObjects(chassis.shellHitMeshes, false);
    if (shellHits.length > 0) {
      toggleShell(false);
    }
  }
});

renderer.domElement.addEventListener('pointercancel', () => { isDraggingOrbit = false; });
window.addEventListener('pointerup', () => { isDraggingOrbit = false; });
window.addEventListener('pointercancel', () => { isDraggingOrbit = false; });
window.addEventListener('blur', () => { isDraggingOrbit = false; });
renderer.domElement.addEventListener('contextmenu', () => { isDraggingOrbit = false; });
pcTbody.addEventListener('mouseleave', () => {
  if (hoveredDrawerPinKey !== null) {
    hoveredDrawerPinKey = null;
    syncVisualHighlights();
  }
});

renderer.domElement.addEventListener('pointerleave', (e) => {
  hoverPending = false;
  const next = e.relatedTarget;
  hoverBadgeComp = next instanceof HTMLButtonElement && next.classList.contains('comp-badge')
    ? next.dataset.component as ComponentId
    : null;
  hoveredWireId = null;
  hoveredPinKey = null;
  syncVisualHighlights();
});

// ============================================================================
// 8. 3D-to-2D Projection Helper & Main Animation Loop
// ============================================================================
const projTmp = new THREE.Vector3();
const projResult = { x: 0, y: 0, visible: false };

function projectToScreen(worldPos: THREE.Vector3): { x: number; y: number; visible: boolean } {
  projTmp.copy(worldPos).project(camera);
  projResult.visible = projTmp.z < 1 && projTmp.z > -1 && Math.abs(projTmp.x) <= 1 && Math.abs(projTmp.y) <= 1;
  projResult.x = (projTmp.x * 0.5 + 0.5) * window.innerWidth;
  projResult.y = (-projTmp.y * 0.5 + 0.5) * window.innerHeight;
  return projResult;
}

const clock = new THREE.Clock();
const radiansPerSecondToRpm = 60 / (2 * Math.PI);
let lastLeftRpm = 0;
let lastRightRpm = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.elapsedTime;
  if (controlState.powerOn && controlState.indicator !== null) {
    const phase = Math.floor((performance.now() - blinkStartedAt) / (TURN_BLINK_HALF_PERIOD * 1000));
    const blinkOn = phase % 2 === 0;
    if (blinkOn !== controlState.blinkOn) {
      controlState = { ...controlState, blinkOn };
      syncLampOutputs();
      refreshLampInspectorReadings();
    }
  }

  controls.update();
  const aboveStage = camera.position.y >= 0;
  if (grid.visible !== aboveStage) grid.visible = stageOutline.visible = aboveStage;

  const driveDir = getDriveDir(controlState);
  const steerDir = getSteerDir(controlState);

  // Update car mechanical parts (wheels spin in place, front wheels steer, car stays stationary)
  const { wheelAngularVel, steerAngle, leftRearAngularVel, rightRearAngularVel } = chassis.updateMechanics(dt, driveDir, steerDir);
  if (!differentialTelemetry.hidden) {
    const leftRpm = Math.round(leftRearAngularVel * radiansPerSecondToRpm);
    const rightRpm = Math.round(rightRearAngularVel * radiansPerSecondToRpm);
    if (leftRpm !== lastLeftRpm || rightRpm !== lastRightRpm) {
      rearSpeedEl.textContent = `左 ${leftRpm} · 右 ${rightRpm} rpm`;
      lastLeftRpm = leftRpm;
      lastRightRpm = rightRpm;
    }
  }

  // Update 3D components (motor shafts, rotation direction arrows, RF waves, switch slider, LEDs)
  componentsRig.updateAnimations(dt, elapsed, controlState.powerOn, driveDir, steerDir, wheelAngularVel, steerAngle);

  // Update overhead & underside flying wires (non-glowing clean thickening on selection/hover)
  flyingWires.updateFlow(dt, controlState, activeHighlightedWireIds, focusedWireCategory);

  renderer.render(scene, camera);
  if (hoverPending) {
    hoverPending = false;
    updateHover(pendingHover.x, pendingHover.y);
  }

  // Update 3D projected component badges (dim unrelated badges when focusing a component, wire, or pin)
  const isFocusingWireOrPin =
    hoveredWireId !== null ||
    hoveredPinKey !== null ||
    hoveredDrawerPinKey !== null ||
    lockedDrawerPinKey !== null ||
    selectedWireId !== null ||
    selectedPinKey !== null;
  compBadgeEls.forEach((el, id) => {
    if ((!showComponentBadges || !aboveStage || !overviewBadges[id]) && id !== selectedComponent && id !== hoverBadgeComp) {
      if (!el.hidden) el.hidden = true;
      return;
    }
    const p = projectToScreen(componentsRig.components[id].labelAnchor);
    if (el.hidden === p.visible) el.hidden = !p.visible;
    if (!p.visible) return;
    const dimBadge =
      isFocusingWireOrPin || (selectedComponent !== null && id !== selectedComponent);
    const nextOp = dimBadge && id !== selectedComponent && id !== hoverBadgeComp ? '0.25' : '1';
    if (el.style.opacity !== nextOp) el.style.opacity = nextOp;
    const position = `${Math.round(p.x)}px ${Math.round(p.y)}px`;
    if (el.style.translate !== position) el.style.translate = position;
  });

  // Update 3D projected endpoint name badges (compositor-only translate + hidden toggle, zero layout thrash!)
  for (const item of activeEndpointBadges) {
    const p = projectToScreen(item.anchor.tipWorld);
    if (item.el.hidden === p.visible) item.el.hidden = !p.visible;
    if (p.visible) {
      const pos = `${Math.round(p.x)}px ${Math.round(p.y + item.offsetY)}px`;
      if (item.el.style.translate !== pos) item.el.style.translate = pos;
    }
  }

  // Update 3D projected pin callouts (use .hidden instead of style.display='block' to preserve .compact-dot flex centering!)
  for (const item of activePinCallouts) {
    const p = projectToScreen(item.anchor.tipWorld);
    if (item.el.hidden === p.visible) item.el.hidden = !p.visible;
    if (p.visible) {
      const pos = `${Math.round(p.x)}px ${Math.round(p.y + item.offsetY)}px`;
      if (item.el.style.translate !== pos) item.el.style.translate = pos;
    }
  }

  // Update floating motor rotation direction tags
  if (showComponentBadges && driveDir !== 0) {
    const dp = projectToScreen(componentsRig.getDriveMotorTagPos());
    if (driveMotorTagEl.hidden === dp.visible) driveMotorTagEl.hidden = !dp.visible;
    if (dp.visible) {
      const cls = driveDir === 1 ? 'motor-tag fwd' : 'motor-tag rev';
      const txt = driveDir === 1 ? '↻ 驱动电机正转 (前进)' : '↺ 驱动电机反转 (后退)';
      if (driveMotorTagEl.className !== cls) driveMotorTagEl.className = cls;
      if (driveMotorTagEl.textContent !== txt) driveMotorTagEl.textContent = txt;
      const pos = `${Math.round(dp.x)}px ${Math.round(dp.y)}px`;
      if (driveMotorTagEl.style.translate !== pos) driveMotorTagEl.style.translate = pos;
    }
  } else if (!driveMotorTagEl.hidden) {
    driveMotorTagEl.hidden = true;
  }

  if (showComponentBadges && steerDir !== 0) {
    const sp = projectToScreen(componentsRig.getSteerMotorTagPos());
    if (steerMotorTagEl.hidden === sp.visible) steerMotorTagEl.hidden = !sp.visible;
    if (sp.visible) {
      const txt = steerDir === -1 ? '↺ 转向电机左转 (CCW)' : '↻ 转向电机右转 (CW)';
      if (steerMotorTagEl.textContent !== txt) steerMotorTagEl.textContent = txt;
      const pos = `${Math.round(sp.x)}px ${Math.round(sp.y)}px`;
      if (steerMotorTagEl.style.translate !== pos) steerMotorTagEl.style.translate = pos;
    }
  } else if (!steerMotorTagEl.hidden) {
    steerMotorTagEl.hidden = true;
  }
}

window.addEventListener('resize', resizeScene);
const headerObserver = new ResizeObserver(resizeScene);
headerObserver.observe(header);
headerObserver.observe(controlPad);
resizeScene();
animate();
