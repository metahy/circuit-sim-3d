import { getCatalogItem, getPinWorldXZ } from './catalog';
import {
  BREADBOARD_400_HOLES,
  BREADBOARD_HOLE_MAP,
  findNearestBoardHole,
  HOLE_SNAP_RADIUS
} from './breadboard';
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
  capV: number;          // Capacitor stored voltage (V)
  motorOmega: number;    // Motor angular velocity (rad/s)
  regActive: boolean;    // Linear regulator output stage enabled
  regLoadI: number;      // Linear regulator cached output load current (A)
  temp: number;          // Component temperature (°C)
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

/** Dense Gaussian elimination with partial pivoting for Ax = b (fast for <= 180 electrical nodes) */
function solveLinearSystem(A: Float64Array[], b: Float64Array): Float64Array {
  const n = b.length;
  const x = new Float64Array(n);
  if (n === 0) return x;

  for (let col = 0; col < n; col++) {
    // Find pivot
    let maxRow = col;
    let maxVal = Math.abs(A[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(A[r][col]);
      if (v > maxVal) {
        maxVal = v;
        maxRow = r;
      }
    }

    if (maxVal < 1e-12) continue;

    // Swap rows
    if (maxRow !== col) {
      const tmpRow = A[col];
      A[col] = A[maxRow];
      A[maxRow] = tmpRow;
      const tmpB = b[col];
      b[col] = b[maxRow];
      b[maxRow] = tmpB;
    }

    const pivot = A[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = A[r][col] / pivot;
      if (Math.abs(factor) < 1e-15) continue;
      A[r][col] = 0;
      for (let c = col + 1; c < n; c++) {
        A[r][c] -= factor * A[col][c];
      }
      b[r] -= factor * b[col];
    }
  }

  // Back substitution
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r];
    for (let c = r + 1; c < n; c++) {
      sum -= A[r][c] * x[c];
    }
    const diag = A[r][r];
    x[r] = Math.abs(diag) > 1e-12 ? sum / diag : 0;
  }
  return x;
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

/** Internal persistent thermal state of each user wire */
interface WireDynamicState {
  temp: number;
  health: ComponentHealth;
  burnReason?: string;
}

export class CircuitMNASolver {
  private states = new Map<string, CompDynamicState>();
  private wireStates = new Map<string, WireDynamicState>();
  private simTime = 0;

  resetAllStates() {
    this.states.clear();
    this.wireStates.clear();
    this.simTime = 0;
  }

