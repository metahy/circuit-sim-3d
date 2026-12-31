import { getCatalogItem, getPinWorldXZ } from './catalog';
import { findNearestBoardHole, getBoardHoleDef, HOLE_SNAP_RADIUS } from './breadboard';
import {
  advanceSignalDevice,
  convergeSignalDevice,
  createSignalDeviceState,
  getPiezoFrequency,
  getPiezoLevel,
  stampSignalDevice,
  type SignalDeviceState
} from './signalDevices';
import {
  advanceMcuDevice,
  convergeMcuDevice,
  createMcuDeviceState,
  MCU_P_MAX,
  resetMcuDevice,
  stampMcuDevice,
  syncMcuFirmware,
  updateBurnedMcuVoltages,
  updateMcuTelemetry,
  type McuDeviceState
} from './mcuDevice';
import { MCU_DIP16_GPIOS, MCU_DIP16_PHYS, MCU_PIN_MODE, type McuCompileSuccess } from './mcuEngine';
import {
  ComponentHealth,
  SimComponentInstance,
  SimComponentTelemetry,
  SimFrameResult,
  SimWireInstance,
  SimWireTelemetry,
  WireEndpoint
} from './types';

/** Hoisted static pin/voltage tables to eliminate per-iteration GC churn in the 60Hz MNA hot loop */
const RGB_LED_VFS: readonly [number, number, number] = [2.0, 2.8, 3.0];
const RGB_LED_PIN_IDX: readonly [number, number, number] = [0, 2, 3];
const L293D_INPUT_PINS: readonly number[] = [0, 1, 6, 8, 9, 14];
const L293D_HALF_BRIDGES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],   // en12, in1 -> out1
  [0, 6, 5],   // en12, in2 -> out2
  [8, 9, 10],  // en34, in3 -> out3
  [8, 14, 13]  // en34, in4 -> out4
];

/** Internal persistent physical state of each component across simulation timesteps */
interface CompDynamicState {
  capV: number;              // Capacitor stored voltage (V)
  motorOmega: number;        // Motor angular velocity (rad/s)
  regActive: boolean;        // Linear regulator output stage enabled
  regReverseBlocked: boolean;// True when OUT is driven above vTarget (pass transistor blocks reverse sink)
  regLoadI: number;          // Linear regulator cached output load current (A)
  regVIn: number;            // Last converged input voltage (V) to warm-start next frame
  temp: number;              // Component temperature (°C)
  health: ComponentHealth;
  burnReason?: string;
  ledConducting: boolean;
  reverseStressSec: number;
  /** RGB LED per-channel conduction flags [R, G, B] */
  rgbConducting: [boolean, boolean, boolean];
  rgbCurrents: [number, number, number];
  /** NPN transistor B-E diode state & converged C-E conductance */
  npnBeOn: boolean;
  npnGce: number;
  /** Cached LDR resistance to avoid repeating Math.pow 56x/frame */
  ldrLastLight: number;
  ldrR: number;
  /** 5V relay hysteresis contact state */
  relayClosed: boolean;
  /** YK04 warm-started supply voltage & reflected output load current (KCL) */
  yk04VSup: number;
  yk04ReflectedI: number;
  /** L293D reflected VCC2 motor-rail current, warm-started voltages & 4x2-bit half-bridge state mask */
  l293ReflectedI: number;
  l293VLogic: number;
  l293VPwr: number;
  l293BridgeMask: number;
  signal?: SignalDeviceState;
  mcu?: McuDeviceState;
}

class UnionFind {
  private parent = new Map<string, string>();

  find(x: string): string {
    let root = this.parent.get(x);
    if (!root) {
      this.parent.set(x, x);
      return x;
    }
    if (root !== x) {
      root = this.find(root);
      this.parent.set(x, root);
    }
    return root;
  }

  union(a: string, b: string) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

/**
 * Dense Gaussian elimination with partial pivoting on a flat row-major N×N matrix.
 * Reuses pre-allocated `A`, `b`, `x` buffers to eliminate per-iteration GC churn.
 */
function solveLinearSystemFlat(A: Float64Array, b: Float64Array, x: Float64Array, n: number): void {
  if (n === 0) return;

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    let maxVal = Math.abs(A[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(A[r * n + col]);
      if (v > maxVal) {
        maxVal = v;
        maxRow = r;
      }
    }

    if (maxVal < 1e-12) continue;

    if (maxRow !== col) {
      const rowA = col * n;
      const rowB = maxRow * n;
      for (let c = col; c < n; c++) {
        const tmp = A[rowA + c];
        A[rowA + c] = A[rowB + c];
        A[rowB + c] = tmp;
      }
      const tmpB = b[col];
      b[col] = b[maxRow];
      b[maxRow] = tmpB;
    }

    const pivotRow = col * n;
    const pivot = A[pivotRow + col];
    for (let r = col + 1; r < n; r++) {
      const rOff = r * n;
      const factor = A[rOff + col] / pivot;
      if (Math.abs(factor) < 1e-15) continue;
      A[rOff + col] = 0;
      for (let c = col + 1; c < n; c++) {
        A[rOff + c] -= factor * A[pivotRow + c];
      }
      b[r] -= factor * b[col];
    }
  }

  for (let r = n - 1; r >= 0; r--) {
    const rOff = r * n;
    let sum = b[r];
    for (let c = r + 1; c < n; c++) {
      sum -= A[rOff + c] * x[c];
    }
    const diag = A[rOff + r];
    x[r] = Math.abs(diag) > 1e-12 && Number.isFinite(sum / diag) ? sum / diag : 0;
  }
}

function pinNodeKey(compUid: string, pinId: string): string {
  return `pin:${compUid}:${pinId}`;
}

function busNodeKey(boardUid: string, busId: string): string {
  return `bus:${boardUid}:${busId}`;
}

function endpointNodeKey(ep: WireEndpoint, boardModelMap: Map<string, string>): string {
  if (ep.type === 'pin') return pinNodeKey(ep.compUid, ep.pinId);
  const def = getBoardHoleDef(boardModelMap.get(ep.boardUid) ?? 'breadboard-400', ep.holeId);
  return def ? busNodeKey(ep.boardUid, def.busId) : `hole:${ep.boardUid}:${ep.holeId}`;
}

function sanitizeCustomValue(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(min, Math.min(max, raw));
}

/** Internal persistent thermal state of each user wire */
interface WireDynamicState {
  temp: number;
  health: ComponentHealth;
  burnReason?: string;
}

/** Cached integer-indexed netlist so static topologies skip UnionFind & 400-hole scans every frame */
interface CompiledTopology {
  nodeCount: number;
  /** Cached catalog specs aligned with components[] */
  specs: ReturnType<typeof getCatalogItem>[];
  /** Node index per component pin (compIndex -> Int32Array of length spec.pins.length, -1 = 0V GND) */
  compPinNodes: Int32Array[];
  /** Node indices per wire: [from0, to0, from1, to1, ...]; -2 marks a dangling/invalid endpoint */
  wireNodes: Int32Array;
  stampComponentIndices: number[];
  /** Subset of stampComponentIndices that require nonlinear convergence checks */
  nonlinearComponentIndices: number[];
  /** Subset of components[] with >=2 pins (non-breadboard) that advance dynamic/thermal state */
  activeComponentIndices: number[];
  stampWireIndices: number[];
  boardModelMap: Map<string, string>;
  measurementNodes: Map<string, { index: number; island: string }>;
  /** Zero-alloc topology snapshot for 60Hz equality check without building concatenated strings */
  compSnapshot: { uid: string; modelId: string; x: number; y: number; z: number; rotQuarter: number }[];
  wireSnapshot: { uid: string; fromType: 'pin' | 'hole'; fromA: string; fromB: string; toType: 'pin' | 'hole'; toA: string; toB: string }[];
  detachedCompUid: string | null;
  detachedWireUid: string | null;
}

const SW_CLOSED_R = 0.03;
const WIRE_R = 0.04; // Realistic 40mΩ copper jumper resistance -> exact wire current!
const G_MIN = 1e-8;  // Tiny leak conductance preventing singular matrices on floating nodes
const DEFAULT_SUBSTEPS = 8;
const FASTEST_SIGNAL_STEP = 1 / 48000;
const MAX_SIGNAL_SUBSTEPS = 768;
const SIGNAL_MATRIX_WORK_BUDGET = 600000;

export class CircuitMNASolver {
  private states = new Map<string, CompDynamicState>();
  private wireStates = new Map<string, WireDynamicState>();
  private simTime = 0;

  // Cached topology + reusable flat linear-algebra & telemetry buffers (zero per-frame heap churn)
  private compiledTopo: CompiledTopology | null = null;
  private matA = new Float64Array(0);
  private vecB = new Float64Array(0);
  private lastV = new Float64Array(0);
  private finalCompCurrent = new Float64Array(0);
  private finalCompPower = new Float64Array(0);
  private finalCompVoltage = new Float64Array(0);
  private toneVisitStamp = new Int32Array(0);
  private toneQueue = new Int32Array(0);
  private toneResist = new Float64Array(0);
  private toneStampSeq = 0;
  private curN = 0;
  private readonly stampConductanceBound = (i: number, j: number, g: number) => {
    const N = this.curN;
    const A = this.matA;
    if (i >= 0) A[i * N + i] += g;
    if (j >= 0) A[j * N + j] += g;
    if (i >= 0 && j >= 0) {
      A[i * N + j] -= g;
      A[j * N + i] -= g;
    }
  };
  private readonly stampCurrentBound = (fromIdx: number, toIdx: number, amps: number) => {
    const b = this.vecB;
    if (fromIdx >= 0) b[fromIdx] -= amps;
    if (toIdx >= 0) b[toIdx] += amps;
  };
  private readonly readVoltageBound = (node: number) => (node >= 0 ? this.lastV[node] : 0);
  private readonly signalStampsBound = {
    conductance: this.stampConductanceBound,
    current: this.stampCurrentBound
  };

  resetAllStates() {
    this.states.clear();
    this.wireStates.clear();
    this.simTime = 0;
    this.compiledTopo = null;
    this.lastV.fill(0);
  }

  repairBurnedComponents() {
    this.states.forEach((st) => {
      st.temp = 25;
      st.health = 'ok';
      st.burnReason = undefined;
      st.reverseStressSec = 0;
      st.capV = 0;
      st.motorOmega = 0;
      st.regActive = false;
      st.regReverseBlocked = false;
      st.regLoadI = 0;
      st.regVIn = 0;
      st.ledConducting = false;
      st.rgbConducting = [false, false, false];
      st.rgbCurrents = [0, 0, 0];
      st.npnBeOn = false;
      st.npnGce = 1e-7;
      st.ldrLastLight = -1;
      st.ldrR = 10000;
      st.relayClosed = false;
      st.yk04VSup = 0;
      st.yk04ReflectedI = 0;
      st.l293ReflectedI = 0;
      st.l293VLogic = 0;
      st.l293VPwr = 0;
      st.l293BridgeMask = 0;
      st.signal = undefined;
      if (st.mcu) {
        resetMcuDevice(st.mcu, this.simTime * 1000, true);
      }
    });
    this.wireStates.forEach((ws) => {
      ws.temp = 25;
      ws.health = 'ok';
      ws.burnReason = undefined;
    });
    this.lastV.fill(0);
  }

  private ensureMcuState(st: CompDynamicState, comp: SimComponentInstance): McuDeviceState {
    if (!st.mcu) {
      st.mcu = createMcuDeviceState(comp.mcuCode, comp.mcuRev);
    } else {
      syncMcuFirmware(st.mcu, comp.mcuCode, comp.mcuRev);
    }
    return st.mcu;
  }

  private burnMcu(st: CompDynamicState, reason: string): void {
    st.health = 'burned';
    st.burnReason = reason;
    if (st.mcu) {
      st.mcu.powerState = 'burned';
      st.mcu.reflectedPwmI = 0;
      st.mcu.toneCount = 0;
      st.mcu.runtime.hardReset(this.simTime * 1000, false, false);
    }
  }

  /** Flash precompiled firmware into a single MCU instance without double-compiling. */
  flashMcu(uid: string, code: string, rev: number, precompiled?: McuCompileSuccess['factory']): void {
    const st = this.getState(uid);
    if (!st.mcu) {
      st.mcu = createMcuDeviceState(code, rev, precompiled);
    } else {
      syncMcuFirmware(st.mcu, code, rev, precompiled);
    }
  }

