import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import './style.css';
import {
  COMPONENT_SPECS,
  ComponentId,
  ControlState,
  getDriveDir,
  getSteerDir
} from './circuit/circuitData';
import { createCarChassis } from './scene/carChassis';
import { createElectronicComponents, PinAnchor, pinKey } from './scene/components3d';
import { createFlyingWires, WireEndpointInfo } from './scene/flyingWires';
import { initSchematicModal } from './ui/schematicModal';

// ============================================================================
// 1. Scene, Camera, Renderer, Lighting
// ============================================================================
const container = document.getElementById('canvas-container')!;
const labelsLayer = document.getElementById('labels-layer')!;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x090d16, 0.022);

const camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.1, 120);
const DEFAULT_CAM_POS = new THREE.Vector3(6.8, 7.6, 11.4);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0.0, 1.9, 0.0);
camera.position.copy(DEFAULT_CAM_POS);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.18;
container.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.target.copy(DEFAULT_CAM_TARGET);
controls.minDistance = 4.5;
controls.maxDistance = 26;
controls.maxPolarAngle = Math.PI * 0.78; // Allow orbiting below chassis to inspect underside GND wires

// Studio 3-point + hemisphere lighting
const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.85);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xffffff, 1.55);
keyLight.position.set(9, 15, 10);
keyLight.castShadow = true;
keyLight.shadow.mapSize.width = 2048;
keyLight.shadow.mapSize.height = 2048;
keyLight.shadow.camera.near = 2;
keyLight.shadow.camera.far = 36;
keyLight.shadow.camera.left = -9;
keyLight.shadow.camera.right = 9;
keyLight.shadow.camera.top = 9;
keyLight.shadow.camera.bottom = -9;
keyLight.shadow.bias = -0.0005;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0x7dd3fc, 0.72);
fillLight.position.set(-10, 8, -8);
scene.add(fillLight);

const rimLight = new THREE.PointLight(0x38bdf8, 0.9, 25);
rimLight.position.set(0, 7.5, -5);
scene.add(rimLight);

// Lab floor grid + soft shadow receiver (FrontSide only so looking from underneath is unobstructed!)
const floorGeo = new THREE.CircleGeometry(24, 64);
const floorMat = new THREE.MeshStandardMaterial({
  color: 0x0b1220,
  roughness: 0.9,
  metalness: 0.1,
  side: THREE.FrontSide
});
const floor = new THREE.Mesh(floorGeo, floorMat);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const grid = new THREE.GridHelper(28, 28, 0x1e3a5f, 0x132036);
grid.position.y = 0.005;
scene.add(grid);

// Subtle front/rear orientation markers on the studio floor
function createFloorDirectionArrow(x: number, text: string, color: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(0,0,0,0)';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = color;
  ctx.font = 'bold 28px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 32);
  const tex = new THREE.CanvasTexture(canvas);
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(3.2, 0.8),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.set(x, 0.02, 4.35);
  scene.add(plane);
}
createFloorDirectionArrow(4.5, '车头 FRONT ▶', '#38bdf8');
createFloorDirectionArrow(-4.5, '◀ 车尾 REAR', '#94a3b8');

// ============================================================================
// 2. Build RC Car Chassis, Electronic Components & Non-Crossing Flying Wires
// ============================================================================
const chassis = createCarChassis();
scene.add(chassis.root);

const componentsRig = createElectronicComponents();
scene.add(componentsRig.root);

const flyingWires = createFlyingWires(componentsRig.pinRegistry);
scene.add(flyingWires.root);

const audit = flyingWires.getCrossingAudit();
console.info(`[FlyingWires] Routed ${audit.totalWires} overhead wires, same-layer crossings: ${audit.sameLayerCrossings}`);

// ============================================================================
// 3. Control State (WASD + Power Switch)
// ============================================================================
const controlState: ControlState = {
  powerOn: true,
  w: false,
  s: false,
  a: false,
  d: false
};

const keyButtons: Record<'w' | 'a' | 's' | 'd', HTMLButtonElement> = {
  w: document.getElementById('key-w') as HTMLButtonElement,
  a: document.getElementById('key-a') as HTMLButtonElement,
  s: document.getElementById('key-s') as HTMLButtonElement,
  d: document.getElementById('key-d') as HTMLButtonElement
};
const latchCheckbox = document.getElementById('chk-latch') as HTMLInputElement;

