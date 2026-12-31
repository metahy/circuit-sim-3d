import type { CircuitStamps } from './signalDevices';
import type { McuComponentTelemetry, McuPinModeCode, McuPinTelemetry, McuPowerState } from './types';
import {
  DEFAULT_MCU_CODE,
  MCU_DIP16_GPIOS,
  MCU_DIP16_PHYS,
  MCU_PIN_MODE,
  McuRuntime,
  type McuCompileSuccess
} from './mcuEngine';

export type { McuPowerState };

type ReadVoltage = (node: number) => number;

const OFF_G = 1e-7;
const CORE_RUN_R = 625;       // ~8mA active core current at 5V
const CORE_IDLE_R = 25_000;   // ~0.2mA standby / reset leakage
const RST_PULLUP_R = 47_000;  // Internal RST pull-up so floating RST runs normally
const PULLUP_R = 35_000;      // Internal INPUT_PULLUP resistor
const GPIO_OH_R = 25;         // High-side PMOS output resistance (5V short -> 200mA -> trips overcurrent!)
const GPIO_OL_R = 22;         // Low-side NMOS output resistance
const GPIO_PWM_R = 24;        // Equivalent output resistance for averaged PWM/tone Thevenin driver
const ESD_CLAMP_R = 30;       // Protection diode series resistance above VCC+0.55V / below GND-0.55V
const ESD_CLAMP_VF = 0.55;    // Turn-off at VF-1e-5 so clamp NEVER reverse-sources or latches ON

export const MCU_V_POR = 2.7;      // Power-on release threshold (V)
export const MCU_V_BOR = 2.4;      // Brown-out reset threshold (V) — 0.3V hysteresis
export const MCU_V_MAX = 5.8;      // Absolute max VCC before overvoltage breakdown (V)
export const MCU_PIN_IMAX = 0.04;  // Rated per-pin source/sink current (40mA)
export const MCU_TOT_IMAX = 0.15;  // Rated package total I/O current (150mA)
export const MCU_P_MAX = 0.55;     // Rated DIP-16 package dissipation (W)

const DRV_HIZ = 0;
const DRV_PULLUP = 1;
const DRV_HIGH = 2;
const DRV_LOW = 3;
const DRV_THEVENIN = 4;

/** Zero-allocation numeric GPIO driver stage resolver for the 60Hz MNA hot path. */
function resolveGpioDriverKind(runtime: McuRuntime, i: number, running: boolean): number {
  if (!running) return DRV_HIZ;
  const mode = runtime.pinModes[i] as McuPinModeCode;
  if (mode === MCU_PIN_MODE.OUTPUT) {
    if (runtime.pinToneHz[i] > 0 || runtime.pinPwm[i] >= 0) return DRV_THEVENIN;
    return runtime.pinLevels[i] ? DRV_HIGH : DRV_LOW;
  }
  if (mode === MCU_PIN_MODE.OUTPUT_OD) {
    return runtime.pinLevels[i] ? DRV_HIZ : DRV_LOW;
  }
  if (mode === MCU_PIN_MODE.INPUT_PULLUP) return DRV_PULLUP;
  return DRV_HIZ;
}

function getGpioTheveninDuty(runtime: McuRuntime, i: number): number {
  if (runtime.pinToneHz[i] > 0) return 0.5;
  const pwm = runtime.pinPwm[i];
  return pwm < 0.001 ? 0.001 : pwm > 0.999 ? 0.999 : pwm;
}

export interface McuStepStress {
  overstressed: boolean;
  heatRate: number;
  instantBurnReason?: string;
  thermalBurnReason?: string;
}

