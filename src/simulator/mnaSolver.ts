import { getCatalogItem, getPinWorldXZ } from './catalog';
import { BREADBOARD_HOLE_MAP, findNearestBoardHole, HOLE_SNAP_RADIUS } from './breadboard';
import {
  ComponentHealth,
  SimComponentInstance,
  SimComponentTelemetry,
  SimFrameResult,
  SimWireInstance,
  SimWireTelemetry,
  WireEndpoint
} from './types';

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

function endpointNodeKey(ep: WireEndpoint): string {
  if (ep.type === 'pin') return pinNodeKey(ep.compUid, ep.pinId);
  const def = BREADBOARD_HOLE_MAP.get(ep.holeId);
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
  key: string;
  nodeCount: number;
  /** Node index per component pin (compIndex -> Int32Array of length spec.pins.length, -1 = 0V GND) */
  compPinNodes: Int32Array[];
  /** Node indices per wire: [from0, to0, from1, to1, ...]; -2 marks a dangling/invalid endpoint */
  wireNodes: Int32Array;
}

const SW_CLOSED_R = 0.03;
const WIRE_R = 0.04; // Realistic 40mΩ copper jumper resistance -> exact wire current!
const G_MIN = 1e-8;  // Tiny leak conductance preventing singular matrices on floating nodes

export class CircuitMNASolver {
  private states = new Map<string, CompDynamicState>();
  private wireStates = new Map<string, WireDynamicState>();
  private simTime = 0;

