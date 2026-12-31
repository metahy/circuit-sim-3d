export type SimDomain = 'circuit' | 'mechanical';
export type StudioTheme = 'dark' | 'light';

export type SimCategory =
  | 'board'
  | 'power'
  | 'control'
  | 'resistor_diode'
  | 'capacitor'
  | 'indicator'
  | 'semiconductor'
  | 'driver'
  | 'motor'
  | 'chassis'
  | 'drivetrain';

export type SimPartKind =
  | 'battery'
  | 'switch'
  | 'dpdt'
  | 'button'
  | 'regulator'
  | 'resistor'
  | 'potentiometer'
  | 'ldr'
  | 'diode'
  | 'capacitor'
  | 'led'
  | 'rgb_led'
  | 'buzzer'
  | 'piezo'
  | 'npn'
  | 'nmos'
  | 'ne555'
  | 'lm393'
  | 'mcu'
  | 'relay'
  | 'rf_yk04'
  | 'l293d'
  | 'motor'
  | 'breadboard'
  | 'chassis'
  | 'deck'
  | 'wheel'
  | 'axle'
  | 'gear'
  | 'caster';

export interface SimPinDef {
  id: string;
  name: string;
  /** Local grid offset in breadboard pitch units (2.54 mm per pitch) */
  gx: number;
  gz: number;
  /** Pin top height in world space above placement plane */
  pinY?: number;
  polarity?: '+' | '-';
  /** Permanently connected terminal on the same part. */
  connectedTo?: string;
}

export interface SimPartCatalogItem {
  modelId: string;
  kind: SimPartKind;
  category: SimCategory;
  name: string;
  shortName: string;
  specBadge: string;
  description: string;
  /** Default physical parameters */
  voltage?: number;          // Battery nominal voltage (V)
  internalResistance?: number; // Battery / motor armature resistance (Ohm)
  resistance?: number;       // Resistor Ohm
  capacitance?: number;      // Farads (e.g. 100e-6)
  polarized?: boolean;       // Electrolytic cap polarity check
  maxVoltage?: number;       // Max rated voltage (V)
  ratedCurrent?: number;     // Nominal operating current (A), e.g. 20mA for 5mm LED
  maxCurrent?: number;       // Max rated current (A)
  maxPower?: number;         // Max rated power (W)
  forwardVoltage?: number;   // LED Vf (V)
  ledColor?: number;         // LED hex color
  resistorBands?: number[];  // 4-band color hexes
  bodyColor?: number;
  pins: SimPinDef[];
  /** Footprints in world units for 3D model sizing */
  size: { w: number; h: number; d: number };
  /** Optional local X/Z offset of visual body center (for 1-pitch parts with pins at gx=0,1 or gz=0,1) */
  bodyCenter?: { x: number; z: number };
  /** Optional local top surface Y for stackable carrier decks (e.g. chassis or 2nd-tier standoff deck) */
  deckSurfaceY?: number;
}

/** Placed component instance in the user's circuit */
export interface SimComponentInstance {
  uid: string;
  modelId: string;
  /** World X/Z position (snapped to grid or breadboard hole grid) */
  x: number;
  z: number;
  /** Optional base elevation Y in world units (0 = desk, ~1.56/1.6 = Layer 2, 3.2 = Layer 3) */
  y?: number;
  /** Rise added by motor shaft snapping, removed when the motor is detached. */
  motorSnapLift?: number;
  /** Base elevation preferred when no coaxial assembly is holding this part up. */
  mechanicalRestY?: number;
  /** Confirmed coaxial joints. Each connection is stored on one of its two parts. */
  mechanicalMates?: string[];
  /** Rotation in 90-degree steps: 0, 1, 2, 3 */
  rotQuarter: number;
  /** Interactive component state (e.g. switch closed/open, motor stall test) */
  switchClosed?: boolean;
  stalled?: boolean;
  /** Custom user-tunable scalar override (e.g. resistance, voltage, pot %, gear teeth, axle length mm) */
  customValue?: number;
  /** Custom horizontal footprint in world units (for resizable chassis & upper-deck carriers) */
  customSize?: { w: number; d: number };
  /** Per-instance MCU firmware source (Arduino-style JS) */
  mcuCode?: string;
  /** Monotonic flash revision counter to trigger hot recompile & hardware reset */
  mcuRev?: number;
}

/** Endpoint of a user-drawn wire: either a component pin or a specific breadboard hole */
export type WireEndpoint =
  | { type: 'pin'; compUid: string; pinId: string }
  | { type: 'hole'; boardUid: string; holeId: string };

