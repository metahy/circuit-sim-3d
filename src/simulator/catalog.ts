import { SimCategory, SimDomain, SimPartCatalogItem, WirePaletteItem } from './types';

/**
 * Breadboard pitch = 0.28 world units (represents 2.54mm standard pitch cleanly in 3D).
 * Component sizes follow an intuitive demonstration-friendly hierarchy:
 * - Board-mounted components use compact, physically consistent proportions with unified body-connected pins.
 * - Macro parts (batteries, motors, wheels, chassis) preserve relative size order without overwhelming the workbench.
 */
export const PITCH = 0.28;
/** Vertical elevation step between Layer 1 (0), Layer 2 (1.6) and Layer 3 (3.2) */
export const LAYER_HEIGHT = 1.6;

export const DOMAIN_META: { id: SimDomain; label: string; icon: string }[] = [
  { id: 'circuit', label: '电子电路', icon: '⚡' },
  { id: 'mechanical', label: '机械结构', icon: '🚗' }
];

export const WIRE_PALETTE_ITEMS: WirePaletteItem[] = [
  { id: 'wire-red', name: '红色杜邦线', badge: '正极 VCC', color: 0xef4444, css: '#ef4444' },
  { id: 'wire-black', name: '灰黑杜邦线', badge: '负极 GND', color: 0x475569, css: '#64748b' },
  { id: 'wire-orange', name: '橙色杜邦线', badge: '5V 电源', color: 0xf59e0b, css: '#f59e0b' },
  { id: 'wire-yellow', name: '黄色杜邦线', badge: '马达 / 信号', color: 0xfacc15, css: '#facc15' },
  { id: 'wire-green', name: '绿色杜邦线', badge: '信号线', color: 0x22c55e, css: '#22c55e' },
  { id: 'wire-blue', name: '蓝色杜邦线', badge: '控制线', color: 0x38bdf8, css: '#38bdf8' }
];

export const CATEGORY_META: { id: SimCategory; domain: SimDomain; label: string; icon: string }[] = [
  { id: 'board', domain: 'circuit', label: '实验载板', icon: '🧩' },
  { id: 'power', domain: 'circuit', label: '电源与稳压', icon: '🔋' },
  { id: 'control', domain: 'circuit', label: '开关与控制', icon: '🎛️' },
  { id: 'resistor_diode', domain: 'circuit', label: '电阻与二极管', icon: '🧱' },
  { id: 'capacitor', domain: 'circuit', label: '电容元件', icon: '🧪' },
  { id: 'indicator', domain: 'circuit', label: '声光指示', icon: '💡' },
  { id: 'motor', domain: 'circuit', label: '动力电机', icon: '⚙️' },
  { id: 'chassis', domain: 'mechanical', label: '车身载板', icon: '🏗️' },
  { id: 'drivetrain', domain: 'mechanical', label: '传动与行走', icon: '🛞' }
];

export const PART_CATALOG: SimPartCatalogItem[] = [
  // ========= BREADBOARD =========
  {
    modelId: 'breadboard-400',
    kind: 'breadboard',
    category: 'board',
    name: '400孔标准面包板',
    shortName: '400孔面包板',
    specBadge: '30列 · 2.54mm',
    description: '免焊接原型实验板：上下电源轨整排横向连通，中间 30 列每列 A-E 5孔互连、F-J 5孔互连，中央凹槽隔离。拖拽元件靠近即自动磁吸插孔！',
    pins: [],
    size: { w: 30 * PITCH + 0.5, h: 0.28, d: 18 * PITCH + 0.35 }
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
    size: { w: 1.92, h: 0.78, d: 1.14 }
  },
  {
    modelId: 'reg-7805',
    kind: 'regulator',
    category: 'power',
    name: 'LM7805 5V 线性稳压芯片',
    shortName: 'LM7805 稳压',
    specBadge: '5.0V · 1.5A',
    description: '经典 TO-220 三端稳压器：将 7V~18V 电池电压稳定降至 5.0V 给单片机/接收机供电；压差越大发热越明显（热成像可见！）。',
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
    specBadge: '0.5A 限流',
    description: '小型玩具拨动开关，仅耐 0.5A；若用来控制大电流马达会真实发热冒烟烧毁！',
    maxCurrent: 0.5,
    bodyColor: 0x64748b,
    pins: [
      { id: 'p1', name: 'IN', gx: 0, gz: 0, pinY: 0.14 },
      { id: 'p2', name: 'COM', gx: 1, gz: 0, pinY: 0.14 }
    ],
    size: { w: 0.62, h: 0.44, d: 0.32 },
    bodyCenter: { x: 0.5 * PITCH, z: 0 }
  },
  {
    modelId: 'btn-tact',
    kind: 'button',
    category: 'control',
    name: '6×6mm 轻触按键开关',
    shortName: '轻触按键',
    specBadge: '点动 · 0.5A',
    description: '常开点动轻触微动开关：预览模式下按住接通、松开自动弹起断开！适合做门铃、蜂鸣器触发或单片机按键输入。',
    maxCurrent: 0.5,
    bodyColor: 0x263142,
    pins: [
      { id: 'p1', name: 'PIN1', gx: -1, gz: 0, pinY: 0.21 },
      { id: 'p2', name: 'PIN2', gx: 1, gz: 0, pinY: 0.21 }
    ],
    size: { w: 0.62, h: 0.45, d: 0.44 }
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
    size: { w: 0.46, h: 0.56, d: 0.46 },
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
    size: { w: 0.46, h: 0.56, d: 0.46 },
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
    size: { w: 0.46, h: 0.56, d: 0.46 },
    bodyCenter: { x: 0.5 * PITCH, z: 0 }
  },
  {
    modelId: 'buzzer-5v',
    kind: 'buzzer',
    category: 'indicator',
    name: '5V 有源蜂鸣器 (TMB12A05)',
    shortName: '5V 蜂鸣器',
    specBadge: '5V · 真实发声',
    description: '内置震荡源的有源蜂鸣器，正向通电（2.2V~9V）即发出清脆“滴—”蜂鸣声并显示声波纹；反接不响，超压 12V 会烧毁！',
    forwardVoltage: 1.8,
    internalResistance: 150,
    polarized: true,
    maxVoltage: 12,
    maxCurrent: 0.08,
    maxPower: 0.6,
    bodyColor: 0x1e2634,
    pins: [
      { id: 'pos', name: '+ 正极 (+)', gx: -1, gz: 0, pinY: 0.16, polarity: '+' },
      { id: 'neg', name: '- 负极 (-)', gx: 1, gz: 0, pinY: 0.16, polarity: '-' }
    ],
    size: { w: 0.67, h: 0.42, d: 0.67 }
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
    description: '架空离地的透明蓝亚克力小车底盘（支持自定义长宽，轮槽与传动窗自动适配 Ø65mm 轮胎）；拖拽电池、马达或二层支架到上方即可自动落盘叠放！',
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
    specBadge: '24齿(可调) · 模数0.5',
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
    name: '65mm 橡胶驱动轮胎',
    shortName: '橡胶轮胎',
    specBadge: 'Ø65mm · 胎纹',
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