  // Cached topology + reusable flat linear-algebra buffers
  private compiledTopo: CompiledTopology | null = null;
  private matA = new Float64Array(0);
  private vecB = new Float64Array(0);
  private lastV = new Float64Array(0);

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
    });
    this.wireStates.forEach((ws) => {
      ws.temp = 25;
      ws.health = 'ok';
      ws.burnReason = undefined;
    });
    this.lastV.fill(0);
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
        reverseStressSec: 0
      };
      this.states.set(uid, st);
    }
    return st;
  }

  private computeTopologyKey(components: SimComponentInstance[], wires: SimWireInstance[]): string {
    const parts: string[] = [];
    for (const c of components) {
      parts.push(`${c.uid}@${c.modelId}:${c.x.toFixed(3)},${(c.y ?? 0).toFixed(3)},${c.z.toFixed(3)},${c.rotQuarter}`);
    }
    parts.push('|');
    for (const w of wires) {
      const f = w.from.type === 'pin' ? `p:${w.from.compUid}:${w.from.pinId}` : `h:${w.from.boardUid}:${w.from.holeId}`;
      const t = w.to.type === 'pin' ? `p:${w.to.compUid}:${w.to.pinId}` : `h:${w.to.boardUid}:${w.to.holeId}`;
      parts.push(`${w.uid}=${f}->${t}`);
    }
    return parts.join(';');
  }

  private compileTopology(components: SimComponentInstance[], wires: SimWireInstance[]): CompiledTopology {
    const key = this.computeTopologyKey(components, wires);
    if (this.compiledTopo && this.compiledTopo.key === key) {
      return this.compiledTopo;
    }

    const boards = components.filter((c) => getCatalogItem(c.modelId).kind === 'breadboard');
    const compUidSet = new Set(components.map((c) => c.uid));
    const boardUidSet = new Set(boards.map((b) => b.uid));

    const uf = new UnionFind();
    const islandUf = new UnionFind();

    // 1. Register ONLY active component pins & breadboard buses actually touched by a pin or wire!
    // (Eliminates 64 empty bus nodes per breadboard from the O(N^3) MNA matrix!)
    const activeTerminals: string[] = [];

    for (const comp of components) {
      const spec = getCatalogItem(comp.modelId);
      if (spec.kind === 'breadboard' || spec.pins.length === 0) continue;
      let firstPk: string | null = null;
      for (const pin of spec.pins) {
        const pk = pinNodeKey(comp.uid, pin.id);
        uf.find(pk);
        islandUf.find(pk);
        activeTerminals.push(pk);
        if (firstPk) islandUf.union(firstPk, pk);
        else firstPk = pk;

        // Auto-plug into breadboard hole on the SAME vertical layer using O(1) grid lookup
        const wp = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, pin.gx, pin.gz);
        const holeHit = findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, comp.y ?? 0);
        if (holeHit) {
          const bk = busNodeKey(holeHit.boardUid, holeHit.hole.busId);
          uf.union(pk, bk);
          islandUf.union(pk, bk);
        }
      }
    }

    const isValidEndpoint = (ep: WireEndpoint): boolean => {
      if (ep.type === 'pin') return compUidSet.has(ep.compUid);
      return boardUidSet.has(ep.boardUid) && BREADBOARD_HOLE_MAP.has(ep.holeId);
    };

    for (const w of wires) {
      if (!isValidEndpoint(w.from) || !isValidEndpoint(w.to)) continue;
      const fk = endpointNodeKey(w.from);
      const tk = endpointNodeKey(w.to);
      uf.find(fk);
      uf.find(tk);
      islandUf.union(fk, tk);
      activeTerminals.push(fk, tk);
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

    let nextIdx = 0;
    const getNodeIdx = (termKey: string): number => {
      const r = uf.find(termKey);
      let idx = rootToIdx.get(r);
      if (idx === undefined) {
        idx = nextIdx++;
        rootToIdx.set(r, idx);
      }
      return idx;
    };

    for (const t of activeTerminals) getNodeIdx(t);

    const compPinNodes: Int32Array[] = components.map((comp) => {
      const spec = getCatalogItem(comp.modelId);
      if (spec.kind === 'breadboard' || spec.pins.length === 0) return new Int32Array(0);
      const arr = new Int32Array(spec.pins.length);
      for (let i = 0; i < spec.pins.length; i++) {
        arr[i] = getNodeIdx(pinNodeKey(comp.uid, spec.pins[i].id));
      }
      return arr;
    });

    const wireNodes = new Int32Array(wires.length * 2);
    for (let wi = 0; wi < wires.length; wi++) {
      const w = wires[wi];
      if (!isValidEndpoint(w.from) || !isValidEndpoint(w.to)) {
        wireNodes[wi * 2] = -2;
        wireNodes[wi * 2 + 1] = -2;
      } else {
        wireNodes[wi * 2] = getNodeIdx(endpointNodeKey(w.from));
        wireNodes[wi * 2 + 1] = getNodeIdx(endpointNodeKey(w.to));
      }
    }

    const topo: CompiledTopology = { key, nodeCount: nextIdx, compPinNodes, wireNodes };
    this.compiledTopo = topo;

    // Resize reusable flat buffers if needed & reset warm-start vector on topology change
    const N = topo.nodeCount;
    if (this.matA.length < N * N) this.matA = new Float64Array(N * N);
    if (this.vecB.length < N) this.vecB = new Float64Array(N);
    if (this.lastV.length !== N) this.lastV = new Float64Array(N);
    else this.lastV.fill(0);

    return topo;
  }

  /** Advance physics & circuit MNA equations by real frame dt (sub-stepped for numerical stability) */
  step(
    frameDt: number,
    running: boolean,
    components: SimComponentInstance[],
    wires: SimWireInstance[]
  ): SimFrameResult {
    // Prune deleted components & wires
    const aliveIds = new Set(components.map((c) => c.uid));
    for (const k of Array.from(this.states.keys())) {
      if (!aliveIds.has(k)) this.states.delete(k);
    }
    const aliveWireIds = new Set(wires.map((w) => w.uid));
    for (const k of Array.from(this.wireStates.keys())) {
      if (!aliveWireIds.has(k)) this.wireStates.delete(k);
    }

    const warnings: string[] = [];
    const errors: string[] = [];

    // Fast path when paused: zero UnionFind / MNA overhead at 60fps
    if (!running) {
      const compOut: Record<string, SimComponentTelemetry> = {};
      const wireOut: Record<string, SimWireTelemetry> = {};
      for (const comp of components) {
        const st = this.getState(comp.uid);
        const spec = getCatalogItem(comp.modelId);
        const pinVoltages: Record<string, number> = {};
        spec.pins.forEach((p) => (pinVoltages[p.id] = 0));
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

    const topo = this.compileTopology(components, wires);
    const N = topo.nodeCount;
    const A = this.matA;
    const b = this.vecB;
    const lastV = this.lastV;

    // 3. Sub-stepped MNA Transient Integration (8 substeps per frame -> dt ~ 2ms)
    const substeps = 8;
    const clampedFrameDt = Math.min(frameDt, 0.033);
    const dt = clampedFrameDt / substeps;
    const gWire = 1 / WIRE_R;

    const stampConductance = (i: number, j: number, g: number) => {
      if (i >= 0) A[i * N + i] += g;
      if (j >= 0) A[j * N + j] += g;
      if (i >= 0 && j >= 0) {
        A[i * N + j] -= g;
        A[j * N + i] -= g;
      }
    };

    const stampCurrent = (fromIdx: number, toIdx: number, amps: number) => {
      if (fromIdx >= 0) b[fromIdx] -= amps;
      if (toIdx >= 0) b[toIdx] += amps;
    };

    // Capture exact final-substep pre-integration currents/powers for telemetry (avoids post-update capV/omega distortion!)
    const finalCompCurrent = new Float64Array(components.length);
    const finalCompPower = new Float64Array(components.length);
    const finalCompVoltage = new Float64Array(components.length);

    const specs = components.map((c) => getCatalogItem(c.modelId));
    const compStates = components.map((c) => this.getState(c.uid));
    const wireStateList = wires.map((w) => this.getWireState(w.uid));

    for (let stepIdx = 0; stepIdx < substeps; stepIdx++) {
      this.simTime += dt;
      const isFinalStep = stepIdx === substeps - 1;

      // Nonlinear piecewise passes (up to 6 for series LEDs + LM7805; resistive circuits exit on iter 0!)
      for (let iter = 0; iter < 6; iter++) {
        A.fill(0, 0, N * N);
        b.fill(0, 0, N);
        for (let k = 0; k < N; k++) A[k * N + k] += G_MIN;

        // Stamp all valid user wires
        for (let wi = 0; wi < wires.length; wi++) {
          const i = topo.wireNodes[wi * 2];
          const j = topo.wireNodes[wi * 2 + 1];
          if (i === -2 || j === -2) continue;
          stampConductance(i, j, wireStateList[wi].health === 'burned' ? 1e-8 : gWire);
        }

        // Stamp all electronic components
        for (let ci = 0; ci < components.length; ci++) {
          const comp = components[ci];
          const spec = specs[ci];
          const pins = topo.compPinNodes[ci];
          if (spec.kind === 'breadboard' || pins.length < 2) continue;

          const st = compStates[ci];
          const n0 = pins[0];
          const n1 = pins[1];

          if (st.health === 'burned') {
            stampConductance(n0, n1, 1e-8);
            if ((spec.kind === 'regulator' || spec.kind === 'potentiometer') && pins.length >= 3) {
              stampConductance(pins[2], n1, 1e-8);
            }
            continue;
          }

          switch (spec.kind) {
            case 'battery': {
              const vNom = sanitizeCustomValue(comp.customValue, spec.voltage ?? 7.4, 0.1, 48);
              const rInt = spec.internalResistance ?? 0.35;
              const g = 1 / rInt;
              stampConductance(n0, n1, g);
              stampCurrent(n1, n0, vNom * g);
              break;
            }
            case 'switch': {
              const closed = comp.switchClosed !== false;
              const r = closed ? SW_CLOSED_R : 1e8;
              stampConductance(n0, n1, 1 / r);
              break;
            }
            case 'button': {
              // Momentary normally-open tactile button: only conducts when explicitly pressed!
              const closed = comp.switchClosed === true;
              const r = closed ? SW_CLOSED_R : 1e8;
              stampConductance(n0, n1, 1 / r);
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

        // Update nonlinear LED conducting state & regulator operating mode
        let anyNonlinearChanged = false;
        for (let ci = 0; ci < components.length; ci++) {
          const spec = specs[ci];
          const st = compStates[ci];
          if (st.health === 'burned') continue;
          const pins = topo.compPinNodes[ci];

          if ((spec.kind === 'led' || spec.kind === 'diode' || spec.kind === 'buzzer') && pins.length >= 2) {
            const v0 = pins[0] >= 0 ? lastV[pins[0]] : 0;
            const v1 = pins[1] >= 0 ? lastV[pins[1]] : 0;
            const vf = spec.forwardVoltage ?? (spec.kind === 'diode' ? 0.7 : spec.kind === 'buzzer' ? 1.8 : 2.0);
            // Strict forward-current check: when conducting, turn OFF as soon as v0 - v1 <= vf (no reverse pumping!)
            const shouldConduct = v0 - v1 > vf + 1e-4;
            if (shouldConduct !== st.ledConducting) {
              st.ledConducting = shouldConduct;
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

      // 4. Advance dynamic states (Capacitor voltage, Motor mechanics, Thermal & Burnout!)
      for (let ci = 0; ci < components.length; ci++) {
        const comp = components[ci];
        const spec = specs[ci];
        const pins = topo.compPinNodes[ci];
        if (spec.kind === 'breadboard' || pins.length < 2) continue;

        const st = compStates[ci];
        const v0 = pins[0] >= 0 ? lastV[pins[0]] : 0;
        const v1 = pins[1] >= 0 ? lastV[pins[1]] : 0;
        const vDiff = v0 - v1;

        if (st.health === 'burned') {
          st.temp += (25 - st.temp) * 0.4 * dt;
          st.motorOmega *= Math.max(0, 1 - 6 * dt);
          if (isFinalStep) {
            finalCompVoltage[ci] = spec.kind === 'regulator' && pins.length >= 3 ? (pins[2] >= 0 ? lastV[pins[2]] : 0) - v1 : vDiff;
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
            const closed = spec.kind === 'button' ? comp.switchClosed === true : comp.switchClosed !== false;
            current = closed ? vDiff / SW_CLOSED_R : 0;
            powerLoss = closed ? current * current * SW_CLOSED_R : 0;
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
            powerLoss = Math.max(0, (vDiff - vOutGnd) * current);
            displayVoltage = vOutGnd;
            displayPower = powerLoss;
            st.regVIn = Math.max(0, vDiff);
            const pMax = spec.maxPower ?? 2.5;
            const iMax = spec.maxCurrent ?? 1.5;
            ratedPower = pMax;
            if (current > iMax * 1.1 || powerLoss > pMax * 1.1) {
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
        if (i === -2 || j === -2) continue;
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
          ws.burnReason = `杜邦导线过流熔断！流经电流高达 ${absI.toFixed(2)}A（细杜邦线安全上限 2.8A），请排查是否正负极直接短路或缺少限流电阻！`;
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
      let buzzerLevel = 0;

      if (spec.kind === 'led' && st.health !== 'burned') {
        const iRated = spec.ratedCurrent ?? 0.02;
        ledBrightness = current > 1e-5 ? Math.min(1.25, current / iRated) : 0;
      } else if (spec.kind === 'buzzer' && st.health !== 'burned' && st.ledConducting && current > 0.002) {
        const vf = spec.forwardVoltage ?? 1.8;
        buzzerLevel = Math.min(1, Math.max(0.15, (voltage - vf) / 3.2));
      }

      if (st.health === 'burned' && st.burnReason) {
        errors.push(st.burnReason);
      } else if (st.health === 'hot') {
        warnings.push(`${spec.shortName} 正在发烫 (${st.temp.toFixed(0)}°C)，请注意过流或超功率！`);
      }

      compTelemetry[comp.uid] = {
        uid: comp.uid,
        voltage,
        current,
        power,
        temperature: st.temp,
        health: st.health,
        burnReason: st.burnReason,
        ledBrightness,
        buzzerLevel,
        motorRpm: (st.motorOmega * 60) / (2 * Math.PI),
        capChargeV: st.capV,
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
        warnings.push(`杜邦导线正在发烫 (${ws.temp.toFixed(0)}°C / ${Math.abs(current).toFixed(2)}A)，请排查过流或短路！`);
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