export function endpointsEqual(a: WireEndpoint, b: WireEndpoint): boolean {
  if (a.type === 'pin' && b.type === 'pin') return a.compUid === b.compUid && a.pinId === b.pinId;
  return a.type === 'hole' && b.type === 'hole' && a.boardUid === b.boardUid && a.holeId === b.holeId;
}

export interface SimWireInstance {
  uid: string;
  from: WireEndpoint;
  to: WireEndpoint;
  color: number;
}

export type ComponentHealth = 'ok' | 'hot' | 'burned';

export type McuPinModeCode = 0 | 1 | 2 | 3;
export type McuPowerState = 'off' | 'running' | 'brownout' | 'reset_pin' | 'burned';

export interface McuPinTelemetry {
  id: string;
  label: string;
  mode: McuPinModeCode;
  level: number;
  pwm: number;
  voltage: number;
  current: number;
}

export interface McuComponentTelemetry {
  powerState: McuPowerState;
  supplyV: number;
  totalCurrent: number;
  resetCount: number;
  brownoutCount: number;
  runtimeError?: string;
  serialSeq: number;
  serialLog: readonly { timeMs: number; text: string }[];
  pins: McuPinTelemetry[];
}

export interface SimComponentTelemetry {
  uid: string;
  voltage: number;      // Voltage across main 2 pins (V)
  current: number;      // Current flowing pin0 -> pin1 (A)
  power: number;        // Instantaneous dissipated power (W)
  temperature: number;  // °C (ambient 25°C)
  health: ComponentHealth;
  burnReason?: string;
  /** Extra live state for visuals */
  ledBrightness?: number; // 0..1
  rgbBrightness?: [number, number, number]; // R, G, B 0..1 for 4-pin RGB LED
  relayClosed?: boolean;  // True when 5V relay coil is energized (COM -> NO)
  buzzerLevel?: number;   // 0..1 audible intensity
  buzzerFrequency?: number; // Frequency of the external AC drive (Hz)
  motorRpm?: number;      // signed RPM
  capChargeV?: number;    // capacitor stored voltage
  mcu?: McuComponentTelemetry;
  pinVoltages: Record<string, number>;
}

export interface SimWireTelemetry {
  uid: string;
  current: number; // signed A (from -> to)
  voltage: number; // net voltage (V)
  temperature: number; // °C (ambient 25°C)
  health: ComponentHealth;
  burnReason?: string;
}

export interface SimFrameResult {
  simTime: number;
  running: boolean;
  components: Record<string, SimComponentTelemetry>;
  wires: Record<string, SimWireTelemetry>;
  warnings: string[];
  errors: string[];
}

export interface SimProjectSnapshot {
  components: SimComponentInstance[];
  wires: SimWireInstance[];
}

export interface WirePaletteItem {
  id: string;
  name: string;
  badge: string;
  color: number;
  css: string;
}

export interface PlacementAlignGuide {
  axis: 'x' | 'z';
  coord: number;
  from: number;
  to: number;
  y: number;
  color?: number;
}

export interface PlacementAidState {
  cx: number;
  cz: number;
  w: number;
  d: number;
  partY: number;
  surfaceY: number;
  onBoard: boolean;
  axisLock?: 'x' | 'z' | null;
  guides: PlacementAlignGuide[];
  gearMeshPoint?: { x: number; y: number; z: number } | null;
}

/** Clean, explicit per-frame visual directives passed from Controller -> 3D Scene */
export interface SceneRenderState {
  isEditMode: boolean;
  /** True during wire placement or Dupont plug re-plugging (fades parts to 16% glass) */
  isWireFocus: boolean;
  /** True while dragging a component or focusing a selected wire (fades parts to 32%) */
  isSoftTranslucent: boolean;
  /** True while dragging a component on workbench or from palette */
  draggingCompUid: string | null;
  /** True when the currently dragged component has a pin colliding with an occupied breadboard hole */
  draggingCompBlocked?: boolean;
  selectedCompUid: string | null;
  selectedWireUid: string | null;
  measurementWireUid: string | null;
  hoveredCompUid: string | null;
  hoveredWireUid: string | null;
  hoveredPlug: { wireUid: string; end: 'from' | 'to' } | null;
  replugging: { wireUid: string; movingEnd: 'from' | 'to' } | null;
  allowPlugGrab: boolean;
  /** Observation-mode 3-tier connectivity highlight (primary=100%, 1-hop neighbor=~65%, rest=~20%) */
  inspectTrace?: {
    primaryCompUids: Set<string>;
    neighborCompUids: Set<string>;
    highlightedWireUids: Set<string>;
  } | null;
}
