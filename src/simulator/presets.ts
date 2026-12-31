import { getBoardHoleDef } from './breadboard';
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
 * row A..E -> gz = -6..-2; row F..J -> gz = +1..+5
 */
const colX = (col: number) => (-15 + col) * PITCH;
const colX830 = (col: number) => (-32 + col) * PITCH;
const rowZ = (row: string) => getBoardHoleDef('breadboard-400', `${row}1`)!.gz * PITCH;

export const SIM_PRESETS: SimPreset[] = [
  {
    id: 'breadboard-led',
    name: '实验 1：面包板 LED 限流电路（推荐入门）',
    summary: '7.4V 电池经 KCD1 开关接入面包板电源轨，220Ω 限流电阻与红 LED 直接插在面包板上自动导通！点击运行后可点击开关本体控制亮灭。',
    build: () => ({
      components: [
        { uid: 'bb1', modelId: 'breadboard-400', x: 0, z: 0, rotQuarter: 0 },
        { uid: 'bat1', modelId: 'bat-2s', x: -24 * PITCH, z: -3 * PITCH, rotQuarter: 0 },
        { uid: 'sw1', modelId: 'sw-kcd1', x: colX(6), z: rowZ('B'), rotQuarter: 0, switchClosed: true },
        { uid: 'r1', modelId: 'res-220', x: colX(9), z: rowZ('C'), rotQuarter: 0 },
        { uid: 'led1', modelId: 'led-red', x: colX(11), z: rowZ('D'), rotQuarter: 0 }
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
        { uid: 'led1', modelId: 'led-red', x: colX(11), z: rowZ('C'), rotQuarter: 0 }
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
        { uid: 'sw1', modelId: 'sw-kcd1', x: colX(6), z: rowZ('B'), rotQuarter: 0, switchClosed: true },
        // Keep the capacitor on one strip bank: its two-pitch footprint is narrower than the DIP gap.
        { uid: 'c1', modelId: 'cap-1000u', x: colX(11), z: rowZ('E'), rotQuarter: 3 },
        { uid: 'r1', modelId: 'res-220', x: colX(12), z: rowZ('C'), rotQuarter: 0 },
        { uid: 'led1', modelId: 'led-blue', x: colX(14), z: rowZ('D'), rotQuarter: 0 }
      ],
      wires: [
        { uid: 'w1', from: { type: 'pin', compUid: 'bat1', pinId: 'pos' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A5' }, color: 0xef4444 },
        { uid: 'w2', from: { type: 'hole', boardUid: 'bb1', holeId: 'A7' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A10' }, color: 0xf59e0b },
        { uid: 'w3', from: { type: 'hole', boardUid: 'bb1', holeId: 'A12' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BN8' }, color: 0x475569 },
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
        { uid: 'ax1', modelId: 'axle-steel', x: -8 * PITCH, y: 0.75, z: 0, rotQuarter: 0, customValue: 125, mechanicalMates: ['g1', 'whL', 'whR'] },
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
        { uid: 'd1', modelId: 'diode-1n4007', x: colX(4), z: rowZ('C'), rotQuarter: 0 },
        // Branch 1: 10kΩ rotary pot (C11=CCW, C12=Wiper, C13=CW) -> 220Ω resistor (D12..D16) -> Green LED (E16..E17)
        { uid: 'pot1', modelId: 'pot-10k', x: colX(12), z: rowZ('C'), rotQuarter: 0, customValue: 92 },
        { uid: 'r1', modelId: 'res-220', x: colX(14), z: rowZ('D'), rotQuarter: 0 },
        { uid: 'led1', modelId: 'led-green', x: colX(16), z: rowZ('E'), rotQuarter: 0 },
        // Tactile contacts occupy columns 11 and 14 on the lower strip bank.
        { uid: 'btn1', modelId: 'btn-tact', x: colX(12), z: rowZ('H'), rotQuarter: 0, switchClosed: false },
        { uid: 'buz1', modelId: 'buzzer-5v', x: colX(17), z: rowZ('H'), rotQuarter: 0 }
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
        { uid: 'w8', from: { type: 'hole', boardUid: 'bb1', holeId: 'F14' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'F16' }, color: 0xfacc15 },
        { uid: 'w9', from: { type: 'hole', boardUid: 'bb1', holeId: 'F19' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN18' }, color: 0x475569 }
      ]
    })
  },
  {
    id: 'wireless-hbridge',
    name: '实验 7：YK04 无线遥控 + L293D 双H桥双向驱动（830孔大板）',
    summary: '7.4V 电源经 LM7805 稳压成 5V 给 YK04 与 L293D 逻辑端供电。预览模式下按住 YK04 的通道标记 A/B 可遥控马达正反转，C/D 可控制 RGB 三色灯混色。',
    build: () => ({
      components: [
        { uid: 'bb1', modelId: 'breadboard-830', x: 0, z: 0, rotQuarter: 0 },
        { uid: 'bat1', modelId: 'bat-2s', x: -40 * PITCH, z: -2 * PITCH, rotQuarter: 0 },
        // LM7805 5V regulator: B5(IN), B6(GND), B7(OUT)
        { uid: 'reg1', modelId: 'reg-7805', x: colX830(6), z: rowZ('B'), rotQuarter: 0 },
        // 100uF 5V decoupling capacitor spanning Bottom +5V (BP10, gx=-19, gz=7) & GND (BN10, gx=-19, gz=8)
        { uid: 'c1', modelId: 'cap-100u', x: -19 * PITCH, z: rowZ('BP'), rotQuarter: 0 },
        // KL-YK04: C15..C18 data, C19 GND, C20 VT, C21 +5V.
        { uid: 'rf1', modelId: 'rf-yk04', x: colX830(18), z: rowZ('C'), rotQuarter: 0, customValue: 0 },
        // TI L293D DIP-16 spanning center channel: E32..E39 & F32..F39 (gx = -3..+4 -> center at col 35)
        { uid: 'ic1', modelId: 'ic-l293d', x: colX830(35), z: 0, rotQuarter: 0 },
        // 130 DC Motor driven by L293D channel A (1Y / 2Y)
        { uid: 'm1', modelId: 'motor-130', x: colX830(36), z: 13 * PITCH, rotQuarter: 0, stalled: false },
        // 2x 220Ω resistors + 4-pin RGB LED driven by YK04 D2(C) & D3(D)
        { uid: 'r1', modelId: 'res-220', x: colX830(48), z: rowZ('C'), rotQuarter: 0 },
        { uid: 'r2', modelId: 'res-220', x: colX830(50), z: rowZ('G'), rotQuarter: 0 },
        { uid: 'rgb1', modelId: 'led-rgb', x: colX830(55), z: rowZ('D'), rotQuarter: 0 }
      ],
      wires: [
        // 7.4V Battery -> Top Rail (+7.4V power rail & GND)
        { uid: 'w1', from: { type: 'pin', compUid: 'bat1', pinId: 'pos' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TP1' }, color: 0xef4444 },
        { uid: 'w2', from: { type: 'pin', compUid: 'bat1', pinId: 'neg' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN1' }, color: 0x475569 },
        // Tie Top GND & Bottom GND together
        { uid: 'w3', from: { type: 'hole', boardUid: 'bb1', holeId: 'TN4' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BN4' }, color: 0x475569 },
        // LM7805: IN(A5)<-7.4V, GND(A6)<-GND, OUT(E7)->Bottom +5V Rail(BP7)
        { uid: 'w4', from: { type: 'hole', boardUid: 'bb1', holeId: 'TP5' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A5' }, color: 0xef4444 },
        { uid: 'w5', from: { type: 'hole', boardUid: 'bb1', holeId: 'A6' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN6' }, color: 0x475569 },
        { uid: 'w6', from: { type: 'hole', boardUid: 'bb1', holeId: 'E7' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BP7' }, color: 0xf59e0b },
        { uid: 'w7', from: { type: 'hole', boardUid: 'bb1', holeId: 'A19' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN15' }, color: 0x475569 },
        { uid: 'w8', from: { type: 'hole', boardUid: 'bb1', holeId: 'E21' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BP16' }, color: 0xf59e0b },
        // L293D power & enable: VCC1(A32)<-+5V(BP24), 1,2EN(J32)<-+5V(BP28), GND(J35)->BN31, VCC2(J39)<-7.4V(TP35)
        { uid: 'w9', from: { type: 'hole', boardUid: 'bb1', holeId: 'BP24' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A32' }, color: 0xf59e0b },
        { uid: 'w10', from: { type: 'hole', boardUid: 'bb1', holeId: 'BP28' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'J32' }, color: 0xf59e0b },
        { uid: 'w11', from: { type: 'hole', boardUid: 'bb1', holeId: 'J35' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BN31' }, color: 0x475569 },
        { uid: 'w12', from: { type: 'hole', boardUid: 'bb1', holeId: 'TP35' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'J39' }, color: 0xef4444 },
        { uid: 'w13', from: { type: 'hole', boardUid: 'bb1', holeId: 'E15' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'H33' }, color: 0x22c55e },
        { uid: 'w14', from: { type: 'hole', boardUid: 'bb1', holeId: 'E16' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'H38' }, color: 0x38bdf8 },
        // L293D 1Y(I34) & 2Y(I37) -> 130 DC Motor
        { uid: 'w15', from: { type: 'hole', boardUid: 'bb1', holeId: 'I34' }, to: { type: 'pin', compUid: 'm1', pinId: 'pos' }, color: 0xfacc15 },
        { uid: 'w16', from: { type: 'hole', boardUid: 'bb1', holeId: 'I37' }, to: { type: 'pin', compUid: 'm1', pinId: 'neg' }, color: 0xfacc15 },
        // D2 and D3 drive two RGB channels through their series resistors.
        { uid: 'w17', from: { type: 'hole', boardUid: 'bb1', holeId: 'A17' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A46' }, color: 0x22c55e },
        { uid: 'w18', from: { type: 'hole', boardUid: 'bb1', holeId: 'A50' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A54' }, color: 0xef4444 },
        { uid: 'w19', from: { type: 'hole', boardUid: 'bb1', holeId: 'A18' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'F48' }, color: 0x38bdf8 },
        { uid: 'w20', from: { type: 'hole', boardUid: 'bb1', holeId: 'F52' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A56' }, color: 0x22c55e },
        { uid: 'w21', from: { type: 'hole', boardUid: 'bb1', holeId: 'E55' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BN46' }, color: 0x475569 }
      ]
    })
  },
  {
    id: 'mcu-blink-pwm',
    name: '实验 8：MCU-16 可编程单片机闪烁与电位器 PWM 调光',
    summary: '7.4V 经 LM7805 稳压至 5V 给 MCU-16 供电。D2 定时闪烁红 LED，A0 采集电位器分压实时控制 D3 PWM 调节绿 LED 亮度；点击 MCU 可在线修改代码并烧录！',
    build: () => ({
      components: [
        { uid: 'bb1', modelId: 'breadboard-400', x: 0, z: 0, rotQuarter: 0 },
        { uid: 'bat1', modelId: 'bat-2s', x: -24 * PITCH, z: -3 * PITCH, rotQuarter: 0 },
        // LM7805 5V regulator: B4(IN), B5(GND), B6(OUT)
        { uid: 'reg1', modelId: 'reg-7805', x: colX(5), z: rowZ('B'), rotQuarter: 0 },
        // 10kΩ potentiometer: C8(CCW/GND), C9(WIPER->A0), C10(CW/+5V)
        { uid: 'pot1', modelId: 'pot-10k', x: colX(9), z: rowZ('C'), rotQuarter: 0, customValue: 85 },
        // MCU-16 DIP-16 straddling center channel: E12..E19 & F12..F19
        {
          uid: 'mcu1',
          modelId: 'mcu-dip16',
          x: colX(15),
          z: 0,
          rotQuarter: 0,
          mcuCode: `// D2 闪烁红灯 + A0 电位器实时 PWM 控制 D3 绿灯亮度
let lastBlink = 0;
let lastLog = 0;
let ledOn = false;

function setup() {
  pinMode(D2, OUTPUT);
  pinMode(D3, OUTPUT);
  pinMode(A0, INPUT);
  Serial.println("MCU-16 启动：拖动电位器调节绿灯 PWM 亮度");
}

function loop() {
  const now = millis();
  if (now - lastBlink >= 400) {
    lastBlink = now;
    ledOn = !ledOn;
    digitalWrite(D2, ledOn ? HIGH : LOW);
  }
  const adc = analogRead(A0);
  const pwm = Math.round(adc / 4);
  analogWrite(D3, pwm);

  if (now - lastLog >= 600) {
    lastLog = now;
    Serial.println("A0=" + adc + " PWM=" + pwm + " D2=" + (ledOn ? "HIGH" : "LOW"));
  }
  delay(20);
}
`
        },
        // D2 -> 220Ω -> Red LED (lower bank H21..H25 -> I25/I26)
        { uid: 'r1', modelId: 'res-220', x: colX(23), z: rowZ('H'), rotQuarter: 0 },
        { uid: 'led1', modelId: 'led-red', x: colX(25), z: rowZ('I'), rotQuarter: 0 },
        // D3 -> 100Ω -> Green LED (upper bank C21..C25 -> D25/D26)
        { uid: 'r2', modelId: 'res-220', x: colX(23), z: rowZ('C'), rotQuarter: 0, customValue: 100 },
        { uid: 'led2', modelId: 'led-green', x: colX(25), z: rowZ('D'), rotQuarter: 0 }
      ],
      wires: [
        // 7.4V Battery -> Top Rail
        { uid: 'w1', from: { type: 'pin', compUid: 'bat1', pinId: 'pos' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TP1' }, color: 0xef4444 },
        { uid: 'w2', from: { type: 'pin', compUid: 'bat1', pinId: 'neg' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN1' }, color: 0x475569 },
        { uid: 'w3', from: { type: 'hole', boardUid: 'bb1', holeId: 'TN2' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BN2' }, color: 0x475569 },
        // LM7805 IN(A4)<-TP4, GND(A5)->TN4, OUT(E6)->BP5 (+5V bottom rail)
        { uid: 'w4', from: { type: 'hole', boardUid: 'bb1', holeId: 'TP4' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A4' }, color: 0xef4444 },
        { uid: 'w5', from: { type: 'hole', boardUid: 'bb1', holeId: 'A5' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN4' }, color: 0x475569 },
        { uid: 'w6', from: { type: 'hole', boardUid: 'bb1', holeId: 'E6' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BP5' }, color: 0xf59e0b },
        // Potentiometer: CCW(A8)->TN7(GND), CW(E10)->BP8(+5V), WIPER(A9)->A14(MCU A0)
        { uid: 'w7', from: { type: 'hole', boardUid: 'bb1', holeId: 'A8' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN7' }, color: 0x475569 },
        { uid: 'w8', from: { type: 'hole', boardUid: 'bb1', holeId: 'E10' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BP8' }, color: 0xf59e0b },
        { uid: 'w9', from: { type: 'hole', boardUid: 'bb1', holeId: 'A9' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A14' }, color: 0x38bdf8 },
        // MCU Power: VCC(A12)<-BP10(+5V), GND(J19)->BN16(GND)
        { uid: 'w10', from: { type: 'hole', boardUid: 'bb1', holeId: 'BP10' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A12' }, color: 0xf59e0b },
        { uid: 'w11', from: { type: 'hole', boardUid: 'bb1', holeId: 'J19' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BN16' }, color: 0x475569 },
        // D2(I15) -> R1(I21) -> Red LED -> GND(BN22)
        { uid: 'w12', from: { type: 'hole', boardUid: 'bb1', holeId: 'I15' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'I21' }, color: 0xef4444 },
        { uid: 'w13', from: { type: 'hole', boardUid: 'bb1', holeId: 'J26' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'BN22' }, color: 0x475569 },
        // D3(I16) -> R2(A21) -> Green LED -> GND(TN22)
        { uid: 'w14', from: { type: 'hole', boardUid: 'bb1', holeId: 'I16' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'A21' }, color: 0x22c55e },
        { uid: 'w15', from: { type: 'hole', boardUid: 'bb1', holeId: 'A26' }, to: { type: 'hole', boardUid: 'bb1', holeId: 'TN22' }, color: 0x475569 }
      ]
    })
  }
];
