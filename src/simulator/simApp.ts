import * as THREE from 'three';
import './simStyle.css';
import {
  BREADBOARD_TOP_Y,
  findBreadboardAtXZ,
  findNearestBoardHole,
  getOccupiedBreadboardHoles,
  HOLE_SNAP_RADIUS
} from './breadboard';
import { getCatalogItem, getPinWorldXZ, LAYER_HEIGHT, PITCH, rotateGridOffset } from './catalog';
import {
  computeComponentInspectTrace,
  computeWireInspectTrace,
  InspectTraceResult
} from './circuitTrace';
import { AXLE_HUB_LOCAL_Y, GEAR_HUB_LOCAL_Y } from './drivetrain';
import { CircuitMNASolver } from './mnaSolver';
import { SIM_PRESETS } from './presets';
import { SimulatorScene3D } from './simScene';
import { ViewOrientationGizmo } from './viewGizmo';
import {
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
  renderInspectorPanel,
  renderPalettePanel,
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

type InteractionState =
  | { kind: 'inspect' }
  | { kind: 'play' }
  | { kind: 'edit-idle' }
  | { kind: 'wire-focus'; wireUid: string }
  | {
      kind: 'dragging-comp';
      compUid: string;
      origX: number;
      origY: number;
      origZ: number;
      dragBaseY: number;
      grabOffset: { x: number; z: number };
      downTime: number;
      holdRevealed: boolean;
      moved: boolean;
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
      awaitingClickDrop: boolean;
      returnToWireFocus: boolean;
    };

let state: InteractionState = { kind: 'edit-idle' };

// Circuit Document & Undo History
let components: SimComponentInstance[] = [];
let wires: SimWireInstance[] = [];
const undoStack: SimProjectSnapshot[] = [];

// Simulation & View Toggles
let running = false;
let thermalMode = false;
let xrayMode = false;
let altPeekActive = false;
let studioTheme: StudioTheme = 'dark';
let activeWorkLayer = 0; // 0 = Layer 1 (0), 1 = Layer 2 (1.6), 2 = Layer 3 (3.2)

// Selection & Ephemeral Hover State
let selectedCompUid: string | null = null;
let selectedWireUid: string | null = null;
let wireTraceMode: 'single' | 'net' = 'net';
let activeInspectTrace: InspectTraceResult | null = null;
let hoveredCompUid: string | null = null;
let hoveredWireUid: string | null = null;
let hoveredPlug: { wireUid: string; end: 'from' | 'to' } | null = null;
let draggingCatalogModelId: string | null = null;

let uidCounter = 100;
const nextUid = (prefix: string) => `${prefix}_${++uidCounter}`;

function pushUndo() {
  undoStack.push({
    components: components.map((c) => ({ ...c })),
    wires: wires.map((w) => ({ ...w, from: { ...w.from }, to: { ...w.to } }))
  });
  if (undoStack.length > 40) undoStack.shift();
  btnUndo.disabled = !isEditFamily() || undoStack.length === 0;
}

function snapCoord(val: number): number {
  return Math.round(val / PITCH) * PITCH;
}

function endpointsEqual(a: WireEndpoint, b: WireEndpoint): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'pin' && b.type === 'pin') return a.compUid === b.compUid && a.pinId === b.pinId;
  if (a.type === 'hole' && b.type === 'hole') return a.boardUid === b.boardUid && a.holeId === b.holeId;
  return false;
}

// ============================================================================
// 2. DOM References, 3D Workbench & MNA Physics Solver
// ============================================================================
const canvasWrap = document.getElementById('sim-canvas-wrap')!;
const simScene = new SimulatorScene3D(canvasWrap);
const solver = new CircuitMNASolver();
let lastSimResult: SimFrameResult = solver.step(0.016, false, [], []);

const btnModeEdit = document.getElementById('btn-mode-edit') as HTMLButtonElement;
const btnModeInspect = document.getElementById('btn-mode-inspect') as HTMLButtonElement;
const btnModePlay = document.getElementById('btn-mode-play') as HTMLButtonElement;
const paletteAside = document.querySelector('.sim-palette') as HTMLElement;
const btnRun = document.getElementById('btn-run') as HTMLButtonElement;
const btnRepair = document.getElementById('btn-repair') as HTMLButtonElement;
const btnXray = document.getElementById('btn-xray') as HTMLButtonElement;
const btnThermal = document.getElementById('btn-thermal') as HTMLButtonElement;
const btnTheme = document.getElementById('btn-theme') as HTMLButtonElement | null;
const layerSwitchEl = document.querySelector('.sim-topbar .layer-switch') as HTMLElement | null;
const layerBtns = [0, 1, 2].map((i) => document.getElementById(`btn-layer-${i}`) as HTMLButtonElement);
const btnUndo = document.getElementById('btn-undo') as HTMLButtonElement;
const btnClear = document.getElementById('btn-clear') as HTMLButtonElement;
const presetSelect = document.getElementById('preset-select') as HTMLSelectElement;
const paletteSearch = document.getElementById('palette-search') as HTMLInputElement;
const paletteList = document.getElementById('palette-list')!;
const simPinLabelsEl = document.getElementById('sim-pin-labels')!;
const wireTargetTagEl = document.getElementById('wire-target-tag')!;
const probeBadgeEl = document.getElementById('probe-badge')!;
const viewGizmoEl = document.getElementById('view-gizmo');
const viewGizmo = viewGizmoEl
  ? new ViewOrientationGizmo(viewGizmoEl, {
      onSelectDirection: (dir) => simScene.animateCameraToDirection(dir),
      onResetIso: () => simScene.resetCameraToFit(),
      onOrbitDelta: (dAz, dPol) => simScene.orbitByDelta(dAz, dPol)
    })
  : null;
const wiringBanner = document.getElementById('wiring-banner')!;
const alertStack = document.getElementById('alert-stack')!;
const statusModeEl = document.getElementById('status-mode')!;
const statusHoverEl = document.getElementById('status-hover')!;
const inspEmpty = document.getElementById('insp-empty')!;
const inspContent = document.getElementById('insp-content')!;

const updateAlertBanner = createAlertStackUpdater(alertStack);

// ============================================================================
// 3. State Transition Helpers & UI Sync
// ============================================================================
function isEditFamily(): boolean {
  return state.kind !== 'inspect' && state.kind !== 'play';
}