function syncKeycapUI() {
  (['w', 'a', 's', 'd'] as const).forEach((k) => {
    keyButtons[k].classList.toggle('pressed', controlState[k]);
  });
  updateTelemetryUI();
  if (selectedComponent) {
    renderPinoutCardBody(selectedComponent);
  }
  schematicCtrl.updateLiveState(controlState);
  syncVisualHighlights();
}

function setKeyState(key: 'w' | 'a' | 's' | 'd', pressed: boolean) {
  if (controlState[key] === pressed) return;
  controlState[key] = pressed;
  syncKeycapUI();
}

// Keyboard listeners (W/A/S/D + Arrow keys)
const KEY_MAP: Record<string, 'w' | 'a' | 's' | 'd'> = {
  KeyW: 'w',
  ArrowUp: 'w',
  KeyS: 's',
  ArrowDown: 's',
  KeyA: 'a',
  ArrowLeft: 'a',
  KeyD: 'd',
  ArrowRight: 'd'
};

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
    clearAllSelections();
    return;
  }
  const mapped = KEY_MAP[e.code];
  if (!mapped) return;
  if (e.repeat) return;
  e.preventDefault();
  if (latchCheckbox.checked) {
    // Latch toggle mode: tap toggles the key, mutually exclusive for W/S and A/D
    const next = !controlState[mapped];
    if (next) {
      if (mapped === 'w') controlState.s = false;
      if (mapped === 's') controlState.w = false;
      if (mapped === 'a') controlState.d = false;
      if (mapped === 'd') controlState.a = false;
    }
    controlState[mapped] = next;
    syncKeycapUI();
  } else {
    setKeyState(mapped, true);
  }
});

window.addEventListener('keyup', (e) => {
  const mapped = KEY_MAP[e.code];
  if (!mapped) return;
  if (latchCheckbox.checked) return;
  setKeyState(mapped, false);
});

window.addEventListener('blur', () => {
  if (!latchCheckbox.checked) {
    controlState.w = false;
    controlState.a = false;
    controlState.s = false;
    controlState.d = false;
    syncKeycapUI();
  }
});

// Mouse / touch interaction on on-screen WASD keycaps
(['w', 'a', 's', 'd'] as const).forEach((k) => {
  const btn = keyButtons[k];
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (latchCheckbox.checked) {
      const next = !controlState[k];
      if (next) {
        if (k === 'w') controlState.s = false;
        if (k === 's') controlState.w = false;
        if (k === 'a') controlState.d = false;
        if (k === 'd') controlState.a = false;
      }
      controlState[k] = next;
      syncKeycapUI();
    } else {
      btn.setPointerCapture(e.pointerId);
      setKeyState(k, true);
    }
  });

  const release = () => {
    if (!latchCheckbox.checked) {
      setKeyState(k, false);
    }
  };
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
});

latchCheckbox.addEventListener('change', () => {
  if (!latchCheckbox.checked) {
    controlState.w = false;
    controlState.a = false;
    controlState.s = false;
    controlState.d = false;
    syncKeycapUI();
  }
});

// ============================================================================
// 4. Header Buttons (Power, Shell, Labels, Reset Camera)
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
const btnResetCam = document.getElementById('btn-reset-cam') as HTMLButtonElement;

let showComponentBadges = true;

function togglePower() {
  controlState.powerOn = !controlState.powerOn;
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
  btnShell.classList.toggle('active', !next);
  shellHintEl.style.display = next ? 'block' : 'none';
}

btnPower.addEventListener('click', togglePower);
btnShell.addEventListener('click', () => toggleShell());
btnLabels.addEventListener('click', () => {
  showComponentBadges = !showComponentBadges;
  btnLabels.classList.toggle('active', showComponentBadges);
  labelsStatusText.textContent = showComponentBadges ? '开启' : '隐藏';
});
btnResetCam.addEventListener('click', () => {
  camera.position.copy(DEFAULT_CAM_POS);
  controls.target.copy(DEFAULT_CAM_TARGET);
  controls.update();
});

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
    if (chassis.isShellVisible()) toggleShell(false);
    const anchor = componentsRig.components[id].labelAnchor;
    controls.target.set(anchor.x, Math.max(1.2, anchor.y - 0.5), anchor.z);
    controls.update();
    selectComponent(id);
  });
  bomTbody.appendChild(tr);
});

