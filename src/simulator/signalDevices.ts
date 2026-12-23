import type { SimPartKind } from './types';

export interface CircuitStamps {
  conductance(a: number, b: number, siemens: number): void;
  current(from: number, to: number, amps: number): void;
}

type ReadVoltage = (node: number) => number;

const OFF_G = 1e-8;
const TIMER_HIGH_DROP = 1.25;
const TIMER_HIGH_R = 10;
const TIMER_LOW_R = 18;
const TIMER_DISCHARGE_R = 12;
const COMPARATOR_OUT_R = 35;
const MOSFET_GATE_C = 1.7e-9;
const MOSFET_DIODE_VF = 0.68;
const MOSFET_DIODE_R = 0.18;
const PIEZO_LEAK_R = 5e6;
const PIEZO_DEADBAND = 0.18;

const TIMER = { gnd: 0, trig: 1, out: 2, reset: 3, cont: 4, thres: 5, disch: 6, vcc: 7 } as const;
const COMPARATORS = [[0, 1, 2], [6, 5, 4]] as const; // OUT, IN−, IN+

interface Measurements {
  voltage: number;
  current: number;
  loss: number;
}

interface TimerState extends Measurements {
  kind: 'ne555';
  powered: boolean;
  high: boolean;
  switched: boolean;
  lastTrigger: number;
  lastThreshold: number;
  stepLimit: number;
}

interface ComparatorState extends Measurements {
  kind: 'lm393';
  sinkMask: number;
}

interface MosfetState extends Measurements {
  kind: 'nmos';
  gateV: number;
  channelG: number;
  diodeOn: boolean;
}

interface PiezoState extends Measurements {
  kind: 'piezo';
  capacitance: number;
  capV: number;
  direction: -1 | 0 | 1;
  trough: number;
  crest: number;
  risingAt: number;
  period: number;
  swing: number;
}

export type SignalDeviceState = TimerState | ComparatorState | MosfetState | PiezoState;

export function createSignalDeviceState(kind: SimPartKind, capacitance?: number): SignalDeviceState | undefined {
  const measurements = { voltage: 0, current: 0, loss: 0 };
  switch (kind) {
    case 'ne555':
      return {
        ...measurements, kind, powered: false, high: false, switched: false,
        lastTrigger: NaN, lastThreshold: NaN, stepLimit: Infinity
      };
    case 'lm393':
      return { ...measurements, kind, sinkMask: 0 };
    case 'nmos':
      return { ...measurements, kind, gateV: 0, channelG: OFF_G, diodeOn: false };
    case 'piezo':
      return {
        ...measurements, kind, capacitance: capacitance ?? 13e-9, capV: 0, direction: 0,
        trough: 0, crest: 0, risingAt: -Infinity, period: 0, swing: 0
      };
  }
}

export function stampSignalDevice(state: SignalDeviceState, pins: Int32Array, dt: number, stamp: CircuitStamps): void {
  switch (state.kind) {
    case 'ne555': {
      const gnd = pins[TIMER.gnd];
      const vcc = pins[TIMER.vcc];
      const out = pins[TIMER.out];
      const cont = pins[TIMER.cont];
      stamp.conductance(vcc, gnd, 1 / 2700);
      stamp.conductance(vcc, cont, 1 / 5000);
      stamp.conductance(cont, gnd, 1 / 10000);
      stamp.conductance(pins[TIMER.reset], gnd, 1 / 20e6);
      stamp.conductance(pins[TIMER.trig], gnd, 1 / 10e6);
      stamp.conductance(pins[TIMER.thres], gnd, 1 / 10e6);
      if (state.powered && state.high) {
        stamp.conductance(vcc, out, 1 / TIMER_HIGH_R);
        stamp.current(out, vcc, TIMER_HIGH_DROP / TIMER_HIGH_R);
      } else {
        stamp.conductance(out, gnd, state.powered ? 1 / TIMER_LOW_R : OFF_G);
      }
      stamp.conductance(pins[TIMER.disch], gnd, state.powered && !state.high ? 1 / TIMER_DISCHARGE_R : OFF_G);
      break;
    }
    case 'lm393': {
      const gnd = pins[3];
      stamp.conductance(pins[7], gnd, 1 / 14000);
      for (let channel = 0; channel < COMPARATORS.length; channel++) {
        const [out, minus, plus] = COMPARATORS[channel];
        stamp.conductance(pins[out], gnd, state.sinkMask & (1 << channel) ? 1 / COMPARATOR_OUT_R : OFF_G);
        stamp.conductance(pins[minus], gnd, OFF_G);
        stamp.conductance(pins[plus], gnd, OFF_G);
      }
      break;
    }
    case 'nmos': {
      const gate = pins[0];
      const drain = pins[1];
      const source = pins[2];
      const capG = MOSFET_GATE_C / dt;
      stamp.conductance(gate, source, capG + OFF_G);
      stamp.current(source, gate, state.gateV * capG);
      stamp.conductance(drain, source, state.channelG);
      if (state.diodeOn) {
        stamp.conductance(source, drain, 1 / MOSFET_DIODE_R);
        stamp.current(drain, source, MOSFET_DIODE_VF / MOSFET_DIODE_R);
      }
      break;
    }
    case 'piezo': {
      const capG = state.capacitance / dt;
      stamp.conductance(pins[0], pins[1], capG + 1 / PIEZO_LEAK_R);
      stamp.current(pins[1], pins[0], state.capV * capG);
      break;
    }
  }
}