function isOperableKind(kind: string): boolean {
  return kind === 'switch' || kind === 'motor';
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
      '✏️ 编辑模式 (E)：拖拽摆放元件 ｜ 点左侧「杜邦导线」连续连线 ｜ 顶栏可切换 1/2/3 层立体搭建';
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

function tryRotateComponent(comp: SimComponentInstance) {
  const nextRot = (comp.rotQuarter + 1) % 4;
  const check = checkCompPinOccupancy(comp.modelId, comp.x, comp.y ?? 0, comp.z, nextRot, comp.uid);
  if (check.hasConflict) {
    statusModeEl.textContent = `⛔ 旋转后无法落脚（${check.conflictMessage}），请先挪到空位再旋转`;
    return;
  }
  pushUndo();
  comp.rotQuarter = nextRot;
  rebuildScene();
}

function tryChangeElevation(comp: SimComponentInstance, targetY: number) {
  const clampedY = Math.max(0, Math.min(2 * LAYER_HEIGHT, targetY));
  const pos = computeSnappedPlacement(comp.modelId, comp.x, comp.z, clampedY, comp.uid, comp.rotQuarter);
  const check = checkCompPinOccupancy(comp.modelId, pos.x, pos.y, pos.z, comp.rotQuarter, comp.uid);
  if (check.hasConflict) {
    statusModeEl.textContent = `⛔ 切换层级后无法落脚（${check.conflictMessage}）`;
    return;
  }
  pushUndo();
  comp.x = pos.x;
  comp.y = pos.y;
  comp.z = pos.z;
  rebuildScene();
  const layerNum = Math.round(pos.y / LAYER_HEIGHT) + 1;
  statusModeEl.textContent = `已将【${getCatalogItem(comp.modelId).shortName}】移至第 ${layerNum} 层（Y=${pos.y.toFixed(2)}）`;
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
      enterWiringState(w);
    },
    onDragStartPart: (modelId, e) => {
      if (!isEditFamily()) {
        e.preventDefault();
        return;
      }
      if (state.kind !== 'edit-idle') transitionTo({ kind: 'edit-idle' });
      draggingCatalogModelId = modelId;
      e.dataTransfer?.setData('text/plain', modelId);
    },
    onDragEndPart: () => {
      draggingCatalogModelId = null;
      simScene.setPlacementGhost(null);
      simScene.showBreadboardBusHighlights([]);
    },
    onQuickPlacePart: (modelId) => {
      if (!isEditFamily()) return;
      quickPlacePart(modelId);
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
      '🔬 检查模式 (I)：点击元件看上下游连接与探针 ｜ 点击导线高亮等电位网络（再点一次仅看单线）';
  }
}

function syncInspectorUI() {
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
      onToggleSwitch: (comp) => {
        comp.switchClosed = !(comp.switchClosed !== false);
        lastSimResult = solver.step(0.016, running, components, wires);
        syncInspectorUI();
      },
      onToggleStall: (comp) => {
        comp.stalled = !comp.stalled;
        lastSimResult = solver.step(0.016, running, components, wires);
        syncInspectorUI();
      },
      onChangeCustomValue: (comp, value) => {
        pushUndo();
        comp.customValue = value;
        const spec = getCatalogItem(comp.modelId);
        if (spec.kind === 'battery' || spec.kind === 'gear') {
          rebuildScene(); // Battery voltage label & parametric spur gear geometry update in 3D
        } else {
          lastSimResult = solver.step(0.016, running, components, wires);
          syncInspectorUI();
        }
      },
      onChangeElevation: (comp, targetY) => tryChangeElevation(comp, targetY),
      onRotateSelected: (comp) => tryRotateComponent(comp),
      onDeleteSelected: deleteSelected,
      onChangeWireTraceMode: (mode) => {
        wireTraceMode = mode;
        syncInspectorUI();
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
      }
    }
  );
}

function transitionTo(next: InteractionState) {
  const prevState = state;
  const prevKind = prevState.kind;

  // Cleanly roll back an aborted component drag & always clear the temporary drag elevation plane!
  if (prevState.kind === 'dragging-comp' && next.kind !== 'dragging-comp') {
    simScene.setDragPlaneY(null);
    if (prevState.moved) {
      const dragged = components.find((c) => c.uid === prevState.compUid);
      if (dragged) {
        dragged.x = prevState.origX;
        dragged.y = prevState.origY;
        dragged.z = prevState.origZ;
      }
      undoStack.pop();
      simScene.syncCircuitGeometry(components, wires);
      lastSimResult = solver.step(0.016, running, components, wires);
      lastPinTagOwner = null;
    }
    domEl.style.cursor = 'default';
  }

  state = next;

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
  }

  hoveredCompUid = null;
  hoveredWireUid = null;
  hoveredPlug = null;

  // Sync topbar mode pills, layer switcher, edit action buttons & palette dim state
  const isReadOnly = next.kind === 'inspect' || next.kind === 'play';
  btnModeEdit.classList.toggle('active', !isReadOnly);
  btnModeInspect.classList.toggle('active', next.kind === 'inspect');
  btnModePlay.classList.toggle('active', next.kind === 'play');
  paletteAside.classList.toggle('view-muted', isReadOnly);
  layerSwitchEl?.classList.toggle('view-muted', isReadOnly);
  btnUndo.disabled = isReadOnly || undoStack.length === 0;
  btnClear.disabled = isReadOnly;

  if (next.kind === 'wire-focus') {
    selectedWireUid = next.wireUid;
    selectedCompUid = null;
    wireTraceMode = 'net';
    statusModeEl.textContent = '导线聚焦中：可直接拖动两端实色杜邦插头改插（点空白处或按 Esc 退出聚焦）';
  } else if (next.kind === 'edit-idle') {
    selectedWireUid = null;
    wireTraceMode = 'net';
    statusModeEl.textContent =
      '✏️ 编辑模式 (E)：拖拽摆放元件 ｜ 点左侧「杜邦导线」连续连线 ｜ 直接拖动杜邦插头改接';
  } else if (next.kind === 'inspect') {
    wireTraceMode = 'net';
    statusModeEl.textContent =
      '🔬 检查模式 (I)：点击元件看上下游连接与探针 ｜ 点击导线高亮等电位网络（再点一次仅看单线）';
  } else if (next.kind === 'play') {
    selectedCompUid = null;
    selectedWireUid = null;
    wireTraceMode = 'net';
    if (!running) setRunning(true);
    statusModeEl.textContent =
      '🎮 执行模式 (P)：纯净实景运行中（点击开关/马达直接触发操作，点击其他区域不淡化，自由旋转观察）';
  }

  if (prevKind === 'wiring' || next.kind === 'wiring') {
    syncPaletteUI();
  }
  syncInspectorUI();
}