export interface McuDeviceState {
  runtime: McuRuntime;
  powerState: McuPowerState;
  /** Per-substep transition latch preventing POR/BOR oscillation on high-impedance rails */
  powerSwitched: boolean;
  syncedCode: string;
  syncedRev: number;
  /** Per-GPIO ESD clamp state: 0 = off, 1 = clamped to VCC, -1 = clamped to GND */
  clampState: Int8Array;
  gpioVoltages: Float64Array;
  gpioCurrents: Float64Array;
  /** Warm-started supply voltage & reflected PWM/tone load sourcing current (for zero-shoot-through KCL) */
  supplyV: number;
  gndV: number;
  reflectedPwmI: number;
  totalCurrent: number;
  powerLoss: number;
  hotPinLabel?: string;
  maxPinCurrent: number;
  maxClampCurrent: number;
  /** Pre-allocated active tone pin nodes & frequencies (0 GC churn, read by mnaSolver for piezo audio!) */
  toneNodes: Int32Array;
  toneFreqs: Float32Array;
  toneCount: number;
  /** Pre-allocated stress & telemetry snapshots mutated in-place (zero 60Hz GC allocations) */
  stepStress: McuStepStress;
  telemetry: McuComponentTelemetry;
}

export function createMcuDeviceState(
  code = DEFAULT_MCU_CODE,
  rev = 0,
  precompiled?: McuCompileSuccess['factory']
): McuDeviceState {
  const runtime = new McuRuntime(code, precompiled);
  const pins: McuPinTelemetry[] = MCU_DIP16_GPIOS.map((g) => ({
    id: g.pinId,
    label: g.label,
    mode: 0,
    level: 0,
    pwm: -1,
    voltage: 0,
    current: 0
  }));
  return {
    runtime,
    powerState: 'off',
    powerSwitched: false,
    syncedCode: code,
    syncedRev: rev,
    clampState: new Int8Array(MCU_DIP16_GPIOS.length),
    gpioVoltages: new Float64Array(MCU_DIP16_GPIOS.length),
    gpioCurrents: new Float64Array(MCU_DIP16_GPIOS.length),
    supplyV: 0,
    gndV: 0,
    reflectedPwmI: 0,
    totalCurrent: 0,
    powerLoss: 0,
    maxPinCurrent: 0,
    maxClampCurrent: 0,
    toneNodes: new Int32Array(MCU_DIP16_GPIOS.length),
    toneFreqs: new Float32Array(MCU_DIP16_GPIOS.length),
    toneCount: 0,
    stepStress: { overstressed: false, heatRate: 0 },
    telemetry: {
      powerState: 'off',
      supplyV: 0,
      totalCurrent: 0,
      resetCount: runtime.resetCount,
      brownoutCount: runtime.brownoutCount,
      runtimeError: runtime.runtimeError,
      serialSeq: runtime.serialSeq,
      serialLog: runtime.serialLog,
      pins
    }
  };
}

/** Reset persistent electrical & runtime state cleanly (used by resetMcu & repairBurnedComponents). */
export function resetMcuDevice(state: McuDeviceState, simTimeMs: number, resetPower = false): void {
  if (resetPower) state.powerState = 'off';
  state.powerSwitched = false;
  state.clampState.fill(0);
  state.gpioVoltages.fill(0);
  state.gpioCurrents.fill(0);
  state.supplyV = 0;
  state.gndV = 0;
  state.reflectedPwmI = 0;
  state.totalCurrent = 0;
  state.powerLoss = 0;
  state.hotPinLabel = undefined;
  state.maxPinCurrent = 0;
  state.maxClampCurrent = 0;
  state.toneCount = 0;
  state.runtime.hardReset(simTimeMs, false, !resetPower);
}

/** Refresh live pin & rail voltages while burned so telemetry never shows stale pre-burn readings. */
export function updateBurnedMcuVoltages(state: McuDeviceState, pins: Int32Array, read: ReadVoltage): void {
  const vGnd = read(pins[MCU_DIP16_PHYS.gnd]);
  const vVcc = read(pins[MCU_DIP16_PHYS.vcc]);
  state.gndV = vGnd;
  state.supplyV = vVcc - vGnd;
  state.powerState = 'burned';
  state.reflectedPwmI = 0;
  state.totalCurrent = 0;
  state.powerLoss = 0;
  state.toneCount = 0;
  for (let i = 0; i < MCU_DIP16_GPIOS.length; i++) {
    state.gpioVoltages[i] = read(pins[MCU_DIP16_GPIOS[i].physIndex]);
    state.gpioCurrents[i] = 0;
  }
}

