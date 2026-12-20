import { PITCH } from './catalog';
import { SimProjectSnapshot } from './types';

export interface SimPreset {
  id: string;
  name: string;
  summary: string;
  build: () => SimProjectSnapshot;
}

/**
 * Helper to compute exact world (x, z) matching breadboard centered at (0, 0) column/row grid:
 * col 1..30 -> gx = -15 + col
 * row A..E -> gz = -5..-1; row F..J -> gz = +1..+5
 */
const colX = (col: number) => (-15 + col) * PITCH;
const rowZ = (gz: number) => gz * PITCH;

export const SIM_PRESETS: SimPreset[] = [
  {
    id: 'breadboard-led',
    name: '实验 1：面包板 LED 限流电路（推荐入门）',
    summary: '7.4V 电池经 KCD1 开关接入面包板电源轨，220Ω 限流电阻与红 LED 直接插在面包板上自动导通！点击运行后可点击开关本体控制亮灭。',
    build: () => ({
      components: [
        { uid: 'bb1', modelId: 'breadboard-400', x: 0, z: 0, rotQuarter: 0 },
        { uid: 'bat1', modelId: 'bat-2s', x: -24 * PITCH, z: -3 * PITCH, rotQuarter: 0 },
        // KCD1 switch plugged on breadboard cols 5 & 7, row B (gz=-4)
        { uid: 'sw1', modelId: 'sw-kcd1', x: colX(6), z: rowZ(-4), rotQuarter: 0, switchClosed: true },
        // 220Ω resistor spanning cols 7 -> 11, row C (gz=-3) — shares col 7 strip with switch OUT!
        { uid: 'r1', modelId: 'res-220', x: colX(9), z: rowZ(-3), rotQuarter: 0 },
        // 5mm Red LED (1-pitch 2.54mm!) spanning cols 11 -> 12, row D (gz=-2) — shares col 11 strip with resistor!
        { uid: 'led1', modelId: 'led-red', x: colX(11), z: rowZ(-2), rotQuarter: 0 }
      ],
      wires: [
        { uid: 'w1', from: { type: 'pin', compUid: 'bat1', pinId: 'pos' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TP1' }, color: 0xef4444 },
        { uid: 'w2', from: { type: 'pin', compUid: 'bat1', pinId: 'neg' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN1' }, color: 0x475569 },
        { uid: 'w3', from: { type: 'hole', boardUid: 'bb1', holeId: 'TP5' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A5' }, color: 0xef4444 },
        { uid: 'w4', from: { type: 'hole', boardUid: 'bb1', holeId: 'A12' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN11' }, color: 0x475569 }
      ]
    })
  },
  {
    id: 'led-burnout',
    name: '实验 2：不加电阻烧毁 LED 演示',
    summary: '9V 电池直接接在红 LED 两脚（无任何限流电阻），点击“运行仿真”观察真实过流发热、冒烟与焦黑烧毁诊断！',
    build: () => ({
      components: [
        { uid: 'bb1', modelId: 'breadboard-400', x: 0, z: 0, rotQuarter: 0 },
        { uid: 'bat1', modelId: 'bat-9v', x: -22 * PITCH, z: -2 * PITCH, rotQuarter: 0 },
        { uid: 'led1', modelId: 'led-red', x: colX(11), z: rowZ(-3), rotQuarter: 0 }
      ],
      wires: [
        { uid: 'w1', from: { type: 'pin', compUid: 'bat1', pinId: 'pos' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A11' }, color: 0xef4444 },
        { uid: 'w2', from: { type: 'hole', boardUid: 'bb1', holeId: 'A12' }, to: { type: 'pin', compUid: 'bat1', pinId: 'neg' }, color: 0x475569 }
      ]
    })
  },
  {
    id: 'cap-reservoir',
    name: '实验 3：1000µF 电容蓄水池断电续航实验',
    summary: '运行后先给 1000µF 大电容充满电，再点击开关断开电源，观察大电容像蓄水池一样继续给蓝 LED 供电并缓缓变暗！',
    build: () => ({
      components: [
        { uid: 'bb1', modelId: 'breadboard-400', x: 0, z: 0, rotQuarter: 0 },
        { uid: 'bat1', modelId: 'bat-2s', x: -24 * PITCH, z: -3 * PITCH, rotQuarter: 0 },
        { uid: 'sw1', modelId: 'sw-kcd1', x: colX(6), z: rowZ(-4), rotQuarter: 0, switchClosed: true },
        // 1000µF cap spanning center DIP channel on col 10: E10(+) & F10(-)
        { uid: 'c1', modelId: 'cap-1000u', x: colX(10), z: rowZ(0), rotQuarter: 0 },
        // 220Ω resistor from col 10 -> col 14 on row C (gz=-3)
        { uid: 'r1', modelId: 'res-220', x: colX(12), z: rowZ(-3), rotQuarter: 0 },
        // 5mm Blue LED (1-pitch) spanning col 14 -> col 15 on row D (gz=-2)
        { uid: 'led1', modelId: 'led-blue', x: colX(14), z: rowZ(-2), rotQuarter: 0 }
      ],
      wires: [
        { uid: 'w1', from: { type: 'pin', compUid: 'bat1', pinId: 'pos' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A5' }, color: 0xef4444 },
        { uid: 'w2', from: { type: 'hole', boardUid: 'bb1', holeId: 'A7' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A10' }, color: 0xf59e0b },
        { uid: 'w3', from: { type: 'hole', boardUid: 'bb1', holeId: 'J10' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BN8' }, color: 0x475569 },
        { uid: 'w4', from: { type: 'hole', boardUid: 'bb1', holeId: 'A15' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'J15' }, color: 0x475569 },
        { uid: 'w5', from: { type: 'hole', boardUid: 'bb1', holeId: 'I15' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BN14' }, color: 0x475569 },
        { uid: 'w6', from: { type: 'hole', boardUid: 'bb1', holeId: 'BN1' }, to: { type: 'pin', compUid: 'bat1', pinId: 'neg' }, color: 0x475569 }
      ]
    })
  },
  {
    id: 'motor-stall',
    name: '实验 4：130 马达旋转与堵转过流实验',
    summary: '7.4V 电池经 KCD1 开关驱动 130 直流马达。运行后点击选中马达，在右侧勾选“模拟堵转”，打开热成像观察电流暴涨与发烫！',
    build: () => ({
      components: [
        { uid: 'bat1', modelId: 'bat-2s', x: -13 * PITCH, z: 0, rotQuarter: 0 },
        { uid: 'sw1', modelId: 'sw-kcd1', x: -2 * PITCH, z: -3 * PITCH, rotQuarter: 0, switchClosed: true },
        { uid: 'm1', modelId: 'motor-130', x: 9 * PITCH, z: 0, rotQuarter: 0, stalled: false }
      ],
      wires: [
        { uid: 'w1', from: { type: 'pin', compUid: 'bat1', pinId: 'pos' }, to: { type: 'pin', compUid: 'sw1', pinId: 'p1' }, color: 0xef4444 },
        { uid: 'w2', from: { type: 'pin', compUid: 'sw1', pinId: 'p2' }, to: { type: 'pin', compUid: 'm1', pinId: 'pos' }, color: 0xfacc15 },
        { uid: 'w3', from: { type: 'pin', compUid: 'm1', pinId: 'neg' }, to: { type: 'pin', compUid: 'bat1', pinId: 'neg' }, color: 0x475569 }
      ]
    })
  },
  {
    id: 'dual-deck-rc',
    name: '实验 5：双层小车立体跨层飞线演示',
    summary: '一层底盘装电池、130 马达、齿轮车轴与轮胎；二层铜柱架装总开关与绿 LED 指示灯，立体跨层飞线供电！运行后点击二层开关可同时控制指示灯与一层车轮启停。',
    build: () => ({
      components: [
        // Layer 1: Elevated 2WD Acrylic chassis (plate Y=0.56..0.72) + front ball caster + 2nd-tier brass deck + coaxial rear drivetrain
        // Rear axle, 24T spur gear & left/right wheels sit strictly coaxial along World Z at X = -8*PITCH, Y = 0.89!
        // Transverse 130 motor (rotQuarter = 1, Y = 0.72, shaft Y = 1.14) meshes its 10T brass pinion cleanly into g1 (dist = 0.613 vs ideal 0.612)!
        { uid: 'ch1', modelId: 'chassis-rc', x: 0, y: 0, z: 0, rotQuarter: 0 },
        { uid: 'cast1', modelId: 'caster-wheel', x: 11 * PITCH, y: 0, z: 0, rotQuarter: 0 },
        { uid: 'deck1', modelId: 'deck-upper', x: 0, y: 0.72, z: 0, rotQuarter: 0 },
        { uid: 'bat1', modelId: 'bat-2s', x: 6 * PITCH, y: 0.72, z: 0, rotQuarter: 2 },
        { uid: 'm1', modelId: 'motor-130', x: -6 * PITCH, y: 0.72, z: -2 * PITCH, rotQuarter: 1, stalled: false },
        { uid: 'g1', modelId: 'gear-spur', x: -8 * PITCH, y: 0.43, z: 1 * PITCH, rotQuarter: 1, customValue: 24 },
        { uid: 'ax1', modelId: 'axle-steel', x: -8 * PITCH, y: 0.75, z: 0, rotQuarter: 0, customValue: 125 },
        { uid: 'whL', modelId: 'wheel-rubber', x: -8 * PITCH, y: 0, z: -8 * PITCH, rotQuarter: 1 },
        { uid: 'whR', modelId: 'wheel-rubber', x: -8 * PITCH, y: 0, z: 8 * PITCH, rotQuarter: 1 },
        // Layer 2 (y = 2.28, sitting right on top of the upper acrylic deck!)
        { uid: 'sw1', modelId: 'sw-kcd1', x: -5 * PITCH, y: 2.28, z: -2 * PITCH, rotQuarter: 0, switchClosed: true },
        { uid: 'r1', modelId: 'res-220', x: 0, y: 2.28, z: -2 * PITCH, rotQuarter: 0 },
        { uid: 'led1', modelId: 'led-green', x: 5 * PITCH, y: 2.28, z: -2 * PITCH, rotQuarter: 0 }
      ],
      wires: [
        // Cross-layer: Layer 1 Battery+ -> Layer 2 Switch IN
        { uid: 'w1', from: { type: 'pin', compUid: 'bat1', pinId: 'pos' }, to: { type: 'pin', compUid: 'sw1', pinId: 'p1' }, color: 0xef4444 },
        // Layer 2 Switch OUT -> Layer 2 220Ω Resistor -> Layer 2 Green LED
        { uid: 'w2', from: { type: 'pin', compUid: 'sw1', pinId: 'p2' }, to: { type: 'pin', compUid: 'r1', pinId: 'a' }, color: 0xf59e0b },
        { uid: 'w3', from: { type: 'pin', compUid: 'r1', pinId: 'b' }, to: { type: 'pin', compUid: 'led1', pinId: 'anode' }, color: 0x22c55e },
        // Cross-layer: Layer 2 LED Cathode -> Layer 1 Battery-
        { uid: 'w4', from: { type: 'pin', compUid: 'led1', pinId: 'cathode' }, to: { type: 'pin', compUid: 'bat1', pinId: 'neg' }, color: 0x475569 },
        // Cross-layer parallel branch: Layer 2 Switch OUT -> Layer 1 130 Motor+
        { uid: 'w5', from: { type: 'pin', compUid: 'sw1', pinId: 'p2' }, to: { type: 'pin', compUid: 'm1', pinId: 'pos' }, color: 0xfacc15 },
        // Layer 1 Motor- -> Layer 1 Battery-
        { uid: 'w6', from: { type: 'pin', compUid: 'm1', pinId: 'neg' }, to: { type: 'pin', compUid: 'bat1', pinId: 'neg' }, color: 0x475569 }
      ]
    })
  },
  {
    id: 'interactive-kit',
    name: '实验 6：按键蜂鸣器 + 电位器调光 + 二极管防反接',
    summary: '7.4V 电源经 1N4007 二极管防反接接入面包板；上支路用 10kΩ 电位器平滑调节绿 LED 亮度，下支路在预览模式下按住轻触按键即可触发 5V 有源蜂鸣器发声！',
    build: () => ({
      components: [
        { uid: 'bb1', modelId: 'breadboard-400', x: 0, z: 0, rotQuarter: 0 },
        { uid: 'bat1', modelId: 'bat-2s', x: -24 * PITCH, z: -3 * PITCH, rotQuarter: 0 },
        // 1N4007 reverse-polarity protection diode: C2(A) -> C6(K)
        { uid: 'd1', modelId: 'diode-1n4007', x: colX(4), z: rowZ(-3), rotQuarter: 0 },
        // Branch 1: 10kΩ rotary pot (C11=CCW, C12=Wiper, C13=CW) -> 220Ω resistor (D12..D16) -> Green LED (E16..E17)
        { uid: 'pot1', modelId: 'pot-10k', x: colX(12), z: rowZ(-3), rotQuarter: 0, customValue: 92 },
        { uid: 'r1', modelId: 'res-220', x: colX(14), z: rowZ(-2), rotQuarter: 0 },
        { uid: 'led1', modelId: 'led-green', x: colX(16), z: rowZ(-1), rotQuarter: 0 },
        // Branch 2: Tactile button (H11..H13, normally open) -> 5V active buzzer (H16..H18)
        { uid: 'btn1', modelId: 'btn-tact', x: colX(12), z: rowZ(3), rotQuarter: 0, switchClosed: false },
        { uid: 'buz1', modelId: 'buzzer-5v', x: colX(17), z: rowZ(3), rotQuarter: 0 }
      ],
      wires: [
        // Battery -> Diode A -> Top + Rail
        { uid: 'w1', from: { type: 'pin', compUid: 'bat1', pinId: 'pos' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A2' }, color: 0xef4444 },
        { uid: 'w2', from: { type: 'pin', compUid: 'bat1', pinId: 'neg' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN1' }, color: 0x475569 },
        { uid: 'w3', from: { type: 'hole', boardUid: 'bb1', holeId: 'A6' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TP6' }, color: 0xef4444 },
        // Potentiometer CW -> +Rail, CCW -> GND, LED cathode -> GND
        { uid: 'w4', from: { type: 'hole', boardUid: 'bb1', holeId: 'TP11' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A13' }, color: 0xf59e0b },
        { uid: 'w5', from: { type: 'hole', boardUid: 'bb1', holeId: 'A11' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN10' }, color: 0x475569 },
        { uid: 'w6', from: { type: 'hole', boardUid: 'bb1', holeId: 'A17' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN16' }, color: 0x475569 },
        // Tactile button -> Buzzer -> GND
        { uid: 'w7', from: { type: 'hole', boardUid: 'bb1', holeId: 'TP14' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'F11' }, color: 0xf59e0b },
        { uid: 'w8', from: { type: 'hole', boardUid: 'bb1', holeId: 'F13' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'F16' }, color: 0xfacc15 },
        { uid: 'w9', from: { type: 'hole', boardUid: 'bb1', holeId: 'F18' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN18' }, color: 0x475569 }
      ]
    })
  }
];