function enterWiringState(wireItem: WirePaletteItem) {
  selectedCompUid = null;
  selectedWireUid = null;
  simScene.setPreviewWire(null, null);
  setWireTargetUI(null);
  transitionTo({ kind: 'wiring', color: wireItem.color, label: wireItem.name, start: null });
  wiringBanner.textContent = `🔌 连续连线【${wireItem.name}】：依次点击起点和终点连线（Esc / 右键 / 点空白处结束）`;
  wiringBanner.classList.remove('hidden');
  statusModeEl.textContent = `已选【${wireItem.name}】：外壳已自动透视，点两个空孔/针脚即可连续连线（Esc / 右键 / 点空白处结束）`;
}

function rebuildScene() {
  simScene.syncCircuitGeometry(components, wires);
  lastSimResult = solver.step(0.016, running, components, wires);
  lastPinTagOwner = null;
  syncInspectorUI();
}

function computeSnappedPlacement(
  modelId: string,
  worldX: number,
  worldZ: number,
  preferredY = activeWorkLayer * LAYER_HEIGHT,
  ignoreCompUid?: string,
  rotQuarter = 0
) {
  const spec = getCatalogItem(modelId);
  const boards = components.filter(
    (c) => getCatalogItem(c.modelId).kind === 'breadboard' && c.uid !== ignoreCompUid
  );
  let x = snapCoord(worldX);
  let z = snapCoord(worldZ);
  let y = preferredY;
  let ghostY = preferredY;
  let onBoard = false;
  let overHolelessBoard = false;

  // 1) Breadboard placement on the SAME layer (matching Dupont plug feel!):
  //    - Snap ONLY when every pin lands on an actual breadboard hole.
  //    - Over holeless breadboard zones (center trough, rail gaps, plastic edge), do NOT snap to holeless grid
  //      cells; instead float smoothly with the pointer (lifted above the board) with zero highlight clutter!
  if (spec.kind !== 'breadboard' && boards.length > 0) {
    const sameLayerBoards = boards.filter((b) => Math.abs(preferredY - (b.y ?? 0)) <= 0.45);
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
          // Check whether any pin at the continuous cursor position still hovers over a breadboard's plastic body
          let hoveredBoardTopY: number | null = null;
          let hoveredBoardY = preferredY;
          for (const p of spec.pins) {
            const wp = getPinWorldXZ(worldX, worldZ, rotQuarter, p.gx, p.gz);
            const over = findBreadboardAtXZ(sameLayerBoards, wp.x, wp.z, preferredY);
            if (over) {
              hoveredBoardTopY = over.topY;
              hoveredBoardY = over.board.y ?? 0;
              break;
            }
          }
          if (hoveredBoardTopY !== null) {
            // Glide smoothly with pointer above the breadboard without snapping into holeless gaps!
            x = worldX;
            z = worldZ;
            y = hoveredBoardY;
            ghostY = hoveredBoardTopY;
            overHolelessBoard = true;
          }
        }
      } else {
        // Pinless part dragged across a breadboard: keep it seated on the board top
        const over = findBreadboardAtXZ(sameLayerBoards, x, z, preferredY);
        if (over) {
          y = over.board.y ?? 0;
          ghostY = over.topY;
        }
      }
    }
  }

  // 2) Coaxial drivetrain auto-alignment:
  //    - Spur gears gliding near a parallel steel axle snap coaxially onto the axle shaft height!
  //    - Steel axles placed near wheels auto-align to the wheel hub height!
  let snappedToDrivetrain = false;
  if (!onBoard && !overHolelessBoard && spec.kind === 'gear') {
    const [gAx, gAz] = rotateGridOffset(1, 0, rotQuarter);
    for (const other of components) {
      if (other.uid === ignoreCompUid) continue;
      const oSpec = getCatalogItem(other.modelId);
      if (oSpec.kind !== 'axle') continue;
      const [aAx, aAz] = rotateGridOffset(0, 1, other.rotQuarter);
      if (Math.abs(gAx * aAx + gAz * aAz) < 0.95) continue;
      const dx = x - other.x;
      const dz = z - other.z;
      const axialProj = dx * aAx + dz * aAz;
      const perpDist = Math.hypot(dx - axialProj * aAx, dz - axialProj * aAz);
      if (perpDist <= 0.45 && Math.abs(axialProj) <= oSpec.size.d * 0.5 + 0.1) {
        // Lock cleanly onto the axle line & coaxial hub elevation
        x = other.x + axialProj * aAx;
        z = other.z + axialProj * aAz;
        y = (other.y ?? 0) + AXLE_HUB_LOCAL_Y - GEAR_HUB_LOCAL_Y;
        ghostY = y;
        snappedToDrivetrain = true;
        break;
      }
    }
  } else if (!onBoard && !overHolelessBoard && spec.kind === 'axle') {
    const [aAx, aAz] = rotateGridOffset(0, 1, rotQuarter);
    for (const other of components) {
      if (other.uid === ignoreCompUid) continue;
      const oSpec = getCatalogItem(other.modelId);
      if (oSpec.kind !== 'wheel') continue;
      const [wAx, wAz] = rotateGridOffset(1, 0, other.rotQuarter);
      if (Math.abs(aAx * wAx + aAz * wAz) < 0.95) continue;
      const dx = other.x - x;
      const dz = other.z - z;
      const axialProj = dx * aAx + dz * aAz;
      const perpDist = Math.hypot(dx - axialProj * aAx, dz - axialProj * aAz);
      if (perpDist <= 0.45 && Math.abs(axialProj) <= spec.size.d * 0.5 + 0.35) {
        y = (other.y ?? 0) + oSpec.size.h * 0.5 - AXLE_HUB_LOCAL_Y;
        ghostY = y;
        snappedToDrivetrain = true;
        break;
      }
    }
  }

  // 3) Auto-stack onto carrier decks (acrylic chassis / 2nd-tier standoff deck) matching the current layer!
  const canStackOnDeck =
    !onBoard &&
    !overHolelessBoard &&
    !snappedToDrivetrain &&
    spec.kind !== 'chassis' &&
    spec.kind !== 'wheel' &&
    spec.kind !== 'caster' &&
    spec.kind !== 'axle';
  if (canStackOnDeck) {
    let bestSurfaceY: number | null = null;
    for (const carrier of components) {
      if (carrier.uid === ignoreCompUid) continue;
      const cSpec = getCatalogItem(carrier.modelId);
      if (cSpec.deckSurfaceY === undefined) continue;
      if (spec.kind === 'deck' && cSpec.kind === 'deck') continue;
      const odd = ((carrier.rotQuarter % 2) + 2) % 2 === 1;
      const hw = (odd ? cSpec.size.d : cSpec.size.w) * 0.5;
      const hd = (odd ? cSpec.size.w : cSpec.size.d) * 0.5;
      if (Math.abs(x - carrier.x) <= hw && Math.abs(z - carrier.z) <= hd) {
        const surfaceY = (carrier.y ?? 0) + cSpec.deckSurfaceY;
        if (Math.abs(surfaceY - preferredY) <= 0.45) {
          if (bestSurfaceY === null || surfaceY > bestSurfaceY) bestSurfaceY = surfaceY;
        }
      }
    }
    if (bestSurfaceY !== null) {
      y = bestSurfaceY;
      ghostY = bestSurfaceY;
    }
  }

  return { x, y, ghostY, z, onBoard, overHolelessBoard };
}