export function convergeSignalDevice(state: SignalDeviceState, pins: Int32Array, read: ReadVoltage): boolean {
  switch (state.kind) {
    case 'ne555': {
      const gnd = read(pins[TIMER.gnd]);
      const supply = read(pins[TIMER.vcc]) - gnd;
      const powered = supply >= 4.5 && supply <= 16;
      const reset = read(pins[TIMER.reset]) - gnd < 0.7;
      const control = read(pins[TIMER.cont]) - gnd;
      let high = state.high;
      if (!powered || reset) high = false;
      else if (!state.switched) {
        if (read(pins[TIMER.trig]) - gnd < control * 0.5) high = true;
        else if (read(pins[TIMER.thres]) - gnd > control) high = false;
      }
      const changed = powered !== state.powered || high !== state.high;
      if (high !== state.high) state.switched = true;
      state.powered = powered;
      state.high = high;
      return changed;
    }
    case 'lm393': {
      const gnd = read(pins[3]);
      const supply = read(pins[7]) - gnd;
      let nextMask = 0;
      if (supply >= 2 && supply <= 36) {
        for (let channel = 0; channel < COMPARATORS.length; channel++) {
          const [, minus, plus] = COMPARATORS[channel];
          const vMinus = read(pins[minus]) - gnd;
          const vPlus = read(pins[plus]) - gnd;
          if (Math.min(vMinus, vPlus) < -0.02 || Math.min(vMinus, vPlus) > supply - 1.5) continue;
          const wasSinking = (state.sinkMask & (1 << channel)) !== 0;
          if (vMinus - vPlus > (wasSinking ? -0.0005 : 0.0005)) nextMask |= 1 << channel;
        }
      }
      const changed = nextMask !== state.sinkMask;
      state.sinkMask = nextMask;
      return changed;
    }
    case 'nmos': {
      const source = read(pins[2]);
      const vgs = read(pins[0]) - source;
      const vds = read(pins[1]) - source;
      // Smooth switch approximation: a threshold rating is not the low-RDS(on) gate voltage.
      const channelG = vgs <= 1 ? OFF_G : Math.min(1 / 0.022, 10 ** (-3 + 1.61 * (vgs - 1.6)));
      const diodeOn = vds < -MOSFET_DIODE_VF;
      const changed = diodeOn !== state.diodeOn ||
        Math.abs(state.channelG - channelG) > Math.max(1e-8, channelG * 0.005);
      state.channelG = channelG;
      state.diodeOn = diodeOn;
      return changed;
    }
    case 'piezo':
      return false;
  }
}

