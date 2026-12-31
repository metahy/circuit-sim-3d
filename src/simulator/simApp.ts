import * as THREE from 'three';
import './simStyle.css';
import { BuzzerAudioEngine, type BuzzerTone } from './audioBuzzer';
import {
  BREADBOARD_TOP_Y,
  findBreadboardAtXZ,
  findNearestBoardHole,
  getOccupiedBreadboardHoles,
  HOLE_SNAP_RADIUS,
  resolveComponentBaseY
} from './breadboard';
import {
  CATEGORY_META,
  getCatalogItem,
  getPinWorldXZ,
  getSwitchPositionLabel,
  LAYER_HEIGHT,
  MAX_COMPONENT_ELEVATION,
  PITCH,
  rotateGridOffset,
  WORKBENCH_HALF_D,
  WORKBENCH_HALF_W
} from './catalog';
import {
  computeComponentInspectTrace,
  computeWireInspectTrace,
  InspectTraceResult
} from './circuitTrace';
import { isPointInDeckWireNotch } from './deckWireNotches';
import {
  AXLE_HUB_LOCAL_Y,
  CHASSIS_DECK_SURFACE_Y,
  clampCarrierSizeWorld,
  findAxleGearMeshPoint,
  findAxleMotorSnap,
  findExternalGearMeshSnap,
  findMotorDirectDriveSnap,
  getAxleWorldLength,
  getCarrierDimensions,
  getChassisLayout,
  getChassisRunningGear,
  getGearBaseYAtHub,
  getGearHubLocalY,
  getGearTeeth,
  getMechanicalBaseYAtHub,
  getMechanicalHubY,
  getMotorPinionTeeth,
  isMechanicalJointSeated,
  isPointOnChassisSolid,
  WHEEL_HUB_Y
} from './drivetrain';
import { connectMechanicalJoint, getMechanicalAssembly, settleReleasedAssemblies } from './mechanicalAssembly';
import { MeasurementTools } from './measurementTools';
import { createMcuEditorDrawer } from './mcuEditor';
import type { McuCompileSuccess } from './mcuEngine';
import { CircuitMNASolver } from './mnaSolver';
import { SIM_PRESETS } from './presets';
import {
  cloneSnapshot,
  getMaxUidSuffix,
  loadAutosave,
  parseAndValidateProject,
  saveAutosave,
  serializeProject
} from './projectStorage';
import { SimulatorScene3D } from './simScene';
import { ViewOrientationGizmo } from './viewGizmo';
import { getCompFootprintXZ, getNewPlacementError, isWithinWorkbench } from './workbench';
import {
  endpointsEqual,
  PlacementAidState,
  PlacementAlignGuide,
  SceneRenderState,
  SimComponentInstance,
  SimFrameResult,
  SimProjectSnapshot,
  SimWireInstance,
  StudioTheme,
  WireEndpoint,
  WirePaletteItem
} from './types';
import {
  createAlertStackUpdater,
  formatCurrent,
  hidePaletteTooltip,
  renderInspectorPanel,
  renderPalettePanel,
  setPaletteTooltipSuppressed,
  updateInspectorLiveNumbers
} from './uiPanels';

// ============================================================================
// 1. Explicit Finite State Machine (Eliminates Overlapping Boolean Flags!)
// ============================================================================
type ResolvedTarget = {
  endpoint: WireEndpoint;
  worldPos: THREE.Vector3;
  labelBody: string;
  busTargets: { board: SimComponentInstance; holeId: string }[];
  occupiedKeys: Set<string>;
  blockedReason: string | null;
};

type CarrierRiderSnapshot = {
  component: SimComponentInstance;
  origX: number;
  origY: number;
  origZ: number;
  origRotQuarter: number;
};

type InteractionState =
  | { kind: 'inspect' }
  | { kind: 'play' }
  | { kind: 'edit-idle' }
  | { kind: 'wire-focus'; wireUid: string }
  | {
      kind: 'dragging-comp';
      compUid: string;
      isCarrierMove: boolean;
      isAssemblyMove: boolean;
      mechanicalMateUid: string | null;
      carrierRiders: CarrierRiderSnapshot[];
      carrierRiderUidSet: Set<string>;
      origX: number;
      origY: number;
      origZ: number;
      origRotQuarter: number;
      origMotorSnapLift?: number;
      liftedOrigY: Map<string, number>;
      dragBaseY: number;
      dragProjectionY: number;
      localGrabY: number;
      grabOffset: { x: number; z: number };
      shiftAxisLock: 'x' | 'z' | null;
      shiftAnchor: { x: number; z: number } | null;
      downTime: number;
      holdRevealed: boolean;
      beforeMove: SimProjectSnapshot | null;
      geometryDirty: boolean;
      hasConflict: boolean;
      isOverHoleless: boolean;
    }
  | {
      kind: 'wiring';
      color: number;
      label: string;
      start: { endpoint: WireEndpoint; worldPos: THREE.Vector3 } | null;
    }
  | {
      kind: 'replugging';
      wireUid: string;
      movingEnd: 'from' | 'to';
      fixedEndpoint: WireEndpoint;
      fixedWorldPos: THREE.Vector3;
      originalEndpoint: WireEndpoint;
      color: number;
      dragStarted: boolean;
      returnToWireFocus: boolean;
    };

let state: InteractionState = { kind: 'edit-idle' };
let topOrbitDrag: {
  pointerId: number;
  x: number;
  y: number;
  radiansPerPixel: number;
  pitchSign: -1 | 0 | 1;
} | null = null;
let carrierPress: { uid: string; pointerId: number; startedAt: number } | null = null;
let carrierClick: { uid: string; pointerType: string; x: number; y: number; endedAt: number } | null = null;

function clearCarrierDragGesture() {
  carrierPress = null;
  carrierClick = null;
}

// Circuit Document & Undo/Redo History
let components: SimComponentInstance[] = [];
let wires: SimWireInstance[] = [];
let wireTargetOccupancy: {
  interaction: InteractionState;
  occupied: Map<string, string>;
  occupiedKeys: Set<string>;
} | null = null;
const undoStack: SimProjectSnapshot[] = [];
const redoStack: SimProjectSnapshot[] = [];
let autosaveTimer: number | null = null;
let pendingAutosave: SimProjectSnapshot | null = null;
let suppressAutosave = false;
let projectReader: FileReader | null = null;

// Momentary controls shared by the canvas and inspector.
let activeCanvasButton: { component: SimComponentInstance; previous: boolean | undefined } | null = null;
let activeInspectorButton: { component: SimComponentInstance; previous: boolean | undefined } | null = null;
let activeCanvasDial: { compUid: string; startX: number; startPct: number; moved: boolean } | null = null;
let activeRfHold: { component: SimComponentInstance; channel: number; wasHigh: boolean; fromCanvas: boolean } | null = null;
let canvasControlPointerId: number | null = null;

// Simulation & View Toggles
let running = false;
let thermalMode = false;
let xrayMode = false;
let altPeekActive = false;
let studioTheme: StudioTheme = 'dark';
let activeWorkLayer = 0; // 0 = Layer 1 (0), 1 = Layer 2 (1.6), 2 = Layer 3 (3.2)
let userLeftCollapsed = false;
let userRightCollapsed = false;

// Selection & Ephemeral Hover State
let selectedCompUid: string | null = null;
let assemblyMoveUid: string | null = null;
let selectedWireUid: string | null = null;
let wireTraceMode: 'single' | 'net' = 'net';
let activeInspectTrace: InspectTraceResult | null = null;
let hoveredCompUid: string | null = null;
let hoveredWireUid: string | null = null;
let hoveredPlug: { wireUid: string; end: 'from' | 'to' } | null = null;
let palettePointerDrag: {
  pointerId: number;
  modelId: string;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  moved: boolean;
  overCanvas: boolean;
  rotQuarter: number;
  shiftAxisLock: 'x' | 'z' | null;
  shiftAnchor: { x: number; z: number } | null;
} | null = null;
let windowFocused = typeof document === 'undefined' ? true : document.hasFocus();
let nudgeAidTimer: number | null = null;

function clearPlacementAid() {
  if (nudgeAidTimer !== null) {
    window.clearTimeout(nudgeAidTimer);
    nudgeAidTimer = null;
  }
  simScene.setPlacementAid(null);
}

function showPlacementAid(aid: PlacementAidState | null, autoHideMs?: number) {
  if (nudgeAidTimer !== null) {
    window.clearTimeout(nudgeAidTimer);
    nudgeAidTimer = null;
  }
  simScene.setPlacementAid(aid);
  if (aid && autoHideMs && autoHideMs > 0) {
    nudgeAidTimer = window.setTimeout(() => {
      nudgeAidTimer = null;
      simScene.setPlacementAid(null);
    }, autoHideMs);
  }
}

function applyShiftAxisLock(
  rawX: number,
  rawZ: number,
  shiftKey: boolean,
  holder: { shiftAxisLock: 'x' | 'z' | null; shiftAnchor: { x: number; z: number } | null },
  fallbackAnchor?: { x: number; z: number }
): { x: number; z: number; lock: 'x' | 'z' | null } {
  if (!shiftKey) {
    holder.shiftAxisLock = null;
    holder.shiftAnchor = null;
    return { x: rawX, z: rawZ, lock: null };
  }
  if (!holder.shiftAnchor) {
    holder.shiftAnchor = fallbackAnchor ? { ...fallbackAnchor } : { x: rawX, z: rawZ };
  }
  const dx = rawX - holder.shiftAnchor.x;
  const dz = rawZ - holder.shiftAnchor.z;
  if (!holder.shiftAxisLock && Math.max(Math.abs(dx), Math.abs(dz)) >= 0.14) {
    holder.shiftAxisLock = Math.abs(dx) >= Math.abs(dz) ? 'x' : 'z';
  }
  if (holder.shiftAxisLock === 'x') {
    return { x: rawX, z: holder.shiftAnchor.z, lock: 'x' };
  }
  if (holder.shiftAxisLock === 'z') {
    return { x: holder.shiftAnchor.x, z: rawZ, lock: 'z' };
  }
  return { x: rawX, z: rawZ, lock: null };
}

let uidCounter = 100;
function nextUid(prefix: string): string {
  let uid: string;
  do {
    if (uidCounter >= Number.MAX_SAFE_INTEGER) uidCounter = 100;
    uid = `${prefix}_${++uidCounter}`;
  } while (components.some((item) => item.uid === uid) || wires.some((item) => item.uid === uid));
  return uid;
}

function syncHistoryButtons() {
  const isReadOnly = !isEditFamily();
  const canCancelDrag = state.kind === 'dragging-comp' && state.beforeMove !== null;
  btnUndo.disabled = isReadOnly || (undoStack.length === 0 && !canCancelDrag);
  if (btnRedo) btnRedo.disabled = isReadOnly || redoStack.length === 0;
}

function scheduleAutosave(_customValueChanged?: SimComponentInstance) {
  if (suppressAutosave) return;
  if (autosaveTimer !== null) window.clearTimeout(autosaveTimer);
  // Always clone the full committed snapshot so preceding switch/motor toggles are never lost to partial patches
  pendingAutosave = cloneSnapshot(getCommittedProject());
  autosaveTimer = window.setTimeout(flushAutosave, 350);
}

function flushAutosave() {
  if (autosaveTimer !== null) window.clearTimeout(autosaveTimer);
  autosaveTimer = null;
  if (pendingAutosave && saveAutosave(pendingAutosave)) pendingAutosave = null;
}

window.addEventListener('pagehide', flushAutosave);

function getCommittedProject(): SimProjectSnapshot {
  if (state.kind === 'dragging-comp' && state.beforeMove) return state.beforeMove;
  const button = activeInspectorButton ?? activeCanvasButton;
  const rf = activeRfHold;
  if (!button && !rf) return { components, wires };
  return {
    components: components.map((item) => {
      if (item === button?.component) return { ...item, switchClosed: button.previous };
      if (item === rf?.component) return { ...item, customValue: rfMaskWithChannel(item, rf.channel, rf.wasHigh) };
      return item;
    }),
    wires
  };
}

function pushUndo(snapshot = cloneSnapshot(getCommittedProject())) {
  undoStack.push(snapshot);
  if (undoStack.length > 40) undoStack.shift();
  redoStack.length = 0;
  syncHistoryButtons();
}

function snapCoord(val: number): number {
  return Math.round(val / PITCH) * PITCH;
}

// ============================================================================
// 2. DOM References, 3D Workbench & MNA Physics Solver
// ============================================================================
const canvasWrap = document.getElementById('sim-canvas-wrap')!;
const simScene = new SimulatorScene3D(canvasWrap);
const solver = new CircuitMNASolver();
const buzzerAudio = new BuzzerAudioEngine();
let lastSimResult: SimFrameResult = solver.step(0.016, false, [], []);

const btnModeEdit = document.getElementById('btn-mode-edit') as HTMLButtonElement;
const btnModeInspect = document.getElementById('btn-mode-inspect') as HTMLButtonElement;
const btnModePlay = document.getElementById('btn-mode-play') as HTMLButtonElement;
const workspaceEl = document.querySelector('.sim-workspace') as HTMLElement;
const paletteAside = document.querySelector('.sim-palette') as HTMLElement;
const btnToggleLeft = document.getElementById('btn-toggle-left') as HTMLButtonElement | null;
const btnToggleRight = document.getElementById('btn-toggle-right') as HTMLButtonElement | null;
const btnRun = document.getElementById('btn-run') as HTMLButtonElement;
const btnRepair = document.getElementById('btn-repair') as HTMLButtonElement;
const btnXray = document.getElementById('btn-xray') as HTMLButtonElement;
const btnThermal = document.getElementById('btn-thermal') as HTMLButtonElement;
const btnTheme = document.getElementById('btn-theme') as HTMLButtonElement | null;
const btnSound = document.getElementById('btn-sound') as HTMLButtonElement | null;
const layerSwitchEl = document.querySelector('.sim-topbar .layer-switch') as HTMLElement | null;
const layerBtns = [0, 1, 2].map((i) => document.getElementById(`btn-layer-${i}`) as HTMLButtonElement);
const btnUndo = document.getElementById('btn-undo') as HTMLButtonElement;
const btnRedo = document.getElementById('btn-redo') as HTMLButtonElement | null;
const btnExport = document.getElementById('btn-export') as HTMLButtonElement | null;
const btnImport = document.getElementById('btn-import') as HTMLButtonElement | null;
const importFileInput = document.getElementById('import-file-input') as HTMLInputElement | null;
const btnClear = document.getElementById('btn-clear') as HTMLButtonElement;
const presetSelect = document.getElementById('preset-select') as HTMLSelectElement;
const paletteSearch = document.getElementById('palette-search') as HTMLInputElement;
const paletteList = document.getElementById('palette-list')!;
const simPinLabelsEl = document.getElementById('sim-pin-labels')!;
const wireTargetTagEl = document.getElementById('wire-target-tag')!;
const probeBadgeEl = document.getElementById('probe-badge')!;
const viewGizmoEl = document.getElementById('view-gizmo');

function canUseViewGizmo(): boolean {
  return simScene.controls.enabled && !palettePointerDrag;
}

function fitCircuitView() {
  if (canUseViewGizmo()) simScene.fitCameraToCircuit();
}

const viewGizmo = viewGizmoEl
  ? new ViewOrientationGizmo(viewGizmoEl, {
      onSelectDirection: (dir) => { if (canUseViewGizmo()) simScene.animateCameraToDirection(dir); },
      onHome: () => { if (canUseViewGizmo()) simScene.resetCameraHome(); },
      onFitCircuit: fitCircuitView,
      onOrbitDelta: (dAz, dPol) => { if (canUseViewGizmo()) simScene.orbitByDelta(dAz, dPol); }
    })
  : null;
const wiringBanner = document.getElementById('wiring-banner')!;
const alertStack = document.getElementById('alert-stack')!;
const mcuEditorHost = document.getElementById('mcu-editor-host')!;
const statusModeEl = document.getElementById('status-mode')!;
const statusHoverEl = document.getElementById('status-hover')!;
const inspEmpty = document.getElementById('insp-empty')!;
const inspContent = document.getElementById('insp-content')!;
const measurements = new MeasurementTools(
  document.getElementById('measurement-tools')!,
  document.getElementById('measure-markers')!.children as HTMLCollectionOf<HTMLElement>,
  simScene, solver,
  () => ({ components, wires }),
  () => lastSimResult,
  () => !palettePointerDrag && state.kind !== 'wiring' && state.kind !== 'replugging' && state.kind !== 'dragging-comp'
);

const updateAlertBanner = createAlertStackUpdater(alertStack);

function isReadOnlyMode(): boolean {
  return state.kind === 'inspect' || state.kind === 'play';
}

function flashMcuInstance(compUid: string, code: string, precompiled?: McuCompileSuccess['factory']) {
  if (isReadOnlyMode()) return;
  const comp = components.find((c) => c.uid === compUid);
  if (!comp) return;
  const wasBurned = lastSimResult.components[compUid]?.health === 'burned';
  pushUndo();
  comp.mcuCode = code;
  comp.mcuRev = (comp.mcuRev ?? 0) + 1;
  solver.flashMcu(compUid, code, comp.mcuRev, precompiled);
  if (!wasBurned) simScene.triggerMcuFlashPulse(compUid);
  stepSimulation(running ? 0.016 : 0);
  scheduleAutosave(comp);
  syncInspectorUI();
  mcuEditor.syncTelemetry(components, lastSimResult);
  statusModeEl.textContent = wasBurned
    ? `⚡ 已写入新固件至 ${compUid}（芯片已烧毁，请先点顶部「🔧 修复」恢复供电）`
    : running
      ? `⚡ 已在线烧录新固件至 ${compUid}（芯片已自动复位运行）`
      : `⚡ 已在线烧录新固件至 ${compUid}（当前仿真已暂停，点「▶ 运行」通电启动）`;
}

function resetMcuInstance(compUid: string) {
  if (isReadOnlyMode()) return;
  if (lastSimResult.components[compUid]?.health === 'burned') {
    statusModeEl.textContent = `⚠️ ${compUid} 已烧毁，请先点顶部「🔧 修复」再复位`;
    return;
  }
  solver.resetMcu(compUid);
  simScene.triggerMcuFlashPulse(compUid);
  stepSimulation(running ? 0.016 : 0);
  syncInspectorUI();
  mcuEditor.syncTelemetry(components, lastSimResult);
}

const mcuEditor = createMcuEditorDrawer(mcuEditorHost, {
  onFlashFirmware: (compUid, code, precompiled) => flashMcuInstance(compUid, code, precompiled),
  onResetMcu: (compUid) => resetMcuInstance(compUid),
  onClearSerial: (compUid) => {
    solver.clearMcuSerial(compUid);
    stepSimulation(0);
    syncInspectorUI();
    mcuEditor.syncTelemetry(components, lastSimResult);
  },
  onRequestRun: () => {
    if (!running) setRunning(true);
  }
});

// ============================================================================
// 3. State Transition Helpers & UI Sync
// ============================================================================
function isEditFamily(): boolean {
  return state.kind !== 'inspect' && state.kind !== 'play';
}

function canOperateInspector(): boolean {
  return state.kind !== 'play' && state.kind !== 'dragging-comp';
}

function isOperableKind(kind: string): boolean {
  return (
    kind === 'switch' ||
    kind === 'dpdt' ||
    kind === 'button' ||
    kind === 'potentiometer' ||
    kind === 'ldr' ||
    kind === 'rf_yk04' ||
    kind === 'motor'
  );
}

function syncPanelLayout() {
  const isPlay = state.kind === 'play';
  const isInspect = state.kind === 'inspect';
  const leftCollapsed = isPlay || isInspect || userLeftCollapsed;
  const rightCollapsed = isPlay || userRightCollapsed;

  workspaceEl.classList.toggle('left-collapsed', leftCollapsed);
  workspaceEl.classList.toggle('right-collapsed', rightCollapsed);

  if (btnToggleLeft) {
    // In Preview & Inspect modes the component palette is inactive/hidden, so keep the left edge clean!
    btnToggleLeft.classList.toggle('hidden', isPlay || isInspect);
    btnToggleLeft.textContent = leftCollapsed ? '›' : '‹';
    btnToggleLeft.title = leftCollapsed ? '展开左侧元器件库' : '收起左侧元器件库';
  }
  if (btnToggleRight) {
    btnToggleRight.classList.toggle('hidden', isPlay);
    btnToggleRight.textContent = rightCollapsed ? '‹' : '›';
    btnToggleRight.title = rightCollapsed ? '展开右侧属性检查面板' : '收起右侧属性检查面板';
  }
  if (canvasWrap.clientWidth > 0 && canvasWrap.clientHeight > 0) {
    simScene.resize(canvasWrap.clientWidth, canvasWrap.clientHeight);
  }
}

function releaseComponentControls() {
  if (activeInspectorButton) {
    const { component, previous } = activeInspectorButton;
    activeInspectorButton = null;
    component.switchClosed = previous;
    stepSimulation(0.016);
  }
  releaseCanvasControls();
  releaseRfChannel();
}

function captureCanvasControl(pointerId: number) {
  canvasControlPointerId = pointerId;
  simScene.controls.enabled = false;
  try {
    domEl.setPointerCapture(pointerId);
  } catch {
    // Ignore pointer capture rejection (e.g. synthetic/cancelled pointer); window pointerup/cancel still releases!
  }
}

function releaseCanvasControls() {
  if (canvasControlPointerId === null) return;
  const pointerId = canvasControlPointerId;
  canvasControlPointerId = null;
  if (activeCanvasButton) {
    const { component, previous } = activeCanvasButton;
    activeCanvasButton = null;
    component.switchClosed = previous;
    stepSimulation(0.016);
    measurements.update();
  }
  if (activeRfHold?.fromCanvas) releaseRfChannel();
  activeCanvasDial = null;
  simScene.controls.enabled = true;
  domEl.style.cursor = 'grab';
  if (domEl.hasPointerCapture(pointerId)) domEl.releasePointerCapture(pointerId);
}

function rfMaskWithChannel(comp: SimComponentInstance, channel: number, high: boolean): number {
  const mask = Math.round(comp.customValue ?? 0) & 0x0f;
  const bit = 1 << channel;
  return high ? mask | bit : mask & ~bit;
}

function updateRfChannel(comp: SimComponentInstance, channel: number, high: boolean) {
  comp.customValue = rfMaskWithChannel(comp, channel, high);
  if (selectedCompUid === comp.uid) {
    const status = inspContent.querySelector<HTMLElement>('#m-rf-status');
    if (status) status.dataset.rfMask = String(comp.customValue);
    inspContent.querySelector(`[data-rf-ch="${channel}"]`)?.classList.toggle('run-btn', high);
  }
  stepSimulation(0.016);
  measurements.update();
}

function holdRfChannel(comp: SimComponentInstance, channel: number, fromCanvas: boolean): boolean {
  if (activeRfHold) return false;
  const wasHigh = (Math.round(comp.customValue ?? 0) & (1 << channel)) !== 0;
  activeRfHold = { component: comp, channel, wasHigh, fromCanvas };
  updateRfChannel(comp, channel, true);
  return true;
}

function releaseRfChannel() {
  if (!activeRfHold) return;
  const { component, channel, wasHigh } = activeRfHold;
  activeRfHold = null;
  updateRfChannel(component, channel, wasHigh);
}

function toggleCanvasActuator(comp: SimComponentInstance) {
  const spec = getCatalogItem(comp.modelId);
  if (spec.kind === 'switch') {
    comp.switchClosed = comp.switchClosed === false;
    statusHoverEl.textContent = `${spec.shortName} 已切换为 ${getSwitchPositionLabel(spec, comp.switchClosed)}`;
  } else if (spec.kind === 'dpdt') {
    const position = Math.round(comp.customValue ?? 0);
    comp.customValue = position < 0 ? 0 : position === 0 ? 1 : -1;
    statusHoverEl.textContent = `${spec.shortName} 已拨至 ${comp.customValue < 0 ? '左通' : comp.customValue > 0 ? '右通' : '断开'}`;
  } else if (spec.kind === 'motor') {
    comp.stalled = !comp.stalled;
    statusHoverEl.textContent = `${spec.shortName}：${comp.stalled ? '已模拟堵转' : '已恢复自由转动'}`;
  } else return;
  stepSimulation(0.016);
  scheduleAutosave();
  measurements.update();
}

function setWorkLayer(layerIdx: number) {
  if (!isEditFamily()) return;
  activeWorkLayer = Math.max(0, Math.min(2, layerIdx));
  layerBtns.forEach((btn, i) => btn?.classList.toggle('active', i === activeWorkLayer));
  simScene.setWorkPlaneY(activeWorkLayer * LAYER_HEIGHT);
  if (activeWorkLayer > 0) {
    statusModeEl.textContent = `已切换至【${activeWorkLayer + 1}层工作平面】：新摆放或拖拽元件将落在此高度，可与下层元件跨层飞线！`;
  } else {
    statusModeEl.textContent =
      '✏️ 编辑模式 (E)：拖拽摆放元件 ｜ 点左侧「连接导线」色块连线 ｜ 顶栏可切换 1/2/3 层立体搭建';
  }
}