function quickPlacePart(modelId: string) {
  if (state.kind !== 'edit-idle') transitionTo({ kind: 'edit-idle' });
  const item = getCatalogItem(modelId);
  pushUndo();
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
  const inst: SimComponentInstance = {
    uid: nextUid(item.kind),
    modelId: item.modelId,
    x: snapCoord(offset),
    y: baseY,
    z: snapCoord(defaultZ),
    rotQuarter: 0,
    switchClosed: item.kind === 'switch' ? true : undefined
  };
  components.push(inst);
  selectedCompUid = inst.uid;
  selectedWireUid = null;
  rebuildScene();
  statusModeEl.textContent = `已放置【${item.name}】（第 ${activeWorkLayer + 1} 层），可拖动摆放、按 R 旋转、按 [ / ] 升降层`;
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
  if (recordUndo && (components.length > 0 || wires.length > 0)) {
    pushUndo();
  }
  const snap = preset.build();
  components = snap.components;
  wires = snap.wires;
  selectedCompUid = null;
  selectedWireUid = null;
  solver.resetAllStates();
  setRunning(false);
  transitionTo({ kind: 'edit-idle' });
  rebuildScene();
  statusModeEl.textContent = `已加载【${preset.name}】— ${preset.summary}`;
}

function setRunning(next: boolean) {
  running = next;
  btnRun.classList.toggle('running', running);
  btnRun.textContent = running ? '⏹ 停止仿真' : '▶ 运行仿真';
  if (!running) {
    lastSimResult = solver.step(0, false, components, wires);
    updateAlertBanner(lastSimResult);
  }
  if (state.kind === 'play') {
    statusModeEl.textContent = running
      ? '🎮 执行模式 (P)：纯净实景运行中（点击开关/马达直接触发操作，点击其他区域不淡化，自由旋转观察）'
      : '🎮 执行模式 (P)：仿真已暂停（点击顶栏「▶ 运行仿真」恢复通电）';
  }
}

function performUndo() {
  if (!isEditFamily()) return;
  const prev = undoStack.pop();
  if (!prev) return;
  if (state.kind === 'dragging-comp') {
    // Discard active drag without popping another undo entry
    state = { kind: 'edit-idle' };
    simScene.setDragPlaneY(null);
    simScene.controls.enabled = true;
  }
  components = prev.components;
  wires = prev.wires;
  selectedCompUid = null;
  selectedWireUid = null;
  solver.repairBurnedComponents();
  transitionTo({ kind: 'edit-idle' });
  rebuildScene();
}

function deleteSelected() {
  if (selectedWireUid) {
    pushUndo();
    wires = wires.filter((w) => w.uid !== selectedWireUid);
    selectedWireUid = null;
    transitionTo({ kind: 'edit-idle' });
    rebuildScene();
  } else if (selectedCompUid) {
    pushUndo();
    const uid = selectedCompUid;
    components = components.filter((c) => c.uid !== uid);
    wires = wires.filter(
      (w) =>
        !(w.from.type === 'pin' && w.from.compUid === uid) &&
        !(w.to.type === 'pin' && w.to.compUid === uid) &&
        !(w.from.type === 'hole' && w.from.boardUid === uid) &&
        !(w.to.type === 'hole' && w.to.boardUid === uid)
    );
    selectedCompUid = null;
    rebuildScene();
  }
}

btnModeEdit.addEventListener('click', () => transitionTo({ kind: 'edit-idle' }));
btnModeInspect.addEventListener('click', () => transitionTo({ kind: 'inspect' }));
btnModePlay.addEventListener('click', () => transitionTo({ kind: 'play' }));
btnRun.addEventListener('click', () => setRunning(!running));
btnRepair.addEventListener('click', () => {
  solver.repairBurnedComponents();
  lastSimResult = solver.step(0.016, running, components, wires);
  syncInspectorUI();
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
  btnTheme.textContent = studioTheme === 'light' ? '🌙 深色台面' : '☀️ 浅色台面';
  simScene.setStudioTheme(studioTheme);
  viewGizmo?.setTheme(studioTheme);
});
layerBtns.forEach((btn, idx) => {
  btn?.addEventListener('click', () => setWorkLayer(idx));
});
btnUndo.addEventListener('click', performUndo);
btnClear.addEventListener('click', () => {
  if (!isEditFamily()) return;
  if (components.length === 0 && wires.length === 0) return;
  pushUndo();
  components = [];
  wires = [];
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
function resolveTargetEndpoint(
  hit: ReturnType<typeof simScene.raycastWorkbench>,
  ignoreWireEnd?: { wireUid: string; end: 'from' | 'to' }
): ResolvedTarget | null {
  const occupied = getOccupiedBreadboardHoles(components, wires, ignoreWireEnd);
  const occupiedKeys = new Set<string>(occupied.keys());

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
let pointerDownScreen = { x: 0, y: 0 };

function updateNDCFromClient(clientX: number, clientY: number) {
  const rect = domEl.getBoundingClientRect();
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
}

// Prevent browser right-click context menu on the 3D canvas so right-click cleanly cancels wiring/replugging!
domEl.addEventListener('contextmenu', (e) => e.preventDefault());

canvasWrap.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!draggingCatalogModelId) return;
  updateNDCFromClient(e.clientX, e.clientY);
  const { groundPt } = simScene.raycastWorkbench(pointerNDC, components);
  const pos = computeSnappedPlacement(draggingCatalogModelId, groundPt.x, groundPt.z);
  const boards = components.filter((c) => getCatalogItem(c.modelId).kind === 'breadboard');
  const check = checkCompPinOccupancy(draggingCatalogModelId, pos.x, pos.y, pos.z, 0);
  const ghostState = pos.overHolelessBoard
    ? 'lift'
    : check.hasOccupiedConflict
      ? 'blocked'
      : 'none';
  simScene.setPlacementGhost(
    draggingCatalogModelId,
    pos.x,
    pos.ghostY,
    pos.z,
    0,
    boards,
    check.occupiedKeys,
    ghostState
  );
  if (e.dataTransfer) e.dataTransfer.dropEffect = check.hasOccupiedConflict ? 'none' : 'copy';
  if (pos.overHolelessBoard) {
    statusHoverEl.textContent = '';
  } else if (check.hasOccupiedConflict) {
    statusHoverEl.textContent = `⛔ 无法放置：${check.conflictMessage}，请对准绿圈空孔或移至桌面`;
  } else if (check.busTargets.length > 0) {
    statusHoverEl.textContent = `松手插入面包板: ${check.busTargets.map((b) => b.holeId).join(' / ')}`;
  } else {
    statusHoverEl.textContent = '';
  }
});