  /** Hardware-reset a single MCU instance (without resetting the rest of the circuit). */
  resetMcu(uid: string): void {
    const st = this.states.get(uid);
    if (!st?.mcu || st.health === 'burned') return;
    resetMcuDevice(st.mcu, this.simTime * 1000, false);
  }

  /** Clear buffered Serial Monitor lines for a single MCU instance. */
  clearMcuSerial(uid: string): void {
    this.states.get(uid)?.mcu?.runtime.clearSerial();
  }

  /**
   * Zero-allocation BFS across intact wires, closed switches/buttons/relays, and optionally series resistors
   * (<= 2.2kΩ) to compute total series resistance between two MNA nodes (returns -1 if unreachable).
   */
  private findTonePathResistance(
    startNode: number,
    targetNode: number,
    allowResistors: boolean,
    topo: CompiledTopology,
    components: SimComponentInstance[],
    compStates: CompDynamicState[],
    wireStateList: WireDynamicState[],
    maxR = 2200
  ): number {
    if (startNode === -2 || targetNode === -2) return -1;
    if (startNode === targetNode) return 0;
    const cap = topo.nodeCount + 2; // slot 0 represents reference node -1; slot (node + 1) represents node >= 0
    if (this.toneVisitStamp.length < cap) {
      this.toneVisitStamp = new Int32Array(cap);
      this.toneQueue = new Int32Array(cap);
      this.toneResist = new Float64Array(cap);
    }
    this.toneStampSeq = (this.toneStampSeq + 1) | 0;
    if (this.toneStampSeq === 0) {
      this.toneVisitStamp.fill(0);
      this.toneStampSeq = 1;
    }
    const stamp = this.toneStampSeq;
    const visited = this.toneVisitStamp;
    const queue = this.toneQueue;
    const resist = this.toneResist;
    const specs = topo.specs;

    const sIdx = startNode + 1;
    visited[sIdx] = stamp;
    resist[sIdx] = 0;
    queue[0] = startNode;
    let qHead = 0;
    let qTail = 1;

    const relax = (nextNode: number, nextR: number): boolean => {
      if (nextNode === -2 || nextR > maxR) return false;
      const nIdx = nextNode + 1;
      if (nIdx < 0 || nIdx >= cap) return false;
      if (visited[nIdx] === stamp && resist[nIdx] <= nextR) return false;
      visited[nIdx] = stamp;
      resist[nIdx] = nextR;
      if (qTail >= this.toneQueue.length) {
        const grown = new Int32Array(this.toneQueue.length * 2);
        grown.set(this.toneQueue);
        this.toneQueue = grown;
      }
      this.toneQueue[qTail++] = nextNode;
      return nextNode === targetNode && !allowResistors;
    };

    let bestR = Infinity;
    while (qHead < qTail) {
      const cur = this.toneQueue[qHead++];
      const curR = resist[cur + 1];
      if (curR >= bestR) continue;
      if (cur === targetNode) {
        bestR = curR;
        if (!allowResistors) return 0;
        continue;
      }

      for (let wi = 0; wi < wireStateList.length; wi++) {
        if (wireStateList[wi].health === 'burned') continue;
        const u = topo.wireNodes[wi * 2];
        const v = topo.wireNodes[wi * 2 + 1];
        if (cur === u && relax(v, curR)) return 0;
        else if (cur === v && relax(u, curR)) return 0;
      }

      for (const ci of topo.activeComponentIndices) {
        const st = compStates[ci];
        if (st.health === 'burned') continue;
        const spec = specs[ci];
        const pins = topo.compPinNodes[ci];
        if (spec.kind === 'switch' || spec.kind === 'button') {
          if (!components[ci].switchClosed) continue;
          const u = pins[0];
          const v = pins[1];
          if (cur === u && relax(v, curR)) return 0;
          else if (cur === v && relax(u, curR)) return 0;
        } else if (spec.kind === 'relay' && pins.length >= 5) {
          const u = pins[2]; // COM
          const v = st.relayClosed ? pins[3] : pins[4]; // NO or NC
          if (cur === u && relax(v, curR)) return 0;
          else if (cur === v && relax(u, curR)) return 0;
        } else if (allowResistors && spec.kind === 'resistor') {
          const rVal = components[ci].customValue ?? spec.resistance ?? 1000;
          if (rVal > maxR) continue;
          const u = pins[0];
          const v = pins[1];
          if (cur === u) relax(v, curR + rVal);
          else if (cur === v) relax(u, curR + rVal);
        }
      }
    }

    return bestR <= maxR ? bestR : -1;
  }

  private getWireState(uid: string): WireDynamicState {
    let ws = this.wireStates.get(uid);
    if (!ws) {
      ws = { temp: 25, health: 'ok' };
      this.wireStates.set(uid, ws);
    }
    return ws;
  }

  private getState(uid: string): CompDynamicState {
    let st = this.states.get(uid);
    if (!st) {
      st = {
        capV: 0,
        motorOmega: 0,
        regActive: false,
        regReverseBlocked: false,
        regLoadI: 0,
        regVIn: 0,
        temp: 25,
        health: 'ok',
        ledConducting: false,
        reverseStressSec: 0,
        rgbConducting: [false, false, false],
        rgbCurrents: [0, 0, 0],
        npnBeOn: false,
        npnGce: 1e-7,
        ldrLastLight: -1,
        ldrR: 10000,
        relayClosed: false,
        yk04VSup: 0,
        yk04ReflectedI: 0,
        l293ReflectedI: 0,
        l293VLogic: 0,
        l293VPwr: 0,
        l293BridgeMask: 0
      };
      this.states.set(uid, st);
    }
    return st;
  }

  private matchesCompiledTopology(
    topo: CompiledTopology,
    components: SimComponentInstance[],
    wires: SimWireInstance[],
    detachedCompUid: string | null,
    detachedWireUid: string | null
  ): boolean {
    if (topo.detachedCompUid !== detachedCompUid || topo.detachedWireUid !== detachedWireUid) return false;
    const cs = topo.compSnapshot;
    if (cs.length !== components.length) return false;
    for (let i = 0; i < components.length; i++) {
      const c = components[i];
      const s = cs[i];
      if (
        c.uid !== s.uid ||
        c.modelId !== s.modelId ||
        c.rotQuarter !== s.rotQuarter ||
        Math.abs(c.x - s.x) > 5e-4 ||
        Math.abs((c.y ?? 0) - s.y) > 5e-4 ||
        Math.abs(c.z - s.z) > 5e-4
      ) {
        return false;
      }
    }
    const ws = topo.wireSnapshot;
    if (ws.length !== wires.length) return false;
    for (let i = 0; i < wires.length; i++) {
      const w = wires[i];
      const s = ws[i];
      if (w.uid !== s.uid || w.from.type !== s.fromType || w.to.type !== s.toType) return false;
      const fa = w.from.type === 'pin' ? w.from.compUid : w.from.boardUid;
      const fb = w.from.type === 'pin' ? w.from.pinId : w.from.holeId;
      const ta = w.to.type === 'pin' ? w.to.compUid : w.to.boardUid;
      const tb = w.to.type === 'pin' ? w.to.pinId : w.to.holeId;
      if (fa !== s.fromA || fb !== s.fromB || ta !== s.toA || tb !== s.toB) return false;
    }
    return true;
  }

  private pruneDeletedStates(components: SimComponentInstance[], wires: SimWireInstance[]) {
    if (this.states.size > components.length) {
      const aliveIds = new Set<string>();
      for (const c of components) aliveIds.add(c.uid);
      for (const k of this.states.keys()) {
        if (!aliveIds.has(k)) this.states.delete(k);
      }
    }
    if (this.wireStates.size > wires.length) {
      const aliveWireIds = new Set<string>();
      for (const w of wires) aliveWireIds.add(w.uid);
      for (const k of this.wireStates.keys()) {
        if (!aliveWireIds.has(k)) this.wireStates.delete(k);
      }
    }
  }

  private compileTopology(
    components: SimComponentInstance[],
    wires: SimWireInstance[],
    detachedCompUid: string | null = null,
    detachedWireUid: string | null = null
  ): CompiledTopology {
    if (this.compiledTopo && this.matchesCompiledTopology(this.compiledTopo, components, wires, detachedCompUid, detachedWireUid)) {
      return this.compiledTopo;
    }
    this.pruneDeletedStates(components, wires);

    const specs = components.map((c) => getCatalogItem(c.modelId));
    const boards: SimComponentInstance[] = [];
    for (let i = 0; i < components.length; i++) {
      if (specs[i].kind === 'breadboard') boards.push(components[i]);
    }
    const compUidSet = new Set(components.map((c) => c.uid));
    const boardModelMap = new Map<string, string>(boards.map((b) => [b.uid, b.modelId]));

    const uf = new UnionFind();
    const islandUf = new UnionFind();

    // 1. Register ONLY active component pins & breadboard buses actually touched by a pin or wire!
    // (Eliminates 64 empty bus nodes per breadboard from the O(N^3) MNA matrix!)
    const activeTerminals = new Set<string>();

    for (const comp of components) {
      const spec = getCatalogItem(comp.modelId);
      if (spec.kind === 'breadboard' || spec.pins.length === 0) continue;
      let firstPk: string | null = null;
      let secondIslandPk: string | null = null;
      for (let pi = 0; pi < spec.pins.length; pi++) {
        const pin = spec.pins[pi];
        const pk = pinNodeKey(comp.uid, pin.id);
        uf.find(pk);
        islandUf.find(pk);
        if (pin.connectedTo) uf.union(pk, pinNodeKey(comp.uid, pin.connectedTo));
        activeTerminals.add(pk);
        // Keep galvanically isolated pin groups (relay coil vs contacts, DPDT pole 1 vs pole 2) in separate islands!
        const isSecondGroup =
          (spec.kind === 'relay' && pi >= 2) ||
          (spec.kind === 'dpdt' && pi >= 3);
        if (isSecondGroup) {
          if (secondIslandPk) islandUf.union(secondIslandPk, pk);
          else secondIslandPk = pk;
        } else {
          if (firstPk) islandUf.union(firstPk, pk);
          else firstPk = pk;
        }

        // Auto-plug into breadboard hole on the SAME vertical layer using O(1) grid lookup
        // (Skip while this component is actively lifted/dragged so passing over live rails never causes accidental shorts!)
        if (comp.uid !== detachedCompUid) {
          const wp = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, pin.gx, pin.gz);
          const holeHit = findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, comp.y ?? 0);
          if (holeHit) {
            const bk = busNodeKey(holeHit.boardUid, holeHit.hole.busId);
            uf.union(pk, bk);
            islandUf.union(pk, bk);
            activeTerminals.add(bk);
          }
        }
      }
    }

    const isValidEndpoint = (ep: WireEndpoint): boolean => {
      if (ep.type === 'pin') return compUidSet.has(ep.compUid);
      const bModel = boardModelMap.get(ep.boardUid);
      return bModel !== undefined && getBoardHoleDef(bModel, ep.holeId) !== undefined;
    };

    for (const w of wires) {
      if (w.uid === detachedWireUid || !isValidEndpoint(w.from) || !isValidEndpoint(w.to)) continue;
      const fk = endpointNodeKey(w.from, boardModelMap);
      const tk = endpointNodeKey(w.to, boardModelMap);
      uf.find(fk);
      uf.find(tk);
      islandUf.union(fk, tk);
      activeTerminals.add(fk);
      activeTerminals.add(tk);
    }

    // 2. Pick one 0V Ground reference per electrically isolated island
    // Priority per island: battery neg -> capacitor neg -> any 2+ pin part's pin[1]
    const groundedIslands = new Set<string>();
    const groundRoots = new Set<string>();

    const tryGroundPin = (comp: SimComponentInstance, pinId: string) => {
      const pk = pinNodeKey(comp.uid, pinId);
      const island = islandUf.find(pk);
      if (groundedIslands.has(island)) return;
      groundedIslands.add(island);
      groundRoots.add(uf.find(pk));
    };

    for (const comp of components) {
      if (getCatalogItem(comp.modelId).kind === 'battery') {
        tryGroundPin(comp, 'neg');
      }
    }
    for (const comp of components) {
      const spec = getCatalogItem(comp.modelId);
      if (spec.kind === 'capacitor' && spec.pins.length >= 2) {
        tryGroundPin(comp, spec.pins[1].id);
      }
    }
    for (const comp of components) {
      const spec = getCatalogItem(comp.modelId);
      if (spec.kind !== 'breadboard' && spec.pins.length >= 2) {
        tryGroundPin(comp, spec.pins[1].id);
      }
    }

