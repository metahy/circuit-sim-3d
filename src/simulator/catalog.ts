import { SimCategory, SimDomain, SimPartCatalogItem, WirePaletteItem } from './types';

const PITCH_MM = 2.54;

/**
 * Breadboard pitch = 0.28 world units (represents 2.54mm standard pitch cleanly in 3D).
 * Component sizes follow an intuitive demonstration-friendly hierarchy:
 * - Board-mounted components use compact, physically consistent proportions with unified body-connected pins.
 * - Macro parts (batteries, motors, wheels, chassis) preserve relative size order without overwhelming the workbench.
 */
export const PITCH = 0.28;
export const GEAR_MODULE_MM = 0.9;
const LED_FLANGE_DIAMETER = 0.54;
const LED_DOME_HEIGHT = 0.66;
const DIP8_SIZE = { w: 1.10, h: 0.48, d: 0.98 };
const DIP8_CENTER = { x: PITCH / 2, z: -PITCH / 2 };

function dip8Pins(pins: readonly (readonly [string, string, polarity?: '+' | '-'])[]): SimPartCatalogItem['pins'] {
  return pins.map(([id, label, polarity], i) => ({
    id,
    name: `${i + 1} · ${label}`,
    gx: i < 4 ? i - 1 : 6 - i,
    gz: i < 4 ? 1 : -2,
    pinY: 0.17,
    polarity
  }));
}
/** Vertical elevation step between Layer 1 (0), Layer 2 (1.6) and Layer 3 (3.2) */
export const LAYER_HEIGHT = 1.6;
export const MAX_COMPONENT_ELEVATION = 8;
/** Unified workbench: 72 × 54 major cells (each 4×PITCH = 1.12 -> 80.64 × 60.48, 4:3), fits 4 × 10 = 40 MB-102 830-hole boards */
export const WORKBENCH_CELL = PITCH * 4;
export const WORKBENCH_COLS = 72;
export const WORKBENCH_ROWS = 54;
export const WORKBENCH_W = WORKBENCH_COLS * WORKBENCH_CELL;
export const WORKBENCH_D = WORKBENCH_ROWS * WORKBENCH_CELL;
export const WORKBENCH_HALF_W = WORKBENCH_W * 0.5;
export const WORKBENCH_HALF_D = WORKBENCH_D * 0.5;

export const DOMAIN_META: { id: SimDomain; label: string; icon: string }[] = [
  { id: 'circuit', label: '电子电路', icon: '⚡' },
  { id: 'mechanical', label: '机械结构', icon: '🚗' }
];

export const WIRE_PALETTE_ITEMS: WirePaletteItem[] = [
  { id: 'wire-red', name: '红色导线', badge: '正极 VCC', color: 0xef4444, css: '#ef4444' },
  { id: 'wire-black', name: '灰黑导线', badge: '负极 GND', color: 0x475569, css: '#475569' },
  { id: 'wire-orange', name: '橙色导线', badge: '5V / 稳压电源', color: 0xf59e0b, css: '#f59e0b' },
  { id: 'wire-yellow', name: '黄色导线', badge: '马达 / 动力线', color: 0xfacc15, css: '#facc15' },
  { id: 'wire-green', name: '绿色导线', badge: '信号线', color: 0x22c55e, css: '#22c55e' },
  { id: 'wire-blue', name: '蓝色导线', badge: '控制 / 使能线', color: 0x38bdf8, css: '#38bdf8' },
  { id: 'wire-purple', name: '紫色导线', badge: '多路信号 / 复用', color: 0xa855f7, css: '#a855f7' },
  { id: 'wire-white', name: '白色导线', badge: '辅助 / 时钟信号', color: 0xe2e8f0, css: '#e2e8f0' }
];

export const CATEGORY_META: { id: SimCategory; domain: SimDomain; label: string; icon: string }[] = [
  { id: 'board', domain: 'circuit', label: '实验载板', icon: '🧩' },
  { id: 'power', domain: 'circuit', label: '电源与稳压', icon: '🔋' },
  { id: 'control', domain: 'circuit', label: '开关与控制', icon: '🎛️' },
  { id: 'resistor_diode', domain: 'circuit', label: '电阻与二极管', icon: '🧱' },
  { id: 'capacitor', domain: 'circuit', label: '电容元件', icon: '🧪' },
  { id: 'indicator', domain: 'circuit', label: '声光指示', icon: '💡' },
  { id: 'driver', domain: 'circuit', label: '驱动与无线', icon: '📡' },
  { id: 'semiconductor', domain: 'circuit', label: '半导体与传感', icon: '🧠' },
  { id: 'motor', domain: 'circuit', label: '动力电机', icon: '⚙️' },
  { id: 'chassis', domain: 'mechanical', label: '车身载板', icon: '🏗️' },
  { id: 'drivetrain', domain: 'mechanical', label: '传动与行走', icon: '🛞' }
];