canvasWrap.addEventListener('drop', (e) => {
  e.preventDefault();
  const modelId = draggingCatalogModelId || e.dataTransfer?.getData('text/plain');
  draggingCatalogModelId = null;
  simScene.setPlacementGhost(null);
  simScene.showBreadboardBusHighlights([]);
  if (!modelId || !isEditFamily()) return;

  updateNDCFromClient(e.clientX, e.clientY);
  const { groundPt } = simScene.raycastWorkbench(pointerNDC, components);
  const pos = computeSnappedPlacement(modelId, groundPt.x, groundPt.z);
  const spec = getCatalogItem(modelId);
  const check = checkCompPinOccupancy(modelId, pos.x, pos.y, pos.z, 0);
  if (pos.overHolelessBoard || check.hasConflict) {
    statusModeEl.textContent = pos.overHolelessBoard
      ? `未对准有效面包板插孔，已取消放置【${spec.shortName}】`
      : `⛔ 无法摆放【${spec.shortName}】：${check.conflictMessage}`;
    return;
  }

  pushUndo();
  const inst: SimComponentInstance = {
    uid: nextUid(spec.kind),
    modelId,
    x: pos.x,
    y: pos.y,
    z: pos.z,
    rotQuarter: 0,
    switchClosed: spec.kind === 'switch' ? true : undefined
  };
  components.push(inst);
  selectedCompUid = inst.uid;
  selectedWireUid = null;
  rebuildScene();
  statusModeEl.textContent = `已摆放【${spec.name}】${pos.onBoard ? '（已自动吸附插接至面包板孔位！）' : pos.y > 0.05 ? `（高度 Y=${pos.y.toFixed(2)}）` : ''}`;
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
    awaitingClickDrop: false,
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
      const occ = getOccupiedBreadboardHoles(components, wires, { wireUid: wire.uid, end });
      simScene.showBreadboardBusHighlights(
        [{ board, holeId: originalEndpoint.holeId }],
        new Set<string>(occ.keys())
      );
    }
  } else {
    simScene.showBreadboardBusHighlights([]);
  }
  simScene.controls.enabled = false;
  domEl.style.cursor = 'grabbing';
  wiringBanner.textContent =
    '🔌 正在拔插改接杜邦插头：拖到或点击目标空孔/针脚完成改插（右键、Esc 或松手空白处自动复原）';
  wiringBanner.classList.remove('hidden');
  return true;
}