    const rootToIdx = new Map<string, number>();
    groundRoots.forEach((r) => rootToIdx.set(r, -1));

    // A floating island containing only resistors and jumper wires has zero voltage and current.
    // Keep its telemetry, but keep its nodes out of the matrix and the signal timestep budget.
    const solvedIslands = new Set<string>();
    for (const comp of components) {
      const spec = getCatalogItem(comp.modelId);
      if (spec.kind === 'resistor') continue;
      for (const pin of spec.pins) solvedIslands.add(islandUf.find(pinNodeKey(comp.uid, pin.id)));
    }

    let nextIdx = 0;
    const getNodeIdx = (termKey: string): number => {
      if (!solvedIslands.has(islandUf.find(termKey))) return -1;
      const r = uf.find(termKey);
      let idx = rootToIdx.get(r);
      if (idx === undefined) {
        idx = nextIdx++;
        rootToIdx.set(r, idx);
      }
      return idx;
    };

    const measurementNodes: CompiledTopology['measurementNodes'] = new Map();
    for (const key of activeTerminals) {
      measurementNodes.set(key, { index: getNodeIdx(key), island: islandUf.find(key) });
    }

    const stampComponentIndices: number[] = [];
    const nonlinearComponentIndices: number[] = [];
    const activeComponentIndices: number[] = [];
    const compPinNodes: Int32Array[] = components.map((comp, ci) => {
      const spec = specs[ci];
      if (spec.kind === 'breadboard' || spec.pins.length === 0) return new Int32Array(0);
      const arr = new Int32Array(spec.pins.length);
      for (let i = 0; i < spec.pins.length; i++) {
        arr[i] = getNodeIdx(pinNodeKey(comp.uid, spec.pins[i].id));
      }
      if (arr.length >= 2) {
        activeComponentIndices.push(ci);
        if (arr.some((node) => node >= 0)) {
          stampComponentIndices.push(ci);
          if (
            spec.kind === 'led' ||
            spec.kind === 'diode' ||
            spec.kind === 'buzzer' ||
            spec.kind === 'rgb_led' ||
            spec.kind === 'npn' ||
            spec.kind === 'relay' ||
            spec.kind === 'rf_yk04' ||
            spec.kind === 'l293d' ||
            spec.kind === 'regulator' ||
            spec.kind === 'ne555' ||
            spec.kind === 'lm393' ||
            spec.kind === 'mcu' ||
            spec.kind === 'nmos' ||
            spec.kind === 'piezo'
          ) {
            nonlinearComponentIndices.push(ci);
          }
        }
      }
      return arr;
    });

    const stampWireIndices: number[] = [];
    const wireNodes = new Int32Array(wires.length * 2);
    for (let wi = 0; wi < wires.length; wi++) {
      const w = wires[wi];
      if (w.uid === detachedWireUid || !isValidEndpoint(w.from) || !isValidEndpoint(w.to)) {
        wireNodes[wi * 2] = -2;
        wireNodes[wi * 2 + 1] = -2;
      } else {
        wireNodes[wi * 2] = getNodeIdx(endpointNodeKey(w.from, boardModelMap));
        wireNodes[wi * 2 + 1] = getNodeIdx(endpointNodeKey(w.to, boardModelMap));
        if (wireNodes[wi * 2] !== wireNodes[wi * 2 + 1]) stampWireIndices.push(wi);
      }
    }

    const compSnapshot = components.map((c) => ({
      uid: c.uid,
      modelId: c.modelId,
      x: c.x,
      y: c.y ?? 0,
      z: c.z,
      rotQuarter: c.rotQuarter
    }));
    const wireSnapshot = wires.map((w) => ({
      uid: w.uid,
      fromType: w.from.type,
      fromA: w.from.type === 'pin' ? w.from.compUid : w.from.boardUid,
      fromB: w.from.type === 'pin' ? w.from.pinId : w.from.holeId,
      toType: w.to.type,
      toA: w.to.type === 'pin' ? w.to.compUid : w.to.boardUid,
      toB: w.to.type === 'pin' ? w.to.pinId : w.to.holeId
    }));

    const topo: CompiledTopology = {
      nodeCount: nextIdx,
      specs,
      compPinNodes,
      wireNodes,
      stampComponentIndices,
      nonlinearComponentIndices,
      activeComponentIndices,
      stampWireIndices,
      boardModelMap,
      measurementNodes,
      compSnapshot,
      wireSnapshot,
      detachedCompUid,
      detachedWireUid
    };
    this.compiledTopo = topo;

    // Resize reusable flat buffers if needed & reset warm-start vector on topology change
    const N = topo.nodeCount;
    if (this.matA.length < N * N) this.matA = new Float64Array(N * N);
    if (this.vecB.length < N) this.vecB = new Float64Array(N);
    if (this.lastV.length !== N) this.lastV = new Float64Array(N);
    else this.lastV.fill(0);
    if (this.finalCompCurrent.length < components.length) {
      this.finalCompCurrent = new Float64Array(components.length);
      this.finalCompPower = new Float64Array(components.length);
      this.finalCompVoltage = new Float64Array(components.length);
    }