/** Sync newly flashed firmware from `SimComponentInstance` into the solver's persistent MCU state. */
export function syncMcuFirmware(
  state: McuDeviceState,
  code: string | undefined,
  rev: number | undefined,
  precompiled?: McuCompileSuccess['factory']
): void {
  const nextCode = code ?? DEFAULT_MCU_CODE;
  const nextRev = rev ?? 0;
  if (nextRev === state.syncedRev && nextCode === state.syncedCode) return;
  state.syncedCode = nextCode;
  state.syncedRev = nextRev;
  state.reflectedPwmI = 0;
  state.toneCount = 0;
  state.runtime.flash(nextCode, precompiled);
}

/** Update the pre-allocated telemetry object in-place (zero per-frame heap allocations). */
export function updateMcuTelemetry(
  state: McuDeviceState,
  burned: boolean,
  paused = false
): McuComponentTelemetry {
  const t = state.telemetry;
  const rt = state.runtime;
  t.powerState = burned ? 'burned' : state.powerState;
  t.supplyV = paused ? 0 : state.supplyV;
  t.totalCurrent = burned || paused ? 0 : state.totalCurrent;
  t.resetCount = rt.resetCount;
  t.brownoutCount = rt.brownoutCount;
  t.runtimeError = rt.runtimeError;
  t.serialSeq = rt.serialSeq;
  t.serialLog = rt.serialLog;
  for (let i = 0; i < MCU_DIP16_GPIOS.length; i++) {
    const p = t.pins[i];
    p.mode = rt.pinModes[i] as McuPinModeCode;
    p.level = rt.pinLevels[i];
    p.pwm = rt.pinPwm[i];
    p.voltage = paused ? 0 : state.gpioVoltages[i] - state.gndV;
    p.current = burned || paused ? 0 : state.gpioCurrents[i];
  }
  return t;
}

/** Stamp MCU core supply, RST pull-up, all 13 GPIO stages (zero-shoot-through PWM!), and ESD clamps. */
export function stampMcuDevice(
  state: McuDeviceState,
  pins: Int32Array,
  stamp: CircuitStamps
): void {
  const nVcc = pins[MCU_DIP16_PHYS.vcc];
  const nGnd = pins[MCU_DIP16_PHYS.gnd];
  const nRst = pins[MCU_DIP16_PHYS.rst];
  const running = state.powerState === 'running';
  const vSupWarm = Math.max(0, state.supplyV);

  // Core quiescent draw + internal RST weak pull-up
  stamp.conductance(nVcc, nGnd, running ? 1 / CORE_RUN_R : 1 / CORE_IDLE_R);
  stamp.conductance(nVcc, nRst, 1 / RST_PULLUP_R);
  stamp.conductance(nRst, nGnd, OFF_G);

  // Reflect real external PWM/tone sourcing load current onto VCC->GND (preserves KCL with ZERO floating shoot-through!)
  if (running && state.reflectedPwmI > 1e-5 && vSupWarm > 0.5) {
    stamp.conductance(nVcc, nGnd, state.reflectedPwmI / vSupWarm);
  }

  for (let i = 0; i < MCU_DIP16_GPIOS.length; i++) {
    const nPin = pins[MCU_DIP16_GPIOS[i].physIndex];
    const kind = resolveGpioDriverKind(state.runtime, i, running);

    if (kind === DRV_THEVENIN) {
      // Single-source Norton equivalent to GND: V_oc = duty * vSup, R_out = GPIO_PWM_R -> 0mA when floating!
      const vEq = getGpioTheveninDuty(state.runtime, i) * vSupWarm;
      const gOut = 1 / GPIO_PWM_R;
      stamp.conductance(nPin, nGnd, gOut);
      stamp.current(nGnd, nPin, vEq * gOut);
    } else if (kind === DRV_HIGH) {
      stamp.conductance(nVcc, nPin, 1 / GPIO_OH_R);
    } else if (kind === DRV_LOW) {
      stamp.conductance(nPin, nGnd, 1 / GPIO_OL_R);
    } else if (kind === DRV_PULLUP) {
      stamp.conductance(nVcc, nPin, 1 / PULLUP_R);
      stamp.conductance(nPin, nGnd, OFF_G);
    } else {
      stamp.conductance(nPin, nGnd, OFF_G);
    }

    // Nonlinear ESD clamp diodes (catch overvoltage injection & unpowered back-feeding)
    const clamp = state.clampState[i];
    if (clamp === 1) {
      stamp.conductance(nPin, nVcc, 1 / ESD_CLAMP_R);
      stamp.current(nVcc, nPin, ESD_CLAMP_VF / ESD_CLAMP_R);
    } else if (clamp === -1) {
      stamp.conductance(nGnd, nPin, 1 / ESD_CLAMP_R);
      stamp.current(nPin, nGnd, ESD_CLAMP_VF / ESD_CLAMP_R);
    }
  }
}