domEl.addEventListener('pointerdown', (e) => {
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
  if (e.button !== 0) return;

  pointerDownScreen = { x: e.clientX, y: e.clientY };
  updateNDCFromClient(e.clientX, e.clientY);
  const hit = simScene.raycastWorkbench(pointerNDC, components);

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
      const compDist = hit.compHits[0]?.distance ?? Infinity;
      const plugHit =
        hit.handleHits.find((h) => xrayMode || h.distance <= compDist + 0.08) ?? null;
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

      const compUid =
        (hit.compHits[0]?.object.userData.compUid as string | undefined) ??
        (hit.pinHits[0]?.object.userData.compUid as string | undefined);
      if (compUid) {
        const comp = components.find((c) => c.uid === compUid);
        if (comp) {
          const cy = comp.y ?? 0;
          // Temporarily align ONLY the invisible raycast plane to the component's own elevation (zero grid flicker!)
          simScene.setDragPlaneY(cy);
          const alignedHit = simScene.raycastWorkbench(pointerNDC, components);
          state = {
            kind: 'dragging-comp',
            compUid,
            origX: comp.x,
            origY: cy,
            origZ: comp.z,
            dragBaseY: cy,
            grabOffset: { x: comp.x - alignedHit.groundPt.x, z: comp.z - alignedHit.groundPt.z },
            downTime: performance.now(),
            holdRevealed: false,
            moved: false,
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
    case 'play':
      domEl.style.cursor = 'grabbing';
      return;

    case 'wiring':
    case 'replugging':
    case 'dragging-comp':
      return;
  }
});

domEl.addEventListener('pointermove', (e) => {
  // Fast exit during camera orbit drags: skip expensive 3D raycasting completely!
  if ((e.buttons & 1) !== 0 && state.kind !== 'dragging-comp' && state.kind !== 'replugging') {
    domEl.style.cursor = 'grabbing';
    return;
  }
  updateNDCFromClient(e.clientX, e.clientY);
  const hit = simScene.raycastWorkbench(pointerNDC, components);

  switch (state.kind) {
    case 'dragging-comp': {
      const moveDist = Math.hypot(e.clientX - pointerDownScreen.x, e.clientY - pointerDownScreen.y);
      if (moveDist > 5) {
        if (!state.moved) {
          pushUndo();
          state.moved = true;
          state.holdRevealed = true;
        }
        const draggedUid = state.compUid;
        const comp = components.find((c) => c.uid === draggedUid);
        if (comp) {
          const pos = computeSnappedPlacement(
            comp.modelId,
            hit.groundPt.x + state.grabOffset.x,
            hit.groundPt.z + state.grabOffset.z,
            state.dragBaseY,
            comp.uid,
            comp.rotQuarter
          );
          const moveThreshold = pos.overHolelessBoard ? 0.025 : 1e-4;
          if (
            Math.abs(pos.x - comp.x) > moveThreshold ||
            Math.abs(pos.z - comp.z) > moveThreshold ||
            Math.abs(pos.y - (comp.y ?? 0)) > 1e-4
          ) {
            comp.x = pos.x;
            comp.y = pos.y;
            comp.z = pos.z;
            rebuildScene();
          }
          if (pos.overHolelessBoard) {
            state.isOverHoleless = true;
            state.hasConflict = false;
            simScene.showBreadboardBusHighlights([]);
            statusHoverEl.textContent = '';
          } else {
            state.isOverHoleless = false;
            const check = checkCompPinOccupancy(comp.modelId, comp.x, comp.y ?? 0, comp.z, comp.rotQuarter, comp.uid);
            state.hasConflict = check.hasOccupiedConflict;
            simScene.showBreadboardBusHighlights(check.busTargets, check.occupiedKeys);
            if (check.hasOccupiedConflict) {
              statusHoverEl.textContent = `⛔ 无法落脚：${check.conflictMessage}（松手将回弹原位）`;
            } else if (check.busTargets.length > 0) {
              statusHoverEl.textContent = `落孔预览: ${check.busTargets.map((p) => p.holeId).join(' / ')}（橙圈落脚，绿圈空闲，红圈已占）`;
            } else {
              statusHoverEl.textContent = '';
            }
          }
        }
      }
      domEl.style.cursor = state.hasConflict ? 'not-allowed' : 'grabbing';
      return;
    }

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
      if (hit.wireHits.length > 0 && (hit.compHits.length === 0 || hit.wireHits[0].distance <= hit.compHits[0].distance + 0.1)) {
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
            ? `导线电流: ${(Math.abs(wt.current) * 1000).toFixed(1)}mA · ${toggleHint}`
            : `导线（${toggleHint}）`;
        domEl.style.cursor = 'pointer';
      } else if (hit.compHits.length > 0) {
        const uid = hit.compHits[0].object.userData.compUid as string;
        const comp = components.find((c) => c.uid === uid);
        const spec = comp ? getCatalogItem(comp.modelId) : null;
        const isSelectedSwitch = spec?.kind === 'switch' && selectedCompUid === uid;
        statusHoverEl.textContent = spec
          ? isSelectedSwitch
            ? `${spec.shortName}（当前 ${comp?.switchClosed !== false ? 'ON' : 'OFF'}）· 再点一次切换通断`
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
      if (hit.compHits.length > 0) {
        const uid = hit.compHits[0].object.userData.compUid as string;
        const comp = components.find((c) => c.uid === uid);
        const spec = comp ? getCatalogItem(comp.modelId) : null;
        if (comp && spec && isOperableKind(spec.kind)) {
          if (spec.kind === 'switch') {
            statusHoverEl.textContent = `${spec.shortName}（当前 ${comp.switchClosed !== false ? 'ON' : 'OFF'}）· 点击切换通断`;
          } else if (spec.kind === 'motor') {
            statusHoverEl.textContent = `${spec.shortName}（${comp.stalled ? '堵转中' : '自由转动'}）· 点击${comp.stalled ? '松开恢复' : '模拟堵转'}`;
          }
          domEl.style.cursor = 'pointer';
          return;
        }
      }
      statusHoverEl.textContent = '';
      domEl.style.cursor = 'grab';
      return;
    }

    case 'replugging': {
      if ((e.buttons & 1) !== 0 && !state.awaitingClickDrop) {
        const moveDist = Math.hypot(e.clientX - pointerDownScreen.x, e.clientY - pointerDownScreen.y);
        if (moveDist > 5) state.dragStarted = true;
      }
      const target = resolveTargetEndpoint(hit, { wireUid: state.wireUid, end: state.movingEnd });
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
          statusHoverEl.textContent = `松手或点击改接到: ${target.labelBody}（右键/Esc 复原）`;
          domEl.style.cursor = 'grabbing';
        }
      } else {
        simScene.showBreadboardBusHighlights([]);
        setWireTargetUI(null);
        statusHoverEl.textContent = '拖到或点击目标空孔/针脚改接端点（空白处松手或 Esc 复原）';
        domEl.style.cursor = 'grabbing';
      }
      const layerBaseY = activeWorkLayer * LAYER_HEIGHT;
      const hasBoard = components.some(
        (c) => getCatalogItem(c.modelId).kind === 'breadboard' && Math.abs((c.y ?? 0) - layerBaseY) <= 0.35
      );
      const fallbackY = layerBaseY + (hasBoard ? BREADBOARD_TOP_Y + 0.08 : 0.24);
      const previewEnd = target ? target.worldPos : hit.groundPt.clone().setY(fallbackY);
      const movingPlugKind = target
        ? target.endpoint.type === 'hole'
          ? 'male'
          : 'female'
        : hasBoard
          ? 'male'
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
        const hasBoard = components.some(
          (c) => getCatalogItem(c.modelId).kind === 'breadboard' && Math.abs((c.y ?? 0) - layerBaseY) <= 0.35
        );
        const fallbackY = layerBaseY + (hasBoard ? BREADBOARD_TOP_Y + 0.08 : 0.24);
        const previewEnd = target ? target.worldPos : hit.groundPt.clone().setY(fallbackY);
        const movingPlugKind = target
          ? target.endpoint.type === 'hole'
            ? 'male'
            : 'female'
          : hasBoard
            ? 'male'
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
        statusHoverEl.textContent = '按住拖拽此杜邦插头可直接改插到其他空孔或针脚';
        domEl.style.cursor = 'grab';
      } else if (hit.wireHits.length > 0) {
        hoveredWireUid = hit.wireHits[0].object.userData.wireUid as string;
        const wt = lastSimResult.wires[hoveredWireUid];
        statusHoverEl.textContent =
          wt && running ? `导线电流: ${(Math.abs(wt.current) * 1000).toFixed(1)}mA` : '导线（点击切换聚焦，点空白/Esc 退出）';
        domEl.style.cursor = 'pointer';
      } else {
        statusHoverEl.textContent = '导线聚焦中：拖动两端实色杜邦插头改接，或点空白处 / 按 Esc 退出';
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
      const compDist = hit.compHits[0]?.distance ?? Infinity;
      const plugHit = hit.handleHits.find((h) => xrayMode || h.distance <= compDist + 0.08) ?? null;
      if (plugHit) {
        const wireUid = plugHit.object.userData.wireUid as string;
        hoveredPlug = { wireUid, end: plugHit.object.userData.end as 'from' | 'to' };
        hoveredCompUid = null;
        hoveredWireUid = wireUid;
        simScene.showBreadboardBusHighlights([]);
        statusHoverEl.textContent = '按住拖拽此杜邦插头可直接改插到其他空孔或针脚';
        domEl.style.cursor = 'grab';
        return;
      }

      hoveredCompUid =
        (hit.pinHits[0]?.object.userData.compUid as string | undefined) ??
        (hit.compHits[0]?.object.userData.compUid as string | undefined) ??
        null;
      hoveredWireUid = null;

      if (hoveredCompUid) {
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
            statusHoverEl.textContent = `${spec.shortName}${plugged.length > 0 ? `（插孔 ${plugged.map((p) => p.holeId).join(' / ')}）` : ''} · 拖拽移动 / 长按或按住 Alt 透视看脚 / R 旋转`;
          }
        }
        domEl.style.cursor = 'grab';
      } else if (hit.wireHits.length > 0 && (hit.compHits.length === 0 || hit.wireHits[0].distance <= hit.compHits[0].distance + 0.1)) {
        simScene.showBreadboardBusHighlights([]);
        hoveredWireUid = hit.wireHits[0].object.userData.wireUid as string;
        const wt = lastSimResult.wires[hoveredWireUid];
        statusHoverEl.textContent =
          wt && running ? `导线电流: ${(Math.abs(wt.current) * 1000).toFixed(1)}mA` : '导线（点击聚焦改接或按 Del 删除）';
        domEl.style.cursor = 'pointer';
      } else {
        simScene.showBreadboardBusHighlights([]);
        statusHoverEl.textContent = '';
        domEl.style.cursor = 'default';
      }
    }
  }
});