export const PART_CATALOG: SimPartCatalogItem[] = [
  // ========= BREADBOARDS =========
  {
    modelId: 'breadboard-400',
    kind: 'breadboard',
    category: 'board',
    name: '400孔标准面包板 (半尺寸)',
    shortName: '400孔面包板',
    specBadge: '30列 · 2.54mm',
    description: '半尺寸免焊接原型实验板：上下 4 条电源轨横向连通，中间 30 列每列 A-E / F-J 各 5 孔互连，中央凹槽隔离。拖拽元件靠近即自动磁吸插孔！',
    pins: [],
    size: { w: 30 * PITCH + 0.5, h: 0.28, d: 19 * PITCH + 0.35 },
    bodyCenter: { x: 0, z: -PITCH / 2 }
  },
  {
    modelId: 'breadboard-830',
    kind: 'breadboard',
    category: 'board',
    name: '830孔全尺寸标准面包板 (MB-102)',
    shortName: '830孔大面包板',
    specBadge: '63列 · 双倍空间',
    description: '实验室最常用的全尺寸 MB-102 面包板：63 列主实验区 + 4 条 50 孔电源轨，可轻松同时容纳 L293D、YK04 无线模块、LM7805 与大量阻容元件！',
    pins: [],
    size: { w: 63 * PITCH + 0.56, h: 0.28, d: 19 * PITCH + 0.35 },
    bodyCenter: { x: 0, z: -PITCH / 2 }
  },

  // ========= POWER & SWITCH =========
  {
    modelId: 'bat-3v',
    kind: 'battery',
    category: 'power',
    name: '3V 干电池盒 (2×AA)',
    shortName: '3V 电池盒',
    specBadge: '3.0V · 0.4Ω',
    description: '两节 5 号普通干电池串联，安全电压，适合新手点亮 LED 和低速测试。',
    voltage: 3.0,
    internalResistance: 0.4,
    maxCurrent: 2.5,
    bodyColor: 0x1e293b,
    pins: [
      { id: 'pos', name: 'BAT+ (+3V)', gx: 5, gz: -1, pinY: 0.44, polarity: '+' },
      { id: 'neg', name: 'BAT- (0V)', gx: 5, gz: 1, pinY: 0.44, polarity: '-' }
    ],
    size: { w: 2.40, h: 0.70, d: 1.28 }
  },
  {
    modelId: 'bat-2s',
    kind: 'battery',
    category: 'power',
    name: '7.4V 18650 锂电池组',
    shortName: '7.4V 锂电池',
    specBadge: '7.4V · 0.25Ω',
    description: '两节 18650 串联，内阻低、放电能力强，适合驱动玩具直流马达与稳压电路。',
    voltage: 7.4,
    internalResistance: 0.25,
    maxCurrent: 5.0,
    bodyColor: 0x1d4ed8,
    pins: [
      { id: 'pos', name: 'BAT+ (+7.4V)', gx: 6, gz: -1, pinY: 0.50, polarity: '+' },
      { id: 'neg', name: 'BAT- (0V)', gx: 6, gz: 1, pinY: 0.50, polarity: '-' }
    ],
    size: { w: 2.92, h: 0.86, d: 1.52 }
  },
  {
    modelId: 'bat-9v',
    kind: 'battery',
    category: 'power',
    name: '9V 叠层方块电池',
    shortName: '9V 电池',
    specBadge: '9.0V · 0.8Ω',
    description: '经典 9V 实验电池，注意不串联限流电阻直接接 LED 会瞬间过流烧毁！',
    voltage: 9.0,
    internalResistance: 0.8,
    maxCurrent: 1.5,
    bodyColor: 0x0f172a,
    pins: [
      { id: 'pos', name: 'BAT+ (+9V)', gx: 4, gz: -1, pinY: 0.46, polarity: '+' },
      { id: 'neg', name: 'BAT- (0V)', gx: 4, gz: 1, pinY: 0.46, polarity: '-' }
    ],
    size: { w: 2.36, h: 0.78, d: 1.14 }
  },
  {
    modelId: 'reg-7805',
    kind: 'regulator',
    category: 'power',
    name: 'LM7805 5V 线性稳压芯片',
    shortName: 'LM7805 稳压',
    specBadge: '5.0V · 1.5A',
    description: 'TO-220 三端稳压器。从标字面看，三脚依次为输入、地、输出，金属散热片与地相通。可将 7V~18V 电源稳压到 5V。',
    voltage: 5.0,
    maxCurrent: 1.5,
    maxPower: 2.5,
    pins: [
      { id: 'in', name: 'IN (输入+)', gx: -1, gz: 0, pinY: 0.18, polarity: '+' },
      { id: 'gnd', name: 'GND (公共地)', gx: 0, gz: 0, pinY: 0.18, polarity: '-' },
      { id: 'out', name: 'OUT (+5V)', gx: 1, gz: 0, pinY: 0.18, polarity: '+' }
    ],
    size: { w: 0.78, h: 0.86, d: 0.30 }
  },

  // ========= SWITCHES & INTERACTIVE CONTROLS =========
  {
    modelId: 'sw-kcd1',
    kind: 'switch',
    category: 'control',
    name: 'KCD1-101 船型开关',
    shortName: 'KCD1 开关',
    specBadge: '6A 大电流',
    description: '耐 6A 大电流翘板开关，运行时可直接点击开关本体切换通断！',
    maxCurrent: 6.0,
    bodyColor: 0xdc2626,
    pins: [
      { id: 'p1', name: 'IN (进线)', gx: -1, gz: 0, pinY: 0.16 },
      { id: 'p2', name: 'OUT (出线)', gx: 1, gz: 0, pinY: 0.16 }
    ],
    size: { w: 0.92, h: 0.52, d: 0.40 }
  },
  {
    modelId: 'sw-mini',
    kind: 'switch',
    category: 'control',
    name: 'SS-12D00 迷你拨动开关',
    shortName: '迷你开关',
    specBadge: '3脚单刀双掷 · 0.5A',
    description: '两档单刀双掷拨动开关。中间的 COM 脚随拨杆切换到 A 或 B。只接 COM 和其中一个外脚时，可用作通断开关。',
    maxCurrent: 0.5,
    bodyColor: 0x64748b,
    pins: [
      { id: 'p1', name: 'A (左端)', gx: 0, gz: 0, pinY: 0.14 },
      { id: 'p2', name: 'COM (公共端)', gx: 1, gz: 0, pinY: 0.14 },
      { id: 'p3', name: 'B (右端)', gx: 2, gz: 0, pinY: 0.14 }
    ],
    size: { w: 0.94, h: 0.48, d: 0.40 },
    bodyCenter: { x: PITCH, z: 0 }
  },
  {
    modelId: 'btn-tact',
    kind: 'button',
    category: 'control',
    name: '6×6mm 轻触按键开关',
    shortName: '轻触按键',
    specBadge: '4脚常开 · 50mA',
    description: 'B3F-1000 型常开轻触按键。同侧的 1/3 和 2/4 脚各自永久相通，按下时两侧才接通。',
    maxCurrent: 0.05,
    bodyColor: 0x263142,
    pins: [
      { id: 'p1', name: '1 (A)', gx: -1, gz: -1, pinY: 0.17 },
      { id: 'p2', name: '2 (B)', gx: 2, gz: -1, pinY: 0.17 },
      { id: 'p3', name: '3 (A)', gx: -1, gz: 1, pinY: 0.17, connectedTo: 'p1' },
      { id: 'p4', name: '4 (B)', gx: 2, gz: 1, pinY: 0.17, connectedTo: 'p2' }
    ],
    size: { w: 0.90, h: 0.49, d: 0.68 },
    bodyCenter: { x: PITCH / 2, z: 0 }
  },
  {
    modelId: 'sw-dpdt',
    kind: 'dpdt',
    category: 'control',
    name: 'DPDT 6脚三档换向开关 (ON-OFF-ON)',
    shortName: 'DPDT 换向开关',
    specBadge: '3档 · 正/停/反',
    description: '双刀双掷三档（左通 / 中断 / 右通）换向开关：跨插面包板中央凹槽，采用交叉接法即可手搭手动 H 桥直接反转马达方向！',
    maxCurrent: 3.0,
    bodyColor: 0x1d4ed8,
    pins: [
      { id: 'a1', name: '1A (左1)', gx: -1, gz: -2, pinY: 0.16 },
      { id: 'com1', name: 'COM1 (中1)', gx: 0, gz: -2, pinY: 0.16 },
      { id: 'b1', name: '1B (右1)', gx: 1, gz: -2, pinY: 0.16 },
      { id: 'a2', name: '2A (左2)', gx: -1, gz: 1, pinY: 0.16 },
      { id: 'com2', name: 'COM2 (中2)', gx: 0, gz: 1, pinY: 0.16 },
      { id: 'b2', name: '2B (右2)', gx: 1, gz: 1, pinY: 0.16 }
    ],
    size: { w: 0.86, h: 0.62, d: 0.96 },
    bodyCenter: { x: 0, z: -PITCH / 2 }
  },
  {
    modelId: 'pot-10k',
    kind: 'potentiometer',
    category: 'control',
    name: '10kΩ 旋转可调电位器',
    shortName: '10kΩ 电位器',
    specBadge: '10kΩ · 0~100%',
    description: '三脚滑动变阻器：三脚全接可作连续分压器，接 1+2 或 2+3 脚可作可调限流电阻。预览模式下可直接左右拖动旋钮调光/调压！',
    resistance: 10000,
    maxPower: 0.5,
    bodyColor: 0x0369a1,
    pins: [
      { id: 'ccw', name: '1 左端 (CCW)', gx: -1, gz: 0, pinY: 0.16 },
      { id: 'wiper', name: '2 滑动端 (W)', gx: 0, gz: 0, pinY: 0.16 },
      { id: 'cw', name: '3 右端 (CW)', gx: 1, gz: 0, pinY: 0.16 }
    ],
    size: { w: 0.68, h: 0.54, d: 0.46 }
  },

  // ========= RESISTORS & DIODE =========
  {
    modelId: 'res-10',
    kind: 'resistor',
    category: 'resistor_diode',
    name: '10Ω 1W 限流电阻',
    shortName: '10Ω 1W',
    specBadge: '10Ω · 1W',
    description: '大功率色环电阻，常串联在转向马达回路中防止堵转烧毁。',
    resistance: 10,
    maxPower: 1.0,
    resistorBands: [0x92400e, 0x0f172a, 0x0f172a, 0xf59e0b],
    pins: [
      { id: 'a', name: 'PIN1', gx: -2, gz: 0, pinY: 0.20 },
      { id: 'b', name: 'PIN2', gx: 2, gz: 0, pinY: 0.20 }
    ],
    size: { w: 4 * PITCH + 0.06, h: 0.32, d: 0.26 }
  },
  {
    modelId: 'res-220',
    kind: 'resistor',
    category: 'resistor_diode',
    name: '220Ω 1/4W 色环电阻',
    shortName: '220Ω',
    specBadge: '220Ω · 0.25W',
    description: '最常用的 LED 限流电阻（红红棕金）。若在 9V 下不接负载直接短路也会超功率发热！',
    resistance: 220,
    maxPower: 0.25,
    resistorBands: [0xdc2626, 0xdc2626, 0x92400e, 0xf59e0b],
    pins: [
      { id: 'a', name: 'PIN1', gx: -2, gz: 0, pinY: 0.18 },
      { id: 'b', name: 'PIN2', gx: 2, gz: 0, pinY: 0.18 }
    ],
    size: { w: 4 * PITCH + 0.06, h: 0.26, d: 0.20 }
  },
  {
    modelId: 'res-1k',
    kind: 'resistor',
    category: 'resistor_diode',
    name: '1kΩ 1/4W 色环电阻',
    shortName: '1kΩ',
    specBadge: '1kΩ · 0.25W',
    description: '通用限流/上拉电阻（棕黑红金），适合 7.4V~9V 下安全点亮 LED。',
    resistance: 1000,
    maxPower: 0.25,
    resistorBands: [0x92400e, 0x0f172a, 0xdc2626, 0xf59e0b],
    pins: [
      { id: 'a', name: 'PIN1', gx: -2, gz: 0, pinY: 0.18 },
      { id: 'b', name: 'PIN2', gx: 2, gz: 0, pinY: 0.18 }
    ],
    size: { w: 4 * PITCH + 0.06, h: 0.26, d: 0.20 }
  },
  {
    modelId: 'diode-1n4007',
    kind: 'diode',
    category: 'resistor_diode',
    name: '1N4007 整流二极管',
    shortName: '1N4007 二极管',
    specBadge: '0.7V · 1A 单向',
    description: '经典单向导电硅二极管：正向压降约 0.7V，反向严格截止（银色环一侧为负极 K）。常用于电源防反接与马达续流保护！',
    forwardVoltage: 0.7,
    maxCurrent: 1.0,
    maxPower: 1.2,
    pins: [
      { id: 'anode', name: '+ 正极 (A)', gx: -2, gz: 0, pinY: 0.18, polarity: '+' },
      { id: 'cathode', name: '- 负极银环 (K)', gx: 2, gz: 0, pinY: 0.18, polarity: '-' }
    ],
    size: { w: 4 * PITCH + 0.06, h: 0.26, d: 0.18 }
  },

  // ========= CAPACITORS (ascending capacitance: 0.1µF -> 100µF -> 1000µF) =========
  {
    modelId: 'cap-104',
    kind: 'capacitor',
    category: 'capacitor',
    name: '0.1µF (104) 瓷片电容',
    shortName: '104 瓷片',
    specBadge: '0.1µF · 无极性',
    description: '无极性高频抗干扰瓷片电容，跨接马达两脚吸收电刷火花，不怕正反转！',
    capacitance: 0.1e-6,
    polarized: false,
    maxVoltage: 50,
    pins: [
      { id: 'a', name: 'LEG1', gx: 0, gz: 0, pinY: 0.19 },
      { id: 'b', name: 'LEG2', gx: 1, gz: 0, pinY: 0.19 }
    ],
    size: { w: 0.40, h: 0.56, d: 0.14 },
    bodyCenter: { x: 0.5 * PITCH, z: 0 }
  },
  {
    modelId: 'cap-100u',
    kind: 'capacitor',
    category: 'capacitor',
    name: '100µF 16V 电解电容',
    shortName: '100µF 电容',
    specBadge: '100µF · 有极性',
    description: '电源滤波蓄水电容。注意白条侧为负极（-），如果正负极反接会鼓包冒烟炸毁！',
    capacitance: 100e-6,
    polarized: true,
    maxVoltage: 16,
    pins: [
      { id: 'pos', name: '+ (正极)', gx: 0, gz: 0, pinY: 0.15, polarity: '+' },
      { id: 'neg', name: '- (负极白条)', gx: 0, gz: 1, pinY: 0.15, polarity: '-' }
    ],
    size: { w: 0.46, h: 0.66, d: 0.46 },
    bodyCenter: { x: 0, z: 0.5 * PITCH }
  },
  {
    modelId: 'cap-1000u',
    kind: 'capacitor',
    category: 'capacitor',
    name: '1000µF 16V 大电解电容',
    shortName: '1000µF 电容',
    specBadge: '1000µF · 大水缸',
    description: '大容量储能缓冲电容！断电后能明显看到它继续给 LED 供电慢慢变暗。切勿反接！',
    capacitance: 1000e-6,
    polarized: true,
    maxVoltage: 16,
    pins: [
      { id: 'pos', name: '+ (正极)', gx: 0, gz: -1, pinY: 0.16, polarity: '+' },
      { id: 'neg', name: '- (负极白条)', gx: 0, gz: 1, pinY: 0.16, polarity: '-' }
    ],
    size: { w: 0.66, h: 0.88, d: 0.66 }
  },

  // ========= INDICATORS (LEDs & BUZZER) =========
  {
    modelId: 'led-red',
    kind: 'led',
    category: 'indicator',
    name: '5mm 红色 LED 指示灯',
    shortName: '红 LED',
    specBadge: '2.0V · 20mA',
    description: '正向导通压降 2.0V，最大承受 35mA。直接接电池不串联电阻会瞬间过流烧毁！',
    forwardVoltage: 2.0,
    ratedCurrent: 0.02,
    maxCurrent: 0.035,
    ledColor: 0xe60012,
    pins: [
      { id: 'anode', name: '+ 阳极(长脚)', gx: 0, gz: 0, pinY: 0.16, polarity: '+' },
      { id: 'cathode', name: '- 阴极(短脚)', gx: 1, gz: 0, pinY: 0.16, polarity: '-' }
    ],
    size: { w: LED_FLANGE_DIAMETER, h: LED_DOME_HEIGHT, d: LED_FLANGE_DIAMETER },
    bodyCenter: { x: 0.5 * PITCH, z: 0 }
  },
  {
    modelId: 'led-green',
    kind: 'led',
    category: 'indicator',
    name: '5mm 绿色 LED 指示灯',
    shortName: '绿 LED',
    specBadge: '2.2V · 20mA',
    description: '正向压降 2.2V，最大承受 35mA，需配合限流电阻使用。',
    forwardVoltage: 2.2,
    ratedCurrent: 0.02,
    maxCurrent: 0.035,
    ledColor: 0x00b800,
    pins: [
      { id: 'anode', name: '+ 阳极(长脚)', gx: 0, gz: 0, pinY: 0.16, polarity: '+' },
      { id: 'cathode', name: '- 阴极(短脚)', gx: 1, gz: 0, pinY: 0.16, polarity: '-' }
    ],
    size: { w: LED_FLANGE_DIAMETER, h: LED_DOME_HEIGHT, d: LED_FLANGE_DIAMETER },
    bodyCenter: { x: 0.5 * PITCH, z: 0 }
  },
  {
    modelId: 'led-blue',
    kind: 'led',
    category: 'indicator',
    name: '5mm 蓝色 LED 指示灯',
    shortName: '蓝 LED',
    specBadge: '2.85V · 20mA',
    description: '正向压降 2.85V，最大承受 35mA，在 3V 以上电源加限流电阻即可清晰发光。',
    forwardVoltage: 2.85,
    ratedCurrent: 0.02,
    maxCurrent: 0.035,
    ledColor: 0x003cff,
    pins: [
      { id: 'anode', name: '+ 阳极(长脚)', gx: 0, gz: 0, pinY: 0.16, polarity: '+' },
      { id: 'cathode', name: '- 阴极(短脚)', gx: 1, gz: 0, pinY: 0.16, polarity: '-' }
    ],
    size: { w: LED_FLANGE_DIAMETER, h: LED_DOME_HEIGHT, d: LED_FLANGE_DIAMETER },
    bodyCenter: { x: 0.5 * PITCH, z: 0 }
  },
  {
    modelId: 'led-rgb',
    kind: 'rgb_led',
    category: 'indicator',
    name: '5mm 共阴 RGB 三色 LED',
    shortName: 'RGB 三色灯',
    specBadge: '4脚共阴 · 混色',
    description: '内置红/绿/蓝三颗芯片的共阴极三色灯（第2脚为公共负极 GND）：分别串联限流电阻控制三色通断，可混合出黄、青、紫、白等色彩！',
    forwardVoltage: 2.0,
    ratedCurrent: 0.02,
    maxCurrent: 0.035,
    pins: [
      { id: 'r', name: 'R 红 (+)', gx: -1, gz: 0, pinY: 0.16, polarity: '+' },
      { id: 'gnd', name: 'GND 共阴 (-)', gx: 0, gz: 0, pinY: 0.16, polarity: '-' },
      { id: 'g', name: 'G 绿 (+)', gx: 1, gz: 0, pinY: 0.16, polarity: '+' },
      { id: 'b', name: 'B 蓝 (+)', gx: 2, gz: 0, pinY: 0.16, polarity: '+' }
    ],
    size: { w: LED_FLANGE_DIAMETER, h: LED_DOME_HEIGHT, d: LED_FLANGE_DIAMETER },
    bodyCenter: { x: 0.5 * PITCH, z: 0 }
  },
  {
    modelId: 'buzzer-5v',
    kind: 'buzzer',
    category: 'indicator',
    name: '5V 有源蜂鸣器 (TMB12A05)',
    shortName: '5V 蜂鸣器',
    specBadge: '5V · 真实发声',
    description: 'TMB12A05 有源蜂鸣器，额定 5V，工作范围 4~7V。两脚排距 7.6mm，正向供电即可发声。',
    forwardVoltage: 1.8,
    internalResistance: 150,
    polarized: true,
    maxVoltage: 7,
    maxCurrent: 0.035,
    maxPower: 0.25,
    bodyColor: 0x1e2634,
    pins: [
      { id: 'pos', name: '+ 正极 (+)', gx: -1, gz: 0, pinY: 0.16, polarity: '+' },
      { id: 'neg', name: '- 负极 (-)', gx: 2, gz: 0, pinY: 0.16, polarity: '-' }
    ],
    size: { w: 0.98, h: 0.68, d: 0.98 },
    bodyCenter: { x: PITCH / 2, z: 0 }
  },
  {
    modelId: 'piezo-pt1245',
    kind: 'piezo',
    category: 'indicator',
    name: 'PT-1245P 无源压电蜂鸣器',
    shortName: '无源压电蜂鸣器',
    specBadge: '13 nF · 外部驱动',
    description: 'PT-1245P-P7.5Q 无源压电换能器。用交变信号驱动，音高随输入频率变化。直流稳态静音，额定驱动 5 Vpp。',
    capacitance: 13e-9,
    maxVoltage: 25,
    pins: [
      { id: 'pos', name: '+ 驱动端', gx: -1, gz: 0, pinY: 0.18, polarity: '+' },
      { id: 'neg', name: '− 返回端', gx: 2, gz: 0, pinY: 0.18, polarity: '-' }
    ],
    size: { w: 1.10, h: 0.72, d: 1.10 },
    bodyCenter: { x: PITCH / 2, z: 0 }
  },

  // ========= DRIVERS & WIRELESS =========
  {
    modelId: 'mcu-dip16',
    kind: 'mcu',
    category: 'driver',
    name: 'MCU-16 可编程单片机 (DIP-16)',
    shortName: 'MCU-16 单片机',
    specBadge: '5V · 13 GPIO / PWM / ADC',
    description: '可编程 5V DIP-16 单片机（STC8G / Arduino 风格），支持每实例独立代码编辑与在线烧录。13 路 GPIO（含 4 路 PWM 与 4 路 10-bit ADC），具备真实 2.4V 欠压复位、40mA 单脚过流与 5.8V 过压烧毁物理耦合。',
    voltage: 5.0,
    maxVoltage: 5.8,
    ratedCurrent: 0.04,
    maxCurrent: 0.15,
    maxPower: 0.55,
    pins: [
      { id: 'rst', name: '1: RST 复位(低有效)', gx: -3, gz: 1, pinY: 0.16 },
      { id: 'd0', name: '2: D0 (GPIO)', gx: -2, gz: 1, pinY: 0.16 },
      { id: 'd1', name: '3: D1 (GPIO)', gx: -1, gz: 1, pinY: 0.16 },
      { id: 'd2', name: '4: D2~ (PWM)', gx: 0, gz: 1, pinY: 0.16 },
      { id: 'd3', name: '5: D3~ (PWM)', gx: 1, gz: 1, pinY: 0.16 },
      { id: 'd4', name: '6: D4 (GPIO)', gx: 2, gz: 1, pinY: 0.16 },
      { id: 'd5', name: '7: D5~ (PWM)', gx: 3, gz: 1, pinY: 0.16 },
      { id: 'gnd', name: '8: GND 接地', gx: 4, gz: 1, pinY: 0.16, polarity: '-' },
      { id: 'd6', name: '9: D6~ (PWM)', gx: 4, gz: -2, pinY: 0.16 },
      { id: 'd7', name: '10: D7 (GPIO)', gx: 3, gz: -2, pinY: 0.16 },
      { id: 'a3', name: '11: A3 (ADC/GPIO)', gx: 2, gz: -2, pinY: 0.16 },
      { id: 'a2', name: '12: A2 (ADC/GPIO)', gx: 1, gz: -2, pinY: 0.16 },
      { id: 'a1', name: '13: A1 (ADC/GPIO)', gx: 0, gz: -2, pinY: 0.16 },
      { id: 'a0', name: '14: A0 (ADC/GPIO)', gx: -1, gz: -2, pinY: 0.16 },
      { id: 'd8', name: '15: D8 (LED_BUILTIN)', gx: -2, gz: -2, pinY: 0.16 },
      { id: 'vcc', name: '16: VCC (+5V 供电)', gx: -3, gz: -2, pinY: 0.16, polarity: '+' }
    ],
    size: { w: 8 * PITCH + 0.16, h: 0.42, d: 3 * PITCH + 0.12 },
    bodyCenter: { x: 0.5 * PITCH, z: -0.5 * PITCH }
  },
  {
    modelId: 'rf-yk04',
    kind: 'rf_yk04',
    category: 'driver',
    name: 'KL-YK04 433MHz 四路无线接收模块',
    shortName: 'YK04 无线接收',
    specBadge: '5V · 4路 D0-D3',
    description: '5V 四路固定码接收板。面向元件面时，排针从左到右为 D0、D1、D2、D3、GND、VT、+5V。点击预览中的通道标记或右侧面板 A/B/C/D，可模拟遥控器按键。',
    maxVoltage: 6.2,
    maxCurrent: 0.03,
    pins: [
      { id: 'gnd', name: 'GND (负极)', gx: 1, gz: 0, pinY: 0.16, polarity: '-' },
      { id: 'vcc', name: '+5V (供电)', gx: 3, gz: 0, pinY: 0.16, polarity: '+' },
      { id: 'd0', name: 'D0 (键A)', gx: -3, gz: 0, pinY: 0.16 },
      { id: 'd1', name: 'D1 (键B)', gx: -2, gz: 0, pinY: 0.16 },
      { id: 'd2', name: 'D2 (键C)', gx: -1, gz: 0, pinY: 0.16 },
      { id: 'd3', name: 'D3 (键D)', gx: 0, gz: 0, pinY: 0.16 },
      { id: 'vt', name: 'VT (有效)', gx: 2, gz: 0, pinY: 0.16 }
    ],
    size: { w: 7 * PITCH + 0.24, h: 1.38, d: 0.40 }
  },
  {
    modelId: 'ic-l293d',
    kind: 'l293d',
    category: 'driver',
    name: 'L293D 双路 H 桥电机驱动芯片',
    shortName: 'L293D H桥驱动',
    specBadge: 'DIP-16 · 每通道 600mA',
    description: '双 H 桥驱动芯片。按 7.62mm 排距跨插面包板中槽。VCC1 接 5V 逻辑电源，VCC2 接与负载匹配的电源。每通道持续输出 600mA，非重复峰值 1.2A。',
    maxVoltage: 36,
    ratedCurrent: 0.6,
    maxCurrent: 1.2,
    maxPower: 3.5,
    pins: [
      { id: 'en12', name: '1: 1,2EN 使能A', gx: -3, gz: 1, pinY: 0.16 },
      { id: 'in1', name: '2: 1A 输入1', gx: -2, gz: 1, pinY: 0.16 },
      { id: 'out1', name: '3: 1Y 输出1', gx: -1, gz: 1, pinY: 0.16 },
      { id: 'gnd1', name: '4: GND 接地', gx: 0, gz: 1, pinY: 0.16, polarity: '-' },
      { id: 'gnd2', name: '5: GND 接地', gx: 1, gz: 1, pinY: 0.16, polarity: '-', connectedTo: 'gnd1' },
      { id: 'out2', name: '6: 2Y 输出2', gx: 2, gz: 1, pinY: 0.16 },
      { id: 'in2', name: '7: 2A 输入2', gx: 3, gz: 1, pinY: 0.16 },
      { id: 'vcc2', name: '8: VCC2 电机+', gx: 4, gz: 1, pinY: 0.16, polarity: '+' },
      { id: 'en34', name: '9: 3,4EN 使能B', gx: 4, gz: -2, pinY: 0.16 },
      { id: 'in3', name: '10: 3A 输入3', gx: 3, gz: -2, pinY: 0.16 },
      { id: 'out3', name: '11: 3Y 输出3', gx: 2, gz: -2, pinY: 0.16 },
      { id: 'gnd3', name: '12: GND 接地', gx: 1, gz: -2, pinY: 0.16, polarity: '-', connectedTo: 'gnd1' },
      { id: 'gnd4', name: '13: GND 接地', gx: 0, gz: -2, pinY: 0.16, polarity: '-', connectedTo: 'gnd1' },
      { id: 'out4', name: '14: 4Y 输出4', gx: -1, gz: -2, pinY: 0.16 },
      { id: 'in4', name: '15: 4A 输入4', gx: -2, gz: -2, pinY: 0.16 },
      { id: 'vcc1', name: '16: VCC1 逻辑5V+', gx: -3, gz: -2, pinY: 0.16, polarity: '+' }
    ],
    size: { w: 8 * PITCH + 0.16, h: 0.42, d: 3 * PITCH + 0.12 },
    bodyCenter: { x: 0.5 * PITCH, z: -0.5 * PITCH }
  },

  // ========= SEMICONDUCTORS & SENSORS =========
  {
    modelId: 'trans-s8050',
    kind: 'npn',
    category: 'semiconductor',
    name: 'S8050 NPN 通用三极管 (TO-92)',
    shortName: 'S8050 三极管',
    specBadge: 'NPN · β≈100 · 0.8A',
    description: '电子实验室万金油 NPN 开关/放大三极管（面向平面从左到右为 E-B-C）：基极 B 通入几毫安小电流（Vbe>0.65V），即可在 C-E 间放大百倍驱动蜂鸣器、灯组或直流马达！',
    maxCurrent: 0.8,
    maxPower: 0.625,
    pins: [
      { id: 'e', name: 'E 发射极', gx: -1, gz: 0, pinY: 0.16 },
      { id: 'b', name: 'B 基极 (控制)', gx: 0, gz: 0, pinY: 0.16 },
      { id: 'c', name: 'C 集电极', gx: 1, gz: 0, pinY: 0.16 }
    ],
    size: { w: 0.58, h: 0.54, d: 0.34 }
  },
  {
    modelId: 'mosfet-irlz44n',
    kind: 'nmos',
    category: 'semiconductor',
    name: 'IRLZ44N 逻辑级 N 沟道 MOSFET (TO-220)',
    shortName: 'IRLZ44N MOSFET',
    specBadge: 'N 沟道 · 4.5V 驱动',
    description: '增强型 N 沟道 MOSFET。导通取决于栅源电压 VGS，常用于低侧控制电机和灯。正面从左到右为 G、D、S，金属安装片与漏极相通。',
    maxVoltage: 55,
    maxPower: 2.5,
    pins: [
      { id: 'g', name: '1 · G 栅极', gx: -1, gz: 0, pinY: 0.18 },
      { id: 'd', name: '2 · D 漏极', gx: 0, gz: 0, pinY: 0.18 },
      { id: 's', name: '3 · S 源极', gx: 1, gz: 0, pinY: 0.18 }
    ],
    size: { w: 1.02, h: 1.42, d: 0.48 },
    bodyCenter: { x: 0, z: -0.27 }
  },
  {
    modelId: 'ic-ne555',
    kind: 'ne555',
    category: 'semiconductor',
    name: 'NE555 精密定时器 (DIP-8)',
    shortName: 'NE555 定时器',
    specBadge: '4.5–16V · 定时 / 振荡',
    description: '外接电阻、电容可搭建单稳态延时或自激振荡。RESET 低有效，CONT 控制阈值，DISCH 在输出为低时放电。',
    maxVoltage: 16,
    maxPower: 0.55,
    pins: dip8Pins([
      ['gnd', 'GND 接地', '-'], ['trig', 'TRIG 触发'], ['out', 'OUT 输出'], ['reset', 'RESET 低有效复位'],
      ['cont', 'CONT 控制电压'], ['thres', 'THRES 阈值'], ['disch', 'DISCH 放电'], ['vcc', 'VCC 电源', '+']
    ]),
    size: DIP8_SIZE,
    bodyCenter: DIP8_CENTER
  },
  {
    modelId: 'ic-lm393',
    kind: 'lm393',
    category: 'semiconductor',
    name: 'LM393 双电压比较器 (DIP-8)',
    shortName: 'LM393 比较器',
    specBadge: '双通道 · 开集电极',
    description: '两路独立比较器。反相输入高于同相输入时，输出拉低；其余有效输入状态下输出高阻，需外接上拉获得高电平。输入共模上限约为 VCC−1.5V。',
    maxVoltage: 36,
    maxPower: 0.45,
    pins: dip8Pins([
      ['out1', 'OUT1 输出'], ['in1n', 'IN1− 反相输入'], ['in1p', 'IN1+ 同相输入'], ['gnd', 'GND 接地', '-'],
      ['in2p', 'IN2+ 同相输入'], ['in2n', 'IN2− 反相输入'], ['out2', 'OUT2 输出'], ['vcc', 'VCC 电源', '+']
    ]),
    size: DIP8_SIZE,
    bodyCenter: DIP8_CENTER
  },
  {
    modelId: 'ldr-gl5528',
    kind: 'ldr',
    category: 'semiconductor',
    name: 'GL5528 光敏电阻 (LDR)',
    shortName: 'GL5528 光敏',
    specBadge: '1kΩ~100kΩ · 光控',
    description: '环境越亮阻值越小（强光 ~1kΩ）、越暗阻值越大（全黑 ~100kΩ）。选中或预览时可调节环境光照，配合 10kΩ 电位器与 S8050 三极管即可搭出“天黑自动亮灯”电路！',
    resistance: 10000,
    maxPower: 0.1,
    pins: [
      { id: 'a', name: 'LEG1', gx: 0, gz: 0, pinY: 0.21 },
      { id: 'b', name: 'LEG2', gx: 1, gz: 0, pinY: 0.21 }
    ],
    size: { w: 0.44, h: 0.33, d: 0.40 },
    bodyCenter: { x: 0.5 * PITCH, z: 0 }
  },
  {
    modelId: 'relay-5v',
    kind: 'relay',
    category: 'semiconductor',
    name: '5V 电磁继电器 (SRD-05VDC-SL-C)',
    shortName: '5V 电磁继电器',
    specBadge: '5V线圈 · 5脚 SPDT',
    description: '5V 线圈与触点电气隔离。线圈吸合时，公共端 COM 从常闭 NC 切换到常开 NO。采用 PCB 焊脚布局。',
    maxVoltage: 6,
    maxCurrent: 7,
    maxPower: 1.0,
    bodyColor: 0x0284c7,
    pins: [
      { id: 'coil1', name: 'COIL1 线圈', gx: -6.5 / PITCH_MM, gz: -6 / PITCH_MM, pinY: 0.32 },
      { id: 'coil2', name: 'COIL2 线圈', gx: -6.5 / PITCH_MM, gz: 6 / PITCH_MM, pinY: 0.32 },
      { id: 'com', name: 'COM 公共端', gx: -8.5 / PITCH_MM, gz: 0, pinY: 0.32 },
      { id: 'nc', name: 'NC 常闭触点', gx: 5.7 / PITCH_MM, gz: -6 / PITCH_MM, pinY: 0.32 },
      { id: 'no', name: 'NO 常开触点', gx: 5.7 / PITCH_MM, gz: 6 / PITCH_MM, pinY: 0.32 }
    ],
    size: { w: 1.92, h: 1.34, d: 1.52 },
    bodyCenter: { x: -0.10, z: 0 }
  },

  // ========= MOTORS =========
  {
    modelId: 'motor-130',
    kind: 'motor',
    category: 'motor',
    name: '130 玩具直流马达',
    shortName: '130 直流马达',
    specBadge: '3-9V · 4.5Ω',
    description: '经典有刷直流马达，随电流正反向真实正反转；内置反电动势与堵转物理模型，选中后可点击“模拟堵转”观察电流暴涨与过热！',
    internalResistance: 4.5,
    maxCurrent: 1.4,
    maxPower: 6.5,
    pins: [
      { id: 'pos', name: 'M+ (正极焊片)', gx: -3, gz: -1, pinY: 0.42 },
      { id: 'neg', name: 'M- (负极焊片)', gx: -3, gz: 1, pinY: 0.42 }
    ],
    size: { w: 1.78, h: 0.84, d: 1.06 },
    bodyCenter: { x: 0.16, z: 0 }
  },
  {
    modelId: 'motor-280',
    kind: 'motor',
    category: 'motor',
    name: '280 强磁驱动直流马达',
    shortName: '280 驱动马达',
    specBadge: '6-9V · 3.2Ω',
    description: '玩具遥控车后轮主驱常用马达，扭矩大、启动电流更高；靠近齿轮或车轮摆放时可联动带动传动机构旋转！',
    internalResistance: 3.2,
    maxCurrent: 2.2,
    maxPower: 10.0,
    pins: [
      { id: 'pos', name: 'M+ (正极焊片)', gx: -4, gz: -1, pinY: 0.52 },
      { id: 'neg', name: 'M- (负极焊片)', gx: -4, gz: 1, pinY: 0.52 }
    ],
    size: { w: 2.24, h: 1.12, d: 1.12 },
    bodyCenter: { x: 0.18, z: 0 }
  },

  // ========= MECHANICAL: CHASSIS & DECKS =========
  {
    modelId: 'chassis-rc',
    kind: 'chassis',
    category: 'chassis',
    name: '2WD 亚克力小车底盘',
    shortName: '小车底盘',
    specBadge: '210×130mm(可调)',
    description: '架空离地的透明蓝亚克力小车底盘（支持自定义长宽，轮槽与传动窗自动适配元件库驱动轮）；拖拽电池、马达或二层支架到上方即可自动落盘叠放！',
    pins: [],
    size: { w: 8.4, h: 0.16, d: 5.2 },
    deckSurfaceY: 0.72
  },
  {
    modelId: 'deck-upper',
    kind: 'deck',
    category: 'chassis',
    name: '双层铜柱支架载板',
    shortName: '二层支架板',
    specBadge: '185×110mm(可调)',
    description: '带 4 根黄铜隔离柱的透明二层安装板（支持自定义长宽）；摆在底盘或桌面上，再把面包板/开关/灯拖到顶面即可搭建双层立体电路并跨层飞线！',
    pins: [],
    size: { w: 7.4, h: 1.56, d: 4.4 },
    deckSurfaceY: 1.56
  },

  // ========= MECHANICAL: DRIVETRAIN & WHEELS (gear -> axle -> drive wheel -> caster) =========
  {
    modelId: 'gear-spur',
    kind: 'gear',
    category: 'drivetrain',
    name: '尼龙减速直齿轮',
    shortName: '减速直齿轮',
    specBadge: `24齿(可调) · 模数 ${GEAR_MODULE_MM}`,
    description: '支持 10~36 齿自定义的平行轴直齿轮。套在车轴上与横置马达主动小齿（10齿）外啮合时，按真实齿数比反向减速并放大扭矩。',
    pins: [],
    size: { w: 0.24, h: 0.94, d: 0.94 }
  },
  {
    modelId: 'axle-steel',
    kind: 'axle',
    category: 'drivetrain',
    name: '不锈钢驱动车轴',
    shortName: '不锈钢车轴',
    specBadge: 'Ø3mm · 125mm(可调)',
    description: '支持 60~220mm 自定义长度的金属传动光轴，拖近轮胎或齿轮即可自动旋转并抬升同轴装配；搭配加长轴可轻松容纳 130/280 马达与减速齿轮。',
    pins: [],
    size: { w: 0.28, h: 0.28, d: 5.0 }
  },
  {
    modelId: 'wheel-rubber',
    kind: 'wheel',
    category: 'drivetrain',
    name: '橡胶驱动轮胎',
    shortName: '橡胶轮胎',
    specBadge: 'Ø44.5mm · 胎纹',
    description: '高抓地力黑色橡胶胎 + 黄色轮毂，装配在马达输出轴或不锈钢车轴附近时，马达通电旋转会自动带动车轮同步转动！',
    pins: [],
    size: { w: 0.64, h: 1.78, d: 1.78 }
  },
  {
    modelId: 'caster-wheel',
    kind: 'caster',
    category: 'drivetrain',
    name: '万向支撑从动轮',
    shortName: '万向从动轮',
    specBadge: '360° 支撑轮',
    description: '装在小车底盘前端下方的金属钢珠万向支撑轮，总高与底盘离地间隙精准匹配，稳稳撑起车头。',
    pins: [],
    size: { w: 0.86, h: 0.56, d: 0.86 }
  }
];