/** Update POR/BOR/RST power state, PWM KCL load reflection, and ESD clamp conduction during convergence. */
export function convergeMcuDevice(
  state: McuDeviceState,
  pins: Int32Array,
  read: ReadVoltage,
  simTime: number
): boolean {
  const vGnd = read(pins[MCU_DIP16_PHYS.gnd]);
  const vVcc = read(pins[MCU_DIP16_PHYS.vcc]);
  const vSup = vVcc - vGnd;
  const vRst = read(pins[MCU_DIP16_PHYS.rst]) - vGnd;

  let nextPower: McuPowerState = state.powerState;
  if (!state.powerSwitched) {
    if (vSup < 0.8) {
      nextPower = 'off';
    } else if (vSup < MCU_V_BOR) {
      nextPower =
        state.powerState === 'running' || state.powerState === 'reset_pin' || state.powerState === 'brownout'
          ? 'brownout'
          : 'off';
    } else if (vRst < Math.max(0.6, vSup * 0.3)) {
      nextPower = 'reset_pin';
    } else if (state.powerState === 'running' || vSup >= MCU_V_POR) {
      nextPower = vSup <= MCU_V_MAX ? 'running' : state.powerState;
    } else {
      nextPower = state.powerState === 'brownout' ? 'brownout' : 'off';
    }
  }

  let changed = false;
  const clampedSup = Math.max(0, vSup);
  // Refresh warm-start supply voltage only when active (avoids sub-burnout negative vSup forcing 6 iterations)
  if (Math.abs(clampedSup - state.supplyV) > 0.02 && (state.powerState === 'running' || nextPower === 'running')) {
    state.supplyV = clampedSup;
    changed = true;
  }

  if (nextPower !== state.powerState) {
    const prevPower = state.powerState;
    if (nextPower === 'brownout') {
      state.runtime.hardReset(simTime * 1000, true, true);
    } else if ((nextPower === 'reset_pin' || nextPower === 'off') && prevPower === 'running') {
      state.runtime.hardReset(simTime * 1000, false, true);
    } else if (nextPower === 'running') {
      // Cold POR counts 1 boot; recovery from BOR/RST already counted on entry so only restart setup()
      const countBoot = prevPower === 'off' && state.runtime.resetCount === 0;
      state.runtime.hardReset(simTime * 1000, false, countBoot);
    }
    state.powerState = nextPower;
    state.powerSwitched = true;
    changed = true;
  }

  // Recompute reflected PWM/tone VCC load inside convergence loop so nGnd KCL holds on every substep
  const running = state.powerState === 'running';
  let reflectedPwmSrc = 0;
  if (running && clampedSup > 0.5) {
    for (let i = 0; i < MCU_DIP16_GPIOS.length; i++) {
      if (resolveGpioDriverKind(state.runtime, i, true) === DRV_THEVENIN) {
        const vPin = read(pins[MCU_DIP16_GPIOS[i].physIndex]);
        const vEq = vGnd + getGpioTheveninDuty(state.runtime, i) * clampedSup;
        const iPin = (vEq - vPin) / GPIO_PWM_R;
        if (iPin > 0) reflectedPwmSrc += iPin;
      }
    }
  }
  if (Math.abs(reflectedPwmSrc - state.reflectedPwmI) > 1e-4) {
    state.reflectedPwmI = reflectedPwmSrc;
    changed = true;
  }

  // Update per-pin ESD clamp diode conduction (turn off at VF - 1e-5 so clamp NEVER reverse-sources/latches)
  for (let i = 0; i < MCU_DIP16_GPIOS.length; i++) {
    const vPin = read(pins[MCU_DIP16_GPIOS[i].physIndex]);
    const prev = state.clampState[i];
    let next = 0;
    if (vPin - vVcc > (prev === 1 ? ESD_CLAMP_VF - 1e-5 : ESD_CLAMP_VF + 1e-4)) {
      next = 1;
    } else if (vGnd - vPin > (prev === -1 ? ESD_CLAMP_VF - 1e-5 : ESD_CLAMP_VF + 1e-4)) {
      next = -1;
    }
    if (next !== prev) {
      state.clampState[i] = next;
      changed = true;
    }
  }

  return changed;
}