domEl.addEventListener('pointercancel', (e) => {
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
  try {
    if (domEl.hasPointerCapture(e.pointerId)) domEl.releasePointerCapture(e.pointerId);
  } catch { /* ignore */ }
  simScene.controls.enabled = true;
  if (e.button !== 0) return;

  updateNDCFromClient(e.clientX, e.clientY);
  const hit = simScene.raycastWorkbench(pointerNDC, components);

  // 1) Finish dragging a component (before orbit-drag moveDist check!)
  if (state.kind === 'dragging-comp') {
    const draggedUid = state.compUid;
    const wasMoved = state.moved;
    const hadConflict = state.hasConflict;
    const wasOverHoleless = state.isOverHoleless;
    const origX = state.origX;
    const origY = state.origY;
    const origZ = state.origZ;
    const holdDurationMs = performance.now() - state.downTime;
    state = { kind: 'edit-idle' };
    simScene.setDragPlaneY(null);
    simScene.showBreadboardBusHighlights([]);
    domEl.style.cursor = 'grab';
    if (wasMoved) {
      const comp = components.find((c) => c.uid === draggedUid);
      if (hadConflict || wasOverHoleless) {
        if (comp) {
          comp.x = origX;
          comp.y = origY;
          comp.z = origZ;
        }
        undoStack.pop(); // Don't pollute Undo history with a rejected placement!
        rebuildScene();
        statusModeEl.textContent = hadConflict
          ? '⛔ 目标插孔已被占用，元件已自动回弹原位'
          : '未对准有效插孔，元件已自动回弹原位';
      } else if (
        comp &&
        Math.abs(comp.x - origX) < 1e-4 &&
        Math.abs((comp.y ?? 0) - origY) < 1e-4 &&
        Math.abs(comp.z - origZ) < 1e-4
      ) {
        // Returned to exact starting coordinates -> pop no-op undo snapshot
        undoStack.pop();
      }
      btnUndo.disabled = undoStack.length === 0;
      return;
    }
    // Short click (< 260ms): 1st click selects only; clicking an already-selected switch toggles ON/OFF!
    const comp = components.find((c) => c.uid === draggedUid);
    if (comp) {
      const spec = getCatalogItem(comp.modelId);
      if (holdDurationMs < 260 && spec.kind === 'switch' && selectedCompUid === draggedUid) {
        comp.switchClosed = !(comp.switchClosed !== false);
        lastSimResult = solver.step(0.016, running, components, wires);
      }
      selectedCompUid = draggedUid;
      selectedWireUid = null;
      syncInspectorUI();
    }
    return;
  }

  // 2) Finish re-plugging a Dupont plug (before orbit-drag moveDist check!)
  if (state.kind === 'replugging') {
    if (!state.dragStarted && !state.awaitingClickDrop) {
      state.awaitingClickDrop = true;
      return;
    }
    const replugWireUid = state.wireUid;
    const target = resolveTargetEndpoint(hit, { wireUid: replugWireUid, end: state.movingEnd });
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
        statusModeEl.textContent = `已将杜邦插头改接到 ${target.labelBody}！（可按 Ctrl+Z 撤销）`;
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
  if (moveDist > 6) return; // Camera orbit drag

  switch (state.kind) {
    case 'inspect': {
      if (hit.wireHits.length > 0 && (hit.compHits.length === 0 || hit.wireHits[0].distance <= hit.compHits[0].distance + 0.1)) {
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
        const clickedCompUid =
          (hit.compHits[0]?.object.userData.compUid as string | undefined) ??
          (hit.pinHits[0]?.object.userData.compUid as string | undefined);
        if (clickedCompUid) {
          const comp = components.find((c) => c.uid === clickedCompUid);
          if (comp) {
            // Unified with Edit mode: 1st click selects to inspect; clicking an already-selected switch toggles ON/OFF!
            if (getCatalogItem(comp.modelId).kind === 'switch' && selectedCompUid === clickedCompUid) {
              comp.switchClosed = !(comp.switchClosed !== false);
              lastSimResult = solver.step(0.016, running, components, wires);
            }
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
      const clickedCompUid =
        (hit.compHits[0]?.object.userData.compUid as string | undefined) ??
        (hit.pinHits[0]?.object.userData.compUid as string | undefined);
      if (clickedCompUid) {
        const comp = components.find((c) => c.uid === clickedCompUid);
        if (comp) {
          const spec = getCatalogItem(comp.modelId);
          if (spec.kind === 'switch') {
            comp.switchClosed = !(comp.switchClosed !== false);
            lastSimResult = solver.step(0.016, running, components, wires);
            statusHoverEl.textContent = `${spec.shortName} 已切换为 ${comp.switchClosed !== false ? '闭合 ON' : '断开 OFF'}`;
          } else if (spec.kind === 'motor') {
            comp.stalled = !comp.stalled;
            lastSimResult = solver.step(0.016, running, components, wires);
            statusHoverEl.textContent = `${spec.shortName}：${comp.stalled ? '🧱 已模拟堵转' : '⚙️ 已恢复自由转动'}`;
          }
        }
      }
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
      if (hit.wireHits.length > 0 && (hit.compHits.length === 0 || hit.wireHits[0].distance <= hit.compHits[0].distance + 0.1)) {
        const wireUid = hit.wireHits[0].object.userData.wireUid as string;
        transitionTo({ kind: 'wire-focus', wireUid });
        return;
      }
      if (hit.boardHits.length > 0) {
        selectedCompUid = hit.boardHits[0].object.userData.compUid as string;
        selectedWireUid = null;
        syncInspectorUI();
        return;
      }
      selectedCompUid = null;
      selectedWireUid = null;
      syncInspectorUI();
    }
  }
});

// Keyboard shortcuts
function endAltPeek() {
  if (!altPeekActive) return;
  altPeekActive = false;
  simScene.setXrayMode(xrayMode);
  if (state.kind === 'edit-idle') simScene.showBreadboardBusHighlights([]);
}

window.addEventListener('blur', () => {
  endAltPeek();
  if (state.kind === 'dragging-comp') {
    transitionTo({ kind: 'edit-idle' });
  } else if (state.kind === 'replugging') {
    transitionTo(state.returnToWireFocus ? { kind: 'wire-focus', wireUid: state.wireUid } : { kind: 'edit-idle' });
  }
});
window.addEventListener('keyup', (e) => {
  if (e.key === 'Alt') endAltPeek();
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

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
    e.preventDefault();
    if (state.kind === 'inspect') transitionTo({ kind: 'play' });
    else if (state.kind === 'play') transitionTo({ kind: 'edit-idle' });
    else transitionTo({ kind: 'inspect' });
    return;
  }
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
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
  }
  if (e.code === 'Escape') {
    if (state.kind === 'dragging-comp') {
      transitionTo({ kind: 'edit-idle' });
      statusModeEl.textContent = '已取消拖拽，元件已回到原位';
    } else if (state.kind === 'wiring' || state.kind === 'wire-focus') {
      transitionTo({ kind: 'edit-idle' });
    } else if (state.kind === 'replugging') {
      transitionTo(state.returnToWireFocus ? { kind: 'wire-focus', wireUid: state.wireUid } : { kind: 'edit-idle' });
      statusModeEl.textContent = '已取消改接，导线端点保持原位';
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
    performUndo();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;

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
let pinTagPool: { pinId: string; compUid: string; el: HTMLDivElement }[] = [];

function buildSceneRenderState(): SceneRenderState {
  const isWireFocus = state.kind === 'wiring' || state.kind === 'replugging';
  // Reveal translucency AND breadboard bus rings in exact lockstep once held >= 160ms or dragged > 5px
  if (state.kind === 'dragging-comp' && !state.holdRevealed && (state.moved || performance.now() - state.downTime >= 160)) {
    state.holdRevealed = true;
    const compUid = state.compUid;
    const comp = components.find((c) => c.uid === compUid);
    if (comp) {
      const check = checkCompPinOccupancy(comp.modelId, comp.x, comp.y ?? 0, comp.z, comp.rotQuarter, comp.uid);
      simScene.showBreadboardBusHighlights(check.busTargets, check.occupiedKeys);
    }
  }
  const draggingCompUid = state.kind === 'dragging-comp' && state.holdRevealed ? state.compUid : null;
  const draggingCompBlocked =
    state.kind === 'dragging-comp' && state.moved && (state.hasConflict || state.isOverHoleless);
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
    hoveredCompUid,
    hoveredWireUid,
    hoveredPlug,
    replugging,
    allowPlugGrab: state.kind === 'edit-idle' || state.kind === 'wire-focus',
    inspectTrace:
      state.kind === 'inspect' && activeInspectTrace
        ? {
            primaryCompUids: activeInspectTrace.primaryCompUids,
            neighborCompUids: activeInspectTrace.neighborCompUids,
            highlightedWireUids: activeInspectTrace.highlightedWireUids
          }
        : null
  };
}

function syncOverlays() {
  // Read canvas viewport dimensions ONCE per frame (eliminates forced synchronous reflow per pin!)
  const canvasW = domEl.clientWidth;
  const canvasH = domEl.clientHeight;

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
            txt = `${comp.switchClosed !== false ? 'ON' : 'OFF'} · ${formatCurrent(tel.current)}`;
          } else if (spec.kind === 'motor') {
            txt = `${Math.round(Math.abs(tel.motorRpm ?? 0))} RPM · ${formatCurrent(tel.current)}`;
          } else {
            const tempStr = tel.temperature >= 45 ? ` · ${tel.temperature.toFixed(0)}°C` : '';
            txt = `${tel.voltage.toFixed(2)}V · ${formatCurrent(tel.current)}${tempStr}`;
          }
        }
        probeBadgeEl.textContent = txt;
        probeBadgeEl.classList.remove('hidden');
        probeBadgeEl.classList.toggle('is-hot', tel?.health === 'hot');
        probeBadgeEl.classList.toggle('is-burned', tel?.health === 'burned');
        probeBadgeEl.style.left = `${scr.x}px`;
        probeBadgeEl.style.top = `${scr.y}px`;
      } else {
        probeBadgeEl.classList.add('hidden');
      }
    } else {
      probeBadgeEl.classList.add('hidden');
    }
  } else {
    probeBadgeEl.classList.add('hidden');
  }

  // Component pin tags in Edit Idle / Dragging
  const targetUid = state.kind === 'edit-idle' ? (hoveredCompUid ?? selectedCompUid) : null;
  if (targetUid !== lastPinTagOwner) {
    lastPinTagOwner = targetUid;
    simPinLabelsEl.innerHTML = '';
    pinTagPool = [];
    if (targetUid) {
      const comp = components.find((c) => c.uid === targetUid);
      if (comp) {
        const spec = getCatalogItem(comp.modelId);
        if (spec.kind !== 'breadboard') {
          const plugged = new Map(getComponentPluggedHoles(comp).map((x) => [x.pinId, x.holeId]));
          for (const p of spec.pins) {
            const holeId = plugged.get(p.id);
            const el = document.createElement('div');
            el.className = 'sim-pin-tag';
            el.innerHTML = `${p.name.split(' ')[0]}${holeId ? `<span class="hole-pill">${holeId}</span>` : ''}`;
            simPinLabelsEl.appendChild(el);
            pinTagPool.push({ pinId: p.id, compUid: comp.uid, el });
          }
        }
      }
    }
  }

  for (const item of pinTagPool) {
    const worldPos = simScene.getComponentPinWorldPos(item.compUid, item.pinId);
    if (!worldPos) {
      item.el.style.display = 'none';
      continue;
    }
    const scr = simScene.projectToCanvas(worldPos, canvasW, canvasH);
    item.el.style.display = scr.visible ? 'block' : 'none';
    if (scr.visible) {
      item.el.style.left = `${scr.x}px`;
      item.el.style.top = `${scr.y}px`;
    }
  }
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);

  lastSimResult = solver.step(dt, running, components, wires);
  simScene.renderFrame(dt, lastSimResult, components, buildSceneRenderState());
  viewGizmo?.syncFromCamera(simScene.camera);
  syncOverlays();

  uiThrottleAccum += dt;
  if (uiThrottleAccum >= 0.1) {
    uiThrottleAccum = 0;
    updateInspectorLiveNumbers(inspContent, selectedCompUid, selectedWireUid, lastSimResult);
    updateAlertBanner(lastSimResult);
  }
}

window.addEventListener('resize', () => {
  simScene.resize(canvasWrap.clientWidth, canvasWrap.clientHeight);
});

loadPreset('breadboard-led', false);
animate();