  repairBurnedComponents() {
    this.states.forEach((st) => {
      st.temp = 25;
      st.health = 'ok';
      st.burnReason = undefined;
      st.reverseStressSec = 0;
    });
    this.wireStates.forEach((ws) => {
      ws.temp = 25;
      ws.health = 'ok';
      ws.burnReason = undefined;
    });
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
        regLoadI: 0,
        temp: 25,
        health: 'ok',
        ledConducting: false,
        reverseStressSec: 0
      };
      this.states.set(uid, st);
    }
    return st;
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

    // Fast path when paused: zero UnionFind / 400-hole scan overhead at 60fps!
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

    const boards = components.filter((c) => getCatalogItem(c.modelId).kind === 'breadboard');
    const uf = new UnionFind();

    // 1. Register all pins and automatically merge pins plugged into breadboard holes!
    const allTerminals: string[] = [];
    for (const board of boards) {
      const seenBuses = new Set<string>();
      for (const h of BREADBOARD_400_HOLES) {
        if (!seenBuses.has(h.busId)) {
          seenBuses.add(h.busId);
          const bk = busNodeKey(board.uid, h.busId);
          uf.find(bk);
          allTerminals.push(bk);
        }
      }
    }

    for (const comp of components) {
      const spec = getCatalogItem(comp.modelId);
      if (spec.kind === 'breadboard') continue;
      for (const pin of spec.pins) {
        const pk = pinNodeKey(comp.uid, pin.id);
        uf.find(pk);
        allTerminals.push(pk);

        // Auto-plug into breadboard hole on the SAME vertical layer using unified HOLE_SNAP_RADIUS!
        const wp = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, pin.gx, pin.gz);
        const holeHit = findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, comp.y ?? 0);
        if (holeHit) {
          uf.union(pk, busNodeKey(holeHit.boardUid, holeHit.hole.busId));
        }
      }
    }

    // 2. Map unique super-nodes to integer indices (-1 = 0V Ground reference)
    // Prefer first battery negative terminal; fallback to first capacitor negative or any 2-pin part's pin[1]
    // so capacitor-discharge circuits without a battery still have a rock-solid 0V reference!
    let groundRoot: string | null = null;
    for (const comp of components) {
      const spec = getCatalogItem(comp.modelId);
      if (spec.kind === 'battery') {
        groundRoot = uf.find(pinNodeKey(comp.uid, 'neg'));
        break;
      }
    }
    if (!groundRoot) {
      for (const comp of components) {
        const spec = getCatalogItem(comp.modelId);
        if (spec.kind === 'capacitor' && spec.pins.length >= 2) {
          groundRoot = uf.find(pinNodeKey(comp.uid, spec.pins[1].id));
          break;
        }
      }
    }
    if (!groundRoot) {
      for (const comp of components) {
        const spec = getCatalogItem(comp.modelId);
        if (spec.kind !== 'breadboard' && spec.pins.length >= 2) {
          groundRoot = uf.find(pinNodeKey(comp.uid, spec.pins[1].id));
          break;
        }
      }
    }

    const rootToIdx = new Map<string, number>();
    let nextIdx = 0;
    if (groundRoot) {
      rootToIdx.set(groundRoot, -1); // -1 means 0V reference (omitted from matrix)
    }

    const getNodeIdx = (termKey: string): number => {
      const r = uf.find(termKey);
      let idx = rootToIdx.get(r);
      if (idx === undefined) {
        idx = nextIdx++;
        rootToIdx.set(r, idx);
      }
      return idx;
    };

    for (const t of allTerminals) getNodeIdx(t);
    for (const w of wires) {
      getNodeIdx(endpointNodeKey(w.from));
      getNodeIdx(endpointNodeKey(w.to));
    }

    const N = nextIdx;

    // 3. Sub-stepped MNA Transient Integration (8 substeps per frame -> dt ~ 2ms)
    const substeps = 8;
    const clampedFrameDt = Math.min(frameDt, 0.033);
    const dt = clampedFrameDt / substeps;
    let lastV: Float64Array = new Float64Array(N);

    const WIRE_R = 0.04; // Realistic small copper wire resistance (40 mΩ) -> gives exact wire current!
    const G_MIN = 1e-8;  // Tiny leak conductance to ground preventing floating-node singular matrix

    const stampConductance = (A: Float64Array[], i: number, j: number, g: number) => {
      if (i >= 0) A[i][i] += g;
      if (j >= 0) A[j][j] += g;
      if (i >= 0 && j >= 0) {
        A[i][j] -= g;
        A[j][i] -= g;
      }
    };

    const stampCurrent = (b: Float64Array, fromIdx: number, toIdx: number, amps: number) => {
      // Current flowing from `fromIdx` to `toIdx` leaves `fromIdx` (-amps) and enters `toIdx` (+amps)
      if (fromIdx >= 0) b[fromIdx] -= amps;
      if (toIdx >= 0) b[toIdx] += amps;
    };

    for (let step = 0; step < substeps; step++) {
      this.simTime += dt;

      // 2 nonlinear Newton/piecewise passes per substep for LED diode threshold convergence
      for (let iter = 0; iter < 3; iter++) {
        const A: Float64Array[] = Array.from({ length: N }, () => new Float64Array(N));
        const b = new Float64Array(N);

        for (let k = 0; k < N; k++) A[k][k] += G_MIN;

        // Stamp all user wires as low-resistance 40mΩ copper paths (or open-circuit if melted/burned!)
        const gWire = 1 / WIRE_R;
        for (const w of wires) {
          const i = getNodeIdx(endpointNodeKey(w.from));
          const j = getNodeIdx(endpointNodeKey(w.to));
          const ws = this.getWireState(w.uid);
          stampConductance(A, i, j, ws.health === 'burned' ? 1e-8 : gWire);
        }

        // Stamp all electronic components
        for (const comp of components) {
          const spec = getCatalogItem(comp.modelId);
          if (spec.kind === 'breadboard' || spec.pins.length < 2) continue;

          const st = this.getState(comp.uid);
          const n0 = getNodeIdx(pinNodeKey(comp.uid, spec.pins[0].id));
          const n1 = getNodeIdx(pinNodeKey(comp.uid, spec.pins[1].id));

          if (st.health === 'burned') {
            // Burned component behaves as open-circuit
            stampConductance(A, n0, n1, 1e-8);
            continue;
          }

          switch (spec.kind) {
            case 'battery': {
              const vNom = comp.customValue ?? spec.voltage ?? 7.4;
              const rInt = spec.internalResistance ?? 0.35;
              const g = 1 / rInt;
              // Norton equivalent: conductance g + current source vNom*g pushing from neg(n1) -> pos(n0)
              stampConductance(A, n0, n1, g);
              stampCurrent(b, n1, n0, vNom * g);
              break;
            }
            case 'switch': {
              const closed = comp.switchClosed !== false; // default closed if undefined? Actually default false or explicit
              const r = closed ? 0.03 : 1e8;
              stampConductance(A, n0, n1, 1 / r);
              break;
            }
            case 'resistor': {
              const r = Math.max(0.1, comp.customValue ?? spec.resistance ?? 220);
              stampConductance(A, n0, n1, 1 / r);
              break;
            }
            case 'capacitor': {
              const C = spec.capacitance ?? 100e-6;
              // Backward Euler companion model: G_eq = C / dt, I_eq = G_eq * V_prev (from n1 to n0)
              // Include realistic ESR (0.15Ω) to avoid numerical ringing
              const rEq = dt / C + 0.15;
              const gEq = 1 / rEq;
              stampConductance(A, n0, n1, gEq);
              stampCurrent(b, n1, n0, st.capV * gEq);
              break;
            }
            case 'led': {
              const vf = spec.forwardVoltage ?? 2.0;
              if (st.ledConducting) {
                const rd = 16; // Dynamic forward resistance
                const g = 1 / rd;
                // V_n0 - V_n1 = vf + I*rd  =>  I(n0->n1) = (V_n0 - V_n1 - vf) * g
                // Norton: conductance g + current source vf*g from n0 -> n1? Wait:
                // KCL at n0: +g*(V0 - V1) - g*vf = 0 => RHS at n0 gets +g*vf, RHS at n1 gets -g*vf!
                // Wait: stampCurrent(from=n1, to=n0, amps=vf*g) puts -amps at n1 and +amps at n0!
                // Check: V0 - V1 = vf => g*(V0 - V1) = +g*vf at n0! YES!
                stampConductance(A, n0, n1, g);
                stampCurrent(b, n1, n0, vf * g);
              } else {
                stampConductance(A, n0, n1, 1e-7);
              }
              break;
            }
            case 'motor': {
              const ra = spec.internalResistance ?? 4.5;
              const ke = 0.012; // Back-EMF constant (V / (rad/s))
              const emf = ke * st.motorOmega;
              const g = 1 / ra;
              // V0 - V1 = emf + I*ra => same Norton stamp as voltage source `emf` opposing current!
              stampConductance(A, n0, n1, g);
              stampCurrent(b, n1, n0, emf * g);
              break;
            }
            case 'regulator': {
              // 3-pin LM7805 linear regulator: pins[0]=IN, pins[1]=GND, pins[2]=OUT
              const nIn = n0;
              const nGnd = n1;
              const nOut = getNodeIdx(pinNodeKey(comp.uid, spec.pins[2].id));
              const vNom = spec.voltage ?? 5.0;
              // Quiescent input bias (~5mA) + reflected load current drawn from IN -> GND
              stampConductance(A, nIn, nGnd, 1 / 1200);
              if (st.regActive) {
                const vInPrev = (nIn >= 0 ? lastV[nIn] : 0) - (nGnd >= 0 ? lastV[nGnd] : 0);
                const vTarget = Math.min(vNom, Math.max(0, vInPrev - 1.5));
                const gOut = 1 / 0.08;
                stampConductance(A, nOut, nGnd, gOut);
                stampCurrent(b, nGnd, nOut, vTarget * gOut);
                if (st.regLoadI > 0) {
                  stampCurrent(b, nIn, nGnd, st.regLoadI);
                }
              } else {
                stampConductance(A, nOut, nGnd, 1e-6);
              }
              break;
            }
          }
        }

        lastV = solveLinearSystem(A, b);

        // Update nonlinear LED conducting state & regulator reflected input current for next pass
        let anyNonlinearChanged = false;
        for (const comp of components) {
          const spec = getCatalogItem(comp.modelId);
          const st = this.getState(comp.uid);
          if (st.health === 'burned') continue;
          if (spec.kind === 'led') {
            const n0 = getNodeIdx(pinNodeKey(comp.uid, spec.pins[0].id));
            const n1 = getNodeIdx(pinNodeKey(comp.uid, spec.pins[1].id));
            const v0 = n0 >= 0 ? lastV[n0] : 0;
            const v1 = n1 >= 0 ? lastV[n1] : 0;
            const vf = spec.forwardVoltage ?? 2.0;
            const shouldConduct = v0 - v1 > vf - 0.02;
            if (shouldConduct !== st.ledConducting) {
              st.ledConducting = shouldConduct;
              anyNonlinearChanged = true;
            }
          } else if (spec.kind === 'regulator' && spec.pins.length >= 3) {
            const nIn = getNodeIdx(pinNodeKey(comp.uid, spec.pins[0].id));
            const nGnd = getNodeIdx(pinNodeKey(comp.uid, spec.pins[1].id));
            const nOut = getNodeIdx(pinNodeKey(comp.uid, spec.pins[2].id));
            const vInGnd = (nIn >= 0 ? lastV[nIn] : 0) - (nGnd >= 0 ? lastV[nGnd] : 0);
            const vOutGnd = (nOut >= 0 ? lastV[nOut] : 0) - (nGnd >= 0 ? lastV[nGnd] : 0);
            const shouldBeActive = vInGnd > 1.8;
            if (shouldBeActive !== st.regActive) {
              st.regActive = shouldBeActive;
              if (!shouldBeActive) st.regLoadI = 0;
              anyNonlinearChanged = true;
            } else if (st.regActive) {
              const vTarget = Math.min(spec.voltage ?? 5.0, Math.max(0, vInGnd - 1.5));
              const rawLoad = Math.max(0, (vTarget - vOutGnd) / 0.08);
              const clampedLoad = Math.min((spec.maxCurrent ?? 1.5) * 1.5, rawLoad);
              if (Math.abs(clampedLoad - st.regLoadI) > 0.004) {
                st.regLoadI = clampedLoad;
                anyNonlinearChanged = true;
              }
            }
          }
        }
        if (!anyNonlinearChanged) break;
      }

      // 4. Advance dynamic states (Capacitor voltage, Motor mechanics, Thermal & Burnout!)
      for (const comp of components) {
        const spec = getCatalogItem(comp.modelId);
        if (spec.kind === 'breadboard' || spec.pins.length < 2) continue;
        const st = this.getState(comp.uid);
        const n0 = getNodeIdx(pinNodeKey(comp.uid, spec.pins[0].id));
        const n1 = getNodeIdx(pinNodeKey(comp.uid, spec.pins[1].id));
        const v0 = n0 >= 0 ? lastV[n0] : 0;
        const v1 = n1 >= 0 ? lastV[n1] : 0;
        const vDiff = v0 - v1;

        if (st.health === 'burned') {
          // Cool down slowly after burning out
          st.temp += (25 - st.temp) * 0.4 * dt;
          st.motorOmega *= Math.max(0, 1 - 6 * dt);
          continue;
        }

        let current = 0;
        let powerLoss = 0;

        switch (spec.kind) {
          case 'battery': {
            const vNom = comp.customValue ?? spec.voltage ?? 7.4;
            const rInt = spec.internalResistance ?? 0.35;
            current = (vNom - vDiff) / rInt; // positive when discharging out of BAT+
            powerLoss = current * current * rInt;
            break;
          }
          case 'switch': {
            const closed = comp.switchClosed !== false;
            current = closed ? vDiff / 0.03 : 0;
            powerLoss = closed ? current * current * 0.08 : 0;
            if (spec.maxCurrent && Math.abs(current) > spec.maxCurrent * 1.15) {
              const ratio = Math.abs(current) / spec.maxCurrent;
              st.temp += (ratio * ratio * 75) * dt;
              if (st.temp >= 145) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过流烧毁！实际电流 ${(Math.abs(current) * 1000).toFixed(0)}mA 超过额定 ${(spec.maxCurrent * 1000).toFixed(0)}mA，触点过热熔断。建议更换 6A KCD1 船型开关！`;
              }
            }
            break;
          }
          case 'resistor': {
            const r = Math.max(0.1, comp.customValue ?? spec.resistance ?? 220);
            current = vDiff / r;
            powerLoss = current * current * r;
            const pMax = spec.maxPower ?? 0.25;
            if (powerLoss > pMax * 1.1) {
              st.temp += ((powerLoss / pMax) * 95) * dt;
              if (st.temp >= 165) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 电阻超功率烧毁！实际发热 ${powerLoss.toFixed(2)}W 超过额定 ${pMax}W，建议换更大阻值或更大功率（如 1W）电阻。`;
              }
            }
            break;
          }
          case 'capacitor': {
            const C = spec.capacitance ?? 100e-6;
            const rEq = dt / C + 0.15;
            current = (vDiff - st.capV) / rEq;
            // Smoothly update capacitor stored voltage
            st.capV += (current / C) * dt;
            powerLoss = current * current * 0.15;

            // Polarity reversal / overvoltage failure check!
            if (spec.polarized && vDiff < -1.0) {
              st.reverseStressSec += dt;
              st.temp += (Math.abs(vDiff) * 55) * dt;
              if (st.temp >= 120 || st.reverseStressSec > 0.9) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 电解电容正负极接反鼓包炸毁！（承受反向电压 ${vDiff.toFixed(1)}V）。注意白色竖条一侧为负极（-），必须接低电位/GND！`;
              }
            } else if (spec.maxVoltage && Math.abs(vDiff) > spec.maxVoltage * 1.15) {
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
            const iMax = spec.maxCurrent ?? 0.035;
            if (current > iMax * 1.1) {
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
            current = (vDiff - ke * st.motorOmega) / ra;
            powerLoss = current * current * ra;

            if (comp.stalled) {
              st.motorOmega *= Math.max(0, 1 - 25 * dt);
            } else {
              const torque = kt * current - B * st.motorOmega;
              st.motorOmega += (torque / J) * dt;
            }

            const iMax = spec.maxCurrent ?? 1.4;
            if (Math.abs(current) > iMax * 1.02) {
              st.temp += (Math.abs(current) / iMax) * 65 * dt;
              if (st.temp >= 155) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过流/堵转烧毁！堵转电流达 ${Math.abs(current).toFixed(2)}A 超过上限 ${iMax}A。建议串联 10Ω 1W 限流电阻或降低电压！`;
              }
            }
            break;
          }
          case 'regulator': {
            const nOut = getNodeIdx(pinNodeKey(comp.uid, spec.pins[2].id));
            const vOutGnd = (nOut >= 0 ? lastV[nOut] : 0) - v1;
            const vTarget = vDiff > 1.8 ? Math.min(spec.voltage ?? 5.0, vDiff - 1.5) : 0;
            current = vDiff > 1.8 ? Math.max(0, (vTarget - vOutGnd) / 0.08) : 0;
            powerLoss = Math.max(0, (vDiff - vOutGnd) * current);
            const pMax = spec.maxPower ?? 2.5;
            const iMax = spec.maxCurrent ?? 1.5;
            if (current > iMax * 1.1 || powerLoss > pMax * 1.1) {
              st.temp += Math.max(45, (powerLoss / pMax) * 80) * dt;
              if (st.temp >= 155) {
                st.health = 'burned';
                st.burnReason = `${spec.shortName} 过热烧毁！输出电流 ${current.toFixed(2)}A、压差发热 ${powerLoss.toFixed(2)}W 超过散热上限（${pMax}W）。请勿用 7805 直接驱动大电流马达！`;
              }
            }
            break;
          }
        }

        // General thermal equilibrium & cooling
        const heatRise = powerLoss * 28;
        const cooling = (st.temp - 25) * 0.55;
        st.temp = Math.max(25, st.temp + (heatRise - cooling) * dt);
        if (st.health !== 'burned') {
          st.health = st.temp >= 72 ? 'hot' : 'ok';
        }
      }

      // 4b. Advance wire Joule heating (I²R) & short-circuit melting (> 2.8A for thin 28AWG Dupont jumper)
      for (const w of wires) {
        const ws = this.getWireState(w.uid);
        if (ws.health === 'burned') {
          ws.temp += (25 - ws.temp) * 0.45 * dt;
          continue;
        }
        const i = getNodeIdx(endpointNodeKey(w.from));
        const j = getNodeIdx(endpointNodeKey(w.to));
        const vi = i >= 0 ? lastV[i] : 0;
        const vj = j >= 0 ? lastV[j] : 0;
        const absI = Math.abs((vi - vj) / WIRE_R);

        // Steady-state ΔT ≈ 18.3 * I² (20mA => 25°C, 0.4A => 28°C, 1.5A stall => ~66°C, >2.8A short => melts!)
        let heatRise = absI * absI * 11;
        if (absI > 2.8) {
          const ratio = absI / 2.8;
          heatRise += Math.min(480, ratio * ratio * 60);
        }
        const cooling = (ws.temp - 25) * 0.6;
        ws.temp = Math.max(25, ws.temp + (heatRise - cooling) * dt);

        if (ws.temp >= 155) {
          ws.health = 'burned';
          ws.burnReason = `杜邦导线过流熔断！流经电流高达 ${absI.toFixed(2)}A（细杜邦线安全上限 2.8A），请排查是否正负极直接短路或缺少限流电阻！`;
        } else {
          ws.health = ws.temp >= 72 ? 'hot' : 'ok';
        }
      }
    }

    // 5. Build telemetry snapshot for UI & 3D visuals
    const compTelemetry: Record<string, SimComponentTelemetry> = {};
    const wireTelemetry: Record<string, SimWireTelemetry> = {};

    for (const comp of components) {
      const spec = getCatalogItem(comp.modelId);
      const st = this.getState(comp.uid);
      const pinVoltages: Record<string, number> = {};
      for (const p of spec.pins) {
        const idx = getNodeIdx(pinNodeKey(comp.uid, p.id));
        pinVoltages[p.id] = idx >= 0 ? lastV[idx] : 0;
      }

      let voltage = 0;
      let current = 0;
      let power = 0;
      let ledBrightness = 0;

      if (spec.pins.length >= 2) {
        const v0 = pinVoltages[spec.pins[0].id] ?? 0;
        const v1 = pinVoltages[spec.pins[1].id] ?? 0;
        voltage = v0 - v1;

        if (st.health !== 'burned') {
          if (spec.kind === 'battery') {
            const vNom = comp.customValue ?? spec.voltage ?? 7.4;
            current = (vNom - voltage) / (spec.internalResistance ?? 0.35);
            power = Math.abs(voltage * current);
          } else if (spec.kind === 'switch') {
            current = comp.switchClosed !== false ? voltage / 0.03 : 0;
            power = Math.abs(current * current * 0.03);
          } else if (spec.kind === 'resistor') {
            const r = Math.max(0.1, comp.customValue ?? spec.resistance ?? 220);
            current = voltage / r;
            power = Math.abs(voltage * current);
          } else if (spec.kind === 'capacitor') {
            const C = spec.capacitance ?? 100e-6;
            current = (voltage - st.capV) / (dt / C + 0.15);
            power = Math.abs(voltage * current);
          } else if (spec.kind === 'led') {
            const vf = spec.forwardVoltage ?? 2.0;
            const iRated = spec.ratedCurrent ?? 0.02;
            current = st.ledConducting ? Math.max(0, (voltage - vf) / 16) : 0;
            power = Math.abs(voltage * current);
            // Relative luminous flux normalized to the LED's rated operating current (allows up to 1.25x overbright before burnout)
            ledBrightness = current > 1e-5 ? Math.min(1.25, current / iRated) : 0;
          } else if (spec.kind === 'motor') {
            const ra = spec.internalResistance ?? 4.5;
            current = (voltage - 0.012 * st.motorOmega) / ra;
            power = Math.abs(voltage * current);
          } else if (spec.kind === 'regulator' && spec.pins.length >= 3) {
            const vOutGnd = (pinVoltages[spec.pins[2].id] ?? 0) - v1;
            const vTarget = voltage > 1.8 ? Math.min(spec.voltage ?? 5.0, voltage - 1.5) : 0;
            current = voltage > 1.8 ? Math.max(0, (vTarget - vOutGnd) / 0.08) : 0;
            power = Math.max(0, (voltage - vOutGnd) * current);
            voltage = vOutGnd; // Display regulated OUT voltage in the main meter!
          }
        }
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
        motorRpm: (st.motorOmega * 60) / (2 * Math.PI),
        capChargeV: st.capV,
        pinVoltages
      };
    }

    for (const w of wires) {
      const ws = this.getWireState(w.uid);
      const i = getNodeIdx(endpointNodeKey(w.from));
      const j = getNodeIdx(endpointNodeKey(w.to));
      const vi = i >= 0 ? lastV[i] : 0;
      const vj = j >= 0 ? lastV[j] : 0;
      const current = ws.health === 'burned' ? 0 : (vi - vj) / WIRE_R;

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