/** Measure converged currents, advance firmware coroutine, and compute MNA thermal/burnout stress. */
export function advanceMcuDevice(
  state: McuDeviceState,
  pins: Int32Array,
  read: ReadVoltage,
  simTime: number,
  runFirmware: boolean
): McuStepStress {
  // Release per-substep power-transition latch for the next substep
  state.powerSwitched = false;

  const vGnd = read(pins[MCU_DIP16_PHYS.gnd]);
  const vVcc = read(pins[MCU_DIP16_PHYS.vcc]);
  const vSup = vVcc - vGnd;
  state.gndV = vGnd;
  state.supplyV = vSup;

  const running = state.powerState === 'running';
  const coreI = Math.abs(vSup) / (running ? CORE_RUN_R : CORE_IDLE_R);
  let totalSrcI = 0;
  let totalSinkI = 0;
  let totalLoss = (vSup * vSup) / (running ? CORE_RUN_R : CORE_IDLE_R);
  let maxPinI = 0;
  let hotPinLabel: string | undefined;
  let maxClampI = 0;
  let clampPinLabel: string | undefined;
  let reflectedPwmSrc = 0;
  state.toneCount = 0;

  for (let i = 0; i < MCU_DIP16_GPIOS.length; i++) {
    const gSpec = MCU_DIP16_GPIOS[i];
    const physNode = pins[gSpec.physIndex];
    const vPin = read(physNode);
    state.gpioVoltages[i] = vPin;

    const kind = resolveGpioDriverKind(state.runtime, i, running);
    let iPin = 0; // + = sourcing out of MCU pin into circuit, - = sinking into MCU pin

    if (kind === DRV_THEVENIN) {
      const duty = getGpioTheveninDuty(state.runtime, i);
      const vEq = vGnd + duty * Math.max(0, vSup);
      iPin = (vEq - vPin) / GPIO_PWM_R;
      // Energy-conserving package dissipation (0W when floating, exact under load or rail short!)
      totalLoss += iPin >= 0 ? iPin * Math.max(0, vVcc - vPin) : (-iPin) * Math.max(0, vPin - vGnd);
      if (iPin > 0) reflectedPwmSrc += iPin;
      const toneHz = state.runtime.pinToneHz[i];
      if (toneHz > 0 && physNode !== -2) {
        state.toneNodes[state.toneCount] = physNode;
        state.toneFreqs[state.toneCount] = toneHz;
        state.toneCount++;
      }
    } else if (kind === DRV_HIGH) {
      iPin = (vVcc - vPin) / GPIO_OH_R;
      totalLoss += Math.abs(iPin * (vVcc - vPin));
    } else if (kind === DRV_LOW) {
      iPin = -(vPin - vGnd) / GPIO_OL_R;
      totalLoss += Math.abs(iPin * (vPin - vGnd));
    } else if (kind === DRV_PULLUP) {
      iPin = (vVcc - vPin) / PULLUP_R;
    }

    const clamp = state.clampState[i];
    if (clamp === 1) {
      const iClamp = Math.max(0, (vPin - vVcc - ESD_CLAMP_VF) / ESD_CLAMP_R);
      iPin -= iClamp;
      totalLoss += iClamp * Math.max(0, vPin - vVcc);
      if (iClamp > maxClampI) {
        maxClampI = iClamp;
        clampPinLabel = gSpec.label;
      }
    } else if (clamp === -1) {
      const iClamp = Math.max(0, (vGnd - vPin - ESD_CLAMP_VF) / ESD_CLAMP_R);
      iPin += iClamp;
      totalLoss += iClamp * Math.max(0, vGnd - vPin);
      if (iClamp > maxClampI) {
        maxClampI = iClamp;
        clampPinLabel = gSpec.label;
      }
    }

    state.gpioCurrents[i] = iPin;
    if (iPin > 0) totalSrcI += iPin;
    else totalSinkI += -iPin;
    const absI = Math.abs(iPin);
    if (absI > maxPinI) {
      maxPinI = absI;
      hotPinLabel = gSpec.label;
    }
  }

  state.reflectedPwmI = reflectedPwmSrc;
  state.totalCurrent = coreI + totalSrcI;
  state.powerLoss = totalLoss;
  state.maxPinCurrent = maxPinI;
  state.hotPinLabel = hotPinLabel;
  state.maxClampCurrent = maxClampI;

  // Step firmware coroutine once per simulation frame when stably powered
  if (runFirmware && running) {
    state.runtime.step(simTime * 1000, state.gpioVoltages, vSup, vGnd);
  }

  // Evaluate 4-dimensional electrical stress / burnout rules (reusing pre-allocated stress object)
  const stress = state.stepStress;
  stress.instantBurnReason = undefined;
  stress.thermalBurnReason = undefined;

  if (vSup < -0.5) {
    stress.overstressed = true;
    stress.heatRate = 600;
    stress.instantBurnReason = `MCU-16 电源反接烧毁（VCC−GND = ${vSup.toFixed(1)}V）！`;
    return stress;
  }
  if (vSup > MCU_V_MAX) {
    stress.overstressed = true;
    stress.heatRate = 600;
    stress.instantBurnReason = `MCU-16 供电过压击穿！VCC = ${vSup.toFixed(1)}V 超过 5.5V 额定上限，请经 LM7805 稳压至 5V。`;
    return stress;
  }
  if (maxClampI > 0.025) {
    const ratio = maxClampI / 0.025;
    stress.overstressed = true;
    stress.heatRate = Math.min(480, 95 * ratio);
    stress.thermalBurnReason = `MCU-16 引脚 ${clampPinLabel ?? 'GPIO'} 外部过压倒灌烧毁（钳位电流 ${(maxClampI * 1000).toFixed(0)}mA）！`;
    return stress;
  }
  if (maxPinI > MCU_PIN_IMAX * 1.15) {
    const ratio = maxPinI / MCU_PIN_IMAX;
    stress.overstressed = true;
    stress.heatRate = Math.min(520, 45 * ratio * ratio);
    stress.thermalBurnReason = `MCU-16 引脚 ${hotPinLabel ?? 'GPIO'} 过流烧毁（${(maxPinI * 1000).toFixed(0)}mA > 40mA 上限），请串联限流电阻或加三极管/L293D 驱动！`;
    return stress;
  }
  const pkgRailI = Math.max(coreI + totalSrcI, coreI + totalSinkI);
  if (pkgRailI > MCU_TOT_IMAX * 1.1 || totalLoss > MCU_P_MAX * 1.15) {
    const ratio = Math.max(pkgRailI / MCU_TOT_IMAX, totalLoss / MCU_P_MAX);
    stress.overstressed = true;
    stress.heatRate = Math.min(420, 50 * ratio * ratio);
    stress.thermalBurnReason = `MCU-16 总电流/功耗超限烧毁（电源轨电流 ${(pkgRailI * 1000).toFixed(0)}mA，功耗 ${totalLoss.toFixed(2)}W）！`;
    return stress;
  }

  stress.overstressed = false;
  stress.heatRate = 0;
  return stress;
}