function checkCompPinOccupancy(
  modelId: string,
  x: number,
  y: number,
  z: number,
  rotQuarter: number,
  ignoreCompUid?: string
) {
  const spec = getCatalogItem(modelId);
  const occupied = getOccupiedBreadboardHoles(components, wires, undefined, ignoreCompUid);
  const occupiedKeys = new Set<string>(occupied.keys());
  const busTargets: { board: SimComponentInstance; holeId: string }[] = [];
  const conflicts: { holeId: string; occupant: string }[] = [];
  let missingHoleCount = 0;

  if (spec.kind !== 'breadboard') {
    const boards = components.filter((c) => getCatalogItem(c.modelId).kind === 'breadboard');
    for (const p of spec.pins) {
      const wp = getPinWorldXZ(x, z, rotQuarter, p.gx, p.gz);
      const hit = findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, y);
      if (hit) {
        const board = boards.find((b) => b.uid === hit.boardUid);
        if (board) {
          busTargets.push({ board, holeId: hit.hole.holeId });
          const occ = occupied.get(`${board.uid}:${hit.hole.holeId}`);
          if (occ) conflicts.push({ holeId: hit.hole.holeId, occupant: occ });
        }
      } else if (findBreadboardAtXZ(boards, wp.x, wp.z, y)) {
        // Pin falls onto a breadboard's physical plastic body where NO hole exists (center trough, rail gap, edge)!
        missingHoleCount++;
      }
    }
  }

  const reasons: string[] = [];
  if (conflicts.length > 0) {
    reasons.push(
      `孔位已占：${conflicts.map((c) => `孔 ${c.holeId}（${c.occupant}）`).join('、')}`
    );
  }
  if (missingHoleCount > 0) {
    reasons.push('引脚位于面包板无孔区（凹槽/间隔/边缘）');
  }

  return {
    busTargets,
    occupiedKeys,
    conflicts,
    hasOccupiedConflict: conflicts.length > 0,
    hasHolelessPin: missingHoleCount > 0,
    hasConflict: conflicts.length > 0 || missingHoleCount > 0,
    conflictMessage: reasons.join('；')
  };
}

function snapshotRider(component: SimComponentInstance): CarrierRiderSnapshot {
  return { component, origX: component.x, origY: component.y ?? 0, origZ: component.z, origRotQuarter: component.rotQuarter };
}

/** Include board-plugged parts and parts carried by the deck, including those on a carried breadboard. */
function collectCarrierRiders(root: SimComponentInstance): CarrierRiderSnapshot[] {
  const rootSpec = getCatalogItem(root.modelId);
  if (rootSpec.kind !== 'breadboard' && rootSpec.deckSurfaceY === undefined) return [];

  const visited = new Set<string>([root.uid]);
  const queue: SimComponentInstance[] = [root];
  const riders: CarrierRiderSnapshot[] = [];

  const addRider = (part: SimComponentInstance) => {
    if (visited.has(part.uid)) return;
    visited.add(part.uid);
    riders.push(snapshotRider(part));
    const spec = getCatalogItem(part.modelId);
    if (spec.kind === 'breadboard' || spec.deckSurfaceY !== undefined) queue.push(part);
  };

  for (let i = 0; i < queue.length; i++) {
    const carrier = queue[i];
    const cSpec = getCatalogItem(carrier.modelId);

    if (cSpec.kind === 'breadboard') {
      for (const c of components) {
        if (visited.has(c.uid)) continue;
        const spec = getCatalogItem(c.modelId);
        if (spec.kind === 'breadboard' || spec.pins.length === 0) continue;
        const plugged = getComponentPluggedHoles(c);
        const onThisBoard = plugged.some((p) => p.board?.uid === carrier.uid);
        const onOtherBoard = plugged.some((p) => p.board !== null && p.board.uid !== carrier.uid);
        if (onThisBoard && !onOtherBoard) addRider(c);
      }
    } else if (cSpec.deckSurfaceY !== undefined) {
      if (cSpec.kind === 'chassis') {
        for (const part of getChassisRunningGear(carrier, components)) addRider(part);
      }
      const surfY = (carrier.y ?? 0) + cSpec.deckSurfaceY;
      const { w, d } = getCarrierDimensions(carrier);
      for (const c of components) {
        if (visited.has(c.uid)) continue;
        const spec = getCatalogItem(c.modelId);
        if (spec.kind === 'chassis' || spec.kind === 'wheel' || spec.kind === 'caster') continue;
        if (cSpec.kind === 'deck' && spec.kind === 'deck') continue;
        if (Math.abs((c.y ?? 0) - surfY) > 0.09) continue;
        const [x, z] = rotateGridOffset(c.x - carrier.x, c.z - carrier.z, -carrier.rotQuarter);
        if (Math.abs(x) > w * 0.5 + 0.12 || Math.abs(z) > d * 0.5 + 0.12) continue;
        if (cSpec.kind === 'deck' && isPointInDeckWireNotch(w, d, x, z)) continue;
        addRider(c);
      }
    }
  }
  if (riders.length > 0) {
    for (const part of getMechanicalAssembly(components, riders.map(({ component }) => component))) addRider(part);
  }
  return riders;
}

function getActiveAssembly(comp: SimComponentInstance): SimComponentInstance[] {
  if (!assemblyMoveUid || assemblyMoveUid !== selectedCompUid) return [];
  const members = getMechanicalAssembly(components, comp);
  return members.length > 1 && members.some((part) => part.uid === assemblyMoveUid) ? members : [];
}

function getComponentBaseY(comp: SimComponentInstance): number {
  return Number(resolveComponentBaseY(
    comp, components.filter((part) => getCatalogItem(part.modelId).kind === 'breadboard')
  ).toFixed(4));
}

function getSupportedMechanicalRestY(
  part: SimComponentInstance,
  carriers: SimComponentInstance[],
  boards: SimComponentInstance[]
): number {
  const currentY = part.y ?? 0;
  const kind = getCatalogItem(part.modelId).kind;
  let floor = part.mechanicalRestY ?? (part.motorSnapLift === undefined ? 0 : currentY - part.motorSnapLift);
  const boardY = resolveComponentBaseY({ ...part, y: floor }, boards);
  if (boardY <= currentY + 1e-4) floor = Math.max(floor, boardY);
  if (kind === 'wheel') return floor;
  for (const support of carriers) {
    const spec = getCatalogItem(support.modelId);
    if (spec.deckSurfaceY === undefined) continue;
    const [x, z] = rotateGridOffset(part.x - support.x, part.z - support.z, -support.rotQuarter);
    const { w, d } = getCarrierDimensions(support);
    if (kind === 'axle') {
      if (spec.kind !== 'chassis' || (part.rotQuarter - support.rotQuarter) % 2 !== 0) continue;
      const bearingY = (support.y ?? 0) + WHEEL_HUB_Y - AXLE_HUB_LOCAL_Y;
      if (Math.abs(currentY - bearingY) > 1e-3) continue;
      const layout = getChassisLayout(w, d);
      if (Math.abs(x - layout.axleX) <= 0.04 &&
          Math.abs(Math.abs(z) - layout.bearingZ) <= getAxleWorldLength(part) * 0.5) {
        floor = Math.max(floor, bearingY);
      }
    } else {
      const surfaceY = (support.y ?? 0) + spec.deckSurfaceY;
      if (surfaceY <= floor || surfaceY > currentY + 1e-4) continue;
      const overDeck = spec.kind === 'chassis'
        ? isPointOnChassisSolid(x, z, w, d, 0)
        : Math.abs(x) <= w * 0.5 && Math.abs(z) <= d * 0.5 && !isPointInDeckWireNotch(w, d, x, z);
      if (overDeck) floor = surfaceY;
    }
  }
  return floor;
}

function settleBrokenAssemblies(removed?: SimComponentInstance): boolean {
  let carriers: SimComponentInstance[] | undefined;
  let boards: SimComponentInstance[] | undefined;
  return settleReleasedAssemblies(components, (part) => {
    carriers ??= components.filter((component) => getCatalogItem(component.modelId).deckSurfaceY !== undefined);
    boards ??= components.filter((component) => getCatalogItem(component.modelId).kind === 'breadboard');
    return getSupportedMechanicalRestY(part, carriers, boards);
  }, removed, (members) => !boards?.length || members.every((part) =>
    getCatalogItem(part.modelId).pins.length === 0 ||
    !checkCompPinOccupancy(part.modelId, part.x, part.y ?? 0, part.z, part.rotQuarter, part.uid).hasConflict
  ));
}

function finishMechanicalPlacement(
  comp: SimComponentInstance,
  mateUid: string | null,
  restY: number,
  lifted: ReadonlyMap<string, number>
): boolean {
  const mate = mateUid ? components.find((part) => part.uid === mateUid) : undefined;
  let attached = false;
  if (mate && isMechanicalJointSeated(comp, mate)) {
    attached = connectMechanicalJoint(comp, mate);
    if (lifted.size) {
      for (const part of components) {
        const originalY = lifted.get(part.uid);
        if (originalY !== undefined) part.mechanicalRestY ??= originalY;
      }
    }
    if (attached) {
      comp.mechanicalRestY = restY;
      mate.mechanicalRestY ??= mate.y ?? 0;
    }
  } else if (lifted.size) {
    for (const part of components) {
      const originalY = lifted.get(part.uid);
      if (originalY !== undefined) part.y = originalY;
    }
  }
  const released = settleBrokenAssemblies();
  return attached || released;
}

function getAssemblyPlacementError(comp: SimComponentInstance, riders: CarrierRiderSnapshot[]): string | undefined {
  const members = [comp, ...riders.map((rider) => rider.component)];
  const byUid = new Map(members.map((part) => [part.uid, part]));
  const boards = components.filter((part) => getCatalogItem(part.modelId).kind === 'breadboard');
  const poses = boards.length > 0
    ? new Map(members.map((part) => [part.uid, { ...part, y: resolveComponentBaseY(part, boards) }]))
    : byUid;
  for (const part of members) {
    if ((part.y ?? 0) < 0 || (part.y ?? 0) > MAX_COMPONENT_ELEVATION) return '有零件超出可调高度范围。';
    const pose = poses.get(part.uid) ?? part;
    for (const mateUid of part.mechanicalMates ?? []) {
      const mate = byUid.get(mateUid);
      if (mate && (!isMechanicalJointSeated(part, mate) ||
          (poses !== byUid && !isMechanicalJointSeated(pose, poses.get(mateUid) ?? mate)))) {
        return '该位置无法保持装配对齐。';
      }
    }
  }
}

/** Rigidly translate & rotate snapshotted carried components from `oldPose` to `newPose` (zero drift!) */
function applyCarrierRigidTransform(
  riders: CarrierRiderSnapshot[],
  oldPose: { x: number; y: number; z: number; rotQuarter: number },
  newPose: { x: number; y: number; z: number; rotQuarter: number },
  riderHeights?: ReadonlyMap<string, number>
) {
  if (riders.length === 0) return;
  const dRot = (((newPose.rotQuarter - oldPose.rotQuarter) % 4) + 4) % 4;
  for (const r of riders) {
    const c = r.component;
    const dx = r.origX - oldPose.x;
    const dz = r.origZ - oldPose.z;
    const dy = r.origY - oldPose.y;
    const [rdx, rdz] = rotateGridOffset(dx, dz, dRot);
    c.x = Number((newPose.x + rdx).toFixed(4));
    c.z = Number((newPose.z + rdz).toFixed(4));
    c.y = riderHeights?.get(c.uid) ?? Number((newPose.y + dy).toFixed(4));
    c.rotQuarter = (r.origRotQuarter + dRot) % 4;
  }
}

function commitComponentPose(
  comp: SimComponentInstance,
  pose: { x: number; y: number; z: number; rotQuarter: number; motorSnapLift?: number },
  riders: CarrierRiderSnapshot[],
  options: { validate?: () => string | undefined; riderHeights?: ReadonlyMap<string, number>; setRestY?: boolean } = {}
): boolean {
  const oldPose = { x: comp.x, y: comp.y, z: comp.z, rotQuarter: comp.rotQuarter, motorSnapLift: comp.motorSnapLift };
  if (oldPose.x === pose.x && (oldPose.y ?? 0) === pose.y && oldPose.z === pose.z &&
      oldPose.rotQuarter === pose.rotQuarter &&
      (!('motorSnapLift' in pose) || oldPose.motorSnapLift === pose.motorSnapLift)) return false;
  const before = cloneSnapshot({ components, wires });
  const carrier = riders.length > 0 || getCatalogItem(comp.modelId).kind === 'breadboard';
  Object.assign(comp, pose);
  applyCarrierRigidTransform(riders, { ...oldPose, y: oldPose.y ?? 0 }, pose, options.riderHeights);
  const error = (options.validate ? options.validate() : carrier ? getAssemblyPlacementError(comp, riders) : undefined) ??
    ((carrier || options.validate) ? getNewPlacementError(before, { components, wires }) : undefined);
  if (error) {
    Object.assign(comp, oldPose);
    for (const rider of riders) {
      const { component, origX, origY, origZ, origRotQuarter } = rider;
      Object.assign(component, { x: origX, y: origY, z: origZ, rotQuarter: origRotQuarter });
    }
    statusModeEl.textContent = `⛔ ${error}`;
    return false;
  }
  if (options.setRestY) {
    for (const part of [comp, ...riders.map((rider) => rider.component)]) {
      const kind = getCatalogItem(part.modelId).kind;
      if (kind !== 'axle' && kind !== 'gear' && kind !== 'wheel' && kind !== 'motor') continue;
      part.mechanicalRestY = part.y ?? 0;
      part.motorSnapLift = undefined;
    }
  }
  settleBrokenAssemblies();
  pushUndo(before);
  rebuildScene();
  return true;
}

function tryRotateComponent(comp: SimComponentInstance) {
  releaseComponentControls();
  const nextRot = (comp.rotQuarter + 1) % 4;
  const assembly = getActiveAssembly(comp);
  const riders = assembly.length > 0
    ? assembly.filter((part) => part !== comp).map(snapshotRider)
    : collectCarrierRiders(comp);
  const oldPose = { x: comp.x, y: comp.y ?? 0, z: comp.z, rotQuarter: comp.rotQuarter };
  const clamped = clampPlacementToWorkbench(
    comp.modelId,
    comp,
    comp.x,
    comp.z,
    nextRot,
    riders,
    oldPose
  );
  const check = checkCompPinOccupancy(comp.modelId, clamped.x, comp.y ?? 0, clamped.z, nextRot, comp.uid);
  if (check.hasConflict) {
    statusModeEl.textContent = `⛔ 旋转后无法落脚（${check.conflictMessage}），请先挪到空位再旋转`;
    return;
  }
  if (commitComponentPose(comp, { x: clamped.x, y: oldPose.y, z: clamped.z, rotQuarter: nextRot }, riders, {
    validate: assembly.length > 0 ? () => getAssemblyPlacementError(comp, riders) : undefined
  }) &&
      riders.length > 0) {
    statusModeEl.textContent = `已旋转【${getCatalogItem(comp.modelId).shortName}】（已同步旋转 ${riders.length} 个承载元件）`;
  }
}

function tryChangeElevation(comp: SimComponentInstance, targetY: number) {
  releaseComponentControls();
  const clampedY = Math.max(0, Math.min(2 * LAYER_HEIGHT, targetY));
  if (getActiveAssembly(comp).length > 0) {
    setExactElevation(comp, clampedY);
    return;
  }
  const riders = collectCarrierRiders(comp);
  const riderUidSet = riders.length > 0 ? new Set(riders.map((r) => r.component.uid)) : undefined;
  const pos = computeSnappedPlacement(
    comp.modelId, comp.x, comp.z, clampedY, comp.uid, comp.rotQuarter, null, riderUidSet, { snapMotor: false }
  );
  const check = checkCompPinOccupancy(comp.modelId, pos.x, pos.y, pos.z, comp.rotQuarter, comp.uid);
  if (check.hasConflict) {
    statusModeEl.textContent = `⛔ 切换层级后无法落脚（${check.conflictMessage}）`;
    return;
  }
  if (!commitComponentPose(comp, {
    x: pos.x, y: pos.y, z: pos.z, rotQuarter: comp.rotQuarter, motorSnapLift: undefined
  }, riders, { setRestY: true })) return;
  const layerNum = Math.round(pos.y / LAYER_HEIGHT) + 1;
  statusModeEl.textContent = `已将【${getCatalogItem(comp.modelId).shortName}】移至第 ${layerNum} 层（Y=${pos.y.toFixed(2)}）${riders.length > 0 ? `，已同步移动 ${riders.length} 个承载元件` : ''}`;
}

function setExactElevation(comp: SimComponentInstance, targetY: number) {
  if (!Number.isFinite(targetY) || targetY < 0 || targetY > MAX_COMPONENT_ELEVATION) {
    statusModeEl.textContent = `⛔ 离桌高度须在 0–${MAX_COMPONENT_ELEVATION} 之间。`;
    return;
  }
  const y = Number(targetY.toFixed(4));
  if (getComponentBaseY(comp) === y) return;
  const assembly = getActiveAssembly(comp);
  const riders = assembly.length
    ? assembly.filter((part) => part !== comp).map(snapshotRider)
    : collectCarrierRiders(comp);
  let riderHeights: Map<string, number> | undefined;
  if (assembly.length) {
    const delta = getMechanicalHubY(comp, y) - getMechanicalHubY(comp);
    riderHeights = new Map();
    for (const { component } of riders) {
      const nextY = getMechanicalBaseYAtHub(component, getMechanicalHubY(component) + delta);
      riderHeights.set(component.uid, Number(nextY.toFixed(4)));
    }
  }
  const validate = () => {
    if (getComponentBaseY(comp) !== y) return '当前面包板会托住元件，请提高高度或先移开元件。';
    if (assembly.length) return getAssemblyPlacementError(comp, riders);
    if (riders.some(({ component }) => (component.y ?? 0) < 0 || (component.y ?? 0) > MAX_COMPONENT_ELEVATION)) {
      return '有承载元件超出可调高度范围。';
    }
  };
  const pose = { x: comp.x, y, z: comp.z, rotQuarter: comp.rotQuarter };
  if (!commitComponentPose(comp, assembly.length ? pose : { ...pose, motorSnapLift: undefined }, riders, {
    validate, riderHeights, setRestY: true
  })) return;
  statusModeEl.textContent = `已将${assembly.length ? '装配件' : getCatalogItem(comp.modelId).shortName}的离桌高度设为 ${y}。`;
}

function getComponentPluggedHoles(comp: SimComponentInstance) {
  const spec = getCatalogItem(comp.modelId);
  if (spec.kind === 'breadboard') return [];
  const boards = components.filter((c) => getCatalogItem(c.modelId).kind === 'breadboard');
  const cy = comp.y ?? 0;
  return spec.pins.map((p) => {
    const wp = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, p.gx, p.gz);
    const hit = findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, cy);
    const board = hit ? boards.find((b) => b.uid === hit.boardUid) ?? null : null;
    return { pinId: p.id, holeId: hit?.hole.holeId ?? null, board };
  });
}

function setWireTargetUI(
  target: { worldPos: THREE.Vector3; label: string; mode: 'start' | 'end' | 'blocked'; isBoardHole?: boolean } | null
) {
  wireTargetTagEl.classList.add('hidden');
  simScene.setWireTargetReticle(
    target ? target.worldPos : null,
    target ? target.mode : 'start',
    Boolean(target?.isBoardHole)
  );
}

function syncPaletteUI() {
  const activeColor = state.kind === 'wiring' ? state.color : null;
  renderPalettePanel(paletteList, paletteSearch.value, activeColor, {
    onPickWire: (w: WirePaletteItem) => {
      if (!isEditFamily()) return;
      if (state.kind === 'wiring' && state.color === w.color) {
        transitionTo({ kind: 'edit-idle' });
        return;
      }
      enterWiringState(w);
    },
    onStartDragPart: (modelId, e) => {
      if (!isEditFamily()) return;
      if (state.kind !== 'edit-idle') transitionTo({ kind: 'edit-idle' });
      measurements.close();
      palettePointerDrag = {
        pointerId: e.pointerId,
        modelId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: false,
        overCanvas: false,
        rotQuarter: 0,
        shiftAxisLock: null,
        shiftAnchor: null
      };
    }
  });
}

function refreshInspectTrace() {
  if (state.kind !== 'inspect') {
    activeInspectTrace = null;
    simScene.setTraceBusHighlights([], components);
    return;
  }

  if (selectedWireUid) {
    activeInspectTrace = computeWireInspectTrace(selectedWireUid, wireTraceMode, components, wires);
  } else if (selectedCompUid) {
    activeInspectTrace = computeComponentInspectTrace(selectedCompUid, components, wires);
  } else {
    activeInspectTrace = null;
  }

  simScene.setTraceBusHighlights(activeInspectTrace ? activeInspectTrace.busHighlights : [], components);

  if (activeInspectTrace?.mode === 'wire-net') {
    const ns = activeInspectTrace.wireNetStats;
    if (ns && ns.wireCount <= 1) {
      statusModeEl.textContent = `🔎 独立导通支路（共 1 根导线 · ${ns.pinCount} 个引脚）｜ 点空白/Esc 恢复全景`;
    } else {
      statusModeEl.textContent = ns
        ? `🌐 整条等电位网络高亮（共 ${ns.wireCount} 根导线 · ${ns.pinCount} 个引脚，本线实色高亮）｜ 再点本线仅看单线，点空白/Esc 恢复全景`
        : '🌐 整条等电位网络高亮 ｜ 再点该导线仅看单线，点空白/Esc 恢复全景';
    }
  } else if (activeInspectTrace?.mode === 'wire-single') {
    statusModeEl.textContent =
      '🔎 仅高亮单根导线（直连邻居轻微淡化）｜ 再次点击此导线恢复「整条等电位网络」，点空白/Esc 恢复全景';
  } else if (activeInspectTrace?.mode === 'component') {
    const comp = components.find((c) => c.uid === selectedCompUid);
    const name = comp ? getCatalogItem(comp.modelId).shortName : '元器件';
    statusModeEl.textContent = `🔎 正在检查【${name}】的电学 1 跳向外连接（铜条与通路实色，相邻元件轻微淡化）｜ 点空白/Esc 恢复全景`;
  } else {
    statusModeEl.textContent =
      '🔍 检查模式 (I)：点击查看连接 ｜ 选中后可操作开关等元件';
  }
}