export const CATALOG_MAP = new Map<string, SimPartCatalogItem>(
  PART_CATALOG.map((item) => [item.modelId, item])
);

export function getCatalogItem(modelId: string): SimPartCatalogItem {
  const item = CATALOG_MAP.get(modelId);
  if (!item) throw new Error(`Unknown catalog model: ${modelId}`);
  return item;
}

export function getSwitchPositionLabel(spec: SimPartCatalogItem, firstPosition: boolean): string {
  if (spec.pins.length === 3) return firstPosition ? 'A–COM' : 'B–COM';
  return firstPosition ? '闭合 ON' : '断开 OFF';
}

/** Rotate integer (or fractional) grid/local offset (gx, gz) by rotQuarter * 90° clockwise around Y */
export function rotateGridOffset(gx: number, gz: number, rotQuarter: number): [number, number] {
  const r = ((rotQuarter % 4) + 4) % 4;
  if (r === 0) return [gx, gz];
  if (r === 1) return [-gz, gx];
  if (r === 2) return [-gx, -gz];
  return [gz, -gx];
}

/** Compute world X/Z coordinate of a component pin */
export function getPinWorldXZ(
  compX: number,
  compZ: number,
  rotQuarter: number,
  gx: number,
  gz: number
): { x: number; z: number } {
  const [rx, rz] = rotateGridOffset(gx, gz, rotQuarter);
  return {
    x: compX + rx * PITCH,
    z: compZ + rz * PITCH
  };
}