// Initialize interactive 2D circuit schematic switch & modal
const schematicCtrl = initSchematicModal(
  (compId) => {
    if (chassis.isShellVisible()) toggleShell(false);
    const anchor = componentsRig.components[compId].labelAnchor;
    controls.target.set(anchor.x, Math.max(1.2, anchor.y - 0.5), anchor.z);
    controls.update();
    selectComponent(compId);
  },
  (open) => {
    btnSchematic.classList.toggle('active', open);
    schematicStatusText.textContent = open ? '已打开' : '关闭';
  }
);
schematicCtrl.updateLiveState(controlState);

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
const signalFlowEl = document.getElementById('signal-flow-text')!;

function updateTelemetryUI() {
  if (!controlState.powerOn) {
    stateDriveEl.textContent = '已断电';
    stateDriveEl.className = 't-val off';
    stateSteerEl.textContent = '已断电';
    stateSteerEl.className = 't-val off';
    stateLogicEl.textContent = '0V (SW1 断开)';
    stateLogicEl.className = 't-val off';
    signalFlowEl.textContent = '电源总开关 SW1 处于 OFF 状态：电池主干路已断开，无电流与控制信号传输。点击开关或右上角按钮恢复通电。';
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
    signalFlowEl.textContent = '通电待机：7.4V → KCD1 船型开关 → C1/LM7805/C2 稳压滤波输出 +5V 给 YK04、STC8G1K08 与 L293D；GND 走底盘下方（L293D 功率地独立直回 BAT-）。按下 W/A/S/D 演示控制与电流流向。';
  } else {
    signalFlowEl.textContent = chains.join(' ｜ ');
  }
}

updateTelemetryUI();

// ============================================================================
// 6. 3D Projected Labels, Pin Callouts & Floating Pinout Inspector Card
// ============================================================================
const compBadgeEls = new Map<ComponentId, HTMLDivElement>();
(Object.keys(COMPONENT_SPECS) as ComponentId[]).forEach((id) => {
  const spec = COMPONENT_SPECS[id];
  const el = document.createElement('div');
  el.className = 'comp-badge';
  el.innerHTML = `${spec.shortLabel}<span class="badge-sub">${spec.pins.length}P</span>`;
  labelsLayer.appendChild(el);
  compBadgeEls.set(id, el);
});