function syncInspectorUI() {
  if (assemblyMoveUid !== selectedCompUid) assemblyMoveUid = null;
  refreshInspectTrace();
  renderInspectorPanel(
    inspEmpty,
    inspContent,
    {
      isReadOnlyView: state.kind === 'inspect' || state.kind === 'play',
      selectedCompUid: state.kind === 'play' ? null : selectedCompUid,
      selectedWireUid: state.kind === 'play' ? null : selectedWireUid,
      wireTraceMode,
      inspectTrace: activeInspectTrace,
      components,
      wires,
      simResult: lastSimResult
    },
    {
      getPluggedHoles: getComponentPluggedHoles,
      getElevation: getComponentBaseY,
      getAssemblyMoveState: (comp) => {
        const count = getMechanicalAssembly(components, comp).length;
        return count > 1 ? { count, active: assemblyMoveUid === comp.uid } : null;
      },
      onToggleAssemblyMove: (comp) => {
        if (state.kind !== 'edit-idle') return;
        assemblyMoveUid = assemblyMoveUid === comp.uid ? null : comp.uid;
        syncInspectorUI();
      },
      onSetExactElevation: (comp, y) => {
        if (state.kind === 'edit-idle') setExactElevation(comp, y);
      },
      onToggleSwitch: (comp) => {
        if (!canOperateInspector()) return;
        buzzerAudio.unlock();
        const isBtn = getCatalogItem(comp.modelId).kind === 'button';
        comp.switchClosed = isBtn ? !(comp.switchClosed === true) : !(comp.switchClosed !== false);
        stepSimulation(0.016);
        scheduleAutosave();
        syncInspectorUI();
        measurements.update();
      },
      onSetButtonPressed: (comp, pressed) => {
        if (pressed) {
          if (!canOperateInspector() || activeInspectorButton || activeCanvasButton) return;
          buzzerAudio.unlock();
          activeInspectorButton = { component: comp, previous: comp.switchClosed };
          comp.switchClosed = true;
        } else {
          if (activeInspectorButton?.component !== comp) return;
          comp.switchClosed = activeInspectorButton.previous;
          activeInspectorButton = null;
        }
        stepSimulation(0.016);
        measurements.update();
      },
      onSetRfChannelPressed: (comp, channel, pressed) => {
        if (pressed) {
          if (canOperateInspector()) {
            buzzerAudio.unlock();
            holdRfChannel(comp, channel, false);
          }
        } else if (activeRfHold && !activeRfHold.fromCanvas && activeRfHold.component === comp && activeRfHold.channel === channel) {
          releaseRfChannel();
        }
      },
      onToggleStall: (comp) => {
        if (!canOperateInspector()) return;
        comp.stalled = !comp.stalled;
        stepSimulation(0.016);
        scheduleAutosave();
        syncInspectorUI();
        measurements.update();
      },
      onChangeCustomValue: (comp, value, recordUndo = true) => {
        if (!canOperateInspector()) return;
        if (comp.customValue === value) return;
        const spec = getCatalogItem(comp.modelId);
        const slider = spec.kind === 'potentiometer' || spec.kind === 'ldr';
        if (state.kind === 'inspect' && !slider && spec.kind !== 'dpdt' && spec.kind !== 'rf_yk04') return;
        if (spec.kind === 'motor' && value > 0 && simScene.isMotorMountedToWheel(comp.uid)) {
          statusModeEl.textContent = '⛔ 先分离电机与轮毂，再装回小齿轮。';
          syncInspectorUI();
          return;
        }
        if ((spec.kind === 'gear' || spec.kind === 'axle') && !isWithinWorkbench({ ...comp, customValue: value })) {
          statusModeEl.textContent = '⛔ 调整尺寸后将超出工作台，请先移动元器件。';
          syncInspectorUI();
          return;
        }
        if (recordUndo && isEditFamily()) pushUndo();
        comp.customValue = value;
        if (spec.kind === 'battery' || spec.kind === 'gear' || spec.kind === 'axle' || spec.kind === 'motor') {
          if (spec.kind !== 'battery') settleBrokenAssemblies();
          rebuildScene(); // Battery voltage label, parametric spur gear, steel axle length & motor pinion update in 3D
        } else {
          if (!running || !slider) {
            stepSimulation(0.016);
            measurements.update();
          }
          scheduleAutosave(comp);
          if (!slider) syncInspectorUI();
        }
      },
      onChangeCustomSize: (comp, w, d) => {
        if (!isEditFamily() || state.kind === 'dragging-comp') return;
        const spec = getCatalogItem(comp.modelId);
        if (spec.kind !== 'chassis' && spec.kind !== 'deck') return;
        const customSize = clampCarrierSizeWorld(spec.kind, w, d);
        const currentSize = getCarrierDimensions(comp);
        if (customSize.w === currentSize.w && customSize.d === currentSize.d) return;
        if (!isWithinWorkbench({ ...comp, customSize })) {
          statusModeEl.textContent = '⛔ 调整尺寸后将超出工作台，请先移动载板。';
          syncInspectorUI();
          return;
        }
        pushUndo();
        comp.customSize = customSize;
        rebuildScene();
      },
      onChangeElevation: (comp, targetY) => {
        if (state.kind === 'edit-idle') tryChangeElevation(comp, targetY);
      },
      onRotateSelected: (comp) => {
        if (state.kind === 'edit-idle') tryRotateComponent(comp);
      },
      onDeleteSelected: deleteSelected,
      onChangeWireTraceMode: (mode) => {
        wireTraceMode = mode;
        syncInspectorUI();
      },
      onChangeWireColor: (wire, color) => {
        if (!isEditFamily() || state.kind === 'dragging-comp') return;
        pushUndo();
        wire.color = color;
        rebuildScene();
      },
      onFocusComp: (compUid) => {
        selectedCompUid = compUid;
        selectedWireUid = null;
        wireTraceMode = 'net';
        syncInspectorUI();
      },
      onFocusWire: (wireUid) => {
        selectedWireUid = wireUid;
        selectedCompUid = null;
        wireTraceMode = 'net';
        syncInspectorUI();
      },
      onOpenMcuEditor: (comp) => {
        mcuEditor.open(comp, lastSimResult.components[comp.uid]?.mcu, running, isReadOnlyMode());
      },
      onResetMcu: (comp) => resetMcuInstance(comp.uid)
    }
  );
  // Keep open MCU code editor synced when clicking a different MCU in the 3D scene
  if (mcuEditor.isOpen() && selectedCompUid && selectedCompUid !== mcuEditor.getActiveUid()) {
    const nextComp = components.find((c) => c.uid === selectedCompUid);
    if (nextComp && getCatalogItem(nextComp.modelId).kind === 'mcu') {
      mcuEditor.open(nextComp, lastSimResult.components[nextComp.uid]?.mcu, running, isReadOnlyMode());
    }
  }
}

function transitionTo(next: InteractionState) {
  const prevState = state;
  const prevKind = prevState.kind;
  topOrbitDrag = null;
  clearCarrierDragGesture();
  releaseComponentControls();
  cancelPalettePointerDrag();
  hidePaletteTooltip();
  state = next;
  if (!measurements.close()) measurements.update();

  // Cleanly roll back an aborted component drag & always clear the temporary drag elevation plane!
  if (prevState.kind === 'dragging-comp' && next.kind !== 'dragging-comp') {
    simScene.setDragPlaneY(null);
    if (prevState.beforeMove) {
      components = prevState.beforeMove.components;
      simScene.restoreCircuitPlacement(components);
      lastPinTagOwner = null;
    }
    domEl.style.cursor = 'default';
  }

  // Always restore controls & clear ephemeral previews unless the new state uses them
  if (next.kind !== 'dragging-comp' && next.kind !== 'replugging') {
    simScene.controls.enabled = true;
    simScene.setDragPlaneY(null);
  }
  if (next.kind !== 'wiring' && next.kind !== 'replugging') {
    simScene.setPreviewWire(null, null);
    setWireTargetUI(null);
    wiringBanner.classList.add('hidden');
  }
  if (next.kind !== 'wiring' && next.kind !== 'replugging' && next.kind !== 'dragging-comp') {
    simScene.showBreadboardBusHighlights([]);
    clearPlacementAid();
  }

  hoveredCompUid = null;
  hoveredWireUid = null;
  hoveredPlug = null;

  // Sync topbar mode pills, layer switcher, edit action buttons, panel visibility & palette dim state
  const isReadOnly = next.kind === 'inspect' || next.kind === 'play';
  btnModeEdit.classList.toggle('active', !isReadOnly);
  btnModeInspect.classList.toggle('active', next.kind === 'inspect');
  btnModePlay.classList.toggle('active', next.kind === 'play');
  paletteAside.classList.toggle('view-muted', isReadOnly);
  layerSwitchEl?.classList.toggle('view-muted', isReadOnly);
  syncHistoryButtons();
  btnClear.disabled = isReadOnly;
  syncPanelLayout();

  if (next.kind === 'wire-focus') {
    selectedWireUid = next.wireUid;
    selectedCompUid = null;
    wireTraceMode = 'net';
    statusModeEl.textContent = '导线聚焦中：可直接拖动两端端点改接（点空白处或按 Esc 退出聚焦）';
  } else if (next.kind === 'edit-idle') {
    selectedWireUid = null;
    wireTraceMode = 'net';
    if (mcuEditor.isOpen()) mcuEditor.setReadOnly(false);
    statusModeEl.textContent =
      '✏️ 编辑模式 (E)：拖拽摆放元件 ｜ 点左侧「连接导线」色块连线 ｜ 拖动导线端点改接';
  } else if (next.kind === 'inspect') {
    wireTraceMode = 'net';
    if (mcuEditor.isOpen()) mcuEditor.setReadOnly(true);
    statusModeEl.textContent =
      '🔍 检查模式 (I)：点击查看连接 ｜ 选中后可操作开关等元件';
  } else if (next.kind === 'play') {
    selectedCompUid = null;
    selectedWireUid = null;
    wireTraceMode = 'net';
    mcuEditor.close();
    if (!running) setRunning(true);
    statusModeEl.textContent =
      '👁️ 预览模式 (P)：沉浸实景运行中（点击开关/马达、按住轻触按键、拖动电位器旋钮直接操作）';
  }

  if (prevKind === 'wiring' || next.kind === 'wiring') {
    syncPaletteUI();
  }
  syncInspectorUI();
}

function enterWiringState(wireItem: WirePaletteItem) {
  const keepStart = state.kind === 'wiring' ? state.start : null;
  selectedCompUid = null;
  selectedWireUid = null;
  transitionTo({ kind: 'wiring', color: wireItem.color, label: wireItem.name, start: keepStart });
  if (keepStart) {
    simScene.setPreviewWire(
      keepStart.worldPos,
      keepStart.worldPos,
      wireItem.color,
      'none',
      keepStart.endpoint.type === 'hole' ? 'male' : 'female',
      null
    );
    wiringBanner.textContent = `🔌 连续连线【${wireItem.name} · ${wireItem.badge}】：已选起点，请点击终点空孔/针脚完成（Esc / 右键结束）`;
  } else {
    simScene.setPreviewWire(null, null);
    setWireTargetUI(null);
    wiringBanner.textContent = `🔌 连续连线【${wireItem.name} · ${wireItem.badge}】：依次点击起点和终点连线（Esc / 右键 / 点空白处结束）`;
  }
  wiringBanner.classList.remove('hidden');
  statusModeEl.textContent = `已选【${wireItem.name}】：外壳已自动透视，点两个空孔/针脚即可连续连线（再点色块或 Esc 退出）`;
}

function rebuildScene() {
  wireTargetOccupancy = null;
  simScene.syncCircuitGeometry(components, wires);
  stepSimulation(0.016);
  measurements.invalidate();
  lastPinTagOwner = null;
  syncInspectorUI();
  mcuEditor.syncTelemetry(components, lastSimResult);
  scheduleAutosave();
}

function stepSimulation(dt: number) {
  const drag = state.kind === 'dragging-comp' ? state : null;
  // Keep the committed topology stable during previews; detach only the individual lifted part.
  const simComponents = drag?.beforeMove?.components ?? components;
  const detachedCompUid = drag?.beforeMove && !drag.isCarrierMove ? drag.compUid : null;
  const detachedWireUid = state.kind === 'replugging' && state.dragStarted ? state.wireUid : null;
  lastSimResult = solver.step(dt, running, simComponents, wires, detachedCompUid, detachedWireUid);
}

/** Preview an axle lift together with the parts mounted on it. */
function liftAxleAssembly(
  axleUid: string,
  targetHubY: number,
  originalHeights: Map<string, number>,
  draggingUid?: string
): boolean {
  const axle = components.find((c) => c.uid === axleUid);
  if (!axle || Math.abs(getMechanicalHubY(axle) - targetHubY) < 1e-4) return false;
  const members = new Set(getMechanicalAssembly(components, axle));
  for (const part of components) {
    if (getCatalogItem(part.modelId).kind === 'gear' && isMechanicalJointSeated(axle, part)) members.add(part);
  }
  const elevations = [...members]
    .filter((part) => part.uid !== draggingUid)
    .map((part) => ({ part, y: Number(getMechanicalBaseYAtHub(part, targetHubY).toFixed(4)) }));
  if (elevations.some(({ y }) => y < 0 || y > MAX_COMPONENT_ELEVATION)) return false;
  for (const { part, y } of elevations) {
    if (!originalHeights.has(part.uid)) originalHeights.set(part.uid, part.y ?? 0);
    part.y = y;
  }
  return true;
}

/**
 * Clamp a component (plus any rigidly carried riders) strictly inside the workbench boundaries.
 * Preserves PITCH grid alignment when clamping to an edge so parts never overhang outside the desk!
 */
function clampPlacementToWorkbench(
  modelId: string,
  selfComp: Pick<SimComponentInstance, 'modelId' | 'customValue' | 'customSize'> | undefined,
  x: number,
  z: number,
  rotQuarter: number,
  riders?: CarrierRiderSnapshot[],
  ridersOrigPose?: { x: number; z: number; rotQuarter: number }
): { x: number; z: number; clamped: boolean } {
  const fp = getCompFootprintXZ(modelId, selfComp, 0, 0, rotQuarter);
  let minRelX = fp.cx - fp.w * 0.5;
  let maxRelX = fp.cx + fp.w * 0.5;
  let minRelZ = fp.cz - fp.d * 0.5;
  let maxRelZ = fp.cz + fp.d * 0.5;

  if (riders && riders.length > 0 && ridersOrigPose) {
    const dRot = (((rotQuarter - ridersOrigPose.rotQuarter) % 4) + 4) % 4;
    for (const r of riders) {
      const rc = r.component;
      const [rdx, rdz] = rotateGridOffset(r.origX - ridersOrigPose.x, r.origZ - ridersOrigPose.z, dRot);
      const rfp = getCompFootprintXZ(rc.modelId, rc, rdx, rdz, (r.origRotQuarter + dRot) % 4);
      minRelX = Math.min(minRelX, rfp.cx - rfp.w * 0.5);
      maxRelX = Math.max(maxRelX, rfp.cx + rfp.w * 0.5);
      minRelZ = Math.min(minRelZ, rfp.cz - rfp.d * 0.5);
      maxRelZ = Math.max(maxRelZ, rfp.cz + rfp.d * 0.5);
    }
  }

  const margin = 0.08;
  const rawMinX = -WORKBENCH_HALF_W + margin - minRelX;
  const rawMaxX = WORKBENCH_HALF_W - margin - maxRelX;
  const rawMinZ = -WORKBENCH_HALF_D + margin - minRelZ;
  const rawMaxZ = WORKBENCH_HALF_D - margin - maxRelZ;

  const clampAxis = (v: number, lo: number, hi: number): [number, boolean] => {
    if (lo > hi) return [Number(((lo + hi) * 0.5).toFixed(4)), true];
    if (v < lo) {
      const snapped = Math.ceil((lo - 1e-6) / PITCH) * PITCH;
      return [Number((snapped <= hi ? snapped : lo).toFixed(4)), true];
    }
    if (v > hi) {
      const snapped = Math.floor((hi + 1e-6) / PITCH) * PITCH;
      return [Number((snapped >= lo ? snapped : hi).toFixed(4)), true];
    }
    return [v, false];
  };

  const [cx, clampedX] = clampAxis(x, rawMinX, rawMaxX);
  const [cz, clampedZ] = clampAxis(z, rawMinZ, rawMaxZ);
  return { x: cx, z: cz, clamped: clampedX || clampedZ };
}

/** Parts that may plug into or rest on top of a breadboard (excludes chassis/decks/drivetrain & breadboards themselves) */
function isBoardMountableKind(kind: string): boolean {
  return (
    kind !== 'breadboard' &&
    kind !== 'chassis' &&
    kind !== 'deck' &&
    kind !== 'wheel' &&
    kind !== 'caster' &&
    kind !== 'axle'
  );
}

/** Treat desk (Y=0) & chassis deck (Y=0.72), or L2 (1.6) & chassis-mounted deck (2.28), as reachable within one tier (< half LAYER_HEIGHT 0.80) */
function isBoardReachableFromY(boardY: number, preferredY: number): boolean {
  return Math.abs(boardY - preferredY) <= 0.78;
}

/** Return the closest component/pin raycast hit that is NOT occluded behind a closer breadboard */
function pickUnoccludedCompHit(
  hit: ReturnType<typeof simScene.raycastWorkbench>,
  preferPin = false
): THREE.Intersection | null {
  const boardDist = hit.boardHits[0]?.distance ?? Infinity;
  const first = preferPin ? hit.pinHits[0] : hit.compHits[0];
  const second = preferPin ? hit.compHits[0] : hit.pinHits[0];
  if (first && first.distance <= boardDist + 0.01) return first;
  if (second && second.distance <= boardDist + 0.01) return second;
  return null;
}

function pickCarrierHit(
  hit: ReturnType<typeof simScene.raycastWorkbench>,
  frontCompHit = pickUnoccludedCompHit(hit)
): THREE.Intersection | undefined {
  return frontCompHit ? (frontCompHit.object.userData.isCarrier ? frontCompHit : undefined) : hit.boardHits[0];
}

function isSeatedOnChassisDeck(comp: SimComponentInstance): boolean {
  const kind = getCatalogItem(comp.modelId).kind;
  const cy = comp.y ?? 0;
  if (kind === 'chassis' || kind === 'wheel' || kind === 'caster') return false;
  if (Math.abs(cy - CHASSIS_DECK_SURFACE_Y) > 0.08) return false;
  return components.some((ch) => {
    if (ch.uid === comp.uid || getCatalogItem(ch.modelId).kind !== 'chassis') return false;
    const dims = getCarrierDimensions(ch);
    const odd = ((ch.rotQuarter % 2) + 2) % 2 === 1;
    const hw = (odd ? dims.d : dims.w) * 0.5 + 0.1;
    const hd = (odd ? dims.w : dims.d) * 0.5 + 0.1;
    return Math.abs(comp.x - ch.x) <= hw && Math.abs(comp.z - ch.z) <= hd;
  });
}

function getMotorDragLift(comp: SimComponentInstance): number {
  if (comp.motorSnapLift !== undefined) return comp.motorSnapLift;
  // Ground-tier motors from saves without a recorded lift can still be seated in a hub.
  const y = comp.y ?? 0;
  if (y <= 0 || y >= LAYER_HEIGHT / 2 || getMotorPinionTeeth(comp) > 0) return 0;
  const snap = findMotorDirectDriveSnap(comp.modelId, comp.x, y, comp.z, components, comp.uid);
  return snap && snap.rotQuarter === comp.rotQuarter && Math.abs(snap.y - y) < 1e-4 &&
    Math.hypot(snap.x - comp.x, snap.z - comp.z) < 1e-4 ? y : 0;
}

function computeSmartAlignGuides(
  modelId: string,
  selfComp: Pick<SimComponentInstance, 'modelId' | 'customValue' | 'customSize'> | undefined,
  x: number,
  y: number,
  z: number,
  rotQuarter: number,
  surfaceY: number,
  carrierUid: string | null,
  ignoreCompUid: string | undefined,
  tol: number,
  axisLock: 'x' | 'z' | null,
  ignoreUids?: ReadonlySet<string>
): { dx: number; dz: number; guides: PlacementAlignGuide[] } {
  const fp = getCompFootprintXZ(modelId, selfComp, x, z, rotQuarter);
  let bestDx = tol + 1;
  let bestXGuide: PlacementAlignGuide | null = null;
  let bestDz = tol + 1;
  let bestZGuide: PlacementAlignGuide | null = null;

  for (const other of components) {
    if (other.uid === ignoreCompUid || ignoreUids?.has(other.uid)) continue;
    const oSpec = getCatalogItem(other.modelId);
    const isCarrierCenter =
      (oSpec.kind === 'chassis' || oSpec.kind === 'deck') &&
      (carrierUid === other.uid || carrierUid === null);
    if (!isCarrierCenter) {
      if (oSpec.kind === 'breadboard') continue;
      if (Math.abs((other.y ?? 0) - y) > 0.85) continue;
    }
    const ofp = getCompFootprintXZ(other.modelId, other, other.x, other.z, other.rotQuarter);
    const guideColor = isCarrierCenter ? 0xf59e0b : 0x22d3ee;

    if (axisLock !== 'z') {
      const diffX = ofp.cx - fp.cx;
      if (Math.abs(diffX) <= tol && Math.abs(diffX) < Math.abs(bestDx)) {
        bestDx = diffX;
        bestXGuide = {
          axis: 'x',
          coord: ofp.cx,
          from: Math.min(fp.cz - fp.d * 0.5, ofp.cz - ofp.d * 0.5) - 0.4,
          to: Math.max(fp.cz + fp.d * 0.5, ofp.cz + ofp.d * 0.5) + 0.4,
          y: surfaceY,
          color: guideColor
        };
      }
    }
    if (axisLock !== 'x') {
      const diffZ = ofp.cz - fp.cz;
      if (Math.abs(diffZ) <= tol && Math.abs(diffZ) < Math.abs(bestDz)) {
        bestDz = diffZ;
        bestZGuide = {
          axis: 'z',
          coord: ofp.cz,
          from: Math.min(fp.cx - fp.w * 0.5, ofp.cx - ofp.w * 0.5) - 0.4,
          to: Math.max(fp.cx + fp.w * 0.5, ofp.cx + ofp.w * 0.5) + 0.4,
          y: surfaceY,
          color: guideColor
        };
      }
    }
  }

  const guides: PlacementAlignGuide[] = [];
  if (bestXGuide) guides.push(bestXGuide);
  if (bestZGuide) guides.push(bestZGuide);
  return {
    dx: bestXGuide ? bestDx : 0,
    dz: bestZGuide ? bestDz : 0,
    guides
  };
}

function findCarrierSurfaceAt(
  x: number,
  z: number,
  preferredY: number,
  specKind: string,
  ignoreCompUid?: string,
  ignoreUids?: ReadonlySet<string>
): { carrier: SimComponentInstance; surfaceY: number } | null {
  let best: { carrier: SimComponentInstance; surfaceY: number } | null = null;
  let bestDist = Infinity;
  for (const carrier of components) {
    if (carrier.uid === ignoreCompUid || ignoreUids?.has(carrier.uid)) continue;
    const cSpec = getCatalogItem(carrier.modelId);
    if (cSpec.deckSurfaceY === undefined) continue;
    if (specKind === 'deck' && cSpec.kind === 'deck') continue;
    const { w, d } = getCarrierDimensions(carrier);
    const [localX, localZ] = rotateGridOffset(x - carrier.x, z - carrier.z, -carrier.rotQuarter);
    if (Math.abs(localX) > w * 0.5 || Math.abs(localZ) > d * 0.5) continue;
    if (cSpec.kind === 'deck' && isPointInDeckWireNotch(w, d, localX, localZ)) continue;
    const baseY = carrier.y ?? 0;
    const surfaceY = baseY + cSpec.deckSurfaceY;
    const dist = Math.abs(surfaceY - preferredY);
    const eligible = cSpec.kind === 'chassis'
      ? preferredY >= baseY - 0.35 && preferredY <= surfaceY + 0.35
      : dist <= 0.95;
    if (eligible && dist < bestDist) {
      bestDist = dist;
      best = { carrier, surfaceY };
    }
  }
  return best;
}