function measurePiezoCycle(state: PiezoState, volts: number, now: number): void {
  if (state.direction <= 0 && volts - state.trough >= PIEZO_DEADBAND) {
    const period = now - state.risingAt;
    const swing = state.crest - state.trough;
    if (state.direction === -1 && swing >= PIEZO_DEADBAND && period >= 1 / 14000 && period <= 1 / 30) {
      state.period = state.period > 0 ? state.period * 0.75 + period * 0.25 : period;
      state.swing = swing;
    } else {
      state.period = 0;
    }
    state.risingAt = now;
    state.crest = volts;
    state.direction = 1;
  } else if (state.direction >= 0 && state.crest - volts >= PIEZO_DEADBAND) {
    state.trough = volts;
    state.direction = -1;
  } else if (state.direction === 1) {
    state.crest = Math.max(state.crest, volts);
  } else {
    state.trough = Math.min(state.trough, volts);
  }
}

export function advanceSignalDevice(
  state: SignalDeviceState, pins: Int32Array, dt: number, time: number, read: ReadVoltage
): void {
  switch (state.kind) {
    case 'ne555': {
      const gnd = read(pins[TIMER.gnd]);
      const supply = read(pins[TIMER.vcc]) - gnd;
      const out = read(pins[TIMER.out]) - gnd;
      const cont = read(pins[TIMER.cont]) - gnd;
      const trig = read(pins[TIMER.trig]) - gnd;
      const thres = read(pins[TIMER.thres]) - gnd;
      const swing = Math.max(Math.abs(trig - state.lastTrigger), Math.abs(thres - state.lastThreshold));
      if (state.powered && read(pins[TIMER.reset]) - gnd >= 0.7 && swing > 1e-4) {
        // Refine only when the timing inputs move appreciably during a sample.
        state.stepLimit = Math.min(state.stepLimit, dt * Math.max(0.05, cont * 0.035) / swing);
      }
      state.lastTrigger = state.powered ? trig : NaN;
      state.lastThreshold = state.powered ? thres : NaN;
      const dischargeV = read(pins[TIMER.disch]) - gnd;
      state.voltage = out;
      state.current = state.powered
        ? state.high ? (supply - TIMER_HIGH_DROP - out) / TIMER_HIGH_R : -out / TIMER_LOW_R
        : 0;
      state.loss = supply ** 2 / 2700 + (supply - cont) ** 2 / 5000 + cont ** 2 / 10000;
      if (state.powered) state.loss += state.high
        ? Math.abs(state.current * (supply - out))
        : out ** 2 / TIMER_LOW_R + dischargeV ** 2 / TIMER_DISCHARGE_R;
      state.switched = false;
      break;
    }
    case 'lm393': {
      const gnd = read(pins[3]);
      state.voltage = read(pins[0]) - gnd;
      state.current = state.sinkMask & 1 ? -state.voltage / COMPARATOR_OUT_R : 0;
      const out2 = read(pins[6]) - gnd;
      state.loss = (read(pins[7]) - gnd) ** 2 / 14000
        + (state.sinkMask & 1 ? state.voltage ** 2 / COMPARATOR_OUT_R : 0)
        + (state.sinkMask & 2 ? out2 ** 2 / COMPARATOR_OUT_R : 0);
      break;
    }
    case 'nmos': {
      const source = read(pins[2]);
      state.gateV = read(pins[0]) - source;
      state.voltage = read(pins[1]) - source;
      const diodeI = state.diodeOn ? Math.max(0, (-state.voltage - MOSFET_DIODE_VF) / MOSFET_DIODE_R) : 0;
      state.current = state.voltage * state.channelG - diodeI;
      state.loss = Math.abs(state.voltage * state.current);
      break;
    }
    case 'piezo':
      state.voltage = read(pins[0]) - read(pins[1]);
      state.current = state.voltage / PIEZO_LEAK_R + (state.voltage - state.capV) * state.capacitance / dt;
      state.capV = state.voltage;
      state.loss = state.voltage ** 2 / PIEZO_LEAK_R;
      measurePiezoCycle(state, state.voltage, time);
      break;
  }
}

export function getPiezoFrequency(state: SignalDeviceState, now: number): number {
  if (state.kind !== 'piezo' || state.period <= 0 || now - state.risingAt > Math.max(0.025, state.period * 2.5)) return 0;
  return 1 / state.period;
}

export function getPiezoLevel(state: SignalDeviceState, frequency: number): number {
  if (state.kind !== 'piezo' || frequency <= 0) return 0;
  const resonant = 1 / (1 + ((frequency - 4000) / 1750) ** 2);
  return Math.min(1, state.swing / 5) * (0.38 + 0.62 * resonant);
}