const shellHintEl = document.createElement('div');
shellHintEl.className = 'shell-hint-tag';
shellHintEl.textContent = '半透明车壳 · 点击可隐藏';
labelsLayer.appendChild(shellHintEl);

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
    info.spec.plane === 'below'
      ? '⬇ 底盘下方 GND 线'
      : info.spec.kind === 'current'
        ? '⚡ 上方电源/驱动线'
        : '📡 上方控制信号线';

  const flow = info.spec.getFlow(controlState);
  let flowText = '⏸ 当前待机 / 无电流或信号通过';
  let flowColor = '#94a3b8';
  if (flow.direction === 1) {
    flowText =
      info.spec.kind === 'current'
        ? '⬇ 当前电流方向：端点 A ━━▶ 端点 B'
        : '⬇ 当前控制信号：端点 A ━━▶ 端点 B';
    flowColor = '#fde047';
  } else if (flow.direction === -1) {
    flowText = '⬆ 当前电流方向（反向）：端点 B ━━▶ 端点 A';
    flowColor = '#fda4af';
  }

  wcBody.innerHTML = `
    <div class="wc-ep ep-a">
      <span class="wc-ep-tag">端点 A</span>
      <div>
        <div class="wc-ep-name">${compA.shortLabel} · #${info.spec.from.pin} ${pinA?.name ?? ''}</div>
        <div class="wc-ep-role">${pinA?.role ?? ''}</div>
      </div>
    </div>
    <div class="wc-flow" style="color:${flowColor}">${flowText}</div>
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
        <div class="wc-ep-name">#${anchor.pinNum} ${anchor.pinName} <span class="${live?.cssClass ?? ''}">(${live?.text ?? ''})</span></div>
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
  if (w.spec.category === 'gnd' || w.spec.category === 'vbat' || w.spec.category === 'v5') {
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
      <td class="${live.cssClass}">${live.text}</td>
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

const allComponentHitMeshes: THREE.Object3D[] = [];
(Object.keys(componentsRig.components) as ComponentId[]).forEach((id) => {
  allComponentHitMeshes.push(...componentsRig.components[id].hitMeshes);
});

/** Single source of truth that synchronizes 3D highlights, thickened wires, 3D labels, and floating wire card */
function syncVisualHighlights() {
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

function updateHover(clientX: number, clientY: number) {
  if (isDraggingOrbit) return;
  lastPointerClient = { x: clientX, y: clientY };
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(pointerNDC, camera);
  const pinHits = raycaster.intersectObjects(componentsRig.pinHitMeshes, false);
  const wireHits = raycaster.intersectObjects(flyingWires.hitMeshes, false);
  const compHits = raycaster.intersectObjects(allComponentHitMeshes, false);

  const pinDist = pinHits.length > 0 ? pinHits[0].distance : Infinity;
  const wireDist = wireHits.length > 0 ? wireHits[0].distance : Infinity;
  const compDist = compHits.length > 0 ? compHits[0].distance : Infinity;

  let nextPinKey: string | null = null;
  let nextWireId: string | null = null;
  let nextCompBadge: ComponentId | null = null;

  if (pinHits.length > 0 && pinDist <= wireDist + 0.35) {
    nextPinKey = (pinHits[0].object.userData.pinKey as string) || null;
  } else if (wireHits.length > 0 && wireDist <= compDist + 0.12) {
    nextWireId = (wireHits[0].object.userData.wireId as string) || null;
  } else if (compHits.length > 0) {
    nextCompBadge = (compHits[0].object.userData.componentId as ComponentId) || null;
  }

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
  if (hoveredPinKey || hoveredWireId) {
    renderer.domElement.style.cursor = 'pointer';
  } else if (hoverBadgeComp) {
    renderer.domElement.style.cursor = 'pointer';
  } else if (chassis.isShellVisible() && !selectedComponent && !selectedPinKey && !selectedWireId) {
    const shellHits = raycaster.intersectObjects(chassis.shellHitMeshes, false);
    renderer.domElement.style.cursor = shellHits.length > 0 ? 'pointer' : 'grab';
  } else {
    renderer.domElement.style.cursor = 'grab';
  }
}

renderer.domElement.addEventListener('pointermove', (e) => {
  updateHover(e.clientX, e.clientY);
});

renderer.domElement.addEventListener('pointerdown', (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY };
  isDraggingOrbit = true;
});

renderer.domElement.addEventListener('pointerup', (e) => {
  isDraggingOrbit = false;
  const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  if (dist > 6) return; // Camera orbit drag, not a click

  const rect = renderer.domElement.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);

  const pinHits = raycaster.intersectObjects(componentsRig.pinHitMeshes, false);
  const wireHits = raycaster.intersectObjects(flyingWires.hitMeshes, false);
  const compHits = raycaster.intersectObjects(allComponentHitMeshes, false);

  const pinDist = pinHits.length > 0 ? pinHits[0].distance : Infinity;
  const wireDist = wireHits.length > 0 ? wireHits[0].distance : Infinity;
  const compDist = compHits.length > 0 ? compHits[0].distance : Infinity;

  // 1. Clicking a specific pin locks ONLY that pin's wires & endpoint names
  if (pinHits.length > 0 && pinDist <= wireDist + 0.35 && pinDist <= compDist + 0.35) {
    const pk = pinHits[0].object.userData.pinKey as string;
    if (pk) {
      selectPin(pk, e.clientX, e.clientY);
      return;
    }
  }

  // 2. Clicking a specific flying wire locks ONLY that wire & its 2 endpoint names!
  if (wireHits.length > 0 && wireDist <= compDist + 0.12) {
    const wid = wireHits[0].object.userData.wireId as string;
    if (wid) {
      selectWire(wid, e.clientX, e.clientY);
      return;
    }
  }

  // 3. Clicking a component body selects that component and slides open the right drawer
  if (compHits.length > 0) {
    const clickedCompId = (compHits[0].object.userData.componentId as ComponentId) || null;
    if (clickedCompId) {
      selectComponent(clickedCompId);
      return;
    }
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

renderer.domElement.addEventListener('pointerleave', () => {
  hoverBadgeComp = null;
  hoveredWireId = null;
  hoveredPinKey = null;
  syncVisualHighlights();
});

// ============================================================================
// 8. 3D-to-2D Projection Helper & Main Animation Loop
// ============================================================================
const projTmp = new THREE.Vector3();

function projectToScreen(worldPos: THREE.Vector3): { x: number; y: number; visible: boolean } {
  projTmp.copy(worldPos).project(camera);
  const visible = projTmp.z < 1 && projTmp.z > -1;
  return {
    x: (projTmp.x * 0.5 + 0.5) * window.innerWidth,
    y: (-projTmp.y * 0.5 + 0.5) * window.innerHeight,
    visible
  };
}

const clock = new THREE.Clock();
const SHELL_HINT_POS = new THREE.Vector3(-0.9, 4.45, 0);

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.elapsedTime;

  controls.update();

  const driveDir = getDriveDir(controlState);
  const steerDir = getSteerDir(controlState);

  // Update car mechanical parts (wheels spin in place, front wheels steer, car stays stationary)
  const { wheelAngularVel } = chassis.updateMechanics(dt, driveDir, steerDir);

  // Update 3D components (motor shafts, rotation direction arrows, RF waves, switch slider, LEDs)
  componentsRig.updateAnimations(dt, elapsed, controlState.powerOn, driveDir, steerDir, wheelAngularVel);

  // Update overhead & underside flying wires (non-glowing clean thickening on selection/hover)
  flyingWires.updateFlow(dt, controlState, activeHighlightedWireIds);

  renderer.render(scene, camera);

  // Update 3D projected component badges (dim unrelated badges when focusing a component, wire, or pin)
  const isFocusingWireOrPin =
    hoveredWireId !== null ||
    hoveredPinKey !== null ||
    hoveredDrawerPinKey !== null ||
    lockedDrawerPinKey !== null ||
    selectedWireId !== null ||
    selectedPinKey !== null;
  compBadgeEls.forEach((el, id) => {
    if (!showComponentBadges && id !== selectedComponent && id !== hoverBadgeComp) {
      el.style.display = 'none';
      return;
    }
    const p = projectToScreen(componentsRig.components[id].labelAnchor);
    if (!p.visible) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    const dimBadge =
      isFocusingWireOrPin || (selectedComponent !== null && id !== selectedComponent);
    el.style.opacity = dimBadge ? '0.32' : '1';
    el.style.left = `${p.x}px`;
    el.style.top = `${p.y}px`;
  });

  // Update 3D projected endpoint name badges for currently hovered wire or pin
  for (const item of activeEndpointBadges) {
    const p = projectToScreen(item.anchor.tipWorld);
    item.el.style.display = p.visible ? 'flex' : 'none';
    if (p.visible) {
      item.el.style.left = `${p.x}px`;
      item.el.style.top = `${p.y + item.offsetY}px`;
    }
  }

  // Update shell hint badge
  if (chassis.isShellVisible()) {
    const sp = projectToScreen(SHELL_HINT_POS);
    shellHintEl.style.display = sp.visible ? 'block' : 'none';
    if (sp.visible) {
      shellHintEl.style.left = `${sp.x}px`;
      shellHintEl.style.top = `${sp.y}px`;
    }
  }

  // Update 3D projected pin callouts for currently hovered component
  for (const item of activePinCallouts) {
    const p = projectToScreen(item.anchor.tipWorld);
    if (!p.visible) {
      item.el.style.display = 'none';
      continue;
    }
    item.el.style.display = 'block';
    item.el.style.left = `${p.x}px`;
    item.el.style.top = `${p.y + item.offsetY}px`;
  }

  // Update floating motor rotation direction tags
  if (driveDir !== 0) {
    const dp = projectToScreen(componentsRig.getDriveMotorTagPos());
    driveMotorTagEl.style.display = dp.visible ? 'block' : 'none';
    driveMotorTagEl.className = driveDir === 1 ? 'motor-tag fwd' : 'motor-tag rev';
    driveMotorTagEl.textContent = driveDir === 1 ? '↻ 驱动电机正转 (前进)' : '↺ 驱动电机反转 (后退)';
    if (dp.visible) {
      driveMotorTagEl.style.left = `${dp.x}px`;
      driveMotorTagEl.style.top = `${dp.y}px`;
    }
  } else {
    driveMotorTagEl.style.display = 'none';
  }

  if (steerDir !== 0) {
    const sp = projectToScreen(componentsRig.getSteerMotorTagPos());
    steerMotorTagEl.style.display = sp.visible ? 'block' : 'none';
    steerMotorTagEl.textContent = steerDir === -1 ? '↺ 转向电机左转 (CCW)' : '↻ 转向电机右转 (CW)';
    if (sp.visible) {
      steerMotorTagEl.style.left = `${sp.x}px`;
      steerMotorTagEl.style.top = `${sp.y}px`;
    }
  } else {
    steerMotorTagEl.style.display = 'none';
  }
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

animate();