function computeSnappedPlacement(
  modelId: string,
  worldX: number,
  worldZ: number,
  preferredY = activeWorkLayer * LAYER_HEIGHT,
  ignoreCompUid?: string,
  rotQuarter = 0,
  axisLock: 'x' | 'z' | null = null,
  ignoreAlignUids?: ReadonlySet<string>,
  options: {
    riders?: CarrierRiderSnapshot[];
    ridersOrigPose?: { x: number; z: number; rotQuarter: number };
    snapMotor?: boolean;
    rigidAssembly?: boolean;
  } = {}
) {
  const spec = getCatalogItem(modelId);
  const selfComp = ignoreCompUid ? components.find((c) => c.uid === ignoreCompUid) : undefined;
  const boards = options.rigidAssembly ? [] : components.filter(
    (c) =>
      getCatalogItem(c.modelId).kind === 'breadboard' &&
      c.uid !== ignoreCompUid &&
      !ignoreAlignUids?.has(c.uid)
  );
  const gridX = options.rigidAssembly ? options.ridersOrigPose?.x ?? 0 : 0;
  const gridZ = options.rigidAssembly ? options.ridersOrigPose?.z ?? 0 : 0;
  let x = axisLock === 'z' ? worldX : gridX + snapCoord(worldX - gridX);
  let z = axisLock === 'x' ? worldZ : gridZ + snapCoord(worldZ - gridZ);
  let y = preferredY;
  let ghostY = preferredY;
  let outRotQuarter = ((rotQuarter % 4) + 4) % 4;
  let onBoard = false;
  let overHolelessBoard = false;
  let snapHint = '';
  let liftAxle: { uid: string; targetHubY: number } | null = null;
  let matedAxleUid: string | null = null;
  let mechanicalMateUid: string | null = null;
  let motorSnapLift: number | undefined;
  let gearMeshPoint: { x: number; y: number; z: number } | null = null;
  const guides: PlacementAlignGuide[] = [];

  // 1) Breadboard placement on the SAME working tier (includes breadboards seated on the elevated 2WD chassis!)
  if (spec.kind !== 'breadboard' && boards.length > 0) {
    const sameLayerBoards = boards
      .filter((b) => isBoardReachableFromY(b.y ?? 0, preferredY))
      .sort((a, b) => (b.y ?? 0) - (a.y ?? 0));
    if (sameLayerBoards.length > 0) {
      if (spec.pins.length > 0) {
        let snappedValid = false;
        for (const b of sameLayerBoards) {
          const by = b.y ?? 0;
          const bSpec = getCatalogItem(b.modelId);
          const odd = ((b.rotQuarter % 2) + 2) % 2 === 1;
          const hw = (odd ? bSpec.size.d : bSpec.size.w) * 0.5 + 0.25;
          const hd = (odd ? bSpec.size.w : bSpec.size.d) * 0.5 + 0.25;
          if (Math.abs(worldX - b.x) <= hw && Math.abs(worldZ - b.z) <= hd) {
            const candX = b.x + Math.round((worldX - b.x) / PITCH) * PITCH;
            const candZ = b.z + Math.round((worldZ - b.z) / PITCH) * PITCH;
            const allPinsHitRealHoles = spec.pins.every((p) => {
              const wp = getPinWorldXZ(candX, candZ, rotQuarter, p.gx, p.gz);
              return findNearestBoardHole([b], wp.x, wp.z, HOLE_SNAP_RADIUS, by) !== null;
            });
            if (allPinsHitRealHoles) {
              x = candX;
              z = candZ;
              y = by;
              ghostY = by + BREADBOARD_TOP_Y;
              onBoard = true;
              snappedValid = true;
              break;
            }
          }
        }
        if (!snappedValid) {
          let hoveredBoardTopY: number | null = null;
          let hoveredBoardY = preferredY;
          for (const p of spec.pins) {
            const wp = getPinWorldXZ(worldX, worldZ, rotQuarter, p.gx, p.gz);
            const over = findBreadboardAtXZ(sameLayerBoards, wp.x, wp.z);
            if (over) {
              hoveredBoardTopY = over.topY;
              hoveredBoardY = over.board.y ?? 0;
              break;
            }
          }
          if (hoveredBoardTopY !== null) {
            x = worldX;
            z = worldZ;
            y = hoveredBoardY;
            ghostY = hoveredBoardTopY;
            overHolelessBoard = true;
          }
        }
      } else if (isBoardMountableKind(spec.kind)) {
        const over = findBreadboardAtXZ(sameLayerBoards, x, z);
        if (over) {
          y = over.board.y ?? 0;
          ghostY = over.topY;
        }
      }
    }
  }

  const canStackOnDeckBase =
    !options.rigidAssembly &&
    !onBoard &&
    !overHolelessBoard &&
    spec.kind !== 'chassis' &&
    spec.kind !== 'wheel' &&
    spec.kind !== 'caster' &&
    spec.kind !== 'axle';

  // 2) Mechanical magnetic alignment (skipped when user explicitly holds Shift axis-lock for straight linear travel):
  //    - Coaxial wheel <-> axle <-> gear
  //    - Axle -> chassis rear bearing bore & Wheel -> chassis wheel cutout center
  //    - Motor pinion <-> spur gear external radial meshing (exact pitch-circle separation!)
  let snappedToDrivetrain = false;
  const canSnapDrivetrain = !options.rigidAssembly && !onBoard && !overHolelessBoard && axisLock === null;
  if (canSnapDrivetrain && spec.kind === 'gear') {
    const gearTeeth = getGearTeeth({ customValue: selfComp?.customValue });
    const minGearHubY = getGearHubLocalY(gearTeeth, 0);
    for (const other of components) {
      if (other.uid === ignoreCompUid) continue;
      const oSpec = getCatalogItem(other.modelId);
      if (oSpec.kind !== 'axle') continue;
      const [aAx, aAz] = rotateGridOffset(0, 1, other.rotQuarter);
      const dx = x - other.x;
      const dz = z - other.z;
      const axialProj = dx * aAx + dz * aAz;
      const perpDist = Math.hypot(dx - axialProj * aAx, dz - axialProj * aAz);
      if (perpDist <= 0.65 && Math.abs(axialProj) <= getAxleWorldLength(other) * 0.5 + 0.15) {
        const [gAx, gAz] = rotateGridOffset(1, 0, outRotQuarter);
        if (Math.abs(gAx * aAx + gAz * aAz) < 0.95) outRotQuarter = (outRotQuarter + 1) % 4;
        x = other.x + axialProj * aAx;
        z = other.z + axialProj * aAz;
        matedAxleUid = other.uid;
        mechanicalMateUid = other.uid;
        const axleHubY = (other.y ?? 0) + AXLE_HUB_LOCAL_Y;
        if (axleHubY >= minGearHubY - 1e-4) {
          y = getGearBaseYAtHub(gearTeeth, axleHubY);
          ghostY = y;
          snapHint = '已自动同轴套入车轴';
        } else {
          y = 0;
          ghostY = 0;
          liftAxle = { uid: other.uid, targetHubY: minGearHubY };
          snapHint = '已同轴套入车轴（车轴将自动抬升穿入齿轮中心）';
        }
        snappedToDrivetrain = true;
        // Also check if sliding along the axle aligns coaxially with a nearby motor pinion!
        const axleMesh = findAxleGearMeshPoint(
          selfComp?.customValue,
          x,
          y,
          z,
          outRotQuarter,
          components,
          ignoreCompUid
        );
        if (axleMesh) {
          x = axleMesh.x;
          z = axleMesh.z;
          gearMeshPoint = axleMesh.meshPoint;
          snapHint = axleMesh.hint;
        }
        break;
      }
    }
    if (!snappedToDrivetrain) {
      const preDeck = findCarrierSurfaceAt(x, z, preferredY, spec.kind, ignoreCompUid);
      const gearTestY = preDeck ? preDeck.surfaceY : y;
      const meshSnap = findExternalGearMeshSnap(
        'gear',
        modelId,
        selfComp?.customValue,
        x,
        gearTestY,
        z,
        outRotQuarter,
        components,
        ignoreCompUid
      );
      if (meshSnap) {
        x = meshSnap.x;
        z = meshSnap.z;
        y = gearTestY;
        ghostY = gearTestY;
        outRotQuarter = meshSnap.rotQuarter;
        gearMeshPoint = meshSnap.meshPoint;
        snapHint = meshSnap.hint;
        snappedToDrivetrain = true;
      }
    }
  } else if (canSnapDrivetrain && spec.kind === 'axle') {
    const axleHalfLen = getAxleWorldLength(selfComp ?? { customValue: undefined }) * 0.5;
    for (const targetKind of ['wheel', 'gear'] as const) {
      if (snappedToDrivetrain) break;
      for (const other of components) {
        if (other.uid === ignoreCompUid) continue;
        const oSpec = getCatalogItem(other.modelId);
        if (oSpec.kind !== targetKind) continue;
        const [tAx, tAz] = rotateGridOffset(1, 0, other.rotQuarter);
        const dx = x - other.x;
        const dz = z - other.z;
        const axialProj = dx * tAx + dz * tAz;
        const perpDist = Math.hypot(dx - axialProj * tAx, dz - axialProj * tAz);
        const maxPerp = targetKind === 'wheel' ? 0.85 : 0.7;
        const maxAxial = axleHalfLen + (targetKind === 'wheel' ? 0.45 : 0.25);
        if (perpDist <= maxPerp && Math.abs(axialProj) <= maxAxial) {
          if (targetKind === 'wheel' && simScene.hasMotorWheelAdapter(other.uid)) {
            snapHint = '轮毂已安装电机转接套，先移开电机再套入车轴';
            continue;
          }
          const [aAx, aAz] = rotateGridOffset(0, 1, outRotQuarter);
          if (Math.abs(aAx * tAx + aAz * tAz) < 0.95) outRotQuarter = (outRotQuarter + 1) % 4;
          x = other.x + axialProj * tAx;
          z = other.z + axialProj * tAz;
          const targetHubY =
            targetKind === 'wheel'
              ? (other.y ?? 0) + oSpec.size.h * 0.5
              : (other.y ?? 0) + getGearHubLocalY(getGearTeeth(other), other.y ?? 0);
          y = Math.max(0, targetHubY - AXLE_HUB_LOCAL_Y);
          ghostY = y;
          snappedToDrivetrain = true;
          mechanicalMateUid = other.uid;
          snapHint =
            targetKind === 'wheel'
              ? '已自动旋转并抬升穿入轮胎轮毂'
              : '已自动旋转并抬升穿入齿轮中心';
          break;
        }
      }
    }
    const axlePose = { uid: ignoreCompUid ?? '', modelId, x, y, z, rotQuarter: outRotQuarter, customValue: selfComp?.customValue };
    const motorSnap = !snappedToDrivetrain && options.snapMotor !== false
      ? findAxleMotorSnap(axlePose, components)
      : null;
    if (motorSnap && isWithinWorkbench({ ...axlePose, ...motorSnap })) {
      x = motorSnap.x;
      z = motorSnap.z;
      y = motorSnap.y;
      ghostY = y;
      outRotQuarter = motorSnap.rotQuarter;
      gearMeshPoint = motorSnap.meshPoint;
      snapHint = motorSnap.hint;
      snappedToDrivetrain = true;
      mechanicalMateUid = motorSnap.targetUid;
    }
    // Snap axle directly into a nearby RC chassis rear bearing bore!
    if (!snappedToDrivetrain) {
      for (const ch of components) {
        if (ch.uid === ignoreCompUid) continue;
        if (getCatalogItem(ch.modelId).kind !== 'chassis') continue;
        const dims = getCarrierDimensions(ch);
        const lay = getChassisLayout(dims.w, dims.d);
        const invRot = (4 - ((ch.rotQuarter % 4) + 4) % 4) % 4;
        const [lx, lz] = rotateGridOffset(x - ch.x, z - ch.z, invRot);
        if (Math.abs(lx - lay.axleX) <= 0.72 && Math.abs(lz) <= lay.hd + 0.5) {
          const snapLz = Math.abs(lz) <= 0.55 ? 0 : lz;
          const [wx, wz] = rotateGridOffset(lay.axleX, snapLz, ch.rotQuarter);
          x = ch.x + wx;
          z = ch.z + wz;
          outRotQuarter = ((ch.rotQuarter % 2) + 2) % 2; // Axle runs along chassis Z
          y = Math.max(0, (ch.y ?? 0) + WHEEL_HUB_Y - AXLE_HUB_LOCAL_Y);
          ghostY = y;
          snappedToDrivetrain = true;
          snapHint = '已自动穿入底盘后桥轴承孔';
          break;
        }
      }
    }
  } else if (canSnapDrivetrain && spec.kind === 'wheel') {
    for (const other of components) {
      if (other.uid === ignoreCompUid) continue;
      const oSpec = getCatalogItem(other.modelId);
      if (oSpec.kind !== 'axle') continue;
      const [aAx, aAz] = rotateGridOffset(0, 1, other.rotQuarter);
      const dx = x - other.x;
      const dz = z - other.z;
      const axialProj = dx * aAx + dz * aAz;
      const perpDist = Math.hypot(dx - axialProj * aAx, dz - axialProj * aAz);
      if (perpDist <= 0.85 && Math.abs(axialProj) <= getAxleWorldLength(other) * 0.5 + 0.45) {
        const [wAx, wAz] = rotateGridOffset(1, 0, outRotQuarter);
        if (Math.abs(wAx * aAx + wAz * aAz) < 0.95) outRotQuarter = (outRotQuarter + 1) % 4;
        x = other.x + axialProj * aAx;
        z = other.z + axialProj * aAz;
        const axleHubY = (other.y ?? 0) + AXLE_HUB_LOCAL_Y;
        y = Math.max(preferredY, axleHubY - spec.size.h * 0.5);
        ghostY = y;
        snappedToDrivetrain = true;
        matedAxleUid = other.uid;
        mechanicalMateUid = other.uid;
        const wheelHubY = y + spec.size.h * 0.5;
        if (wheelHubY - axleHubY > 1e-4) {
          liftAxle = { uid: other.uid, targetHubY: wheelHubY };
          snapHint = '已同轴装配到车轴（车轴将自动抬升至轮毂中心）';
        } else {
          snapHint = '已同轴装配到车轴';
        }
        break;
      }
    }
    // Snap wheel cleanly into a nearby chassis left/right wheel cutout!
    if (!snappedToDrivetrain) {
      for (const ch of components) {
        if (ch.uid === ignoreCompUid) continue;
        if (getCatalogItem(ch.modelId).kind !== 'chassis') continue;
        const dims = getCarrierDimensions(ch);
        const lay = getChassisLayout(dims.w, dims.d);
        const invRot = (4 - ((ch.rotQuarter % 4) + 4) % 4) % 4;
        const [lx, lz] = rotateGridOffset(x - ch.x, z - ch.z, invRot);
        const sideSign = lz >= 0 ? 1 : -1;
        const idealZ = sideSign * lay.wheelZ;
        if (Math.hypot(lx - lay.axleX, lz - idealZ) <= 0.82) {
          const [wx, wz] = rotateGridOffset(lay.axleX, idealZ, ch.rotQuarter);
          x = ch.x + wx;
          z = ch.z + wz;
          outRotQuarter = (ch.rotQuarter + 1) % 4; // Wheel axle parallel to chassis Z
          y = 0;
          ghostY = 0;
          snappedToDrivetrain = true;
          snapHint = '已自动对准底盘轮槽中心';
          break;
        }
      }
    }
  } else if (canSnapDrivetrain && spec.kind === 'motor' && options.snapMotor !== false) {
    const preDeck = findCarrierSurfaceAt(x, z, preferredY, spec.kind, ignoreCompUid);
    const motorTestY = preDeck?.surfaceY ?? y;
    const bareShaft = getMotorPinionTeeth({ customValue: selfComp?.customValue }) === 0;
    const directSnap = bareShaft ? findMotorDirectDriveSnap(modelId, x, motorTestY, z, components, ignoreCompUid) : null;
    const meshSnap = bareShaft ? directSnap : findExternalGearMeshSnap(
      'motor', modelId, selfComp?.customValue, x, motorTestY, z, outRotQuarter, components, ignoreCompUid
    );
    if (meshSnap) {
      const snapY = directSnap?.y ?? motorTestY;
      const snapDeck = directSnap && findCarrierSurfaceAt(meshSnap.x, meshSnap.z, preferredY, spec.kind, ignoreCompUid);
      const boardY = directSnap ? resolveComponentBaseY({
        uid: ignoreCompUid ?? '', modelId, x: meshSnap.x, z: meshSnap.z, y: snapY, rotQuarter: meshSnap.rotQuarter
      }, boards) : snapY;
      if ((!snapDeck || snapDeck.surfaceY <= snapY + 1e-4) && Math.abs(boardY - snapY) < 1e-4) {
        x = meshSnap.x;
        z = meshSnap.z;
        y = snapY;
        ghostY = snapY;
        outRotQuarter = meshSnap.rotQuarter;
        gearMeshPoint = meshSnap.meshPoint;
        snapHint = meshSnap.hint;
        snappedToDrivetrain = true;
        matedAxleUid = directSnap?.targetUid ?? null;
        mechanicalMateUid = directSnap?.targetUid ?? null;
        liftAxle = directSnap?.liftAxle ?? null;
        if (directSnap && snapY > preferredY + 1e-4) {
          motorSnapLift = Number((snapY - preferredY).toFixed(4));
        }
      }
    }
  }

  // 3) Auto-stack onto carrier decks (acrylic chassis / 2nd-tier standoff deck) matching the current layer!
  let carrierMatch: { carrier: SimComponentInstance; surfaceY: number } | null = null;
  if (canStackOnDeckBase && !snappedToDrivetrain) {
    carrierMatch = findCarrierSurfaceAt(x, z, preferredY, spec.kind, ignoreCompUid, ignoreAlignUids);
    if (carrierMatch) {
      y = carrierMatch.surfaceY;
      ghostY = carrierMatch.surfaceY;
    }
  } else if (canStackOnDeckBase) {
    carrierMatch = findCarrierSurfaceAt(x, z, preferredY, spec.kind, ignoreCompUid, ignoreAlignUids);
  }

  // 4) Smart Guides alignment in free 3D space (mild magnetic alignment to peer component centers & carrier centerlines)
  const surfaceY = onBoard || overHolelessBoard ? ghostY : carrierMatch ? carrierMatch.surfaceY : 0;
  if (!options.rigidAssembly && !onBoard && !overHolelessBoard && !snappedToDrivetrain) {
    const aligned = computeSmartAlignGuides(
      modelId,
      selfComp,
      x,
      y,
      z,
      outRotQuarter,
      surfaceY,
      carrierMatch?.carrier.uid ?? '',
      ignoreCompUid,
      0.16,
      axisLock,
      ignoreAlignUids
    );
    if (aligned.dx !== 0) x = Number((x + aligned.dx).toFixed(4));
    if (aligned.dz !== 0) z = Number((z + aligned.dz).toFixed(4));
    guides.push(...aligned.guides);
  }

  // 4.5) Enforce strict workbench perimeter bounds (never allow dragging parts or carried assemblies off the desk!)
  let clampedToDesk = false;
  if (!onBoard) {
    const bounded = clampPlacementToWorkbench(
      modelId,
      selfComp,
      x,
      z,
      outRotQuarter,
      options.riders,
      options.ridersOrigPose
    );
    x = bounded.x;
    z = bounded.z;
    clampedToDesk = bounded.clamped;
  }

  // 5) Build precision 3D placement aid snapshot (consumed zero-alloc by simScene.setPlacementAid)
  const finalFp = getCompFootprintXZ(modelId, selfComp, x, z, outRotQuarter);
  const aid: PlacementAidState = {
    cx: finalFp.cx,
    cz: finalFp.cz,
    w: finalFp.w,
    d: finalFp.d,
    partY: y,
    surfaceY,
    onBoard: onBoard || overHolelessBoard,
    axisLock,
    guides,
    gearMeshPoint
  };

  return {
    x,
    y,
    ghostY,
    z,
    rotQuarter: outRotQuarter,
    onBoard,
    overHolelessBoard,
    clampedToDesk,
    snapHint,
    liftAxle,
    matedAxleUid,
    mechanicalMateUid,
    motorSnapLift,
    aid
  };
}

function quickPlacePart(modelId: string) {
  if (state.kind !== 'edit-idle') transitionTo({ kind: 'edit-idle' });
  const item = getCatalogItem(modelId);
  const offset = (components.length % 5) * 0.56 - 1.12;
  const isMech = item.pins.length === 0 && item.kind !== 'breadboard';
  const defaultZ =
    item.kind === 'breadboard'
      ? 0
      : item.kind === 'chassis' || item.kind === 'deck'
        ? 5.2
        : isMech
          ? 4.2
          : item.kind === 'battery'
            ? -4.0
            : item.kind === 'motor'
              ? 3.8
              : -3.2;
  const baseY = item.kind === 'chassis' || item.kind === 'wheel' || item.kind === 'caster' ? 0 : activeWorkLayer * LAYER_HEIGHT;
  const bounded = clampPlacementToWorkbench(modelId, undefined, snapCoord(offset), snapCoord(defaultZ), 0);
  const inst: SimComponentInstance = {
    uid: nextUid(item.kind),
    modelId: item.modelId,
    x: bounded.x,
    y: baseY,
    z: bounded.z,
    rotQuarter: 0,
    switchClosed: item.kind === 'switch' ? true : item.kind === 'button' ? false : undefined,
    customValue: item.kind === 'potentiometer' || item.kind === 'ldr' ? 50 : undefined
  };
  if (!appendPlacedComponent(inst)) return;
  selectedCompUid = inst.uid;
  selectedWireUid = null;
  rebuildScene();
  if (item.kind === 'axle') {
    statusModeEl.textContent = '已放置【不锈钢驱动车轴】— 拖近任意轮胎即可自动旋转并抬升穿入轮毂同轴装配（也可把轮胎拖到车轴上）！';
  } else {
    statusModeEl.textContent = `已放置【${item.name}】（第 ${activeWorkLayer + 1} 层），可拖动摆放、按 R 旋转、按 [ / ] 升降层`;
  }
}

// ============================================================================
// 4. Topbar Controls, Presets, Undo & Delete
// ============================================================================
for (const p of SIM_PRESETS) {
  const opt = document.createElement('option');
  opt.value = p.id;
  opt.textContent = p.name;
  presetSelect.appendChild(opt);
}

presetSelect.addEventListener('change', () => {
  if (presetSelect.value) {
    loadPreset(presetSelect.value);
    presetSelect.value = '';
  }
});

function loadPreset(presetId: string, recordUndo = true) {
  const preset = SIM_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  projectReader?.abort();
  projectReader = null;
  if (state.kind === 'dragging-comp') transitionTo({ kind: 'edit-idle' });
  releaseComponentControls();
  if (recordUndo) pushUndo();
  const snap = preset.build();
  components = snap.components;
  wires = snap.wires;
  measurements.reset();
  mcuEditor.clearDrafts();
  selectedCompUid = null;
  selectedWireUid = null;
  solver.resetAllStates();
  setRunning(false);
  transitionTo({ kind: 'edit-idle' });
  rebuildScene();
  statusModeEl.textContent = `已加载【${preset.name}】— ${preset.summary}`;
}

function setRunning(next: boolean) {
  if (running && !next) measurements.freeze();
  running = next;
  if (running) buzzerAudio.unlock();
  else buzzerAudio.setLevel(0);
  btnRun.classList.toggle('running', running);
  btnRun.textContent = running ? '⏹ 停止' : '▶ 运行';
  if (!running) {
    stepSimulation(0);
    updateAlertBanner(lastSimResult);
  } else {
    stepSimulation(0.016);
  }
  if (selectedCompUid || selectedWireUid) {
    updateInspectorLiveNumbers(inspContent, selectedCompUid, selectedWireUid, lastSimResult);
  }
  mcuEditor.syncTelemetry(components, lastSimResult);
  measurements.update();
  if (state.kind === 'play') {
    statusModeEl.textContent = running
      ? '👁️ 预览模式 (P)：沉浸实景运行中（点击开关/马达、按住轻触按键、拖动电位器旋钮直接操作）'
      : '👁️ 预览模式 (P)：仿真已暂停（点击顶栏「▶ 运行」恢复通电）';
  }
}

function performUndo() {
  if (!isEditFamily()) return;
  if (state.kind === 'dragging-comp' && state.beforeMove) {
    transitionTo({ kind: 'edit-idle' });
    return;
  }
  const prev = undoStack.pop();
  if (!prev) return;
  releaseComponentControls();
  redoStack.push(cloneSnapshot({ components, wires }));
  if (redoStack.length > 40) redoStack.shift();
  components = prev.components;
  wires = prev.wires;
  selectedCompUid = null;
  selectedWireUid = null;
  solver.repairBurnedComponents();
  transitionTo({ kind: 'edit-idle' });
  rebuildScene();
  mcuEditor.syncHistory(components, lastSimResult);
}

function performRedo() {
  if (!isEditFamily()) return;
  if (state.kind === 'dragging-comp') transitionTo({ kind: 'edit-idle' });
  const nextSnap = redoStack.pop();
  if (!nextSnap) return;
  releaseComponentControls();
  undoStack.push(cloneSnapshot({ components, wires }));
  if (undoStack.length > 40) undoStack.shift();
  components = nextSnap.components;
  wires = nextSnap.wires;
  selectedCompUid = null;
  selectedWireUid = null;
  solver.repairBurnedComponents();
  transitionTo({ kind: 'edit-idle' });
  rebuildScene();
  mcuEditor.syncHistory(components, lastSimResult);
}