    return topo;
  }

  /** Read the latest solved potential difference without stamping a meter into the circuit. */
  measureVoltage(positive: WireEndpoint, reference: WireEndpoint): number | null {
    const topo = this.compiledTopo;
    if (!topo) return null;
    const key = (point: WireEndpoint): string | undefined => {
      if (point.type === 'pin') return pinNodeKey(point.compUid, point.pinId);
      const model = topo.boardModelMap.get(point.boardUid);
      const hole = model && getBoardHoleDef(model, point.holeId);
      return hole ? busNodeKey(point.boardUid, hole.busId) : undefined;
    };
    const aKey = key(positive);
    const bKey = key(reference);
    if (!aKey || !bKey) return null;
    const a = topo.measurementNodes.get(aKey);
    const b = topo.measurementNodes.get(bKey);
    if (aKey === bKey && (a || positive.type === 'hole')) return 0;
    if (!a || !b || a.island !== b.island) return null;
    return (a.index < 0 ? 0 : this.lastV[a.index]) - (b.index < 0 ? 0 : this.lastV[b.index]);
  }

  /** Advance physics & circuit MNA equations by real frame dt (sub-stepped for numerical stability) */
  step(
    frameDt: number,
    running: boolean,
    components: SimComponentInstance[],
    wires: SimWireInstance[],
    detachedCompUid: string | null = null,
    detachedWireUid: string | null = null
  ): SimFrameResult {
    const warnings: string[] = [];
    const errors: string[] = [];

    // Fast path when paused: zero UnionFind / MNA overhead at 60fps
    if (!running) {
      this.pruneDeletedStates(components, wires);
      const compOut: Record<string, SimComponentTelemetry> = {};
      const wireOut: Record<string, SimWireTelemetry> = {};
      for (const comp of components) {
        const st = this.getState(comp.uid);
        const spec = getCatalogItem(comp.modelId);
        const pinVoltages: Record<string, number> = {};
        spec.pins.forEach((p) => (pinVoltages[p.id] = 0));
        let mcuTel;
        if (spec.kind === 'mcu') {
          const mcu = this.ensureMcuState(st, comp);
          mcuTel = updateMcuTelemetry(mcu, st.health === 'burned', true);
        }
        compOut[comp.uid] = {
          uid: comp.uid,
          voltage: 0,
          current: 0,
          power: 0,
          temperature: st.temp,
          health: st.health,
          burnReason: st.burnReason,
          ledBrightness: 0,
          buzzerLevel: 0,
          motorRpm: 0,
          capChargeV: st.capV,
          mcu: mcuTel,
          pinVoltages
        };
      }
      for (const w of wires) {
        const ws = this.getWireState(w.uid);
        wireOut[w.uid] = {
          uid: w.uid,
          current: 0,
          voltage: 0,
          temperature: ws.temp,
          health: ws.health,
          burnReason: ws.burnReason
        };
      }
      return { simTime: this.simTime, running: false, components: compOut, wires: wireOut, warnings, errors };
    }

    const topo = this.compileTopology(components, wires, detachedCompUid, detachedWireUid);
    const N = topo.nodeCount;
    this.curN = N;
    const A = this.matA;
    const b = this.vecB;
    const lastV = this.lastV;
    const specs = topo.specs;
    const compStates = components.map((c) => this.getState(c.uid));
    const wireStateList = wires.map((w) => this.getWireState(w.uid));
    let stepLimit = Infinity;
    for (let i = 0; i < specs.length; i++) {
      const state = compStates[i];
      const spec = specs[i];
      if (spec.kind === 'ne555' || spec.kind === 'lm393' || spec.kind === 'nmos' || spec.kind === 'piezo') {
        if (state.signal?.kind !== spec.kind) state.signal = createSignalDeviceState(spec.kind, spec.capacitance);
        if (state.signal?.kind === 'ne555') {
          if (state.health !== 'burned') stepLimit = Math.min(stepLimit, state.signal.stepLimit);
          state.signal.stepLimit = Infinity;
        }
      } else if (state.signal) {
        state.signal = undefined;
      }
      if (spec.kind === 'mcu') {
        this.ensureMcuState(state, components[i]);
      } else if (state.mcu) {
        state.mcu = undefined;
      }
    }

    // Preserve the default work on ordinary circuits; bound additional O(N^3) solves cleanly on larger matrices.
    const clampedFrameDt = Math.max(1e-6, Math.min(frameDt, 0.033));
    let substeps = DEFAULT_SUBSTEPS;
    if (Number.isFinite(stepLimit) && stepLimit < clampedFrameDt / DEFAULT_SUBSTEPS) {
      const cubicWork = Math.max(1, N * N * Math.max(10, N) * 0.1);
      const solveBudget = Math.min(MAX_SIGNAL_SUBSTEPS, Math.max(DEFAULT_SUBSTEPS, Math.floor(SIGNAL_MATRIX_WORK_BUDGET / cubicWork)));
      const needed = Math.ceil(clampedFrameDt / Math.max(FASTEST_SIGNAL_STEP, stepLimit));
      substeps = Math.max(DEFAULT_SUBSTEPS, Math.min(solveBudget, needed));
    }
    const dt = clampedFrameDt / substeps;
    const gWire = 1 / WIRE_R;

    const stampConductance = this.stampConductanceBound;
    const stampCurrent = this.stampCurrentBound;
    const readVoltage = this.readVoltageBound;
    const signalStamps = this.signalStampsBound;

    // Reuse flat telemetry buffers (zero per-frame Float64Array allocations)
    const finalCompCurrent = this.finalCompCurrent;
    const finalCompPower = this.finalCompPower;
    const finalCompVoltage = this.finalCompVoltage;
    finalCompCurrent.fill(0, 0, components.length);
    finalCompPower.fill(0, 0, components.length);
    finalCompVoltage.fill(0, 0, components.length);

    for (let stepIdx = 0; stepIdx < substeps; stepIdx++) {
      this.simTime += dt;
      const isFinalStep = stepIdx === substeps - 1;

      // Nonlinear piecewise passes (up to 6 for series LEDs + LM7805; resistive circuits exit on iter 0!)
      for (let iter = 0; iter < 6; iter++) {
        A.fill(0, 0, N * N);
        b.fill(0, 0, N);
        for (let k = 0; k < N; k++) A[k * N + k] += G_MIN;

        for (const wi of topo.stampWireIndices) {
          const i = topo.wireNodes[wi * 2];
          const j = topo.wireNodes[wi * 2 + 1];
          stampConductance(i, j, wireStateList[wi].health === 'burned' ? 1e-8 : gWire);
        }

        for (const ci of topo.stampComponentIndices) {
          const comp = components[ci];
          const spec = specs[ci];
          const pins = topo.compPinNodes[ci];

          const st = compStates[ci];
          const n0 = pins[0];
          const n1 = pins[1];

          if (st.health === 'burned') {
            for (let pi = 1; pi < pins.length; pi++) {
              stampConductance(pins[0], pins[pi], 1e-8);
            }
            continue;
          }

          switch (spec.kind) {
            case 'ne555':
            case 'lm393':
            case 'nmos':
            case 'piezo':
              if (st.signal) stampSignalDevice(st.signal, pins, dt, signalStamps);
              break;
            case 'mcu':
              if (st.mcu) stampMcuDevice(st.mcu, pins, signalStamps);
              break;
            case 'battery': {
              const vNom = sanitizeCustomValue(comp.customValue, spec.voltage ?? 7.4, 0.1, 48);
              const rInt = spec.internalResistance ?? 0.35;
              const g = 1 / rInt;
              stampConductance(n0, n1, g);
              stampCurrent(n1, n0, vNom * g);
              break;
            }
            case 'switch': {
              if (pins.length === 3) {
                const throwNode = comp.switchClosed !== false ? n0 : pins[2];
                stampConductance(throwNode, n1, 1 / SW_CLOSED_R);
              } else {
                stampConductance(n0, n1, comp.switchClosed !== false ? 1 / SW_CLOSED_R : 1e-8);
              }
              break;
            }
            case 'button': {
              // Momentary normally-open tactile button: only conducts when explicitly pressed!
              const closed = comp.switchClosed === true;
              const r = closed ? SW_CLOSED_R : 1e8;
              stampConductance(n0, n1, 1 / r);
              break;
            }
            case 'dpdt': {
              // 6-pin ON-OFF-ON DPDT toggle: [0:a1, 1:com1, 2:b1, 3:a2, 4:com2, 5:b2], customValue = -1 | 0 | +1
              if (pins.length < 6) break;
              const pos = Math.round(comp.customValue ?? 0);
              const gLeft = pos < 0 ? 1 / SW_CLOSED_R : 1e-8;
              const gRight = pos > 0 ? 1 / SW_CLOSED_R : 1e-8;
              stampConductance(pins[1], pins[0], gLeft);
              stampConductance(pins[1], pins[2], gRight);
              stampConductance(pins[4], pins[3], gLeft);
              stampConductance(pins[4], pins[5], gRight);
              break;
            }
            case 'ldr': {
              // GL5528 photoresistor: light 0% (dark) -> 100kΩ, 50% -> 10kΩ, 100% (bright) -> 1kΩ (cached!)
              const light =
                comp.customValue !== undefined && Number.isFinite(comp.customValue)
                  ? Math.max(0, Math.min(100, comp.customValue))
                  : 50;
              if (light !== st.ldrLastLight) {
                st.ldrLastLight = light;
                st.ldrR = 1000 * Math.pow(100, 1 - light / 100);
              }
              stampConductance(n0, n1, 1 / st.ldrR);
              break;
            }
            case 'rgb_led': {
              // Common-cathode RGB LED: [0:R, 1:GND, 2:G, 3:B]
              if (pins.length < 4) break;
              for (let k = 0; k < 3; k++) {
                const chNode = pins[RGB_LED_PIN_IDX[k]];
                if (st.rgbConducting[k]) {
                  const g = 1 / 18;
                  stampConductance(chNode, n1, g);
                  stampCurrent(n1, chNode, RGB_LED_VFS[k] * g);
                } else {
                  stampConductance(chNode, n1, 1e-7);
                }
              }
              break;
            }
            case 'npn': {
              // S8050 NPN BJT: [0:E, 1:B, 2:C] — B-E diode (0.65V) controls C-E saturation/active conductance
              if (pins.length < 3) break;
              const nE = pins[0];
              const nB = pins[1];
              const nC = pins[2];
              if (st.npnBeOn) {
                const gBe = 1 / 35;
                stampConductance(nB, nE, gBe);
                stampCurrent(nE, nB, 0.65 * gBe);
              } else {
                stampConductance(nB, nE, 1e-7);
              }
              stampConductance(nC, nE, Math.max(1e-7, st.npnGce));
              break;
            }
            case 'relay': {
              // 5V SPDT relay: [0:coil1, 1:coil2, 2:com, 3:nc, 4:no] with an isolated 70Ω coil.
              if (pins.length < 5) break;
              stampConductance(pins[0], pins[1], 1 / 70);
              const gNo = st.relayClosed ? 1 / 0.04 : 1e-8;
              const gNc = st.relayClosed ? 1e-8 : 1 / 0.04;
              stampConductance(pins[2], pins[4], gNo);
              stampConductance(pins[2], pins[3], gNc);
              break;
            }
            case 'rf_yk04': {
              // YK04 433MHz 4-ch receiver: [0:gnd, 1:vcc, 2:d0, 3:d1, 4:d2, 5:d3, 6:vt]
              if (pins.length < 7) break;
              const nGnd = pins[0];
              const nVcc = pins[1];
              const vMax = spec.maxVoltage ?? 6.2;
              stampConductance(nVcc, nGnd, 1 / 1000); // ~5mA quiescent draw
              const rawVsup = (nVcc >= 0 ? lastV[nVcc] : 0) - (nGnd >= 0 ? lastV[nGnd] : 0);
              const vSup = stepIdx === 0 && iter === 0 && rawVsup <= 0.01 ? st.yk04VSup : rawVsup;
              const powered = vSup >= 2.8 && vSup <= vMax;
              const mask = Math.round(comp.customValue ?? 0) & 0x0f;
              const gOut = 1 / 120; // Authentic ~15mA weak signal drive!
              const vHi = Math.max(0, vSup - 0.15);
              for (let ch = 0; ch < 5; ch++) {
                const nPin = pins[2 + ch];
                const isHigh = powered && (ch < 4 ? ((mask >> ch) & 1) === 1 : mask !== 0);
                if (powered) {
                  stampConductance(nPin, nGnd, gOut);
                  if (isHigh) stampCurrent(nGnd, nPin, vHi * gOut);
                } else {
                  stampConductance(nPin, nGnd, 1e-5);
                }
              }
              // Reflect sourced output currents back to VCC->GND so KCL holds on supply & ground wires!
              if (st.yk04ReflectedI > 1e-5 && vSup > 0.5) {
                stampConductance(nVcc, nGnd, st.yk04ReflectedI / vSup);
              }
              break;
            }
            case 'l293d': {
              // TI L293D Dual H-Bridge DIP-16:
              // [0:en12, 1:in1, 2:out1, 3:gnd1, 4:gnd2, 5:out2, 6:in2, 7:vcc2,
              //  8:en34, 9:in3, 10:out3, 11:gnd3, 12:gnd4, 13:out4, 14:in4, 15:vcc1]
              if (pins.length < 16) break;
              const nGnd = pins[3];
              const nVcc1 = pins[15];
              const nVcc2 = pins[7];
              stampConductance(nVcc1, nGnd, 1 / 400); // Logic quiescent ~12mA
              stampConductance(nVcc2, nGnd, 1 / 2000);
              // Weak pull-down on logic inputs so floating pins stay reliably LOW
              for (let k = 0; k < L293D_INPUT_PINS.length; k++) {
                stampConductance(pins[L293D_INPUT_PINS[k]], nGnd, 1 / 100000);
              }

              const vGnd = nGnd >= 0 ? lastV[nGnd] : 0;
              const rawVLogic = (nVcc1 >= 0 ? lastV[nVcc1] : 0) - vGnd;
              const rawVPwr = (nVcc2 >= 0 ? lastV[nVcc2] : 0) - vGnd;
              const vLogic = stepIdx === 0 && iter === 0 && rawVLogic <= 0.01 ? st.l293VLogic : rawVLogic;
              const vPwr = stepIdx === 0 && iter === 0 && rawVPwr <= 0.01 ? st.l293VPwr : rawVPwr;
              const logicOk = vLogic >= 3.5;

              const gBridge = 1 / 1.4;
              const vOutHi = Math.max(0, vPwr - 1.1); // Realistic Darlington saturation drop ~1.1V
              for (let bi = 0; bi < L293D_HALF_BRIDGES.length; bi++) {
                const [enIdx, inIdx, outIdx] = L293D_HALF_BRIDGES[bi];
                const vEn = (pins[enIdx] >= 0 ? lastV[pins[enIdx]] : 0) - vGnd;
                const vIn = (pins[inIdx] >= 0 ? lastV[pins[inIdx]] : 0) - vGnd;
                const nOut = pins[outIdx];
                if (logicOk && vEn >= 2.0) {
                  if (vIn >= 2.0) {
                    if (vOutHi > 0.05) {
                      stampConductance(nOut, nGnd, gBridge);
                      stampCurrent(nGnd, nOut, vOutHi * gBridge);
                    } else {
                      // High-side commanded ON with unpowered VCC2: Hi-Z instead of 1.4Ω dead short to GND
                      stampConductance(nOut, nGnd, 1e-6);
                    }
                  } else {
                    stampConductance(nOut, nGnd, gBridge);
                  }
                } else {
                  stampConductance(nOut, nGnd, 1e-6); // Hi-Z coast
                }
              }
              if (st.l293ReflectedI > 1e-4 && vPwr > 0.5) {
                stampConductance(nVcc2, nGnd, st.l293ReflectedI / vPwr);
              }
              break;
            }
            case 'resistor': {
              const r = sanitizeCustomValue(comp.customValue, spec.resistance ?? 220, 0.1, 1e7);
              stampConductance(n0, n1, 1 / r);
              break;
            }
            case 'potentiometer': {
              if (pins.length < 3) break;
              const n2 = pins[2];
              const pct =
                comp.customValue !== undefined && Number.isFinite(comp.customValue)
                  ? Math.max(0, Math.min(100, comp.customValue))
                  : 50;
              const alpha = pct / 100;
              const rTot = spec.resistance ?? 10000;
              const r1 = Math.max(0.5, rTot * alpha);
              const r2 = Math.max(0.5, rTot * (1 - alpha));
              stampConductance(n0, n1, 1 / r1);
              stampConductance(n1, n2, 1 / r2);
              break;
            }
            case 'diode': {
              const vf = spec.forwardVoltage ?? 0.7;
              if (st.ledConducting) {
                const rd = 0.6;
                const g = 1 / rd;
                stampConductance(n0, n1, g);
                stampCurrent(n1, n0, vf * g);
              } else {
                stampConductance(n0, n1, 1e-7);
              }
              break;
            }
            case 'buzzer': {
              const vf = spec.forwardVoltage ?? 1.8;
              const rOn = spec.internalResistance ?? 150;
              if (st.ledConducting) {
                const g = 1 / rOn;
                stampConductance(n0, n1, g);
                stampCurrent(n1, n0, vf * g);
              } else {
                stampConductance(n0, n1, 1e-7);
              }
              break;
            }
            case 'capacitor': {
              const C = spec.capacitance ?? 100e-6;
              const rEq = dt / C + 0.15;
              const gEq = 1 / rEq;
              stampConductance(n0, n1, gEq);
              stampCurrent(n1, n0, st.capV * gEq);
              break;
            }
            case 'led': {
              const vf = spec.forwardVoltage ?? 2.0;
              if (st.ledConducting) {
                const rd = 16;
                const g = 1 / rd;
                stampConductance(n0, n1, g);
                stampCurrent(n1, n0, vf * g);
              } else {
                stampConductance(n0, n1, 1e-7);
              }
              break;
            }
            case 'motor': {
              const ra = spec.internalResistance ?? 4.5;
              const ke = 0.012;
              const emf = ke * st.motorOmega;
              const g = 1 / ra;
              stampConductance(n0, n1, g);
              stampCurrent(n1, n0, emf * g);
              break;
            }
            case 'regulator': {
              if (pins.length < 3) break;
              const nIn = n0;
              const nGnd = n1;
              const nOut = pins[2];
              const vNom = spec.voltage ?? 5.0;
              // Quiescent ground bias (~5mA at 6V)
              stampConductance(nIn, nGnd, 1 / 1200);
              if (st.regActive) {
                const rawVin = (nIn >= 0 ? lastV[nIn] : 0) - (nGnd >= 0 ? lastV[nGnd] : 0);
                // Warm-start with previous converged input voltage on first pass to prevent 0V short!
                const vInPrev = stepIdx === 0 && iter === 0 && rawVin <= 0.01 ? st.regVIn : rawVin;
                const vTarget = Math.min(vNom, Math.max(0, vInPrev - 1.5));
                if (vTarget > 0.01 && !st.regReverseBlocked) {
                  const gOut = 1 / 0.08;
                  stampConductance(nOut, nGnd, gOut);
                  stampCurrent(nGnd, nOut, vTarget * gOut);
                } else {
                  stampConductance(nOut, nGnd, 1e-5);
                }
                // Model reflected load current as a positive conductance IN->GND so IN can NEVER plunge negative
                if (st.regLoadI > 1e-5 && vInPrev > 0.5) {
                  const gReflected = st.regLoadI / vInPrev;
                  stampConductance(nIn, nGnd, gReflected);
                }
              } else {
                stampConductance(nOut, nGnd, 1e-6);
              }
              break;
            }
          }
        }

        solveLinearSystemFlat(A, b, lastV, N);

        // Update nonlinear LED conducting state & regulator operating mode (only scan nonlinear components!)
        let anyNonlinearChanged = false;
        for (const ci of topo.nonlinearComponentIndices) {
          const spec = specs[ci];
          const st = compStates[ci];
          if (st.health === 'burned') continue;
          const pins = topo.compPinNodes[ci];

          if (st.signal) {
            if (convergeSignalDevice(st.signal, pins, readVoltage)) anyNonlinearChanged = true;
          } else if (st.mcu) {
            if (convergeMcuDevice(st.mcu, pins, readVoltage, this.simTime)) anyNonlinearChanged = true;
          } else if ((spec.kind === 'led' || spec.kind === 'diode' || spec.kind === 'buzzer') && pins.length >= 2) {
            const v0 = pins[0] >= 0 ? lastV[pins[0]] : 0;
            const v1 = pins[1] >= 0 ? lastV[pins[1]] : 0;
            const vf = spec.forwardVoltage ?? (spec.kind === 'diode' ? 0.7 : spec.kind === 'buzzer' ? 1.8 : 2.0);
            // Asymmetric hysteresis eliminates 2-cycle ON/OFF chattering at microamp currents (< 1e-4 / rOn)
            const threshold = st.ledConducting ? vf - 1e-6 : vf + 1e-4;
            const shouldConduct = v0 - v1 > threshold;
            if (shouldConduct !== st.ledConducting) {
              st.ledConducting = shouldConduct;
              anyNonlinearChanged = true;
            }
          } else if (spec.kind === 'rgb_led' && pins.length >= 4) {
            const vGnd = pins[1] >= 0 ? lastV[pins[1]] : 0;
            for (let k = 0; k < 3; k++) {
              const chNode = pins[RGB_LED_PIN_IDX[k]];
              const vCh = chNode >= 0 ? lastV[chNode] : 0;
              const threshold = st.rgbConducting[k] ? RGB_LED_VFS[k] - 1e-6 : RGB_LED_VFS[k] + 1e-4;
              const shouldConduct = vCh - vGnd > threshold;
              if (shouldConduct !== st.rgbConducting[k]) {
                st.rgbConducting[k] = shouldConduct;
                anyNonlinearChanged = true;
              }
            }
          } else if (spec.kind === 'npn' && pins.length >= 3) {
            const vE = pins[0] >= 0 ? lastV[pins[0]] : 0;
            const vB = pins[1] >= 0 ? lastV[pins[1]] : 0;
            const vC = pins[2] >= 0 ? lastV[pins[2]] : 0;
            const beOn = vB - vE > (st.npnBeOn ? 0.65 - 1e-6 : 0.65 + 1e-4);
            if (beOn !== st.npnBeOn) {
              st.npnBeOn = beOn;
              anyNonlinearChanged = true;
            }
            const ib = beOn ? Math.max(0, (vB - vE - 0.65) / 35) : 0;
            const vCe = vC - vE;
            let targetGce = 1e-7;
            if (ib > 1e-6 && vCe >= -1e-4) {
              // Smooth active-to-saturation transition with zero chattering even for low-current (<16mA) LED loads!
              const gSat = 1 / 1.2;
              const gActive = vCe > 1e-3 ? (100 * ib) / vCe : gSat;
              targetGce = Math.max(1e-7, Math.min(gSat, gActive));
            }
            const prevGce = st.npnGce;
            let nextGce = prevGce * 0.4 + targetGce * 0.6;
            if (ib <= 1e-6 && nextGce < 1e-5) nextGce = 1e-7;
            st.npnGce = nextGce;
            if (Math.abs(nextGce - prevGce) > Math.max(1e-6, prevGce * 0.04)) {
              anyNonlinearChanged = true;
            }
          } else if (spec.kind === 'relay' && pins.length >= 5) {
            const vC0 = pins[0] >= 0 ? lastV[pins[0]] : 0;
            const vC1 = pins[1] >= 0 ? lastV[pins[1]] : 0;
            const vCoil = Math.abs(vC0 - vC1);
            const nextClosed = st.relayClosed ? vCoil > 1.5 : vCoil >= 3.5;
            if (nextClosed !== st.relayClosed) {
              st.relayClosed = nextClosed;
              anyNonlinearChanged = true;
            }
          } else if (spec.kind === 'rf_yk04' && pins.length >= 7) {
            const vGnd = pins[0] >= 0 ? lastV[pins[0]] : 0;
            const vVcc = pins[1] >= 0 ? lastV[pins[1]] : 0;
            const vSup = Math.max(0, vVcc - vGnd);
            const vMax = spec.maxVoltage ?? 6.2;
            const powered = vSup >= 2.8 && vSup <= vMax;
            const mask = Math.round(components[ci].customValue ?? 0) & 0x0f;
            const vHi = Math.max(0, vSup - 0.15);
            let sumSrcI = 0;
            if (powered) {
              for (let ch = 0; ch < 5; ch++) {
                const isHigh = ch < 4 ? ((mask >> ch) & 1) === 1 : mask !== 0;
                if (!isHigh) continue;
                const vPin = (pins[2 + ch] >= 0 ? lastV[pins[2 + ch]] : 0) - vGnd;
                sumSrcI += Math.max(0, (vHi - vPin) / 120);
              }
            }
            const clampedSrcI = Math.min(0.25, sumSrcI);
            if (Math.abs(vSup - st.yk04VSup) > 0.04 || Math.abs(clampedSrcI - st.yk04ReflectedI) > 0.001) {
              st.yk04VSup = vSup;
              st.yk04ReflectedI = clampedSrcI;
              anyNonlinearChanged = true;
            }
          } else if (spec.kind === 'l293d' && pins.length >= 16) {
            const vGnd = pins[3] >= 0 ? lastV[pins[3]] : 0;
            const vLogic = Math.max(0, (pins[15] >= 0 ? lastV[pins[15]] : 0) - vGnd);
            const vPwr = Math.max(0, (pins[7] >= 0 ? lastV[pins[7]] : 0) - vGnd);
            let totalOutI = 0;
            let nextMask = 0;
            if (vLogic >= 3.5) {
              const vOutHi = Math.max(0, vPwr - 1.1);
              for (let bi = 0; bi < L293D_HALF_BRIDGES.length; bi++) {
                const [enIdx, inIdx, outIdx] = L293D_HALF_BRIDGES[bi];
                const vEn = (pins[enIdx] >= 0 ? lastV[pins[enIdx]] : 0) - vGnd;
                const vIn = (pins[inIdx] >= 0 ? lastV[pins[inIdx]] : 0) - vGnd;
                const vOut = (pins[outIdx] >= 0 ? lastV[pins[outIdx]] : 0) - vGnd;
                let chState = 0; // 0=Hi-Z, 1=LOW, 2=HIGH
                if (vEn >= 2.0) {
                  if (vIn >= 2.0) {
                    if (vOutHi > 0.05) {
                      chState = 2;
                      totalOutI += Math.max(0, (vOutHi - vOut) / 1.4);
                    }
                  } else {
                    chState = 1;
                  }
                }
                nextMask |= chState << (bi * 2);
              }
            }
            const clampedI = Math.min(3.0, totalOutI);
            if (
              nextMask !== st.l293BridgeMask ||
              Math.abs(clampedI - st.l293ReflectedI) > 0.008 ||
              Math.abs(vLogic - st.l293VLogic) > 0.04 ||
              Math.abs(vPwr - st.l293VPwr) > 0.04
            ) {
              st.l293BridgeMask = nextMask;
              st.l293ReflectedI = clampedI;
              st.l293VLogic = vLogic;
              st.l293VPwr = vPwr;
              anyNonlinearChanged = true;
            }
          } else if (spec.kind === 'regulator' && pins.length >= 3) {
            const nIn = pins[0];
            const nGnd = pins[1];
            const nOut = pins[2];
            const vInGnd = (nIn >= 0 ? lastV[nIn] : 0) - (nGnd >= 0 ? lastV[nGnd] : 0);
            const vOutGnd = (nOut >= 0 ? lastV[nOut] : 0) - (nGnd >= 0 ? lastV[nGnd] : 0);
            const shouldBeActive = vInGnd > 1.8;
            if (shouldBeActive !== st.regActive) {
              st.regActive = shouldBeActive;
              if (!shouldBeActive) {
                st.regLoadI = 0;
                st.regReverseBlocked = false;
              }
              anyNonlinearChanged = true;
            } else if (st.regActive) {
              const vTarget = Math.min(spec.voltage ?? 5.0, Math.max(0, vInGnd - 1.5));
              const isReverse = vOutGnd > vTarget + 0.015;
              if (isReverse !== st.regReverseBlocked) {
                st.regReverseBlocked = isReverse;
                if (isReverse) st.regLoadI = 0;
                anyNonlinearChanged = true;
              } else if (!isReverse) {
                const rawLoad = Math.max(0, (vTarget - vOutGnd) / 0.08);
                const clampedLoad = Math.min((spec.maxCurrent ?? 1.5) * 1.5, rawLoad);
                if (Math.abs(clampedLoad - st.regLoadI) > 0.004 || Math.abs(vInGnd - st.regVIn) > 0.02) {
                  st.regLoadI = clampedLoad;
                  st.regVIn = Math.max(0, vInGnd);
                  anyNonlinearChanged = true;
                }
              }
            }
          }
        }
        if (!anyNonlinearChanged) break;
      }

      // 4. Advance dynamic states (only active >=2-pin components!)
      for (const ci of topo.activeComponentIndices) {
        const comp = components[ci];
        const spec = specs[ci];
        const pins = topo.compPinNodes[ci];

        const st = compStates[ci];
        const v0 = pins[0] >= 0 ? lastV[pins[0]] : 0;
        const v1 = pins[1] >= 0 ? lastV[pins[1]] : 0;
        const vDiff = v0 - v1;

        if (st.health === 'burned') {
          st.temp += (25 - st.temp) * 0.4 * dt;
          st.motorOmega *= Math.max(0, 1 - 6 * dt);
          if (st.mcu) updateBurnedMcuVoltages(st.mcu, pins, readVoltage);
          if (isFinalStep) {
            finalCompVoltage[ci] =
              spec.kind === 'mcu' && st.mcu
                ? st.mcu.supplyV
                : spec.kind === 'regulator' && pins.length >= 3
                  ? (pins[2] >= 0 ? lastV[pins[2]] : 0) - v1
                  : vDiff;
            finalCompCurrent[ci] = 0;
            finalCompPower[ci] = 0;
          }
          continue;
        }

        let current = 0;
        let powerLoss = 0;
        let displayVoltage = vDiff;
        let displayPower = 0;
        let overstressed = false;
        let ratedPower = spec.maxPower ?? 0.5;

        switch (spec.kind) {
          case 'mcu': {
            if (!st.mcu) break;
            const stress = advanceMcuDevice(st.mcu, pins, readVoltage, this.simTime, isFinalStep);
            displayVoltage = st.mcu.supplyV;
            current = st.mcu.totalCurrent;
            powerLoss = st.mcu.powerLoss;
            displayPower = powerLoss;
            ratedPower = spec.maxPower ?? MCU_P_MAX;
            if (stress.instantBurnReason) {
              this.burnMcu(st, stress.instantBurnReason);
            } else if (stress.overstressed) {
              overstressed = true;
              st.temp += stress.heatRate * dt;
              if (st.temp >= 155) {
                this.burnMcu(st, stress.thermalBurnReason ?? `${spec.shortName} 过流过热烧毁！`);
              }
            }
            break;
          }
          case 'ne555':
          case 'lm393':
          case 'nmos':
          case 'piezo': {
            if (!st.signal) break;
            advanceSignalDevice(st.signal, pins, dt, this.simTime, readVoltage);
            displayVoltage = st.signal.voltage;
            current = st.signal.current;
            powerLoss = st.signal.loss;
            displayPower = powerLoss;
            const maxV = spec.maxVoltage ?? (st.signal.kind === 'nmos' ? 55 : st.signal.kind === 'ne555' ? 16 : st.signal.kind === 'lm393' ? 36 : 25);
            const supplyV =
              st.signal.kind === 'ne555'
                ? readVoltage(pins[7]) - readVoltage(pins[0])
                : st.signal.kind === 'lm393'
                  ? readVoltage(pins[7]) - readVoltage(pins[3])
                  : st.signal.voltage;
            const overGate = st.signal.kind === 'nmos' && Math.abs(st.signal.gateV) > 16;
            const overVoltage =
              st.signal.kind === 'piezo'
                ? Math.abs(st.signal.voltage) > maxV
                : supplyV > maxV;
            const reverseSupply =
              (st.signal.kind === 'ne555' || st.signal.kind === 'lm393') && supplyV < -1.0;
            if (overGate || overVoltage || reverseSupply) {
              st.health = 'burned';
              st.burnReason = overGate
                ? `${spec.shortName} 栅源过压击穿（|VGS| 超过 16V）。`
                : reverseSupply
                  ? `${spec.shortName} 电源反接烧毁（VCC=${supplyV.toFixed(1)}V）。`
                  : `${spec.shortName} 过压击穿（${Math.abs(supplyV).toFixed(1)}V 超过上限 ${maxV}V）。`;
            } else if (powerLoss > ratedPower * 1.1) {
              overstressed = true;
              const ratio = powerLoss / Math.max(0.05, ratedPower);
              st.temp += Math.min(480, ratio * 75) * dt;
              if (st.temp >= 150) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过载过热烧毁！功耗 ${powerLoss.toFixed(2)}W 超过安全上限 ${ratedPower}W。`;
              }
            }
            break;
          }
          case 'battery': {
            const vNom = sanitizeCustomValue(comp.customValue, spec.voltage ?? 7.4, 0.1, 48);
            const rInt = spec.internalResistance ?? 0.35;
            current = (vNom - vDiff) / rInt;
            powerLoss = current * current * rInt;
            displayPower = Math.abs(vDiff * current);
            ratedPower = spec.maxCurrent ? spec.maxCurrent * spec.maxCurrent * rInt : 4.0;
            if (spec.maxCurrent && Math.abs(current) > spec.maxCurrent * 1.1) {
              overstressed = true;
              const ratio = Math.abs(current) / spec.maxCurrent;
              st.temp += Math.min(420, ratio * ratio * 45) * dt;
              if (st.temp >= 150) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 短路过流烧毁！输出电流达 ${Math.abs(current).toFixed(2)}A 超过安全上限 ${spec.maxCurrent}A，请排查正负极是否直接短接！`;
              }
            }
            break;
          }
          case 'switch':
          case 'button': {
            const firstPosition = comp.switchClosed !== false;
            const isSlide = spec.kind === 'switch' && pins.length === 3;
            const closed = isSlide || (spec.kind === 'button' ? comp.switchClosed === true : firstPosition);
            if (isSlide && !firstPosition) displayVoltage = (pins[2] >= 0 ? lastV[pins[2]] : 0) - v1;
            current = closed ? displayVoltage / SW_CLOSED_R : 0;
            powerLoss = current * current * SW_CLOSED_R;
            displayPower = powerLoss;
            ratedPower = spec.maxCurrent ? spec.maxCurrent * spec.maxCurrent * SW_CLOSED_R : 0.2;
            if (spec.maxCurrent && Math.abs(current) > spec.maxCurrent * 1.15) {
              overstressed = true;
              const ratio = Math.abs(current) / spec.maxCurrent;
              st.temp += Math.min(480, ratio * ratio * 75) * dt;
              if (st.temp >= 145) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过流烧毁！实际电流 ${(Math.abs(current) * 1000).toFixed(0)}mA 超过额定 ${(spec.maxCurrent * 1000).toFixed(0)}mA，触点过热熔断。建议更换 6A KCD1 船型开关！`;
              }
            }
            break;
          }
          case 'dpdt': {
            if (pins.length < 6) break;
            const pos = Math.round(comp.customValue ?? 0);
            let i1 = 0;
            let i2 = 0;
            if (pos < 0) {
              i1 = ((pins[1] >= 0 ? lastV[pins[1]] : 0) - (pins[0] >= 0 ? lastV[pins[0]] : 0)) / SW_CLOSED_R;
              i2 = ((pins[4] >= 0 ? lastV[pins[4]] : 0) - (pins[3] >= 0 ? lastV[pins[3]] : 0)) / SW_CLOSED_R;
            } else if (pos > 0) {
              i1 = ((pins[1] >= 0 ? lastV[pins[1]] : 0) - (pins[2] >= 0 ? lastV[pins[2]] : 0)) / SW_CLOSED_R;
              i2 = ((pins[4] >= 0 ? lastV[pins[4]] : 0) - (pins[5] >= 0 ? lastV[pins[5]] : 0)) / SW_CLOSED_R;
            }
            const maxI = Math.max(Math.abs(i1), Math.abs(i2));
            current = Math.abs(i1) >= Math.abs(i2) ? i1 : i2;
            displayVoltage = (pins[1] >= 0 ? lastV[pins[1]] : 0) - (pins[4] >= 0 ? lastV[pins[4]] : 0);
            powerLoss = (i1 * i1 + i2 * i2) * SW_CLOSED_R;
            displayPower = powerLoss;
            const iMax = spec.maxCurrent ?? 3.0;
            ratedPower = iMax * iMax * SW_CLOSED_R * 2;
            if (maxI > iMax * 1.05) {
              overstressed = true;
              const ratio = maxI / iMax;
              st.temp += Math.min(400, ratio * ratio * 55) * dt;
              if (st.temp >= 150) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 触点过流熔毁！电流 ${maxI.toFixed(2)}A 超过额定 ${iMax}A。`;
              }
            }
            break;
          }
          case 'ldr': {
            const rLdr = st.ldrR;
            current = vDiff / rLdr;
            powerLoss = current * current * rLdr;
            displayPower = powerLoss;
            const pMax = spec.maxPower ?? 0.1;
            ratedPower = pMax;
            if (powerLoss > pMax * 1.15) {
              overstressed = true;
              st.temp += Math.min(350, (powerLoss / pMax) * 80) * dt;
              if (st.temp >= 150) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过功率烧毁！实耗 ${powerLoss.toFixed(2)}W 超过额定 ${pMax}W，请配合分压电阻使用。`;
              }
            }
            break;
          }
          case 'rgb_led': {
            if (pins.length < 4) break;
            const vGnd = pins[1] >= 0 ? lastV[pins[1]] : 0;
            let maxChI = 0;
            let sumI = 0;
            let sumP = 0;
            for (let k = 0; k < 3; k++) {
              const chNode = pins[RGB_LED_PIN_IDX[k]];
              const vCh = (chNode >= 0 ? lastV[chNode] : 0) - vGnd;
              const iCh = st.rgbConducting[k] ? Math.max(0, (vCh - RGB_LED_VFS[k]) / 18) : 0;
              st.rgbCurrents[k] = iCh;
              if (iCh > maxChI) maxChI = iCh;
              sumI += iCh;
              sumP += iCh * Math.max(0, vCh);
            }
            current = sumI;
            displayVoltage = Math.max(
              (pins[0] >= 0 ? lastV[pins[0]] : 0) - vGnd,
              (pins[2] >= 0 ? lastV[pins[2]] : 0) - vGnd,
              (pins[3] >= 0 ? lastV[pins[3]] : 0) - vGnd
            );
            powerLoss = sumP;
            displayPower = sumP;
            const iMax = spec.maxCurrent ?? 0.035;
            ratedPower = iMax * 3.0 * 3;
            if (maxChI > iMax * 1.1) {
              overstressed = true;
              const ratio = maxChI / iMax;
              st.temp += Math.min(480, ratio * ratio * 85) * dt;
              if (st.temp >= 145) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 单色通道过流烧毁！电流 ${(maxChI * 1000).toFixed(0)}mA 超过上限 ${(iMax * 1000).toFixed(0)}mA，请为 R/G/B 分别串联 220Ω~1kΩ 限流电阻。`;
              }
            }
            break;
          }
          case 'npn': {
            if (pins.length < 3) break;
            const vE = pins[0] >= 0 ? lastV[pins[0]] : 0;
            const vB = pins[1] >= 0 ? lastV[pins[1]] : 0;
            const vC = pins[2] >= 0 ? lastV[pins[2]] : 0;
            const vBe = vB - vE;
            const vCe = vC - vE;
            const ib = st.npnBeOn ? Math.max(0, (vBe - 0.65) / 35) : 0;
            const ic = Math.max(0, vCe * st.npnGce);
            current = ic;
            displayVoltage = vCe;
            powerLoss = Math.max(0, vCe * ic + Math.max(0, vBe) * ib);
            displayPower = powerLoss;
            const iMax = spec.maxCurrent ?? 0.8;
            const pMax = spec.maxPower ?? 0.625;
            ratedPower = pMax;
            if (ic > iMax * 1.05 || ib > 0.08 || powerLoss > pMax * 1.15) {
              overstressed = true;
              const ratio = Math.max(ic / iMax, ib / 0.08, powerLoss / pMax);
              st.temp += Math.min(420, ratio * ratio * 75) * dt;
              if (st.temp >= 150) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过流/过热烧毁！Ic=${(ic * 1000).toFixed(0)}mA、Ib=${(ib * 1000).toFixed(1)}mA、功耗 ${powerLoss.toFixed(2)}W，请给基极串联限流电阻（如 1kΩ）并勿超 0.8A。`;
              }
            }
            break;
          }
          case 'relay': {
            if (pins.length < 5) break;
            const vCoil = (pins[0] >= 0 ? lastV[pins[0]] : 0) - (pins[1] >= 0 ? lastV[pins[1]] : 0);
            const iCoil = vCoil / 70;
            const vCom = pins[2] >= 0 ? lastV[pins[2]] : 0;
            const vSw = st.relayClosed
              ? vCom - (pins[4] >= 0 ? lastV[pins[4]] : 0)
              : vCom - (pins[3] >= 0 ? lastV[pins[3]] : 0);
            const iContact = vSw / 0.04;
            current = Math.abs(iContact) > 1e-3 ? iContact : iCoil;
            displayVoltage = vCoil;
            powerLoss = Math.abs(vCoil * iCoil) + iContact * iContact * 0.04;
            displayPower = powerLoss;
            ratedPower = spec.maxPower ?? 1.0;
            const vMax = spec.maxVoltage ?? 8.5;
            const iMax = spec.maxCurrent ?? 10.0;
            if (Math.abs(vCoil) > vMax || Math.abs(iContact) > iMax * 1.05) {
              overstressed = true;
              st.temp += 160 * dt;
              if (st.temp >= 150) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 线圈过压或触点过流烧毁！线圈电压 ${Math.abs(vCoil).toFixed(1)}V（上限 ${vMax}V）、触点电流 ${Math.abs(iContact).toFixed(1)}A。`;
              }
            }
            break;
          }
          case 'rf_yk04': {
            if (pins.length < 7) break;
            const vGnd = pins[0] >= 0 ? lastV[pins[0]] : 0;
            const vSup = (pins[1] >= 0 ? lastV[pins[1]] : 0) - vGnd;
            const mask = Math.round(comp.customValue ?? 0) & 0x0f;
            const vMax = spec.maxVoltage ?? 6.2;
            const iMaxPin = spec.maxCurrent ?? 0.03;
            const powered = vSup >= 2.8 && vSup <= vMax;
            const vHi = Math.max(0, vSup - 0.15);
            let maxPinI = 0;
            let sumOutI = 0;
            let driverLoss = 0;
            for (let ch = 0; ch < 5; ch++) {
              const isHigh = powered && (ch < 4 ? ((mask >> ch) & 1) === 1 : mask !== 0);
              const vPin = (pins[2 + ch] >= 0 ? lastV[pins[2 + ch]] : 0) - vGnd;
              const iPin = powered ? (isHigh ? (vHi - vPin) / 120 : -vPin / 120) : 0;
              if (Math.abs(iPin) > maxPinI) maxPinI = Math.abs(iPin);
              if (iPin > 0) {
                sumOutI += iPin;
                driverLoss += iPin * Math.max(0, vSup - vPin);
              } else {
                driverLoss += (-iPin) * Math.max(0, vPin);
              }
            }
            current = Math.max(0, vSup / 1000) + sumOutI;
            displayVoltage = vSup;
            // Internal chip dissipation only (quiescent + output stage drop; excludes external LED/resistor power!)
            powerLoss = Math.max(0, (vSup * vSup) / 1000) + driverLoss;
            displayPower = powerLoss;
            ratedPower = 0.25;
            if (vSup > vMax) {
              overstressed = true;
              st.temp += Math.min(480, (vSup - 5.5) * 160) * dt;
              if (st.temp >= 140) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过压烧毁！供电 ${vSup.toFixed(1)}V 远超 5.5V 安全上限，请务必先经 LM7805 稳压至 5.0V 后再接 YK04！`;
              }
            } else if (maxPinI > iMaxPin * 1.05) {
              overstressed = true;
              st.temp += Math.min(360, (maxPinI / iMaxPin) * 95) * dt;
              if (st.temp >= 145) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 输出脚过载烧毁！单脚输出 ${(maxPinI * 1000).toFixed(0)}mA 超过弱电信号上限（~15mA），驱动马达请改接 L293D 或 S8050 三极管！`;
              }
            }
            break;
          }
          case 'l293d': {
            if (pins.length < 16) break;
            const vGnd = pins[3] >= 0 ? lastV[pins[3]] : 0;
            const vLogic = (pins[15] >= 0 ? lastV[pins[15]] : 0) - vGnd;
            const vPwr = (pins[7] >= 0 ? lastV[pins[7]] : 0) - vGnd;
            const vOutHi = Math.max(0, vPwr - 1.1);
            let sumSourceI = 0;
            let sumSinkI = 0;
            let peakOutputI = 0;
            let chipLoss = Math.max(0, (vLogic * vLogic) / 400);
            if (vLogic >= 3.5) {
              for (let bi = 0; bi < L293D_HALF_BRIDGES.length; bi++) {
                const [enIdx, inIdx, outIdx] = L293D_HALF_BRIDGES[bi];
                const vEn = (pins[enIdx] >= 0 ? lastV[pins[enIdx]] : 0) - vGnd;
                const vIn = (pins[inIdx] >= 0 ? lastV[pins[inIdx]] : 0) - vGnd;
                const vOut = (pins[outIdx] >= 0 ? lastV[pins[outIdx]] : 0) - vGnd;
                if (vEn >= 2.0) {
                  if (vIn >= 2.0 && vOutHi > 0.05) {
                    const iOut = Math.max(0, (vOutHi - vOut) / 1.4);
                    sumSourceI += iOut;
                    peakOutputI = Math.max(peakOutputI, iOut);
                    chipLoss += iOut * Math.max(0, vPwr - vOut);
                  } else {
                    const iSink = Math.max(0, vOut / 1.4);
                    sumSinkI += iSink;
                    peakOutputI = Math.max(peakOutputI, iSink);
                    chipLoss += iSink * Math.max(0, vOut);
                  }
                }
              }
            }
            // max(source, sink) is exact for BOTH symmetric H-bridge loads AND single-ended loads!
            current = Math.max(sumSourceI, sumSinkI);
            displayVoltage = vPwr > 0.2 ? vPwr : vLogic;
            powerLoss = chipLoss;
            displayPower = chipLoss;
            const pMax = spec.maxPower ?? 3.5;
            const iMax = spec.maxCurrent ?? 1.2;
            const ratedOutputI = spec.ratedCurrent ?? 0.6;
            const vPwrMax = spec.maxVoltage ?? 36;
            ratedPower = pMax;
            if (vLogic < -0.8 || vPwr < -0.8) {
              st.health = 'burned';
              st.burnReason = `${spec.shortName} 电源反接烧毁！请检查 VCC1/VCC2 与 GND 极性。`;
            } else if (vLogic > 7.2) {
              overstressed = true;
              st.temp += Math.min(480, (vLogic - 7.0) * 140) * dt;
              if (st.temp >= 150) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 逻辑端 VCC1 过压烧毁！VCC1=${vLogic.toFixed(1)}V（上限 7V），请接 LM7805 的 +5V 稳压输出！`;
              }
            } else if (vPwr > vPwrMax) {
              overstressed = true;
              st.temp += Math.min(480, (vPwr - vPwrMax) * 90) * dt;
              if (st.temp >= 150) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 电机供电 VCC2 过压烧毁！VCC2=${vPwr.toFixed(1)}V 超过上限 ${vPwrMax}V。`;
              }
            } else if (peakOutputI > ratedOutputI || chipLoss > pMax) {
              overstressed = true;
              const ratio = Math.max(peakOutputI / ratedOutputI, chipLoss / pMax);
              if (peakOutputI > iMax) st.temp += 180 * dt;
              st.temp += Math.min(420, ratio * 75) * dt;
              if (st.temp >= 155) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过流/过热烧毁！最大单通道电流 ${peakOutputI.toFixed(2)}A，片内损耗 ${chipLoss.toFixed(1)}W。`;
              }
            }
            break;
          }
          case 'resistor': {
            const r = sanitizeCustomValue(comp.customValue, spec.resistance ?? 220, 0.1, 1e7);
            current = vDiff / r;
            powerLoss = current * current * r;
            displayPower = powerLoss;
            const pMax = spec.maxPower ?? 0.25;
            ratedPower = pMax;
            if (powerLoss > pMax * 1.1) {
              overstressed = true;
              st.temp += Math.min(480, (powerLoss / pMax) * 95) * dt;
              if (st.temp >= 165) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 电阻超功率烧毁！实际发热 ${powerLoss.toFixed(2)}W 超过额定 ${pMax}W，建议换更大阻值或更大功率（如 1W）电阻。`;
              }
            }
            break;
          }
          case 'potentiometer': {
            if (pins.length < 3) break;
            const v2 = pins[2] >= 0 ? lastV[pins[2]] : 0;
            const pct =
              comp.customValue !== undefined && Number.isFinite(comp.customValue)
                ? Math.max(0, Math.min(100, comp.customValue))
                : 50;
            const alpha = pct / 100;
            const rTot = spec.resistance ?? 10000;
            const r1 = Math.max(0.5, rTot * alpha);
            const r2 = Math.max(0.5, rTot * (1 - alpha));
            const i1 = (v0 - v1) / r1;
            const i2 = (v1 - v2) / r2;
            const p1 = i1 * i1 * r1;
            const p2 = i2 * i2 * r2;
            powerLoss = p1 + p2;
            displayPower = powerLoss;
            // Show wiper-to-CCW voltage in 3-pin divider mode, or active leg voltage drop in 2-pin rheostat mode
            displayVoltage = Math.abs(i1) >= Math.abs(i2) ? v1 - v0 : v2 - v1;
            current = Math.abs(i1) >= Math.abs(i2) ? i1 : i2;
            const pMax = spec.maxPower ?? 0.5;
            ratedPower = pMax;
            const pMax1 = pMax * Math.max(0.15, alpha);
            const pMax2 = pMax * Math.max(0.15, 1 - alpha);
            const segStress = Math.max(p1 / pMax1, p2 / pMax2, powerLoss / pMax);
            if (segStress > 1.1) {
              overstressed = true;
              st.temp += Math.min(480, segStress * 85) * dt;
              if (st.temp >= 160) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 碳膜超功率烧毁！局部发热过载（总功耗 ${powerLoss.toFixed(2)}W / 额定 ${pMax}W），建议串联限流保护电阻！`;
              }
            }
            break;
          }
          case 'diode': {
            const vf = spec.forwardVoltage ?? 0.7;
            current = st.ledConducting ? Math.max(0, (vDiff - vf) / 0.6) : 0;
            powerLoss = current * Math.max(0, vDiff);
            displayPower = powerLoss;
            const iMax = spec.maxCurrent ?? 1.0;
            ratedPower = spec.maxPower ?? 1.2;
            if (current > iMax * 1.1 || powerLoss > ratedPower * 1.1) {
              overstressed = true;
              const ratio = Math.max(current / iMax, powerLoss / ratedPower);
              st.temp += Math.min(480, ratio * ratio * 75) * dt;
              if (st.temp >= 160) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 正向过流击穿烧毁！电流 ${current.toFixed(2)}A 超过额定 ${iMax}A。`;
              }
            }
            break;
          }
          case 'buzzer': {
            const vf = spec.forwardVoltage ?? 1.8;
            const rOn = spec.internalResistance ?? 150;
            current = st.ledConducting ? Math.max(0, (vDiff - vf) / rOn) : 0;
            powerLoss = current * Math.max(0, vDiff);
            displayPower = powerLoss;
            const vMax = spec.maxVoltage ?? 12;
            const iMax = spec.maxCurrent ?? 0.08;
            ratedPower = spec.maxPower ?? 0.6;
            if (Math.abs(vDiff) > vMax * 1.1 || current > iMax * 1.1) {
              overstressed = true;
              const ratio = Math.max(Math.abs(vDiff) / vMax, current / iMax);
              st.temp += Math.min(450, ratio * ratio * 85) * dt;
              if (st.temp >= 145) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过压/过流烧毁！电压 ${vDiff.toFixed(1)}V（上限 ${vMax}V）、电流 ${(current * 1000).toFixed(0)}mA，请改用 5V 稳压或串联限流电阻。`;
              }
            }
            break;
          }
          case 'capacitor': {
            const C = spec.capacitance ?? 100e-6;
            const rEq = dt / C + 0.15;
            // Compute exact current BEFORE advancing st.capV!
            current = (vDiff - st.capV) / rEq;
            st.capV += (current / C) * dt;
            powerLoss = current * current * 0.15;
            displayPower = Math.abs(vDiff * current);
            ratedPower = 0.5;

            if (spec.polarized && vDiff < -1.0) {
              overstressed = true;
              st.reverseStressSec += dt;
              st.temp += Math.min(360, Math.abs(vDiff) * 55) * dt;
              if (st.temp >= 120 || st.reverseStressSec > 0.9) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 电解电容正负极接反鼓包炸毁！（承受反向电压 ${vDiff.toFixed(1)}V）。注意白色竖条一侧为负极（-），必须接低电位/GND！`;
              }
            } else if (spec.maxVoltage && Math.abs(vDiff) > spec.maxVoltage * 1.15) {
              overstressed = true;
              st.temp += 120 * dt;
              if (st.temp >= 130) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过压击穿！电压 ${Math.abs(vDiff).toFixed(1)}V 超过耐压上限 ${spec.maxVoltage}V。`;
              }
            } else {
              st.reverseStressSec = Math.max(0, st.reverseStressSec - dt);
            }
            break;
          }
          case 'led': {
            const vf = spec.forwardVoltage ?? 2.0;
            current = st.ledConducting ? Math.max(0, (vDiff - vf) / 16) : 0;
            powerLoss = current * Math.max(0, vDiff);
            displayPower = powerLoss;
            const iMax = spec.maxCurrent ?? 0.035;
            ratedPower = iMax * vf;
            if (current > iMax * 1.1) {
              overstressed = true;
              const ratio = current / iMax;
              st.temp += Math.min(480, ratio * ratio * 85) * dt;
              if (st.temp >= 145) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过流烧毁！流过电流 ${(current * 1000).toFixed(0)}mA 远超安全上限 ${(iMax * 1000).toFixed(0)}mA！请务必串联 220Ω ~ 1kΩ 限流电阻。`;
              }
            }
            break;
          }
          case 'motor': {
            const ra = spec.internalResistance ?? 4.5;
            const ke = 0.012;
            const kt = 0.012;
            const J = 0.000022;
            const B = 0.000006;
            // Compute exact armature current BEFORE advancing st.motorOmega!
            current = (vDiff - ke * st.motorOmega) / ra;
            powerLoss = current * current * ra;
            displayPower = Math.abs(vDiff * current);

            if (comp.stalled) {
              st.motorOmega *= Math.max(0, 1 - 25 * dt);
            } else {
              const torque = kt * current - B * st.motorOmega;
              st.motorOmega += (torque / J) * dt;
            }

            const iMax = spec.maxCurrent ?? 1.4;
            const pMax = spec.maxPower ?? 6.5;
            ratedPower = pMax;
            if (Math.abs(current) > iMax * 1.02 || powerLoss > pMax * 1.08) {
              overstressed = true;
              const stressRatio = Math.max(Math.abs(current) / iMax, powerLoss / pMax);
              st.temp += Math.min(420, stressRatio * 68) * dt;
              if (st.temp >= 155) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过流/堵转烧毁！电流 ${Math.abs(current).toFixed(2)}A、铜损发热 ${powerLoss.toFixed(1)}W 超过安全上限（${iMax}A / ${pMax}W）。建议串联 10Ω 1W 限流电阻或降低电压！`;
              }
            }
            break;
          }
          case 'regulator': {
            const vOutGnd = (pins[2] >= 0 ? lastV[pins[2]] : 0) - v1;
            const vTarget = vDiff > 1.8 ? Math.min(spec.voltage ?? 5.0, vDiff - 1.5) : 0;
            current = vDiff > 1.8 && !st.regReverseBlocked ? Math.max(0, (vTarget - vOutGnd) / 0.08) : 0;
            const quiescentLoss = vDiff > 0 ? (vDiff * vDiff) / 1200 : 0;
            powerLoss = Math.max(0, (vDiff - vOutGnd) * current) + quiescentLoss;
            displayVoltage = vOutGnd;
            displayPower = powerLoss;
            st.regVIn = Math.max(0, vDiff);
            const pMax = spec.maxPower ?? 2.5;
            const iMax = spec.maxCurrent ?? 1.5;
            const vInMax = spec.maxVoltage ?? 35;
            ratedPower = pMax;
            if (vDiff < -1.0) {
              st.health = 'burned';
              st.burnReason = `${spec.shortName} 输入电源反接烧毁（IN=${vDiff.toFixed(1)}V）！`;
            } else if (vDiff > vInMax) {
              st.health = 'burned';
              st.burnReason = `${spec.shortName} 输入过压击穿！IN=${vDiff.toFixed(1)}V 超过耐压上限 ${vInMax}V。`;
            } else if (current > iMax * 1.1 || powerLoss > pMax * 1.1) {
              overstressed = true;
              st.temp += Math.min(420, Math.max(45, (powerLoss / pMax) * 80)) * dt;
              if (st.temp >= 155) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过热烧毁！输出电流 ${current.toFixed(2)}A、压差发热 ${powerLoss.toFixed(2)}W 超过散热上限（${pMax}W）。请勿用 7805 直接驱动大电流马达！`;
              }
            }
            break;
          }
        }

        if (isFinalStep) {
          finalCompCurrent[ci] = current;
          finalCompPower[ci] = displayPower;
          finalCompVoltage[ci] = displayVoltage;
        }

        // Calibrated thermal equilibrium: rated load settles safely at ~58°C (< 72°C hot threshold)
        if (!overstressed) {
          const loadRatio = ratedPower > 1e-4 ? Math.min(1.5, powerLoss / ratedPower) : 0;
          const heatRise = loadRatio * 18.5;
          const cooling = (st.temp - 25) * 0.55;
          st.temp = Math.max(25, Math.min(500, st.temp + (heatRise - cooling) * dt));
        } else {
          const cooling = (st.temp - 25) * 0.35;
          st.temp = Math.max(25, Math.min(500, st.temp - cooling * dt));
        }
        if (st.health !== 'burned') {
          st.health = st.temp >= 72 ? 'hot' : 'ok';
        }
      }

      // 4b. Advance wire Joule heating (I²R) & short-circuit melting (> 2.8A for thin 28AWG Dupont jumper)
      for (let wi = 0; wi < wires.length; wi++) {
        const ws = wireStateList[wi];
        if (ws.health === 'burned') {
          ws.temp += (25 - ws.temp) * 0.45 * dt;
          continue;
        }
        const i = topo.wireNodes[wi * 2];
        const j = topo.wireNodes[wi * 2 + 1];
        if (i === -2 || j === -2) {
          ws.temp = Math.max(25, ws.temp - (ws.temp - 25) * 0.6 * dt);
          ws.health = ws.temp >= 72 ? 'hot' : 'ok';
          continue;
        }
        const vi = i >= 0 ? lastV[i] : 0;
        const vj = j >= 0 ? lastV[j] : 0;
        const absI = Math.abs((vi - vj) / WIRE_R);

        let heatRise = absI * absI * 11;
        if (absI > 2.8) {
          const ratio = absI / 2.8;
          heatRise += Math.min(480, ratio * ratio * 60);
        }
        const cooling = (ws.temp - 25) * 0.6;
        ws.temp = Math.max(25, Math.min(500, ws.temp + (heatRise - cooling) * dt));

        if (ws.temp >= 155) {
          ws.health = 'burned';
          ws.burnReason = `连接导线过流熔断！流经电流高达 ${absI.toFixed(2)}A（28AWG 导线安全上限 2.8A），请排查是否正负极直接短路或缺少限流电阻！`;
        } else {
          ws.health = ws.temp >= 72 ? 'hot' : 'ok';
        }
      }
    }

    // 5. Build telemetry snapshot for UI & 3D visuals (using exact pre-update final-substep currents!)
    const compTelemetry: Record<string, SimComponentTelemetry> = {};
    const wireTelemetry: Record<string, SimWireTelemetry> = {};

    for (let ci = 0; ci < components.length; ci++) {
      const comp = components[ci];
      const spec = specs[ci];
      const st = compStates[ci];
      const pins = topo.compPinNodes[ci];
      const pinVoltages: Record<string, number> = {};
      for (let pi = 0; pi < spec.pins.length; pi++) {
        const idx = pins[pi];
        pinVoltages[spec.pins[pi].id] = idx >= 0 ? lastV[idx] : 0;
      }

      const voltage = finalCompVoltage[ci];
      const current = st.health === 'burned' ? 0 : finalCompCurrent[ci];
      const power = st.health === 'burned' ? 0 : finalCompPower[ci];
      let ledBrightness = 0;
      let rgbBrightness: [number, number, number] | undefined;
      let buzzerLevel = 0;
      let buzzerFrequency: number | undefined;

      if (spec.kind === 'led' && st.health !== 'burned') {
        const iRated = spec.ratedCurrent ?? 0.02;
        ledBrightness = current > 1e-5 ? Math.min(1.25, current / iRated) : 0;
      } else if (spec.kind === 'rgb_led' && st.health !== 'burned') {
        const iRated = spec.ratedCurrent ?? 0.02;
        rgbBrightness = [
          st.rgbCurrents[0] > 1e-5 ? Math.min(1.25, st.rgbCurrents[0] / iRated) : 0,
          st.rgbCurrents[1] > 1e-5 ? Math.min(1.25, st.rgbCurrents[1] / iRated) : 0,
          st.rgbCurrents[2] > 1e-5 ? Math.min(1.25, st.rgbCurrents[2] / iRated) : 0
        ];
        ledBrightness = Math.max(rgbBrightness[0], rgbBrightness[1], rgbBrightness[2]);
      } else if (spec.kind === 'buzzer' && st.health !== 'burned' && voltage >= 4 && current > 0.002) {
        buzzerLevel = Math.min(1, voltage / 5);
      } else if (spec.kind === 'piezo' && st.signal && st.health !== 'burned') {
        const frequency = getPiezoFrequency(st.signal, this.simTime);
        buzzerLevel = getPiezoLevel(st.signal, frequency);
        if (frequency > 0) buzzerFrequency = frequency;
        // Also detect MCU tone(pin, freq) driving this piezo (across wires, closed switches, or series resistors)
        if (buzzerLevel <= 0.01 && pins.length >= 2) {
          const n0 = pins[0];
          const n1 = pins[1];
          // Guard: a directly wire-shorted piezo has 0V differential and must remain silent
          const piezoShorted =
            n0 === n1 ||
            this.findTonePathResistance(n0, n1, false, topo, components, compStates, wireStateList) >= 0;
          if (!piezoShorted) {
            for (let mi = 0; mi < components.length; mi++) {
              const ms = compStates[mi];
              const mcu = ms.mcu;
              if (!mcu || ms.health === 'burned' || mcu.powerState !== 'running' || mcu.toneCount === 0) continue;
              const mPins = topo.compPinNodes[mi];
              const mGnd = mPins[MCU_DIP16_PHYS.gnd];
              const mVcc = mPins[MCU_DIP16_PHYS.vcc];
              for (let ti = 0; ti < mcu.toneCount; ti++) {
                const tn = mcu.toneNodes[ti];
                // Guard: if tone pin itself is shorted to GND or VCC, it cannot drive unrelated rail piezos
                if (
                  this.findTonePathResistance(tn, mGnd, false, topo, components, compStates, wireStateList) >= 0 ||
                  this.findTonePathResistance(tn, mVcc, false, topo, components, compStates, wireStateList) >= 0
                ) {
                  continue;
                }
                let rDrive = this.findTonePathResistance(n0, tn, true, topo, components, compStates, wireStateList);
                let other = n1;
                if (rDrive < 0) {
                  rDrive = this.findTonePathResistance(n1, tn, true, topo, components, compStates, wireStateList);
                  other = n0;
                }
                if (rDrive < 0) continue;
                let rRet = this.findTonePathResistance(other, mGnd, true, topo, components, compStates, wireStateList);
                if (rRet < 0) {
                  rRet = this.findTonePathResistance(other, mVcc, true, topo, components, compStates, wireStateList);
                }
                if (rRet < 0) {
                  // Also support push-pull / differential return to another static MCU OUTPUT pin
                  const rt = mcu.runtime;
                  for (let gi = 0; gi < MCU_DIP16_GPIOS.length; gi++) {
                    const gNode = mPins[MCU_DIP16_GPIOS[gi].physIndex];
                    if (gNode === tn || rt.pinToneHz[gi] > 0) continue;
                    const gm = rt.pinModes[gi];
                    if (gm === MCU_PIN_MODE.OUTPUT || (gm === MCU_PIN_MODE.OUTPUT_OD && !rt.pinLevels[gi])) {
                      const cand = this.findTonePathResistance(other, gNode, true, topo, components, compStates, wireStateList);
                      if (cand >= 0) {
                        rRet = cand;
                        break;
                      }
                    }
                  }
                }
                if (rRet >= 0) {
                  const atten = 1 / (1 + (rDrive + rRet) / 1000);
                  buzzerFrequency = mcu.toneFreqs[ti];
                  buzzerLevel = Math.max(0.12, Math.min(1, (mcu.supplyV / 5) * atten));
                  break;
                }
              }
              if (buzzerLevel > 0.01) break;
            }
          }
        }
      }

      if (st.health === 'burned' && st.burnReason) {
        errors.push(st.burnReason);
      } else if (st.health === 'hot') {
        warnings.push(`${spec.shortName} 正在发烫 (${st.temp.toFixed(0)}°C)，请注意过流或超功率！`);
      }

      const mcuTelemetry =
        spec.kind === 'mcu' && st.mcu ? updateMcuTelemetry(st.mcu, st.health === 'burned') : undefined;

      compTelemetry[comp.uid] = {
        uid: comp.uid,
        voltage,
        current,
        power,
        temperature: st.temp,
        health: st.health,
        burnReason: st.burnReason,
        ledBrightness,
        rgbBrightness,
        relayClosed: spec.kind === 'relay' ? st.relayClosed && st.health !== 'burned' : undefined,
        buzzerLevel,
        buzzerFrequency,
        motorRpm: (st.motorOmega * 60) / (2 * Math.PI),
        capChargeV: st.capV,
        mcu: mcuTelemetry,
        pinVoltages
      };
    }

    for (let wi = 0; wi < wires.length; wi++) {
      const w = wires[wi];
      const ws = wireStateList[wi];
      const i = topo.wireNodes[wi * 2];
      const j = topo.wireNodes[wi * 2 + 1];
      const vi = i >= 0 ? lastV[i] : 0;
      const vj = j >= 0 ? lastV[j] : 0;
      const current = ws.health === 'burned' || i === -2 || j === -2 ? 0 : (vi - vj) / WIRE_R;

      if (ws.health === 'burned' && ws.burnReason) {
        errors.push(ws.burnReason);
      } else if (ws.health === 'hot') {
        warnings.push(`连接导线正在发烫 (${ws.temp.toFixed(0)}°C / ${Math.abs(current).toFixed(2)}A)，请排查过流或短路！`);
      }

      wireTelemetry[w.uid] = {
        uid: w.uid,
        current,
        voltage: (vi + vj) * 0.5,
        temperature: ws.temp,
        health: ws.health,
        burnReason: ws.burnReason
      };
    }

    return {
      simTime: this.simTime,
      running: true,
      components: compTelemetry,
      wires: wireTelemetry,
      warnings,
      errors
    };
  }
}