function exportProjectJson() {
  const snapshot = getCommittedProject();
  const json = serializeProject(snapshot, 'Circuit Sim 3D Project');
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  a.href = url;
  a.download = `circuit-sim-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  statusModeEl.textContent = `💾 已导出电路项目（${snapshot.components.length} 个元器件，${snapshot.wires.length} 根导线）`;
}

function importProjectJsonText(rawText: string, fileName?: string) {
  const res = parseAndValidateProject(rawText);
  if (!res.ok) {
    statusModeEl.textContent = `⛔ 导入失败：${res.error}`;
    return;
  }
  if (state.kind === 'dragging-comp') transitionTo({ kind: 'edit-idle' });
  releaseComponentControls();
  pushUndo();
  components = res.snapshot.components;
  wires = res.snapshot.wires;
  measurements.reset();
  mcuEditor.clearDrafts();
  uidCounter = Math.max(uidCounter, getMaxUidSuffix(components, wires));
  selectedCompUid = null;
  selectedWireUid = null;
  solver.resetAllStates();
  setRunning(false);
  transitionTo({ kind: 'edit-idle' });
  rebuildScene();
  simScene.fitCameraToCircuit('home');
  const warnSuffix = res.warnings.length > 0 ? `（已自动清理 ${res.warnings.length} 条异常项）` : '';
  statusModeEl.textContent = `📂 已导入${fileName ? `【${fileName}】` : '项目'}：${components.length} 个元器件、${wires.length} 根导线${warnSuffix}`;
}

function deleteSelected() {
  if (!isEditFamily() || state.kind === 'dragging-comp') return;
  releaseComponentControls();
  if (selectedWireUid) {
    pushUndo();
    wires = wires.filter((w) => w.uid !== selectedWireUid);
    selectedWireUid = null;
    transitionTo({ kind: 'edit-idle' });
    rebuildScene();
  } else if (selectedCompUid) {
    pushUndo();
    const uid = selectedCompUid;
    const removed = components.find((comp) => comp.uid === uid);
    components = components.filter((c) => c.uid !== uid);
    wires = wires.filter(
      (w) =>
        !(w.from.type === 'pin' && w.from.compUid === uid) &&
        !(w.to.type === 'pin' && w.to.compUid === uid) &&
        !(w.from.type === 'hole' && w.from.boardUid === uid) &&
        !(w.to.type === 'hole' && w.to.boardUid === uid)
    );
    settleBrokenAssemblies(removed);
    mcuEditor.deleteDraft(uid);
    selectedCompUid = null;
    rebuildScene();
  }
}

btnModeEdit.addEventListener('click', () => transitionTo({ kind: 'edit-idle' }));
btnModeInspect.addEventListener('click', () => transitionTo({ kind: 'inspect' }));
btnModePlay.addEventListener('click', () => transitionTo({ kind: 'play' }));
btnToggleLeft?.addEventListener('click', () => {
  userLeftCollapsed = !userLeftCollapsed;
  syncPanelLayout();
});
btnToggleRight?.addEventListener('click', () => {
  userRightCollapsed = !userRightCollapsed;
  syncPanelLayout();
});
btnRun.addEventListener('click', () => setRunning(!running));
btnRepair.addEventListener('click', () => {
  solver.repairBurnedComponents();
  stepSimulation(running ? 0.016 : 0);
  measurements.update();
  syncInspectorUI();
  mcuEditor.syncTelemetry(components, lastSimResult);
  updateAlertBanner(lastSimResult);
  statusModeEl.textContent = '已修复全部烧毁/过热元器件，可重新运行验证！';
});
btnXray.addEventListener('click', () => {
  xrayMode = !xrayMode;
  btnXray.classList.toggle('active', xrayMode);
  simScene.setXrayMode(xrayMode || altPeekActive);
});
btnThermal.addEventListener('click', () => {
  thermalMode = !thermalMode;
  btnThermal.classList.toggle('active', thermalMode);
  simScene.setThermalMode(thermalMode);
});
btnTheme?.addEventListener('click', () => {
  studioTheme = studioTheme === 'dark' ? 'light' : 'dark';
  btnTheme.classList.toggle('active', studioTheme === 'light');
  btnTheme.innerHTML =
    studioTheme === 'light'
      ? '<span class="tb-ico">🌙</span><span class="tb-lbl-wide">深色</span>'
      : '<span class="tb-ico">☀️</span><span class="tb-lbl-wide">浅色</span>';
  simScene.setStudioTheme(studioTheme);
  viewGizmo?.setTheme(studioTheme);
});
btnSound?.addEventListener('click', () => {
  const nextMuted = !buzzerAudio.isMuted();
  buzzerAudio.setMuted(nextMuted);
  if (!nextMuted) buzzerAudio.unlock();
  btnSound.classList.toggle('active', nextMuted);
  btnSound.innerHTML = nextMuted
    ? '<span class="tb-ico">🔇</span><span class="tb-lbl-wide">静音</span>'
    : '<span class="tb-ico">🔊</span><span class="tb-lbl-wide">声音</span>';
});
layerBtns.forEach((btn, idx) => {
  btn?.addEventListener('click', () => setWorkLayer(idx));
});
btnUndo.addEventListener('click', performUndo);
btnRedo?.addEventListener('click', performRedo);
btnExport?.addEventListener('click', exportProjectJson);
btnImport?.addEventListener('click', () => {
  if (importFileInput) {
    importFileInput.value = '';
    importFileInput.click();
  }
});
importFileInput?.addEventListener('change', () => {
  const file = importFileInput.files?.[0];
  if (!file) return;
  if (file.size > 4 * 1024 * 1024) {
    statusModeEl.textContent = '⛔ 项目文件超过 4MB 大小上限，已拒绝导入';
    return;
  }
  projectReader?.abort();
  const reader = new FileReader();
  projectReader = reader;
  reader.onload = () => {
    if (projectReader !== reader) return;
    projectReader = null;
    if (typeof reader.result === 'string') {
      importProjectJsonText(reader.result, file.name);
    }
  };
  reader.onerror = () => {
    if (projectReader !== reader) return;
    projectReader = null;
    statusModeEl.textContent = '⛔ 读取项目文件失败，请重试';
  };
  reader.readAsText(file);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) buzzerAudio.setLevel(0);
});
btnClear.addEventListener('click', () => {
  if (!isEditFamily()) return;
  projectReader?.abort();
  projectReader = null;
  if (state.kind === 'dragging-comp') transitionTo({ kind: 'edit-idle' });
  if (components.length === 0 && wires.length === 0) return;
  pushUndo();
  components = [];
  wires = [];
  measurements.reset();
  mcuEditor.clearDrafts();
  selectedCompUid = null;
  selectedWireUid = null;
  solver.resetAllStates();
  setRunning(false);
  transitionTo({ kind: 'edit-idle' });
  rebuildScene();
});

paletteSearch.addEventListener('input', syncPaletteUI);
syncPaletteUI();

// ============================================================================
// 5. Endpoint Resolution with Breadboard Same-Hole Occupancy Guard
// ============================================================================
function getWireTargetOccupancy() {
  if (wireTargetOccupancy?.interaction === state) return wireTargetOccupancy;
  const ignore = state.kind === 'replugging' ? { wireUid: state.wireUid, end: state.movingEnd } : undefined;
  const occupied = getOccupiedBreadboardHoles(components, wires, ignore);
  wireTargetOccupancy = { interaction: state, occupied, occupiedKeys: new Set(occupied.keys()) };
  return wireTargetOccupancy;
}

function resolveTargetEndpoint(hit: ReturnType<typeof simScene.raycastWorkbench>): ResolvedTarget | null {
  if (hit.pinHits.length === 0 && !hit.holeHit && !hit.nearestDeskPin) return null;
  const { occupied, occupiedKeys } = getWireTargetOccupancy();

  if (hit.pinHits.length > 0) {
    const { compUid, pinId } = hit.pinHits[0].object.userData;
    const comp = components.find((c) => c.uid === compUid);
    if (comp) {
      const spec = getCatalogItem(comp.modelId);
      const pinDef = spec.pins.find((p) => p.id === pinId);
      const shortPin = pinDef?.name.split(' ')[0] ?? pinId;
      const plugged = getComponentPluggedHoles(comp).find((x) => x.pinId === pinId);

      // If this component pin is ALREADY plugged into a breadboard hole, physically you cannot stuff a Dupont
      // plug into that exact same hole — highlight the green connected strip and guide user to a free hole!
      if (plugged?.board && plugged.holeId) {
        const holeWorld = simScene.resolveEndpointWorldPos(
          { type: 'hole', boardUid: plugged.board.uid, holeId: plugged.holeId },
          components
        );
        const boardSurfaceY = (plugged.board.y ?? 0) + BREADBOARD_TOP_Y + 0.02;
        return {
          endpoint: { type: 'hole', boardUid: plugged.board.uid, holeId: plugged.holeId },
          worldPos: holeWorld
            ? new THREE.Vector3(holeWorld.x, boardSurfaceY, holeWorld.z)
            : hit.pinHits[0].point.clone(),
          labelBody: `孔 ${plugged.holeId}`,
          busTargets: [{ board: plugged.board, holeId: plugged.holeId }],
          occupiedKeys,
          blockedReason: `孔 ${plugged.holeId} 已插 ${spec.shortName} · ${shortPin}，请插同列其他绿孔`
        };
      }

      // Free desk pin (e.g. 7.4V battery or 130 DC motor lead): directly connectable!
      const ep: WireEndpoint = { type: 'pin', compUid, pinId };
      const wp = simScene.resolveEndpointWorldPos(ep, components);
      if (wp) {
        return {
          endpoint: ep,
          worldPos: wp,
          labelBody: `${spec.shortName} · ${shortPin}`,
          busTargets: [],
          occupiedKeys,
          blockedReason: null
        };
      }
    }
  }

  if (hit.holeHit) {
    const board = components.find((c) => c.uid === hit.holeHit!.boardUid) ?? null;
    const key = `${hit.holeHit.boardUid}:${hit.holeHit.holeId}`;
    const occupant = occupied.get(key);
    return {
      endpoint: { type: 'hole', boardUid: hit.holeHit.boardUid, holeId: hit.holeHit.holeId },
      worldPos: hit.holeHit.worldPos,
      labelBody: `孔 ${hit.holeHit.holeId}`,
      busTargets: board ? [{ board, holeId: hit.holeHit.holeId }] : [],
      occupiedKeys,
      blockedReason: occupant ? `孔 ${hit.holeHit.holeId} 已被占用（${occupant}），请插同列其他绿孔` : null
    };
  }

  // Magnetic snap fallback for free desk component pins (forgiving even when cursor is slightly off the pin box!)
  if (hit.nearestDeskPin) {
    const { compUid, pinId, worldPos } = hit.nearestDeskPin;
    const comp = components.find((c) => c.uid === compUid);
    if (comp) {
      const spec = getCatalogItem(comp.modelId);
      const pinDef = spec.pins.find((p) => p.id === pinId);
      const shortPin = pinDef?.name.split(' ')[0] ?? pinId;
      return {
        endpoint: { type: 'pin', compUid, pinId },
        worldPos,
        labelBody: `${spec.shortName} · ${shortPin}`,
        busTargets: [],
        occupiedKeys,
        blockedReason: null
      };
    }
  }

  return null;
}

// ============================================================================
// 6. 3D Canvas Drag-Drop & Exhaustive State-Machine Pointer Handlers
// ============================================================================
const domEl = simScene.renderer.domElement;
const pointerNDC = new THREE.Vector2();
const ORBIT_DRAG_THRESHOLD_PX = 6;
const CARRIER_DOUBLE_CLICK_MS = 350;
let pointerDownScreen = { x: 0, y: 0 };
let measurementPress: { pointerId: number; session: number; moved: boolean } | null = null;

function updateNDCFromClient(clientX: number, clientY: number) {
  const rect = domEl.getBoundingClientRect();
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
}

function getLooseWireTip(hit: ReturnType<typeof simScene.raycastWorkbench>, male: boolean): THREE.Vector3 {
  const layerY = activeWorkLayer * LAYER_HEIGHT;
  if (!male) return hit.groundPt.clone().setY(layerY + 0.24);
  const boardUid = hit.boardHits[0]?.object.userData.compUid;
  const board = boardUid ? components.find((part) => part.uid === boardUid) : undefined;
  const tipY = (board ? board.y ?? 0 : layerY) + BREADBOARD_TOP_Y + 0.08;
  return simScene.raycastPlaneAtY(pointerNDC, tipY);
}

// Prevent browser right-click context menu on the 3D canvas so right-click cleanly cancels wiring/replugging!
domEl.addEventListener('contextmenu', (e) => e.preventDefault());

function getPaletteDragTargetXZ(ndc: THREE.Vector2, modelId: string, rotQuarter = 0): { x: number; z: number } {
  const spec = getCatalogItem(modelId);
  const hit = simScene.raycastWorkbench(ndc, components);
  let rawX = hit.groundPt.x;
  let rawZ = hit.groundPt.z;
  // Use the exact breadboard top-surface intersection (Y = boardY + 0.28) whenever pointing over a same-layer
  // breadboard so there is ZERO vertical parallax between the mouse cursor and the aiming pin holes!
  if (isBoardMountableKind(spec.kind) && hit.boardHits.length > 0) {
    const boardUid = hit.boardHits[0].object.userData.compUid as string | undefined;
    const board = components.find((c) => c.uid === boardUid);
    if (board && isBoardReachableFromY(board.y ?? 0, activeWorkLayer * LAYER_HEIGHT)) {
      rawX = hit.boardHits[0].point.x;
      rawZ = hit.boardHits[0].point.z;
    }
  }
  const [rbx, rbz] = spec.bodyCenter
    ? rotateGridOffset(spec.bodyCenter.x, spec.bodyCenter.z, rotQuarter)
    : [0, 0];
  return { x: rawX - rbx, z: rawZ - rbz };
}

const paletteDragPillEl = (() => {
  const el = document.createElement('div');
  el.className = 'pal-drag-pill hidden';
  document.body.appendChild(el);
  return el;
})();

const CATEGORY_ICON_MAP = new Map(CATEGORY_META.map((c) => [c.id, c.icon]));
const LED_PILL_COLORS: Record<string, string> = {
  'led-red': '#ef4444',
  'led-green': '#22c55e',
  'led-blue': '#3b82f6'
};
let lastDragPillModelId: string | null = null;

function updatePaletteDragPill(modelId: string | null, clientX = 0, clientY = 0) {
  if (!modelId) {
    paletteDragPillEl.classList.add('hidden');
    return;
  }
  if (modelId !== lastDragPillModelId) {
    lastDragPillModelId = modelId;
    const spec = getCatalogItem(modelId);
    const ledHex = spec.kind === 'led' ? LED_PILL_COLORS[spec.modelId] : undefined;
    const badgeHtml = ledHex
      ? `<span class="pal-drag-dot" style="background:${ledHex};box-shadow:0 0 6px ${ledHex}"></span>`
      : `<span class="pal-drag-ico">${CATEGORY_ICON_MAP.get(spec.category) ?? '🧩'}</span>`;
    paletteDragPillEl.innerHTML = `${badgeHtml}<span class="pal-drag-name"></span><span class="pal-drag-arrows" aria-hidden="true"><span>&gt;</span><span>&gt;</span><span>&gt;</span></span>`;
    const nameEl = paletteDragPillEl.querySelector('.pal-drag-name');
    if (nameEl) nameEl.textContent = spec.shortName;
  }
  paletteDragPillEl.classList.remove('hidden');
  paletteDragPillEl.style.left = `${Math.round(clientX + 14)}px`;
  paletteDragPillEl.style.top = `${Math.round(clientY + 14)}px`;
}

function cancelPalettePointerDrag() {
  if (!palettePointerDrag) return;
  palettePointerDrag = null;
  document.body.style.cursor = '';
  paletteAside.classList.remove('is-dragging');
  setPaletteTooltipSuppressed(false);
  updatePaletteDragPill(null);
  simScene.setPlacementGhost(null);
  simScene.showBreadboardBusHighlights([]);
  clearPlacementAid();
  statusHoverEl.textContent = '';
}

function updatePalettePointerGhost(clientX: number, clientY: number, shiftKey = false) {
  const drag = palettePointerDrag;
  if (!drag) return;
  const rect = canvasWrap.getBoundingClientRect();
  const isInside =
    clientX >= rect.left &&
    clientX <= rect.right &&
    clientY >= rect.top &&
    clientY <= rect.bottom;
  drag.overCanvas = isInside;

  if (!isInside) {
    const spec = getCatalogItem(drag.modelId);
    simScene.setPlacementGhost(null);
    simScene.showBreadboardBusHighlights([]);
    clearPlacementAid();
    updatePaletteDragPill(drag.modelId, clientX, clientY);
    document.body.style.cursor = 'grabbing';
    statusHoverEl.textContent = `拖入中央 3D 工作台摆放【${spec.shortName}】（Esc / 右键取消）`;
    return;
  }

  // Inside 3D canvas: hide sidebar pill immediately so only the pure 3D model + pins follow the cursor!
  updatePaletteDragPill(null);
  updateNDCFromClient(clientX, clientY);
  const rawXZ = getPaletteDragTargetXZ(pointerNDC, drag.modelId, drag.rotQuarter);
  const locked = applyShiftAxisLock(rawXZ.x, rawXZ.z, shiftKey, drag);
  const pos = computeSnappedPlacement(
    drag.modelId,
    locked.x,
    locked.z,
    activeWorkLayer * LAYER_HEIGHT,
    undefined,
    drag.rotQuarter,
    locked.lock
  );
  const boards = components.filter((c) => getCatalogItem(c.modelId).kind === 'breadboard');
  const check = checkCompPinOccupancy(drag.modelId, pos.x, pos.y, pos.z, pos.rotQuarter);
  const ghostState = pos.overHolelessBoard
    ? 'lift'
    : check.hasOccupiedConflict
      ? 'blocked'
      : 'none';
  simScene.setPlacementGhost(
    drag.modelId,
    pos.x,
    pos.ghostY,
    pos.z,
    pos.rotQuarter,
    boards,
    check.occupiedKeys,
    ghostState,
    pos.onBoard || pos.overHolelessBoard
  );
  showPlacementAid(pos.aid);
  document.body.style.cursor = check.hasOccupiedConflict ? 'not-allowed' : 'grabbing';
  const lockSuffix = locked.lock ? ` · 🔒锁定${locked.lock.toUpperCase()}轴` : '';
  if (pos.overHolelessBoard) {
    statusHoverEl.textContent = '';
  } else if (check.hasOccupiedConflict) {
    statusHoverEl.textContent = `⛔ 无法放置：${check.conflictMessage}，请对准绿圈空孔或移至桌面`;
  } else if (pos.snapHint) {
    statusHoverEl.textContent = `🧲 ${pos.snapHint}（按 R 旋转${lockSuffix}）`;
  } else if (check.busTargets.length > 0) {
    statusHoverEl.textContent = `松手插入面包板: ${check.busTargets.map((b) => b.holeId).join(' / ')}（按 R 旋转）`;
  } else {
    statusHoverEl.textContent = `松手放置【${getCatalogItem(drag.modelId).shortName}】（R 旋转 · Shift 锁轴${lockSuffix}）`;
  }
}

window.addEventListener('pointermove', (e) => {
  if (!palettePointerDrag || palettePointerDrag.pointerId !== e.pointerId) return;
  palettePointerDrag.lastX = e.clientX;
  palettePointerDrag.lastY = e.clientY;
  if (!palettePointerDrag.moved) {
    if (Math.hypot(e.clientX - palettePointerDrag.startX, e.clientY - palettePointerDrag.startY) <= 5) {
      return;
    }
    palettePointerDrag.moved = true;
    paletteAside.classList.add('is-dragging');
    setPaletteTooltipSuppressed(true);
  }
  updatePalettePointerGhost(e.clientX, e.clientY, e.shiftKey);
});

window.addEventListener('pointerdown', (e) => {
  measurements.closeSettingsOnOutsideClick(e.target);
  if (e.target !== domEl) clearCarrierDragGesture();
  if (palettePointerDrag && e.button === 2) {
    e.preventDefault();
    cancelPalettePointerDrag();
  }
});

function appendPlacedComponent(component: SimComponentInstance): boolean {
  const error = getNewPlacementError({ components, wires }, { components: [...components, component], wires });
  if (error) {
    statusModeEl.textContent = `⛔ ${error} 请拖到空位后放置。`;
    return false;
  }
  pushUndo();
  components.push(component);
  return true;
}

window.addEventListener('pointerup', (e) => {
  if (canvasControlPointerId === e.pointerId && e.button === 0) releaseCanvasControls();
  if (measurementPress?.pointerId === e.pointerId && e.button === 0) measurementPress = null;
  if (!palettePointerDrag || palettePointerDrag.pointerId !== e.pointerId) return;
  const drag = palettePointerDrag;
  palettePointerDrag = null;
  document.body.style.cursor = '';
  paletteAside.classList.remove('is-dragging');
  setPaletteTooltipSuppressed(false);
  updatePaletteDragPill(null);
  simScene.setPlacementGhost(null);
  simScene.showBreadboardBusHighlights([]);
  clearPlacementAid();
  statusHoverEl.textContent = '';

  if (!isEditFamily()) return;
  if (!drag.moved) {
    if (e.button === 0) quickPlacePart(drag.modelId);
    return;
  }
  if (e.button !== 0 || !drag.overCanvas) return;

  updateNDCFromClient(e.clientX, e.clientY);
  const rawXZ = getPaletteDragTargetXZ(pointerNDC, drag.modelId, drag.rotQuarter);
  const locked = applyShiftAxisLock(rawXZ.x, rawXZ.z, e.shiftKey, drag);
  const pos = computeSnappedPlacement(
    drag.modelId,
    locked.x,
    locked.z,
    activeWorkLayer * LAYER_HEIGHT,
    undefined,
    drag.rotQuarter,
    locked.lock
  );
  const spec = getCatalogItem(drag.modelId);
  const check = checkCompPinOccupancy(drag.modelId, pos.x, pos.y, pos.z, pos.rotQuarter);
  if (pos.overHolelessBoard || check.hasConflict) {
    statusModeEl.textContent = pos.overHolelessBoard
      ? `未对准有效面包板插孔，已取消放置【${spec.shortName}】`
      : `⛔ 无法摆放【${spec.shortName}】：${check.conflictMessage}`;
    return;
  }

  const inst: SimComponentInstance = {
    uid: nextUid(spec.kind),
    modelId: drag.modelId,
    x: pos.x,
    y: pos.y,
    motorSnapLift: pos.motorSnapLift,
    z: pos.z,
    rotQuarter: pos.rotQuarter,
    switchClosed: spec.kind === 'switch' ? true : spec.kind === 'button' ? false : undefined,
    customValue: spec.kind === 'potentiometer' || spec.kind === 'ldr' ? 50 : undefined
  };
  if (!appendPlacedComponent(inst)) return;
  const lifted = new Map<string, number>();
  if (pos.liftAxle) {
    liftAxleAssembly(pos.liftAxle.uid, pos.liftAxle.targetHubY, lifted, inst.uid);
  }
  if (pos.mechanicalMateUid) {
    finishMechanicalPlacement(inst, pos.mechanicalMateUid, activeWorkLayer * LAYER_HEIGHT, lifted);
  }
  selectedCompUid = inst.uid;
  selectedWireUid = null;
  rebuildScene();
  statusModeEl.textContent = `已摆放【${spec.name}】${pos.snapHint ? `（${pos.snapHint}！）` : pos.onBoard ? '（已自动吸附插接至面包板孔位！）' : pos.y > 0.05 ? `（高度 Y=${pos.y.toFixed(2)}）` : ''}`;
});

function startReplugging(
  wireUid: string,
  end: 'from' | 'to',
  returnToWireFocus: boolean
): boolean {
  const wire = wires.find((w) => w.uid === wireUid);
  if (!wire) return false;
  const fixedEndpoint = end === 'from' ? wire.to : wire.from;
  const originalEndpoint = end === 'from' ? wire.from : wire.to;
  const fixedWorldPos = simScene.resolveEndpointWorldPos(fixedEndpoint, components);
  const origWorldPos = simScene.resolveEndpointWorldPos(originalEndpoint, components);
  if (!fixedWorldPos || !origWorldPos) return false;

  transitionTo({
    kind: 'replugging',
    wireUid: wire.uid,
    movingEnd: end,
    fixedEndpoint,
    fixedWorldPos,
    originalEndpoint,
    color: wire.color,
    dragStarted: false,
    returnToWireFocus
  });

  const origBoard =
    originalEndpoint.type === 'hole'
      ? components.find((c) => c.uid === originalEndpoint.boardUid)
      : undefined;
  const initialMovingPos =
    originalEndpoint.type === 'hole'
      ? new THREE.Vector3(origWorldPos.x, (origBoard?.y ?? 0) + BREADBOARD_TOP_Y + 0.02, origWorldPos.z)
      : origWorldPos.clone();
  simScene.setPreviewWire(
    fixedWorldPos,
    initialMovingPos,
    wire.color,
    originalEndpoint.type === 'hole' ? 'male' : 'female',
    'none',
    wire.uid,
    false,
    fixedEndpoint.type === 'pin'
  );
  if (originalEndpoint.type === 'hole') {
    const board = components.find((c) => c.uid === originalEndpoint.boardUid);
    if (board) {
      simScene.showBreadboardBusHighlights(
        [{ board, holeId: originalEndpoint.holeId }],
        getWireTargetOccupancy().occupiedKeys
      );
    }
  } else {
    simScene.showBreadboardBusHighlights([]);
  }
  simScene.controls.enabled = false;
  domEl.style.cursor = 'grabbing';
  wiringBanner.textContent =
    '🔌 正在拖拽改接导线端点：拖到目标空孔/针脚后松手完成（右键、Esc 或松手空白处自动复原）';
  wiringBanner.classList.remove('hidden');
  return true;
}

function startTopOrbitDrag(e: PointerEvent) {
  if (!(simScene.camera instanceof THREE.OrthographicCamera) || !simScene.controls.enabled || e.pointerType === 'touch') return;
  topOrbitDrag = {
    pointerId: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    radiansPerPixel: (2 * Math.PI) / Math.max(1, domEl.clientHeight),
    pitchSign: 0
  };
}

domEl.addEventListener('pointerdown', (e) => {
  if (canvasControlPointerId !== null) return;
  const previousCarrierClick = carrierClick;
  clearCarrierDragGesture();
  if (e.button === 2) {
    if (state.kind === 'dragging-comp') {
      transitionTo({ kind: 'edit-idle' });
      statusModeEl.textContent = '已取消拖拽，元件已回到原位';
    } else if (state.kind === 'wiring') {
      transitionTo({ kind: 'edit-idle' });
    } else if (state.kind === 'replugging') {
      transitionTo(state.returnToWireFocus ? { kind: 'wire-focus', wireUid: state.wireUid } : { kind: 'edit-idle' });
      statusModeEl.textContent = '已取消改接，导线端点保持原位';
    } else if (state.kind === 'wire-focus') {
      transitionTo({ kind: 'edit-idle' });
    }
    return;
  }
  if (e.button !== 0 || !e.isPrimary) return;

  pointerDownScreen = { x: e.clientX, y: e.clientY };
  const pickSession = measurements.pickSession;
  if (pickSession !== null) {
    measurementPress = { pointerId: e.pointerId, session: pickSession, moved: false };
    startTopOrbitDrag(e);
    domEl.style.cursor = 'crosshair';
    return;
  }
  updateNDCFromClient(e.clientX, e.clientY);
  const hit = simScene.raycastWorkbench(pointerNDC, components);
  const frontCompHit = pickUnoccludedCompHit(hit, false);
  const boardHit = hit.boardHits[0];
  const frontDist = Math.min(hit.compHits[0]?.distance ?? Infinity, boardHit?.distance ?? Infinity);
  const editIdle = state.kind === 'edit-idle';
  const carrierHit = editIdle ? pickCarrierHit(hit, frontCompHit) : undefined;
  const plugHit = editIdle ? hit.handleHits.find((h) => xrayMode || h.distance <= frontDist + 0.08) : undefined;
  const frontWire = hit.wireHits[0] && hit.wireHits[0].distance <= frontDist + 0.1;
  const carrierUid = carrierHit?.object.userData.compUid as string | undefined;
  let moveCarrier = false;
  if (carrierUid && carrierUid === selectedCompUid && !plugHit && !frontWire &&
      e.isPrimary && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    if (previousCarrierClick?.uid === carrierUid && previousCarrierClick.pointerType === e.pointerType &&
        e.timeStamp - previousCarrierClick.endedAt <= CARRIER_DOUBLE_CLICK_MS &&
        Math.hypot(e.clientX - previousCarrierClick.x, e.clientY - previousCarrierClick.y) <= ORBIT_DRAG_THRESHOLD_PX) {
      moveCarrier = true;
    } else {
      carrierPress = { uid: carrierUid, pointerId: e.pointerId, startedAt: e.timeStamp };
    }
  }

  const orbitBlockedByWire = editIdle ? plugHit || frontWire : hit.handleHits.length > 0 || hit.wireHits.length > 0;
  if ((!frontCompHit || carrierHit) && !moveCarrier && !orbitBlockedByWire) startTopOrbitDrag(e);

  switch (state.kind) {
    case 'wire-focus': {
      const targetWireUid = state.wireUid;
      const plugHit = hit.handleHits.find((h) => h.object.userData.wireUid === targetWireUid);
      if (plugHit) {
        if (startReplugging(targetWireUid, plugHit.object.userData.end as 'from' | 'to', true)) {
          try { domEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        }
      } else {
        domEl.style.cursor = 'grabbing';
      }
      return;
    }

    case 'edit-idle': {
      if (plugHit) {
        if (
          startReplugging(
            plugHit.object.userData.wireUid as string,
            plugHit.object.userData.end as 'from' | 'to',
            false
          )
        ) {
          try { domEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        }
        return;
      }

      const firstHit = carrierHit ? (moveCarrier ? carrierHit : null) : frontCompHit;
      const compUid = firstHit?.object.userData.compUid as string | undefined;
      if (compUid) {
        const comp = components.find((c) => c.uid === compUid);
        if (comp) {
          const cy = comp.y ?? 0;
          const compKind = getCatalogItem(comp.modelId).kind;
          const isBreadboard = compKind === 'breadboard';
          const assembly = getActiveAssembly(comp);
          const isAssemblyMove = assembly.length > 1;
          // Ground-tier axles/gears & parts seated on an elevated chassis deck fall cleanly back to desk (Y = 0) when dragged off
          const motorLift = !isAssemblyMove && compKind === 'motor' ? getMotorDragLift(comp) : 0;
          const mountedLow = (compKind === 'axle' || compKind === 'gear') && cy < 0.9 &&
            (comp.mechanicalMates?.length || components.some((part) => part.mechanicalMates?.includes(comp.uid)));
          const dragBaseY = isAssemblyMove ? cy :
            comp.mechanicalRestY ?? (mountedLow || isSeatedOnChassisDeck(comp)
              ? 0
              : Math.max(0, cy - motorLift));
          // Lock the drag plane to the exact 3D height of the clicked spot so there is ZERO parallax jump!
          const startOnBoard = !isBreadboard && getComponentPluggedHoles(comp).some((p) => p.holeId !== null);
          const startSurfaceY = isAssemblyMove ? getComponentBaseY(comp) : cy + (startOnBoard ? BREADBOARD_TOP_Y : 0);
          const grabHitY = firstHit ? Math.max(startSurfaceY, firstHit.point.y) : startSurfaceY;
          const localGrabY = Math.max(0, grabHitY - startSurfaceY);
          const grabPt = simScene.raycastPlaneAtY(pointerNDC, grabHitY);
          simScene.setDragPlaneY(grabHitY);
          const carrierRiders = isAssemblyMove
            ? assembly.filter((part) => part !== comp).map(snapshotRider)
            : collectCarrierRiders(comp);
          const isCarrierMove = Boolean(carrierHit) || carrierRiders.length > 0;
          state = {
            kind: 'dragging-comp',
            compUid,
            isCarrierMove,
            isAssemblyMove,
            mechanicalMateUid: null,
            carrierRiders,
            carrierRiderUidSet: new Set(carrierRiders.map((r) => r.component.uid)),
            origX: comp.x,
            origY: cy,
            origZ: comp.z,
            origRotQuarter: comp.rotQuarter,
            origMotorSnapLift: comp.motorSnapLift,
            liftedOrigY: new Map(),
            dragBaseY,
            dragProjectionY: isCarrierMove ? startSurfaceY : (motorLift > 0 || comp.mechanicalRestY !== undefined) ? cy : dragBaseY,
            localGrabY,
            grabOffset: { x: comp.x - grabPt.x, z: comp.z - grabPt.z },
            shiftAxisLock: null,
            shiftAnchor: null,
            downTime: performance.now(),
            holdRevealed: false,
            beforeMove: null,
            geometryDirty: false,
            hasConflict: false,
            isOverHoleless: false
          };
          simScene.controls.enabled = false;
          domEl.style.cursor = 'grabbing';
          try { domEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          return;
        }
      }
      domEl.style.cursor = 'grabbing';
      return;
    }

    case 'inspect':
    case 'play': {
      const clickedCompUid = frontCompHit?.object.userData.compUid as string | undefined;
      if (state.kind === 'inspect' &&
          (clickedCompUid !== selectedCompUid || frontWire)) {
        domEl.style.cursor = 'grabbing';
        return;
      }
      buzzerAudio.unlock();
      if (clickedCompUid) {
        const comp = components.find((c) => c.uid === clickedCompUid);
        const spec = comp ? getCatalogItem(comp.modelId) : null;
        if (comp && spec?.kind === 'button' && !activeInspectorButton && !activeCanvasButton) {
          activeCanvasButton = { component: comp, previous: comp.switchClosed };
          comp.switchClosed = true;
          stepSimulation(0.016);
          measurements.update();
          captureCanvasControl(e.pointerId);
          domEl.style.cursor = 'pointer';
          statusHoverEl.textContent = `${spec.shortName}：按住接通中（松开自动弹起）`;
          return;
        }
        if (comp && spec?.kind === 'rf_yk04') {
          const rfCh = frontCompHit?.object.userData.rfChannel as number | undefined;
          if (rfCh !== undefined && rfCh >= 0 && rfCh <= 3 && holdRfChannel(comp, rfCh, true)) {
            captureCanvasControl(e.pointerId);
            domEl.style.cursor = 'pointer';
            statusHoverEl.textContent = `📡 ${spec.shortName}：按住键 ${['A (D0)', 'B (D1)', 'C (D2)', 'D (D3)'][rfCh]}（松开恢复原状态）`;
            return;
          }
        }
        if (comp && (spec?.kind === 'potentiometer' || spec?.kind === 'ldr')) {
          const curPct =
            comp.customValue !== undefined && Number.isFinite(comp.customValue)
              ? Math.max(0, Math.min(100, Math.round(comp.customValue)))
              : 50;
          activeCanvasDial = { compUid: comp.uid, startX: e.clientX, startPct: curPct, moved: false };
          captureCanvasControl(e.pointerId);
          domEl.style.cursor = 'ew-resize';
          return;
        }
      }
      domEl.style.cursor = 'grabbing';
      return;
    }

    case 'wiring':
    case 'replugging':
    case 'dragging-comp':
      return;
  }
});

function moveDraggedComponent(drag: Extract<InteractionState, { kind: 'dragging-comp' }>, e: PointerEvent) {
  const moveDist = Math.hypot(e.clientX - pointerDownScreen.x, e.clientY - pointerDownScreen.y);
  if (drag.beforeMove || moveDist > 5) {
    if (!drag.beforeMove) {
      drag.beforeMove = cloneSnapshot(getCommittedProject());
      drag.holdRevealed = true;
      syncHistoryButtons();
    }
    const draggedUid = drag.compUid;
    const comp = components.find((c) => c.uid === draggedUid);
    if (comp) {
      const spec = getCatalogItem(comp.modelId);
      // Match drag plane height to breadboard top when dragging a board-mountable part over a reachable external breadboard
      let targetSurfaceY = drag.dragProjectionY;
      if (!drag.isCarrierMove && isBoardMountableKind(spec.kind)) {
        const bUid = simScene.pickBoardUid(pointerNDC);
        if (bUid && !drag.carrierRiderUidSet.has(bUid)) {
          const b = components.find((c) => c.uid === bUid);
          if (b && isBoardReachableFromY(b.y ?? 0, drag.dragBaseY)) {
            targetSurfaceY = (b.y ?? 0) + BREADBOARD_TOP_Y;
          }
        }
      }
      const dragPt =
        simScene.raycastPlaneAtY(pointerNDC, targetSurfaceY + drag.localGrabY);
      const locked = applyShiftAxisLock(
        dragPt.x + drag.grabOffset.x,
        dragPt.z + drag.grabOffset.z,
        e.shiftKey,
        drag,
        { x: comp.x, z: comp.z }
      );
      const pos = computeSnappedPlacement(
        comp.modelId,
        locked.x,
        locked.z,
        drag.dragBaseY,
        comp.uid,
        drag.origRotQuarter,
        locked.lock,
        drag.carrierRiderUidSet,
        {
          riders: drag.carrierRiders,
          ridersOrigPose: { x: drag.origX, z: drag.origZ, rotQuarter: drag.origRotQuarter },
          rigidAssembly: drag.isAssemblyMove
        }
      );
      drag.mechanicalMateUid = pos.mechanicalMateUid;
      const moveThreshold = pos.overHolelessBoard ? 0.025 : 1e-4;
      let liftedAny = false;
      if (drag.liftedOrigY.size > 0 && (!pos.matedAxleUid || !drag.liftedOrigY.has(pos.matedAxleUid))) {
        drag.liftedOrigY.forEach((oldY, uid) => {
          const c = components.find((item) => item.uid === uid);
          if (c) c.y = oldY;
        });
        drag.liftedOrigY.clear();
        liftedAny = true;
      }
      if (pos.liftAxle) {
        if (liftAxleAssembly(pos.liftAxle.uid, pos.liftAxle.targetHubY, drag.liftedOrigY, comp.uid)) {
          liftedAny = true;
        }
      }
      if (
        Math.abs(pos.x - comp.x) > moveThreshold ||
        Math.abs(pos.z - comp.z) > moveThreshold ||
        Math.abs(pos.y - (comp.y ?? 0)) > 1e-4 ||
        pos.rotQuarter !== comp.rotQuarter ||
        (!drag.isAssemblyMove && comp.motorSnapLift !== pos.motorSnapLift) ||
        liftedAny
      ) {
        comp.x = pos.x;
        comp.y = pos.y;
        comp.z = pos.z;
        comp.rotQuarter = pos.rotQuarter;
        if (!drag.isAssemblyMove && spec.kind === 'motor') comp.motorSnapLift = pos.motorSnapLift;
        if (drag.carrierRiders.length > 0) {
          applyCarrierRigidTransform(
            drag.carrierRiders,
            { x: drag.origX, y: drag.origY, z: drag.origZ, rotQuarter: drag.origRotQuarter },
            { x: comp.x, y: comp.y ?? 0, z: comp.z, rotQuarter: comp.rotQuarter }
          );
        }
        drag.geometryDirty = true;
      }
      showPlacementAid(pos.aid);
      const lockSuffix = locked.lock ? ` · 🔒锁定${locked.lock.toUpperCase()}轴` : '';
      if (pos.overHolelessBoard) {
        drag.isOverHoleless = true;
        drag.hasConflict = false;
        simScene.showBreadboardBusHighlights([]);
        statusHoverEl.textContent = '';
      } else {
        drag.isOverHoleless = false;
        const check = checkCompPinOccupancy(comp.modelId, comp.x, comp.y ?? 0, comp.z, comp.rotQuarter, comp.uid);
        drag.hasConflict = check.hasOccupiedConflict;
        simScene.showBreadboardBusHighlights(check.busTargets, check.occupiedKeys);
        if (check.hasOccupiedConflict) {
          statusHoverEl.textContent = `⛔ 无法落脚：${check.conflictMessage}（松手将回弹原位）`;
        } else if (drag.isCarrierMove) {
          const moveLabel = drag.isAssemblyMove
            ? `拖动装配件（${drag.carrierRiders.length + 1} 件）`
            : `拖动整板【${spec.shortName}】${drag.carrierRiders.length > 0 ? `（含 ${drag.carrierRiders.length} 个承载元件）` : ''}`;
          const edgeNote = pos.clampedToDesk ? ' · 已达工作台边缘' : '';
          statusHoverEl.textContent = `${moveLabel}${lockSuffix}${edgeNote} · Shift 锁轴 / Esc 取消`;
        } else if (pos.clampedToDesk) {
          statusHoverEl.textContent = `已达工作台边缘（元件不可移出桌面范围）${lockSuffix}`;
        } else if (pos.snapHint) {
          statusHoverEl.textContent = `🧲 ${pos.snapHint}${lockSuffix}`;
        } else if (check.busTargets.length > 0) {
          statusHoverEl.textContent = `落孔预览: ${check.busTargets.map((p) => p.holeId).join(' / ')}（橙圈落脚，绿圈空闲，红圈已占）`;
        } else {
          statusHoverEl.textContent = locked.lock ? `🔒 已锁定 ${locked.lock.toUpperCase()} 轴平移（松开 Shift 恢复自由移动）` : '';
        }
      }
    }
  }
  domEl.style.cursor = drag.hasConflict ? 'not-allowed' : 'grabbing';
}

domEl.addEventListener('pointermove', (e) => {
  if (palettePointerDrag || (canvasControlPointerId !== null && canvasControlPointerId !== e.pointerId)) return;
  if (canvasControlPointerId !== null && (e.buttons & 1) === 0) releaseCanvasControls();
  // Dial drags use the captured control instead of raycasting again.
  if (activeCanvasDial) {
    const dx = e.clientX - activeCanvasDial.startX;
    if (Math.abs(dx) > 4) activeCanvasDial.moved = true;
    const comp = components.find((c) => c.uid === activeCanvasDial!.compUid);
    if (comp) {
      const nextPct = Math.max(0, Math.min(100, Math.round(activeCanvasDial.startPct + dx * 0.5)));
      if (comp.customValue !== nextPct) {
        comp.customValue = nextPct;
        if (!running) stepSimulation(0);
        scheduleAutosave(comp);
      }
      const spec = getCatalogItem(comp.modelId);
      statusHoverEl.textContent =
        spec.kind === 'ldr'
          ? `${spec.shortName}：环境光照 ${nextPct}%（左右拖动调节明暗）`
          : `${spec.shortName}：旋钮 ${nextPct}%（左右拖动连续调节）`;
    }
    domEl.style.cursor = 'ew-resize';
    return;
  }
  if (activeCanvasButton || activeRfHold?.fromCanvas) {
    domEl.style.cursor = 'pointer';
    return;
  }

  // Camera gestures reuse the pointer-down pick and skip raycasting while moving.
  if (carrierPress?.pointerId === e.pointerId &&
      Math.hypot(e.clientX - pointerDownScreen.x, e.clientY - pointerDownScreen.y) > ORBIT_DRAG_THRESHOLD_PX) {
    carrierPress = null;
  }
  if ((e.buttons & 2) !== 0 && simScene.controls.enabled) return;
  if ((e.buttons & 1) !== 0 && state.kind !== 'dragging-comp' && state.kind !== 'replugging') {
    if (measurementPress?.pointerId === e.pointerId && !measurementPress.moved) {
      measurementPress.moved = Math.hypot(e.clientX - pointerDownScreen.x, e.clientY - pointerDownScreen.y) > ORBIT_DRAG_THRESHOLD_PX;
    }
    const drag = topOrbitDrag;
    if (drag?.pointerId === e.pointerId) {
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (drag.pitchSign === 0 && Math.hypot(dx, dy) > ORBIT_DRAG_THRESHOLD_PX) {
        // At the top pole either initial vertical drag direction should tilt away from the pole.
        drag.pitchSign = dy > 0 ? -1 : 1;
      }
      if (drag.pitchSign !== 0) {
        drag.x = e.clientX;
        drag.y = e.clientY;
        simScene.orbitByDelta(dx * drag.radiansPerPixel, dy * drag.radiansPerPixel * drag.pitchSign);
      }
    }
    domEl.style.cursor = 'grabbing';
    return;
  }
  if (measurements.isPicking) {
    hoveredCompUid = hoveredWireUid = null;
    hoveredPlug = null;
    simScene.showBreadboardBusHighlights([]);
    statusHoverEl.textContent = '';
    domEl.style.cursor = 'crosshair';
    return;
  }
  updateNDCFromClient(e.clientX, e.clientY);
  if (state.kind === 'dragging-comp') {
    moveDraggedComponent(state, e);
    return;
  }
  const hit = simScene.raycastWorkbench(pointerNDC, components);

  switch (state.kind) {

    case 'inspect': {
      hoveredCompUid = null;
      hoveredWireUid = null;
      hoveredPlug = null;
      simScene.showBreadboardBusHighlights([]);
      setWireTargetUI(null);
      if ((e.buttons & 1) !== 0) {
        domEl.style.cursor = 'grabbing';
        return;
      }
      const inspectCompHit = pickUnoccludedCompHit(hit, false);
      const inspectFrontDist = Math.min(inspectCompHit?.distance ?? Infinity, hit.boardHits[0]?.distance ?? Infinity);
      if (hit.wireHits.length > 0 && hit.wireHits[0].distance <= inspectFrontDist + 0.1) {
        hoveredWireUid = hit.wireHits[0].object.userData.wireUid as string;
        const wt = lastSimResult.wires[hoveredWireUid];
        const isSameSelected = hoveredWireUid === selectedWireUid;
        const canToggleNet = (activeInspectTrace?.wireNetStats?.wireCount ?? 0) > 1;
        const toggleHint = isSameSelected
          ? canToggleNet
            ? wireTraceMode === 'single'
              ? '再点一次切换整条等电位网络'
              : '再点一次仅看单根导线'
            : '独立导通支路（仅含本线）'
          : '点击追踪连接';
        statusHoverEl.textContent =
          wt && running
            ? `导线电流: ${formatCurrent(Math.abs(wt.current))} · ${toggleHint}`
            : `导线（${toggleHint}）`;
        domEl.style.cursor = 'pointer';
      } else if (inspectCompHit) {
        const uid = inspectCompHit.object.userData.compUid as string;
        const comp = components.find((c) => c.uid === uid);
        const spec = comp ? getCatalogItem(comp.modelId) : null;
        const isSelectedSwitch = spec?.kind === 'switch' && selectedCompUid === uid;
        const isSelectedButton = spec?.kind === 'button' && selectedCompUid === uid;
        statusHoverEl.textContent = spec
          ? isSelectedSwitch
            ? `${spec.shortName}（当前 ${getSwitchPositionLabel(spec, comp?.switchClosed !== false)}）· 再点切换`
            : isSelectedButton
              ? `${spec.shortName} · 按住接通，松开弹起`
              : selectedCompUid === uid && isOperableKind(spec.kind)
                ? `${spec.shortName} · ${spec.kind === 'potentiometer' || spec.kind === 'ldr'
                  ? '左右拖动调节' : spec.kind === 'rf_yk04' ? '按住频道键触发' : '再点操作'}`
                : `${spec.shortName} · 点击检查参数与上下游连接`
          : '';
        domEl.style.cursor = 'pointer';
      } else {
        statusHoverEl.textContent = '';
        domEl.style.cursor = 'grab';
      }
      return;
    }

    case 'play': {
      hoveredCompUid = null;
      hoveredWireUid = null;
      hoveredPlug = null;
      simScene.showBreadboardBusHighlights([]);
      setWireTargetUI(null);
      if ((e.buttons & 1) !== 0) {
        domEl.style.cursor = 'grabbing';
        return;
      }
      const playCompHit = pickUnoccludedCompHit(hit, false);
      if (playCompHit) {
        const uid = playCompHit.object.userData.compUid as string;
        const comp = components.find((c) => c.uid === uid);
        const spec = comp ? getCatalogItem(comp.modelId) : null;
        if (comp && spec && isOperableKind(spec.kind)) {
          if (spec.kind === 'switch') {
            statusHoverEl.textContent = `${spec.shortName}（当前 ${getSwitchPositionLabel(spec, comp.switchClosed !== false)}）· 点击切换档位`;
            domEl.style.cursor = 'pointer';
          } else if (spec.kind === 'dpdt') {
            const p = Math.round(comp.customValue ?? 0);
            statusHoverEl.textContent = `${spec.shortName}（当前 ${p < 0 ? '⬅左通' : p > 0 ? '右通➡' : '⏹断开'}）· 点击切换三档`;
            domEl.style.cursor = 'pointer';
          } else if (spec.kind === 'button') {
            statusHoverEl.textContent = `${spec.shortName}（常开点动）· 按住接通，松开弹起`;
            domEl.style.cursor = 'pointer';
          } else if (spec.kind === 'rf_yk04') {
            const rfCh = playCompHit?.object.userData.rfChannel as number | undefined;
            statusHoverEl.textContent =
              rfCh !== undefined
                ? `📡 ${spec.shortName} 键 ${['A (D0)', 'B (D1)', 'C (D2)', 'D (D3)'][rfCh]} · 按住输出高电平`
                : `📡 ${spec.shortName} · 点击正面 4 颗彩色微动键 (A/B/C/D) 触发无线信号`;
            domEl.style.cursor = rfCh !== undefined ? 'pointer' : 'grab';
          } else if (spec.kind === 'potentiometer') {
            const pct = Math.round(comp.customValue ?? 50);
            statusHoverEl.textContent = `${spec.shortName}（当前 ${pct}%）· 左右拖动旋钮调节，或点击 +10%`;
            domEl.style.cursor = 'ew-resize';
          } else if (spec.kind === 'ldr') {
            const pct = Math.round(comp.customValue ?? 50);
            statusHoverEl.textContent = `${spec.shortName}（环境光照 ${pct}%）· 左右拖动调节明暗，或点击 +20%`;
            domEl.style.cursor = 'ew-resize';
          } else if (spec.kind === 'motor') {
            statusHoverEl.textContent = `${spec.shortName}（${comp.stalled ? '堵转中' : '自由转动'}）· 点击${comp.stalled ? '松开恢复' : '模拟堵转'}`;
            domEl.style.cursor = 'pointer';
          }
          return;
        }
      }
      statusHoverEl.textContent = '';
      domEl.style.cursor = 'grab';
      return;
    }

    case 'replugging': {
      if ((e.buttons & 1) !== 0) {
        const moveDist = Math.hypot(e.clientX - pointerDownScreen.x, e.clientY - pointerDownScreen.y);
        if (moveDist > 5) state.dragStarted = true;
      }
      const target = resolveTargetEndpoint(hit);
      const isBlocked = Boolean(target?.blockedReason);
      if (target) {
        const isBoardHole = target.endpoint.type === 'hole';
        simScene.showBreadboardBusHighlights(target.busTargets, target.occupiedKeys);
        if (target.blockedReason) {
          setWireTargetUI({ worldPos: target.worldPos, label: `⛔ ${target.blockedReason}`, mode: 'blocked', isBoardHole });
          statusHoverEl.textContent = target.blockedReason;
          domEl.style.cursor = 'not-allowed';
        } else {
          setWireTargetUI({ worldPos: target.worldPos, label: `✓ 改接到: ${target.labelBody}`, mode: 'end', isBoardHole });
          statusHoverEl.textContent = `松手改接到: ${target.labelBody}（右键/Esc 复原）`;
          domEl.style.cursor = 'grabbing';
        }
      } else {
        simScene.showBreadboardBusHighlights([]);
        setWireTargetUI(null);
        statusHoverEl.textContent = '拖到目标空孔/针脚后松手改接（空白处松手或 Esc 复原）';
        domEl.style.cursor = 'grabbing';
      }
      const looseMale = state.originalEndpoint.type === 'hole';
      const previewEnd = target?.worldPos ?? getLooseWireTip(hit, looseMale);
      const movingPlugKind = target
        ? target.endpoint.type === 'hole'
          ? 'male'
          : 'female'
        : looseMale
          ? 'loose-male'
          : 'female';
      simScene.setPreviewWire(
        state.fixedWorldPos,
        previewEnd,
        state.color,
        movingPlugKind,
        'none',
        state.wireUid,
        isBlocked,
        state.fixedEndpoint.type === 'pin'
      );
      return;
    }

    case 'wiring': {
      const target = resolveTargetEndpoint(hit);
      const isBlocked = Boolean(target?.blockedReason);
      if (target) {
        const isBoardHole = target.endpoint.type === 'hole';
        simScene.showBreadboardBusHighlights(target.busTargets, target.occupiedKeys);
        if (target.blockedReason) {
          setWireTargetUI({ worldPos: target.worldPos, label: `⛔ ${target.blockedReason}`, mode: 'blocked', isBoardHole });
          statusHoverEl.textContent = target.blockedReason;
          domEl.style.cursor = 'not-allowed';
        } else {
          const isStart = state.start === null;
          setWireTargetUI({
            worldPos: target.worldPos,
            label: `✓ ${isStart ? '起点' : '终点'}: ${target.labelBody}`,
            mode: isStart ? 'start' : 'end',
            isBoardHole
          });
          statusHoverEl.textContent = isStart
            ? `点击确认起点: ${target.labelBody}`
            : `点击连接终点: ${target.labelBody}（右键 / Esc / 点空白结束）`;
          domEl.style.cursor = 'crosshair';
        }
      } else {
        simScene.showBreadboardBusHighlights([]);
        setWireTargetUI(null);
        statusHoverEl.textContent = state.start
          ? '移动至目标空孔或针脚完成连线（右键 / Esc / 点空白处结束）'
          : `连续连线【${state.label}】：点击任意空孔或针脚作为起点（右键 / Esc / 点空白处结束）`;
        domEl.style.cursor = 'crosshair';
      }

      if (state.start) {
        const layerBaseY = activeWorkLayer * LAYER_HEIGHT;
        const looseMale = !target && components.some(
          (c) => getCatalogItem(c.modelId).kind === 'breadboard' && isBoardReachableFromY(c.y ?? 0, layerBaseY)
        );
        const previewEnd = target?.worldPos ?? getLooseWireTip(hit, looseMale);
        const movingPlugKind = target
          ? target.endpoint.type === 'hole'
            ? 'male'
            : 'female'
          : looseMale
            ? 'loose-male'
            : 'female';
        const startPlugKind = state.start.endpoint.type === 'hole' ? 'male' : 'female';
        simScene.setPreviewWire(
          state.start.worldPos,
          previewEnd,
          state.color,
          movingPlugKind,
          startPlugKind,
          null,
          isBlocked
        );
      }
      return;
    }

    case 'wire-focus': {
      hoveredCompUid = null;
      hoveredWireUid = null;
      hoveredPlug = null;
      simScene.showBreadboardBusHighlights([]);
      if ((e.buttons & 1) !== 0) {
        domEl.style.cursor = 'grabbing';
        return;
      }
      const focusWireUid = state.wireUid;
      const plugHit = hit.handleHits.find((h) => h.object.userData.wireUid === focusWireUid);
      if (plugHit) {
        hoveredPlug = { wireUid: focusWireUid, end: plugHit.object.userData.end as 'from' | 'to' };
        statusHoverEl.textContent = '按住拖拽此导线端点可直接改接到其他空孔或针脚';
        domEl.style.cursor = 'grab';
      } else if (hit.wireHits.length > 0) {
        hoveredWireUid = hit.wireHits[0].object.userData.wireUid as string;
        const wt = lastSimResult.wires[hoveredWireUid];
        statusHoverEl.textContent =
          simScene.hasWireClearanceConflict(hoveredWireUid)
            ? '导线间距不足，可拖动端点改接'
            : wt && running ? `导线电流: ${formatCurrent(Math.abs(wt.current))}` : '导线（点击切换聚焦，点空白/Esc 退出）';
        domEl.style.cursor = 'pointer';
      } else {
        statusHoverEl.textContent = '导线聚焦中：拖动两端导线端点改接，或点空白处 / 按 Esc 退出';
        domEl.style.cursor = 'default';
      }
      return;
    }

    case 'edit-idle': {
      setWireTargetUI(null);
      hoveredPlug = null;
      if ((e.buttons & 1) !== 0) {
        domEl.style.cursor = 'grabbing';
        return;
      }
      const frontDist = Math.min(hit.compHits[0]?.distance ?? Infinity, hit.boardHits[0]?.distance ?? Infinity);
      const plugHit = hit.handleHits.find((h) => xrayMode || h.distance <= frontDist + 0.08) ?? null;
      if (plugHit) {
        const wireUid = plugHit.object.userData.wireUid as string;
        hoveredPlug = { wireUid, end: plugHit.object.userData.end as 'from' | 'to' };
        hoveredCompUid = null;
        hoveredWireUid = wireUid;
        simScene.showBreadboardBusHighlights([]);
        statusHoverEl.textContent = '按住拖拽此导线端点可直接改接到其他空孔或针脚';
        domEl.style.cursor = 'grab';
        return;
      }

      const hoverCompHit = pickUnoccludedCompHit(hit, true);
      const hoverCarrierHit = pickCarrierHit(hit, hoverCompHit);
      hoveredCompUid = ((hoverCarrierHit ?? hoverCompHit)?.object.userData.compUid as string | undefined) ?? null;
      hoveredWireUid = null;

      if (hoveredCompUid && !hoverCarrierHit) {
        const hComp = components.find((c) => c.uid === hoveredCompUid);
        if (hComp) {
          const spec = getCatalogItem(hComp.modelId);
          if (altPeekActive) {
            const check = checkCompPinOccupancy(hComp.modelId, hComp.x, hComp.y ?? 0, hComp.z, hComp.rotQuarter, hComp.uid);
            simScene.showBreadboardBusHighlights(check.busTargets, check.occupiedKeys);
            statusHoverEl.textContent = `👁️ Alt 瞬时透视：${spec.shortName}${check.busTargets.length > 0 ? `（插孔 ${check.busTargets.map((p) => p.holeId).join(' / ')}）` : ''}`;
          } else {
            const plugged = getComponentPluggedHoles(hComp).filter((x) => x.board && x.holeId);
            // Keep breadboard quiet on passive hover (bus rings appear on hold/drag or while holding Alt!)
            simScene.showBreadboardBusHighlights([]);
            if ((spec.kind === 'switch' || spec.kind === 'button') && selectedCompUid === hoveredCompUid) {
              const position = spec.kind === 'switch'
                ? getSwitchPositionLabel(spec, hComp.switchClosed !== false)
                : hComp.switchClosed === true ? '按下 ON' : '常开 OFF';
              statusHoverEl.textContent = `${spec.shortName}（当前 ${position}）· 再点一次切换 / 拖拽移动 / R 旋转`;
            } else {
              statusHoverEl.textContent = `${spec.shortName}${plugged.length > 0 ? `（插孔 ${plugged.map((p) => p.holeId).join(' / ')}）` : ''} · 拖拽移动 / 长按或按住 Alt 透视看脚 / R 旋转`;
            }
          }
        }
        domEl.style.cursor = 'grab';
      } else if (hit.wireHits.length > 0 && hit.wireHits[0].distance <= frontDist + 0.1) {
        simScene.showBreadboardBusHighlights([]);
        hoveredCompUid = null;
        hoveredWireUid = hit.wireHits[0].object.userData.wireUid as string;
        const wt = lastSimResult.wires[hoveredWireUid];
        statusHoverEl.textContent =
          simScene.hasWireClearanceConflict(hoveredWireUid)
            ? '导线间距不足，点击聚焦后可改接'
            : wt && running ? `导线电流: ${formatCurrent(Math.abs(wt.current))}` : '导线（点击聚焦改接或按 Del 删除）';
        domEl.style.cursor = 'pointer';
      } else if (hoverCarrierHit) {
        simScene.showBreadboardBusHighlights([]);
        const carrier = components.find((c) => c.uid === hoveredCompUid);
        const name = carrier ? getCatalogItem(carrier.modelId).shortName : '载板';
        statusHoverEl.textContent = hoveredCompUid === selectedCompUid
          ? `已选中【${name}】· 双击板面，第二下按住拖动整板 / R 旋转 / 方向键微调`
          : `【${name}】· 点击选中`;
        domEl.style.cursor = 'pointer';
      } else {
        simScene.showBreadboardBusHighlights([]);
        statusHoverEl.textContent = '';
        domEl.style.cursor = 'default';
      }
    }
  }
});

domEl.addEventListener('lostpointercapture', (e) => {
  if (topOrbitDrag?.pointerId === e.pointerId) topOrbitDrag = null;
  if (carrierPress?.pointerId === e.pointerId) carrierPress = null;
  if (canvasControlPointerId === e.pointerId) releaseCanvasControls();
  if (state.kind === 'dragging-comp') {
    transitionTo({ kind: 'edit-idle' });
  } else if (state.kind === 'replugging') {
    transitionTo(state.returnToWireFocus ? { kind: 'wire-focus', wireUid: state.wireUid } : { kind: 'edit-idle' });
  }
  simScene.controls.enabled = true;
});

window.addEventListener('pointercancel', (e) => {
  if (canvasControlPointerId === e.pointerId) releaseCanvasControls();
  if (measurementPress?.pointerId === e.pointerId) measurementPress = null;
  if (palettePointerDrag?.pointerId === e.pointerId) cancelPalettePointerDrag();
});

domEl.addEventListener('pointercancel', (e) => {
  if (canvasControlPointerId !== null) {
    if (canvasControlPointerId === e.pointerId) releaseCanvasControls();
    return;
  }
  if (topOrbitDrag?.pointerId === e.pointerId) topOrbitDrag = null;
  clearCarrierDragGesture();
  try {
    if (domEl.hasPointerCapture(e.pointerId)) domEl.releasePointerCapture(e.pointerId);
  } catch { /* ignore */ }
  if (state.kind === 'dragging-comp') {
    transitionTo({ kind: 'edit-idle' });
  } else if (state.kind === 'replugging') {
    transitionTo(state.returnToWireFocus ? { kind: 'wire-focus', wireUid: state.wireUid } : { kind: 'edit-idle' });
  }
  simScene.controls.enabled = true;
});

domEl.addEventListener('pointerup', (e) => {
  if (palettePointerDrag) return;
  if (e.button !== 0 || !e.isPrimary) return;
  if (canvasControlPointerId !== null && canvasControlPointerId !== e.pointerId) return;
  const probe = measurementPress?.pointerId === e.pointerId ? measurementPress : null;
  if (probe) measurementPress = null;

  // Finish a captured control before classifying the release as a click or orbit.
  if (activeCanvasButton) {
    const { component } = activeCanvasButton;
    releaseCanvasControls();
    statusHoverEl.textContent = `${getCatalogItem(component.modelId).shortName}：已松开`;
    return;
  }
  if (activeRfHold?.fromCanvas) {
    const { component, channel } = activeRfHold;
    releaseCanvasControls();
    statusHoverEl.textContent = `📡 ${getCatalogItem(component.modelId).shortName}：已松开键 ${['A', 'B', 'C', 'D'][channel]}`;
    return;
  }
  if (activeCanvasDial) {
    const drag = activeCanvasDial;
    releaseCanvasControls();
    const comp = components.find((c) => c.uid === drag.compUid);
    if (comp && !drag.moved) {
      const sp = getCatalogItem(comp.modelId);
      const step = sp.kind === 'ldr' ? 20 : 10;
      const nextPct = (Math.round(comp.customValue ?? 50) + step) % (100 + step);
      comp.customValue = nextPct > 100 ? 0 : nextPct;
      stepSimulation(0.016);
      scheduleAutosave();
      statusHoverEl.textContent =
        sp.kind === 'ldr'
          ? `${sp.shortName}：环境光照调至 ${comp.customValue}%`
          : `${sp.shortName}：旋钮调至 ${comp.customValue}%`;
    }
    if (state.kind === 'inspect') syncInspectorUI();
    return;
  }

  const pressedCarrier = carrierPress?.pointerId === e.pointerId ? carrierPress : null;
  if (pressedCarrier) carrierPress = null;
  const topDrag = topOrbitDrag?.pointerId === e.pointerId ? topOrbitDrag : null;
  if (topDrag) topOrbitDrag = null;
  if (domEl.hasPointerCapture(e.pointerId)) domEl.releasePointerCapture(e.pointerId);
  simScene.controls.enabled = true;
  if (topDrag && topDrag.pitchSign !== 0) {
    domEl.style.cursor = 'grab';
    return;
  }

  // A probe gesture owns the release even if the user closes or switches meters while holding it.
  if (probe) {
    const distance = Math.hypot(e.clientX - pointerDownScreen.x, e.clientY - pointerDownScreen.y);
    if (!probe.moved && distance <= ORBIT_DRAG_THRESHOLD_PX && probe.session === measurements.pickSession) {
      updateNDCFromClient(e.clientX, e.clientY);
      measurements.pick(simScene.raycastWorkbench(pointerNDC, components), xrayMode || altPeekActive);
    }
    domEl.style.cursor = measurements.isPicking ? 'crosshair' : 'grab';
    return;
  }

  // 1) Finish dragging a component (before orbit-drag moveDist check!)
  if (state.kind === 'dragging-comp') {
    const drag = state;
    const comp = components.find((c) => c.uid === drag.compUid);
    const carrierError = drag.beforeMove && comp && drag.isCarrierMove && !drag.hasConflict && !drag.isOverHoleless
      ? getAssemblyPlacementError(comp, drag.carrierRiders) ??
        getNewPlacementError(drag.beforeMove, { components, wires })
      : undefined;
    if (drag.beforeMove && (drag.hasConflict || drag.isOverHoleless || !comp || carrierError)) {
      transitionTo({ kind: 'edit-idle' });
      statusModeEl.textContent = carrierError
        ? `⛔ ${carrierError} ${drag.isAssemblyMove ? '装配件' : '载板'}已回到原位。`
        : drag.hasConflict
        ? '⛔ 目标插孔已被占用，元件已自动回弹原位'
        : '未对准有效插孔，元件已自动回弹原位';
      return;
    }
    state = { kind: 'edit-idle' };
    simScene.setDragPlaneY(null);
    simScene.showBreadboardBusHighlights([]);
    clearPlacementAid();
    domEl.style.cursor = 'grab';
    if (drag.beforeMove && comp) {
      const jointsChanged = !drag.isAssemblyMove &&
        finishMechanicalPlacement(comp, drag.mechanicalMateUid, drag.dragBaseY, drag.liftedOrigY);
      const committedParts = drag.beforeMove.components;
      const poseChanged = components.length !== committedParts.length || components.some((part, i) => {
        const original = committedParts[i];
        return part.uid !== original.uid || Math.abs(part.x - original.x) >= 1e-4 ||
          Math.abs((part.y ?? 0) - (original.y ?? 0)) >= 1e-4 ||
          Math.abs(part.z - original.z) >= 1e-4 || part.rotQuarter !== original.rotQuarter;
      });
      if (poseChanged) {
        stepSimulation(0.016);
        lastPinTagOwner = null;
        simScene.syncCircuitGeometry(components, wires);
        measurements.invalidate();
      } else {
        for (let i = 0; i < components.length; i++) {
          const original = committedParts[i];
          Object.assign(components[i], { x: original.x, y: original.y, z: original.z });
        }
        simScene.restoreCircuitPlacement(components);
        measurements.update();
      }
      if (poseChanged || jointsChanged || comp.motorSnapLift !== drag.origMotorSnapLift) {
        pushUndo(drag.beforeMove);
        scheduleAutosave();
      }
      syncHistoryButtons();
      syncInspectorUI();
      syncOverlays();
      return;
    }
    // Short click (< 260ms): 1st click selects only; clicking an already-selected switch/button toggles ON/OFF!
    if (comp) {
      const spec = getCatalogItem(comp.modelId);
      const holdDurationMs = performance.now() - drag.downTime;
      if (holdDurationMs < 260 && (spec.kind === 'switch' || spec.kind === 'button') && selectedCompUid === comp.uid) {
        buzzerAudio.unlock();
        pushUndo();
        comp.switchClosed = spec.kind === 'button' ? !(comp.switchClosed === true) : !(comp.switchClosed !== false);
        stepSimulation(0.016);
        scheduleAutosave();
      }
      selectedCompUid = comp.uid;
      selectedWireUid = null;
      syncInspectorUI();
      measurements.update();
      syncOverlays();
    }
    return;
  }

  updateNDCFromClient(e.clientX, e.clientY);
  const hit = simScene.raycastWorkbench(pointerNDC, components);

  // 2) Finish re-plugging a wire endpoint (drag-only; a plain click simply focuses the wire without unplugging!)
  if (state.kind === 'replugging') {
    const replugWireUid = state.wireUid;
    if (!state.dragStarted) {
      transitionTo({ kind: 'wire-focus', wireUid: replugWireUid });
      domEl.style.cursor = 'grab';
      return;
    }
    const target = resolveTargetEndpoint(hit);
    const wire = wires.find((w) => w.uid === replugWireUid);
    const nextFocus = state.returnToWireFocus
      ? ({ kind: 'wire-focus', wireUid: state.wireUid } as const)
      : ({ kind: 'edit-idle' } as const);

    if (wire && target && !target.blockedReason && !endpointsEqual(state.fixedEndpoint, target.endpoint)) {
      if (!endpointsEqual(state.originalEndpoint, target.endpoint)) {
        pushUndo();
        wire[state.movingEnd] = target.endpoint;
        transitionTo(nextFocus);
        domEl.style.cursor = 'grab';
        rebuildScene();
        statusModeEl.textContent = `已将导线端点改接到 ${target.labelBody}！（可按 Ctrl+Z 撤销）`;
        return;
      }
    }
    const blockedMsg = target?.blockedReason;
    transitionTo(nextFocus);
    domEl.style.cursor = 'default';
    statusModeEl.textContent = blockedMsg ? `⛔ ${blockedMsg}，插头已回弹原位` : '已取消改接，导线端点保持原位';
    return;
  }

  // Restore open cursor after releasing orbit drag
  domEl.style.cursor =
    state.kind === 'wiring'
      ? 'crosshair'
      : state.kind === 'inspect' || state.kind === 'play'
        ? 'grab'
        : 'default';

  const moveDist = Math.hypot(e.clientX - pointerDownScreen.x, e.clientY - pointerDownScreen.y);
  if (moveDist > ORBIT_DRAG_THRESHOLD_PX) return; // Camera orbit drag

  switch (state.kind) {
    case 'inspect': {
      const inspectClickHit = pickUnoccludedCompHit(hit, false);
      const inspectFrontDist = Math.min(inspectClickHit?.distance ?? Infinity, hit.boardHits[0]?.distance ?? Infinity);
      if (hit.wireHits.length > 0 && hit.wireHits[0].distance <= inspectFrontDist + 0.1) {
        const clickedWireUid = hit.wireHits[0].object.userData.wireUid as string;
        if (selectedWireUid === clickedWireUid) {
          // Toggle between Full Equipotential Net <-> Single Wire ONLY when the net spans >= 2 wires!
          if ((activeInspectTrace?.wireNetStats?.wireCount ?? 0) > 1) {
            wireTraceMode = wireTraceMode === 'net' ? 'single' : 'net';
          }
        } else {
          selectedWireUid = clickedWireUid;
          selectedCompUid = null;
          wireTraceMode = 'net';
        }
      } else {
        const clickedCompUid = inspectClickHit?.object.userData.compUid as string | undefined;
        if (clickedCompUid) {
          const comp = components.find((c) => c.uid === clickedCompUid);
          if (comp) {
            if (selectedCompUid === comp.uid) toggleCanvasActuator(comp);
            selectedCompUid = clickedCompUid;
            selectedWireUid = null;
            wireTraceMode = 'net';
          }
        } else {
          selectedCompUid = null;
          selectedWireUid = null;
          wireTraceMode = 'net';
        }
      }
      syncInspectorUI();
      return;
    }

    case 'play': {
      // Pure distraction-free physical interaction: zero dimming, zero highlights, zero selection!
      // Clicking an operable component (switch / motor stall) triggers its physical action directly.
      const playClickHit = pickUnoccludedCompHit(hit, false);
      const clickedCompUid = playClickHit?.object.userData.compUid as string | undefined;
      const comp = clickedCompUid && components.find((part) => part.uid === clickedCompUid);
      if (comp) toggleCanvasActuator(comp);
      return;
    }

    case 'wiring': {
      const target = resolveTargetEndpoint(hit);
      if (!target) {
        // Clicked blank space / outside breadboard -> end continuous wiring cleanly!
        transitionTo({ kind: 'edit-idle' });
        return;
      }
      if (target.blockedReason) {
        statusModeEl.textContent = `⛔ ${target.blockedReason}`;
        return;
      }

      if (!state.start) {
        state.start = { endpoint: target.endpoint, worldPos: target.worldPos };
        simScene.setPreviewWire(
          target.worldPos,
          target.worldPos,
          state.color,
          'none',
          target.endpoint.type === 'hole' ? 'male' : 'female',
          null
        );
        wiringBanner.textContent = `⚡ 正在连线【${state.label}】：点击终点空孔/针脚完成（右键 / Esc / 点空白结束）`;
        return;
      }

      if (endpointsEqual(state.start.endpoint, target.endpoint)) {
        state.start = null;
        simScene.setPreviewWire(null, null);
        simScene.showBreadboardBusHighlights([]);
        setWireTargetUI(null);
        return;
      }

      pushUndo();
      wires.push({
        uid: nextUid('wire'),
        from: state.start.endpoint,
        to: target.endpoint,
        color: state.color
      });
      // Stay in continuous wiring mode for the next wire (do NOT auto-select the new wire!)
      state.start = null;
      simScene.setPreviewWire(null, null);
      simScene.showBreadboardBusHighlights([]);
      setWireTargetUI(null);
      rebuildScene();
      wiringBanner.textContent = `✅ 已连线！继续点两点拉下一根【${state.label}】（Esc / 右键 / 点空白处结束）`;
      statusModeEl.textContent = `已连接一根【${state.label}】！可继续点击下一点拉线，或按 Esc / 点空白处结束`;
      return;
    }

    case 'wire-focus': {
      // Locked focus: ONLY clicking another wire switches focus; clicking anything else cleanly exits wire-focus!
      if (hit.wireHits.length > 0) {
        const otherUid = hit.wireHits[0].object.userData.wireUid as string;
        transitionTo({ kind: 'wire-focus', wireUid: otherUid });
      } else {
        transitionTo({ kind: 'edit-idle' });
      }
      return;
    }

    case 'edit-idle': {
      const frontDist = Math.min(hit.compHits[0]?.distance ?? Infinity, hit.boardHits[0]?.distance ?? Infinity);
      if (hit.wireHits.length > 0 && hit.wireHits[0].distance <= frontDist + 0.1) {
        const wireUid = hit.wireHits[0].object.userData.wireUid as string;
        transitionTo({ kind: 'wire-focus', wireUid });
        return;
      }
      const carrierHit = pickCarrierHit(hit);
      if (carrierHit) {
        const uid = carrierHit.object.userData.compUid as string;
        if (pressedCarrier?.uid === uid && selectedCompUid === uid &&
            e.timeStamp - pressedCarrier.startedAt <= CARRIER_DOUBLE_CLICK_MS) {
          carrierClick = { uid, pointerType: e.pointerType, x: e.clientX, y: e.clientY, endedAt: e.timeStamp };
        }
        selectedCompUid = uid;
        selectedWireUid = null;
        syncInspectorUI();
        const carrier = components.find((c) => c.uid === uid);
        if (carrier) {
          statusModeEl.textContent = `已选中【${getCatalogItem(carrier.modelId).shortName}】 · 双击时第二下按住可拖动整板 / R 旋转 / 方向键微调`;
        }
        return;
      }
      selectedCompUid = null;
      selectedWireUid = null;
      syncInspectorUI();
    }
  }
});

// Double-click any 3D MCU chip in Edit or Inspect mode to open its firmware code editor directly
domEl.addEventListener('dblclick', (e) => {
  if (state.kind !== 'edit-idle' && state.kind !== 'inspect') return;
  updateNDCFromClient(e.clientX, e.clientY);
  const hit = simScene.raycastWorkbench(pointerNDC, components);
  const topComp = pickUnoccludedCompHit(hit, false);
  if (!topComp) return;
  const uid = topComp.object.userData.compUid as string | undefined;
  if (!uid) return;
  const comp = components.find((c) => c.uid === uid);
  if (!comp || getCatalogItem(comp.modelId).kind !== 'mcu') return;
  selectedCompUid = comp.uid;
  selectedWireUid = null;
  syncInspectorUI();
  mcuEditor.open(comp, lastSimResult.components[comp.uid]?.mcu, running, state.kind === 'inspect');
});

// Keyboard shortcuts
function endAltPeek() {
  if (!altPeekActive) return;
  altPeekActive = false;
  simScene.setXrayMode(xrayMode);
  if (state.kind === 'edit-idle') simScene.showBreadboardBusHighlights([]);
}

window.addEventListener('focus', () => {
  windowFocused = true;
});

window.addEventListener('blur', () => {
  windowFocused = false;
  topOrbitDrag = null;
  measurementPress = null;
  clearCarrierDragGesture();
  endAltPeek();
  releaseComponentControls();
  cancelPalettePointerDrag();
  buzzerAudio.setLevel(0);
  if (state.kind === 'dragging-comp') {
    transitionTo({ kind: 'edit-idle' });
  } else if (state.kind === 'replugging') {
    transitionTo(state.returnToWireFocus ? { kind: 'wire-focus', wireUid: state.wireUid } : { kind: 'edit-idle' });
  }
});
window.addEventListener('keyup', (e) => {
  if (e.key === 'Alt') endAltPeek();
});

const _nudgeCamDir = new THREE.Vector3();

function nudgeSelectedComponent(code: string, fineStep = false) {
  if (!selectedCompUid || state.kind !== 'edit-idle') return;
  releaseComponentControls();
  const comp = components.find((c) => c.uid === selectedCompUid);
  if (!comp) return;

  const camera = simScene.camera;
  // In orthographic top view the direction of the screen's up axis lives in the workplane.
  if (camera instanceof THREE.OrthographicCamera) {
    _nudgeCamDir.setFromMatrixColumn(camera.matrixWorld, 1);
  } else {
    camera.getWorldDirection(_nudgeCamDir);
  }
  let fwdX = 0;
  let fwdZ = -1;
  if (Math.abs(_nudgeCamDir.x) >= Math.abs(_nudgeCamDir.z)) {
    fwdX = _nudgeCamDir.x >= 0 ? 1 : -1;
    fwdZ = 0;
  } else {
    fwdX = 0;
    fwdZ = _nudgeCamDir.z >= 0 ? 1 : -1;
  }
  const rightX = -fwdZ;
  const rightZ = fwdX;

  let dirX = 0;
  let dirZ = 0;
  if (code === 'ArrowUp') {
    dirX = fwdX;
    dirZ = fwdZ;
  } else if (code === 'ArrowDown') {
    dirX = -fwdX;
    dirZ = -fwdZ;
  } else if (code === 'ArrowRight') {
    dirX = rightX;
    dirZ = rightZ;
  } else if (code === 'ArrowLeft') {
    dirX = -rightX;
    dirZ = -rightZ;
  } else {
    return;
  }

  const spec = getCatalogItem(comp.modelId);
  const wasOnBoard = getComponentPluggedHoles(comp).some((p) => p.holeId !== null);
  const step = wasOnBoard ? PITCH : fineStep ? PITCH * 0.5 : PITCH;
  const nextX = Number((comp.x + dirX * step).toFixed(4));
  const nextZ = Number((comp.z + dirZ * step).toFixed(4));

  // Keep breadboard components strictly on valid unoccupied holes
  const cy = comp.y ?? 0;
  const onChassisDeck = isSeatedOnChassisDeck(comp);
  const basePrefY = onChassisDeck ? 0 : cy;

  const assembly = getActiveAssembly(comp);
  const riders = assembly.length > 0
    ? assembly.filter((part) => part !== comp).map(snapshotRider)
    : collectCarrierRiders(comp);
  const oldPose = { x: comp.x, y: comp.y ?? 0, z: comp.z, rotQuarter: comp.rotQuarter };
  const boundedNudge = clampPlacementToWorkbench(
    comp.modelId,
    comp,
    nextX,
    nextZ,
    comp.rotQuarter,
    riders,
    oldPose
  );
  if (Math.abs(boundedNudge.x - comp.x) < 1e-4 && Math.abs(boundedNudge.z - comp.z) < 1e-4) {
    statusHoverEl.textContent = `已达工作台边缘，无法继续向该方向微调【${spec.shortName}】`;
    return;
  }
  const finalNextX = boundedNudge.x;
  const finalNextZ = boundedNudge.z;
  if (assembly.length > 0) {
    commitComponentPose(comp, { ...oldPose, x: finalNextX, z: finalNextZ }, riders, {
      validate: () => getAssemblyPlacementError(comp, riders)
    });
    return;
  }

  const riderUidSet = riders.length > 0 ? new Set(riders.map((r) => r.component.uid)) : undefined;
  const boards = components
    .filter(
      (c) =>
        getCatalogItem(c.modelId).kind === 'breadboard' &&
        c.uid !== comp.uid &&
        !riderUidSet?.has(c.uid) &&
        isBoardReachableFromY(c.y ?? 0, basePrefY)
    )
    .sort((a, b) => (b.y ?? 0) - (a.y ?? 0));
  let matchedBoardY: number | null = null;
  if (spec.pins.length > 0 && boards.length > 0) {
    let overBoard: { board: SimComponentInstance; topY: number } | null = null;
    for (const p of spec.pins) {
      const wp = getPinWorldXZ(finalNextX, finalNextZ, comp.rotQuarter, p.gx, p.gz);
      overBoard = findBreadboardAtXZ(boards, wp.x, wp.z);
      if (overBoard) break;
    }
    if (overBoard) {
      const targetBoardY = overBoard.board.y ?? 0;
      const check = checkCompPinOccupancy(comp.modelId, finalNextX, targetBoardY, finalNextZ, comp.rotQuarter, comp.uid);
      if (check.hasConflict) {
        statusModeEl.textContent = check.hasOccupiedConflict
          ? `⛔ 微调受阻：${check.conflictMessage}`
          : '⛔ 目标位置位于面包板无孔槽区，已停止微调';
        return;
      }
      matchedBoardY = targetBoardY;
    }
  }

  // Resolve deck stacking elevation + brief 3D visual placement aid feedback
  let nextY = matchedBoardY ?? cy;
  let surfaceY = 0;
  let carrierUid: string | null = null;
  const canStack =
    matchedBoardY === null &&
    spec.kind !== 'chassis' &&
    spec.kind !== 'wheel' &&
    spec.kind !== 'caster' &&
    spec.kind !== 'axle';
  if (canStack) {
    const carrier = findCarrierSurfaceAt(finalNextX, finalNextZ, basePrefY, spec.kind, comp.uid, riderUidSet);
    if (carrier) {
      nextY = carrier.surfaceY;
      surfaceY = carrier.surfaceY;
      carrierUid = carrier.carrier.uid;
    } else if (onChassisDeck) {
      nextY = 0;
      surfaceY = 0;
    }
  }

  if (!commitComponentPose(comp, { x: finalNextX, y: nextY, z: finalNextZ, rotQuarter: comp.rotQuarter }, riders)) return;

  const nowOnBoard = getComponentPluggedHoles(comp).some((p) => p.holeId !== null);
  const fp = getCompFootprintXZ(comp.modelId, comp, finalNextX, finalNextZ, comp.rotQuarter);
  const aligned = nowOnBoard
    ? { dx: 0, dz: 0, guides: [] as PlacementAlignGuide[] }
    : computeSmartAlignGuides(comp.modelId, comp, finalNextX, nextY, finalNextZ, comp.rotQuarter, surfaceY, carrierUid, comp.uid, 0.03, null, riderUidSet);
  showPlacementAid(
    {
      cx: fp.cx,
      cz: fp.cz,
      w: fp.w,
      d: fp.d,
      partY: nextY,
      surfaceY,
      onBoard: nowOnBoard,
      axisLock: null,
      guides: aligned.guides,
      gearMeshPoint: null
    },
    750
  );
  statusHoverEl.textContent = `⌨️ 微调【${spec.shortName}】→ (${(finalNextX / PITCH).toFixed(1)}, ${(finalNextZ / PITCH).toFixed(1)}) 格${fineStep ? ' · 半格精调' : '（Shift+方向键半格精调）'}`;
}

window.addEventListener('keydown', (e) => {
  const targetEl = e.target as HTMLElement | null;
  const tag = targetEl?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  // Never fire canvas shortcuts (Backspace delete, R rotate, Tab mode switch, P/I/E) while interacting inside MCU drawer
  if (targetEl?.closest?.('#mcu-editor-host') && e.code !== 'Escape') return;

  if (e.key === 'Alt') {
    e.preventDefault();
    if (!altPeekActive) {
      altPeekActive = true;
      simScene.setXrayMode(true);
      if (state.kind === 'edit-idle' && hoveredCompUid) {
        const hComp = components.find((c) => c.uid === hoveredCompUid);
        if (hComp) {
          const check = checkCompPinOccupancy(hComp.modelId, hComp.x, hComp.y ?? 0, hComp.z, hComp.rotQuarter, hComp.uid);
          simScene.showBreadboardBusHighlights(check.busTargets, check.occupiedKeys);
        }
      }
    }
    return;
  }

  if (e.code === 'Tab') {
    if ((e.target as HTMLElement)?.closest?.('#measurement-tools')) return;
    e.preventDefault();
    if (state.kind === 'inspect') transitionTo({ kind: 'play' });
    else if (state.kind === 'play') transitionTo({ kind: 'edit-idle' });
    else transitionTo({ kind: 'inspect' });
    return;
  }
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.code === 'KeyA' || e.code === 'KeyV') {
      if (!e.repeat) measurements.toggle(e.code === 'KeyA' ? 'current' : 'voltage', true);
      return;
    }
    if (e.code === 'KeyE') {
      transitionTo({ kind: 'edit-idle' });
      return;
    }
    if (e.code === 'KeyI') {
      transitionTo({ kind: 'inspect' });
      return;
    }
    if (e.code === 'KeyP') {
      transitionTo({ kind: 'play' });
      return;
    }
    if (e.code === 'KeyF' && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) fitCircuitView();
      return;
    }
  }
  if (e.code === 'Escape') {
    if (measurements.close(true)) {
      domEl.style.cursor = 'grab';
      return;
    }
    clearCarrierDragGesture();
    if (palettePointerDrag) {
      cancelPalettePointerDrag();
      statusModeEl.textContent = '已取消拖放元件';
    } else if (state.kind === 'dragging-comp') {
      transitionTo({ kind: 'edit-idle' });
      statusModeEl.textContent = '已取消拖拽，元件已回到原位';
    } else if (state.kind === 'wiring' || state.kind === 'wire-focus') {
      transitionTo({ kind: 'edit-idle' });
    } else if (state.kind === 'replugging') {
      transitionTo(state.returnToWireFocus ? { kind: 'wire-focus', wireUid: state.wireUid } : { kind: 'edit-idle' });
      statusModeEl.textContent = '已取消改接，导线端点保持原位';
    } else if (mcuEditor.isOpen()) {
      mcuEditor.close();
    } else {
      selectedCompUid = null;
      selectedWireUid = null;
      wireTraceMode = 'net';
      syncInspectorUI();
    }
    return;
  }
  if (state.kind === 'inspect' || state.kind === 'play') return;

  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
    e.preventDefault();
    if (e.shiftKey) performRedo();
    else performUndo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') {
    e.preventDefault();
    performRedo();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.code === 'KeyR' && palettePointerDrag?.moved) {
    palettePointerDrag.rotQuarter = (palettePointerDrag.rotQuarter + 1) % 4;
    updatePalettePointerGhost(palettePointerDrag.lastX, palettePointerDrag.lastY, e.shiftKey);
    return;
  }
  if (
    (e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight') &&
    selectedCompUid &&
    state.kind === 'edit-idle'
  ) {
    e.preventDefault();
    nudgeSelectedComponent(e.code, e.shiftKey);
    return;
  }
  if (e.code === 'KeyR' && selectedCompUid && state.kind === 'edit-idle') {
    const comp = components.find((c) => c.uid === selectedCompUid);
    if (comp) tryRotateComponent(comp);
    return;
  }
  if ((e.code === 'BracketLeft' || e.code === 'BracketRight') && selectedCompUid && state.kind === 'edit-idle') {
    const comp = components.find((c) => c.uid === selectedCompUid);
    if (comp) {
      const curLayer = Math.round((comp.y ?? 0) / LAYER_HEIGHT);
      const nextLayer = curLayer + (e.code === 'BracketRight' ? 1 : -1);
      tryChangeElevation(comp, nextLayer * LAYER_HEIGHT);
    }
    return;
  }
  if (
    (e.code === 'Delete' || e.code === 'Backspace') &&
    (state.kind === 'edit-idle' || state.kind === 'wire-focus') &&
    (selectedCompUid || selectedWireUid)
  ) {
    e.preventDefault();
    deleteSelected();
  }
});

// ============================================================================
// 7. 60fps Render Loop & Floating Overlay Projection
// ============================================================================
const clock = new THREE.Clock();
let uiThrottleAccum = 0;
let lastPinTagOwner: string | null = null;
let pinTagPool: { pinId: string; compUid: string; el: HTMLDivElement; visible: boolean; x: number; y: number }[] = [];
let lastProbeText = '';
let lastProbeVisible = false;
let lastProbeHot = false;
let lastProbeBurned = false;
let lastProbeX = NaN;
let lastProbeY = NaN;

function buildSceneRenderState(): SceneRenderState {
  const isWireFocus = state.kind === 'wiring' || state.kind === 'replugging';
  // Reveal translucency AND breadboard bus rings in exact lockstep once held >= 160ms or dragged > 5px
  if (state.kind === 'dragging-comp' && !state.holdRevealed && performance.now() - state.downTime >= 160) {
    state.holdRevealed = true;
    const compUid = state.compUid;
    const comp = components.find((c) => c.uid === compUid);
    if (comp) {
      const check = checkCompPinOccupancy(comp.modelId, comp.x, comp.y ?? 0, comp.z, comp.rotQuarter, comp.uid);
      simScene.showBreadboardBusHighlights(check.busTargets, check.occupiedKeys);
    }
  }
  const draggingCompUid =
    state.kind === 'dragging-comp' && state.holdRevealed && !state.isCarrierMove ? state.compUid : null;
  const draggingCompBlocked =
    state.kind === 'dragging-comp' && state.beforeMove !== null && (state.hasConflict || state.isOverHoleless);
  const replugging =
    state.kind === 'replugging' ? { wireUid: state.wireUid, movingEnd: state.movingEnd } : null;

  return {
    isEditMode: isEditFamily(),
    isWireFocus,
    isSoftTranslucent: state.kind === 'wire-focus',
    draggingCompUid,
    draggingCompBlocked,
    selectedCompUid: state.kind === 'play' ? null : selectedCompUid,
    selectedWireUid: state.kind === 'play' ? null : selectedWireUid,
    measurementWireUid: measurements.wireUid,
    hoveredCompUid,
    hoveredWireUid,
    hoveredPlug,
    replugging,
    allowPlugGrab: state.kind === 'edit-idle' || state.kind === 'wire-focus',
    inspectTrace: state.kind === 'inspect' ? activeInspectTrace : null
  };
}

function syncOverlays() {
  // Read canvas viewport dimensions ONCE per frame (eliminates forced synchronous reflow per pin!)
  const canvasW = domEl.clientWidth;
  const canvasH = domEl.clientHeight;
  measurements.syncMarkers(canvasW, canvasH);

  // Inspect mode single top probe badge (never shown in distraction-free Play mode!)
  if (state.kind === 'inspect' && selectedCompUid) {
    const comp = components.find((c) => c.uid === selectedCompUid);
    const anchor = simScene.getComponentTopAnchor(selectedCompUid);
    if (comp && anchor) {
      const spec = getCatalogItem(comp.modelId);
      const tel = lastSimResult.components[comp.uid];
      const scr = simScene.projectToCanvas(anchor, canvasW, canvasH);
      if (scr.visible && spec.kind !== 'breadboard') {
        let txt = `🔬 ${spec.shortName}`;
        if (tel?.health === 'burned') {
          txt = `💥 ${spec.shortName} · 已烧毁`;
        } else if (running && tel) {
          if (spec.kind === 'switch') {
            txt = `${getSwitchPositionLabel(spec, comp.switchClosed !== false)} · ${formatCurrent(tel.current)}`;
          } else if (spec.kind === 'button') {
            txt = `${comp.switchClosed === true ? '按下 ON' : '常开 OFF'} · ${formatCurrent(tel.current)}`;
          } else if (spec.kind === 'potentiometer') {
            txt = `旋钮 ${Math.round(comp.customValue ?? 50)}% · ${tel.voltage.toFixed(2)}V`;
          } else if (spec.kind === 'buzzer' || spec.kind === 'piezo') {
            txt = tel.buzzerFrequency
              ? `🔊 ${Math.round(tel.buzzerFrequency)} Hz`
              : `${(tel.buzzerLevel ?? 0) > 0.05 ? '🔊 发声' : '🔇 静音'} · ${tel.voltage.toFixed(2)}V`;
          } else if (spec.kind === 'motor') {
            txt = `${Math.round(Math.abs(tel.motorRpm ?? 0))} RPM · ${formatCurrent(tel.current)}`;
          } else {
            const tempStr = tel.temperature >= 45 ? ` · ${tel.temperature.toFixed(0)}°C` : '';
            txt = `${tel.voltage.toFixed(2)}V · ${formatCurrent(tel.current)}${tempStr}`;
          }
        }
        if (txt !== lastProbeText) {
          probeBadgeEl.textContent = txt;
          lastProbeText = txt;
        }
        if (!lastProbeVisible) {
          probeBadgeEl.classList.remove('hidden');
          lastProbeVisible = true;
        }
        const isHot = tel?.health === 'hot';
        const isBurned = tel?.health === 'burned';
        if (isHot !== lastProbeHot) {
          probeBadgeEl.classList.toggle('is-hot', isHot);
          lastProbeHot = isHot;
        }
        if (isBurned !== lastProbeBurned) {
          probeBadgeEl.classList.toggle('is-burned', isBurned);
          lastProbeBurned = isBurned;
        }
        const rx = Math.round(scr.x);
        const ry = Math.round(scr.y);
        if (rx !== lastProbeX || ry !== lastProbeY) {
          probeBadgeEl.style.translate = `${rx}px ${ry}px`;
          lastProbeX = rx;
          lastProbeY = ry;
        }
      } else if (lastProbeVisible) {
        probeBadgeEl.classList.add('hidden');
        lastProbeVisible = false;
      }
    } else if (lastProbeVisible) {
      probeBadgeEl.classList.add('hidden');
      lastProbeVisible = false;
    }
  } else if (lastProbeVisible) {
    probeBadgeEl.classList.add('hidden');
    lastProbeVisible = false;
  }

  // Component pin tags in Edit Idle (filter selected-but-unhovered MCU BEFORE comparing lastPinTagOwner!)
  const rawTagUid = state.kind === 'edit-idle' ? (hoveredCompUid ?? selectedCompUid) : null;
  const rawTagComp = rawTagUid ? components.find((c) => c.uid === rawTagUid) : undefined;
  const rawTagSpec = rawTagComp ? getCatalogItem(rawTagComp.modelId) : undefined;
  const targetUid =
    rawTagComp && rawTagSpec && rawTagSpec.kind !== 'breadboard' && (rawTagSpec.kind !== 'mcu' || hoveredCompUid === rawTagUid)
      ? rawTagUid
      : null;
  if (targetUid !== lastPinTagOwner) {
    lastPinTagOwner = targetUid;
    simPinLabelsEl.innerHTML = '';
    pinTagPool = [];
    if (targetUid && rawTagComp && rawTagSpec) {
      const plugged = new Map(getComponentPluggedHoles(rawTagComp).map((x) => [x.pinId, x.holeId]));
      for (const p of rawTagSpec.pins) {
        const holeId = plugged.get(p.id);
        const el = document.createElement('div');
        el.className = 'sim-pin-tag';
        el.innerHTML = `${p.name.split(' ')[0]}${holeId ? `<span class="hole-pill">${holeId}</span>` : ''}`;
        simPinLabelsEl.appendChild(el);
        pinTagPool.push({ pinId: p.id, compUid: rawTagComp.uid, el, visible: true, x: NaN, y: NaN });
      }
    }
  }

  for (const item of pinTagPool) {
    const worldPos = simScene.getComponentPinWorldPos(item.compUid, item.pinId);
    if (!worldPos) {
      if (item.visible) {
        item.el.hidden = true;
        item.visible = false;
      }
      continue;
    }
    const scr = simScene.projectToCanvas(worldPos, canvasW, canvasH);
    if (scr.visible !== item.visible) {
      item.el.hidden = !scr.visible;
      item.visible = scr.visible;
    }
    if (scr.visible) {
      const rx = Math.round(scr.x);
      const ry = Math.round(scr.y);
      if (rx !== item.x || ry !== item.y) {
        item.el.style.translate = `${rx}px ${ry}px`;
        item.x = rx;
        item.y = ry;
      }
    }
  }
}

const passiveBuzzerTones: BuzzerTone[] = [];

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);

  if (running) stepSimulation(dt);
  if (state.kind === 'dragging-comp' && state.geometryDirty && state.beforeMove) {
    simScene.previewCircuitPlacement(components, state.beforeMove.components);
    state.geometryDirty = false;
  }
  if (running && !document.hidden && windowFocused) {
    let maxBuz = 0;
    passiveBuzzerTones.length = 0;
    for (const c of components) {
      const telemetry = lastSimResult.components[c.uid];
      const level = telemetry?.buzzerLevel ?? 0;
      if (!telemetry || level <= 0.01) continue;
      if (telemetry.buzzerFrequency) {
        passiveBuzzerTones.push({ uid: c.uid, level, frequency: telemetry.buzzerFrequency });
      } else {
        maxBuz = Math.max(maxBuz, level);
      }
    }
    buzzerAudio.setLevel(maxBuz, passiveBuzzerTones);
  }
  if (simScene.renderFrame(dt, lastSimResult, components, buildSceneRenderState())) {
    viewGizmo?.syncFromCamera(simScene.camera);
    syncOverlays();
  }

  if (running) {
    uiThrottleAccum += dt;
    if (uiThrottleAccum >= 0.1) {
      uiThrottleAccum = 0;
      updateInspectorLiveNumbers(inspContent, selectedCompUid, selectedWireUid, lastSimResult);
      mcuEditor.syncTelemetry(components, lastSimResult);
      measurements.update();
      updateAlertBanner(lastSimResult);
    }
  }
}

window.addEventListener('resize', () => {
  simScene.resize(canvasWrap.clientWidth, canvasWrap.clientHeight);
});
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => {
    if (canvasWrap.clientWidth > 0 && canvasWrap.clientHeight > 0) {
      simScene.resize(canvasWrap.clientWidth, canvasWrap.clientHeight);
    }
  }).observe(canvasWrap);
}

const restoredAutosave = loadAutosave();
if (restoredAutosave?.ok) {
  suppressAutosave = true;
  components = restoredAutosave.snapshot.components;
  wires = restoredAutosave.snapshot.wires;
  uidCounter = Math.max(uidCounter, getMaxUidSuffix(components, wires));
  solver.resetAllStates();
  setRunning(false);
  transitionTo({ kind: 'edit-idle' });
  rebuildScene();
  suppressAutosave = false;
  const restoredMessage = `💾 已自动恢复上次电路（${components.length} 个元器件、${wires.length} 根导线）`;
  statusModeEl.textContent = restoredAutosave.warnings.length > 0
    ? `${restoredMessage} · ${restoredAutosave.warnings[0]}`
    : restoredMessage;
} else {
  suppressAutosave = true;
  loadPreset('breadboard-led', false);
  suppressAutosave = false;
  if (restoredAutosave) statusModeEl.textContent = `⛔ 恢复上次工程失败：${restoredAutosave.error}`;
}
animate();
