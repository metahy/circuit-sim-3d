import { POWER_FILTER } from '../scene/carLayout';

export const LAMP_ASSEMBLIES = [
  { id: 'frontLeftLamps', label: '左前灯组', end: 1, side: -1, turn: 'left' },
  { id: 'frontRightLamps', label: '右前灯组', end: 1, side: 1, turn: 'right' },
  { id: 'rearLeftLamps', label: '左后转向灯', end: -1, side: -1, turn: 'left' },
  { id: 'rearRightLamps', label: '右后转向灯', end: -1, side: 1, turn: 'right' }
] as const;

export const LAMP_CONNECTOR = { x: 3.40, z: 1.54, spacing: 0.21 };
export const MOTOR_BUFFER_X = 2.46;

export type LampChannel = 'head' | 'left' | 'right';
type LampAssemblyId = (typeof LAMP_ASSEMBLIES)[number]['id'];

export type ComponentId =
  | 'battery'
  | 'switch'
  | 'capIn'
  | 'regulator'
  | 'capOut'
  | 'receiver'
  | 'mcu'
  | 'driver'
  | 'capMotor'
  | 'driveMotor'
  | 'capDrive'
  | 'steerRes'
  | 'steerMotor'
  | 'capSteer'
  | 'lampController'
  | LampAssemblyId;

export type WireCategory = 'gnd' | 'vbat' | 'v5' | 'rf' | 'ctrl' | 'drv' | 'str' | 'light';

export interface LampControls {
  powerOn: boolean;
  headlights: boolean;
  indicator: 'left' | 'right' | null;
  blinkOn: boolean;
}

export interface ControlState extends LampControls {
  w: boolean;
  s: boolean;
  a: boolean;
  d: boolean;
}

export const TURN_BLINK_HALF_PERIOD = 1 / 3;

export function isLampOn(state: LampControls, channel: LampChannel): boolean {
  return state.powerOn && (channel === 'head' ? state.headlights : state.indicator === channel && state.blinkOn);
}

export interface PinLiveState {
  text: string;
  cssClass: 'st-high' | 'st-pwm' | 'st-pwr' | 'st-v5' | 'st-gnd' | 'st-sig' | 'st-low';
}

export interface PinSpec {
  num: number;
  name: string;
  role: string;
  getLiveState: (state: ControlState) => PinLiveState;
}

export interface ComponentSpec {
  id: ComponentId;
  name: string;
  shortLabel: string;
  model: string;
  packageName: string;
  priceText: string;
  searchKeyword: string;
  plainRole: string;
  description: string;
  pins: PinSpec[];
}

export interface WireSpec {
  id: string;
  label: string;
  from: { comp: ComponentId; pin: number };
  to: { comp: ComponentId; pin: number };
  category: WireCategory;
  kind: 'current' | 'signal';
  /** 'above' flies overhead; 'below' routes cleanly underneath the open chassis frame (all GND wires) */
  plane: 'above' | 'below';
  color: number;
  pulseColor: number;
  /** Target Y elevation (positive overhead for 'above', low underneath chassis for 'below') */
  baseHeight: number;
  /** Optional heavy-current visual gauge boost */
  heavyGauge?: boolean;
  /** Axis-aligned [x, z] waypoints. Omit for a straight run or a single X-then-Z elbow. */
  routeXZ?: [number, number][];
  getFlow: (state: ControlState) => {
    direction: -1 | 0 | 1;
    speed: number;
    overridePulseColor?: number;
  };
}

export function getDriveDir(state: ControlState): -1 | 0 | 1 {
  if (!state.powerOn) return 0;
  if (state.w && !state.s) return 1;
  if (state.s && !state.w) return -1;
  return 0;
}

export function getSteerDir(state: ControlState): -1 | 0 | 1 {
  if (!state.powerOn) return 0;
  if (state.a && !state.d) return -1; // Left
  if (state.d && !state.a) return 1;  // Right
  return 0;
}

const OFF_STATE: PinLiveState = { text: '0V 断电', cssClass: 'st-low' };

const LAMP_CHANNELS: Record<LampChannel, { pin: number; name: string; color: number; pulse: number }> = {
  head: { pin: 3, name: '大灯', color: 0x60a5fa, pulse: 0xdbeafe },
  left: { pin: 4, name: '左转向', color: 0xf59e0b, pulse: 0xfcd34d },
  right: { pin: 5, name: '右转向', color: 0xf97316, pulse: 0xfdba74 }
};

function lampOutputPin(num: number, channel: LampChannel, role: string): PinSpec {
  return {
    num,
    name: LAMP_CHANNELS[channel].name + '+',
    role,
    getLiveState: (state) => isLampOn(state, channel)
      ? { text: '5V 点亮', cssClass: 'st-high' }
      : OFF_STATE
  };
}

function lampGroundPin(num: number, role: string): PinSpec {
  return { num, name: 'GND', role, getLiveState: () => ({ text: '0V 地', cssClass: 'st-gnd' }) };
}

function lampAssemblySpec({ id, label, end, turn }: (typeof LAMP_ASSEMBLIES)[number]): ComponentSpec {
  return {
    id,
    name: label,
    shortLabel: label,
    model: end === 1 ? '5V 白光 / 琥珀双色灯组' : '5V 琥珀转向灯',
    packageName: '带限流电阻的 LED 灯组',
    priceText: '视选用灯组而定',
    searchKeyword: '5V 遥控车 LED 灯组 带限流',
    plainRole: end === 1 ? '白光照明和琥珀色转向提示' : '向车辆后方显示同侧转向信号',
    description: '每颗 LED 各自串有限流电阻，接至对应的 5V 开关输出。灯组共用回流端。',
    pins: [
      ...(end === 1 ? [lampOutputPin(1, 'head', '白光 LED 的 5V 输入')] : []),
      lampOutputPin(end === 1 ? 2 : 1, turn, '琥珀色 LED 的 5V 输入'),
      lampGroundPin(end === 1 ? 3 : 2, '返回灯控模块')
    ]
  };
}

export const COMPONENT_SPECS: Record<ComponentId, ComponentSpec> = {
  battery: {
    id: 'battery',
    name: '7.4V 锂电池组（带保护板18650）',
    shortLabel: '18650 电池组',
    model: '2节 带保护板 18650 + 串联电池盒 (7.4V)',
    packageName: '2-Pin 红黑电源端',
    priceText: '约 ¥12（含盒）',
    searchKeyword: '带保护板18650 2节串联电池盒',
    plainRole: '整车充电电源（强烈建议买带保护板电芯防短路）',
    description: '两节 3.7V 带保护板 18650 串联提供 7.4V 供电，自带防过充/防短路保护；新手首次实验也可直接换成 6 节普通 5 号干电池盒（9V），接法完全一样。',
    pins: [
      {
        num: 1,
        name: 'BAT+ (+7.4V)',
        role: '电池正极（红线），接大电流船型开关 IN 脚',
        getLiveState: (st) => {
          const load = getDriveDir(st) !== 0 || getSteerDir(st) !== 0;
          if (!st.powerOn) return { text: '7.4V 开路', cssClass: 'st-pwr' };
          return { text: load ? '7.4V 大电流' : '7.4V 待机', cssClass: 'st-pwr' };
        }
      },
      {
        num: 2,
        name: 'BAT- (GND)',
        role: '电池负极（星型接地总汇合点：功率地与信号地在此单点汇合）',
        getLiveState: () => ({ text: '0V 总负极地', cssClass: 'st-gnd' })
      }
    ]
  },

  switch: {
    id: 'switch',
    name: '大电流船型电源总开关',
    shortLabel: 'KCD1 船型开关',
    model: 'KCD1-101 2脚翘板开关 (6A / 250V)',
    packageName: '2-Pin 宽铜焊片 (SPST)',
    priceText: '约 ¥0.8 / 个',
    searchKeyword: 'KCD1-101 船型开关 2脚',
    plainRole: '耐大电流整车总电闸（替代容易发热的迷你开关）',
    description: '升级版 6A 大电流船型开关，按下“I”档通电、“O”档彻底断电。宽铜焊片结实好焊，轻松承受双马达同时启动的大电流不发热。在 3D 中可直接点击切换通断！',
    pins: [
      {
        num: 1,
        name: 'IN (BAT+)',
        role: '电源输入铜片，接电池正极 BAT+ (7.4V)',
        getLiveState: () => ({ text: '7.4V 输入', cssClass: 'st-pwr' })
      },
      {
        num: 2,
        name: 'OUT (V_SW)',
        role: '开关输出铜片：分两路独立引出至 L293D 高压轨与 LM7805 稳压支路',
        getLiveState: (st) =>
          st.powerOn ? { text: '7.4V 导通', cssClass: 'st-pwr' } : OFF_STATE
      }
    ]
  },

  capIn: {
    id: 'capIn',
    name: '输入滤波电解电容 (C1)',
    shortLabel: 'C1 输入滤波电容',
    model: '100µF 16V 径向直插电解电容',
    packageName: '2-Pin 极性直插 (长正短负)',
    priceText: '约 ¥0.1 / 颗',
    searchKeyword: '100uF 16V 电解电容 直插',
    plainRole: '稳压器入口“蓄水池”：缓冲电机启动瞬间的 7.4V 电压跌落',
    description: '并联在 LM7805 输入端与地之间。当马达瞬间大电流启动拉低电池电压时，C1 立刻释放储能顶住输入电压，同时防止 LM7805 自激振荡。注意白色竖条一侧为负极（-）！',
    pins: [
      {
        num: 1,
        name: '+ (正极)',
        role: '正极长脚：接开关输出的 7.4V 并就近短连 LM7805 IN',
        getLiveState: (st) => (st.powerOn ? { text: '7.4V 储能', cssClass: 'st-pwr' } : OFF_STATE)
      },
      {
        num: 2,
        name: '- (负极)',
        role: '负极短脚（外壳白条侧）：底盘下方就近连至 LM7805 GND',
        getLiveState: () => ({ text: '0V GND', cssClass: 'st-gnd' })
      }
    ]
  },

  regulator: {
    id: 'regulator',
    name: '5V 稳压管（经典降压芯片）',
    shortLabel: 'LM7805 稳压管',
    model: 'LM7805 / L7805CV (TO-220 封装)',
    packageName: 'TO-220 (3-Pin)',
    priceText: '约 ¥0.6 / 颗',
    searchKeyword: 'LM7805 直插 TO-220',
    plainRole: '把 7.4V 稳压成干净的 +5V 给接收器与单片机供电',
    description: '配合两侧的 C1/C2 滤波电容组成标准稳压电路，把 7.4V 电池电压稳稳降成 +5.0V 逻辑电源，彻底隔离马达电流波动，避免单片机死机重启。',
    pins: [
      {
        num: 1,
        name: 'IN',
        role: '左边脚：7.4V 输入（经 C1 滤波后接入）',
        getLiveState: (st) => (st.powerOn ? { text: '7.4V 输入', cssClass: 'st-pwr' } : OFF_STATE)
      },
      {
        num: 2,
        name: 'GND',
        role: '中间脚：稳压参考地（底盘下方接 C1/C2 负极并回 BAT-）',
        getLiveState: () => ({ text: '0V GND', cssClass: 'st-gnd' })
      },
      {
        num: 3,
        name: 'OUT',
        role: '右边脚：输出 +5.0V 经 C2 滤波后供所有逻辑芯片',
        getLiveState: (st) => (st.powerOn ? { text: '+5.0V 输出', cssClass: 'st-v5' } : OFF_STATE)
      }
    ]
  },

  capOut: {
    id: 'capOut',
    name: '5V 输出滤波电解电容 (C2)',
    shortLabel: 'C2 5V滤波电容',
    model: '100µF 16V 径向直插电解电容',
    packageName: '2-Pin 极性直插 (长正短负)',
    priceText: '约 ¥0.1 / 颗',
    searchKeyword: '100uF 16V 电解电容 直插',
    plainRole: '5V 逻辑供电“稳压蓄水池”：杜绝单片机重启和遥控断连',
    description: '紧贴 LM7805 输出端并联，吸收 5V 电源纹波并在负载突变时迅速补电，确保 STC8G1K08 单片机和 YK04 无线接收器始终稳定在 +5.0V。',
    pins: [
      {
        num: 1,
        name: '+ (正极)',
        role: '正极长脚：接 LM7805 OUT 并向 5V 芯片链供电',
        getLiveState: (st) => (st.powerOn ? { text: '+5.0V 稳压', cssClass: 'st-v5' } : OFF_STATE)
      },
      {
        num: 2,
        name: '- (负极)',
        role: '负极短脚（外壳白条侧）：底盘下方就近连至 LM7805 GND',
        getLiveState: () => ({ text: '0V GND', cssClass: 'st-gnd' })
      }
    ]
  },

  receiver: {
    id: 'receiver',
    name: '433MHz 四路无线接收模块',
    shortLabel: 'YK04 无线接收器',
    model: 'YK04 (PT2272-M4 解码模块)',
    packageName: '7-Pin 直排针 + 弹簧天线',
    priceText: '约 ¥4（配遥控器 ¥8）',
    searchKeyword: 'YK04 433MHz 无线接收模块',
    plainRole: '接收遥控器按键，直接输出 W/S/A/D 四路信号',
    description: '淘宝最便宜好用的无线遥控接收套件！免写无线协议，按下 W/S/A/D 对应遥控键时，D0~D3 引脚直接输出高电平给单片机，VT 输出有效信号提示。',
    pins: [
      {
        num: 1,
        name: 'GND',
        role: '电源负极（小电流逻辑地，底盘下方与单片机就近串联回 BAT-）',
        getLiveState: () => ({ text: '0V GND', cssClass: 'st-gnd' })
      },
      {
        num: 2,
        name: '5V',
        role: '模块 +5V 供电（接 C2/LM7805 5V 输出并就近递给单片机）',
        getLiveState: (st) => (st.powerOn ? { text: '+5.0V', cssClass: 'st-v5' } : OFF_STATE)
      },
      {
        num: 3,
        name: 'D0',
        role: '第1路按键输出（按 W 前进变高电平 → 单片机 P1.0）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getDriveDir(st) === 1
            ? { text: 'HIGH (W前进)', cssClass: 'st-sig' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 4,
        name: 'D1',
        role: '第2路按键输出（按 S 后退变高电平 → 单片机 P1.1）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getDriveDir(st) === -1
            ? { text: 'HIGH (S后退)', cssClass: 'st-sig' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 5,
        name: 'D2',
        role: '第3路按键输出（按 A 左转变高电平 → 单片机 P1.6）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getSteerDir(st) === -1
            ? { text: 'HIGH (A左转)', cssClass: 'st-sig' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 6,
        name: 'D3',
        role: '第4路按键输出（按 D 右转变高电平 → 单片机 P1.7）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getSteerDir(st) === 1
            ? { text: 'HIGH (D右转)', cssClass: 'st-sig' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 7,
        name: 'VT',
        role: '有效信号提示脚（收到任意按键信号变高电平 → 单片机 P5.4）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          const any = getDriveDir(st) !== 0 || getSteerDir(st) !== 0;
          return any
            ? { text: 'HIGH 有信号', cssClass: 'st-sig' }
            : { text: 'LOW 待机', cssClass: 'st-low' };
        }
      }
    ]
  },

  mcu: {
    id: 'mcu',
    name: '主控单片机（国产经典 51 芯片）',
    shortLabel: 'STC8G1K08 单片机',
    model: '宏晶 STC8G1K08-38I-PDIP16',
    packageName: 'DIP-16 (16-Pin 直插)',
    priceText: '约 ¥1.5 / 颗',
    searchKeyword: 'STC8G1K08 DIP16',
    plainRole: '整车“大脑”：读遥控按键，防冲突互锁并输出 PWM 调速',
    description: '国内最便宜普及的 51 内核直插单片机（1块多一颗）！免外接晶振，一侧引脚读取 YK04 传来的 W/S/A/D 指令，另一侧向 L293D 输出带软件互锁的 PWM 与方向逻辑。',
    pins: [
      {
        num: 1,
        name: 'P1.0',
        role: '输入口：接 YK04 D0，检测【W 前进】指令',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getDriveDir(st) === 1
            ? { text: 'IN: W 前进', cssClass: 'st-sig' }
            : { text: 'LOW 空闲', cssClass: 'st-low' };
        }
      },
      {
        num: 2,
        name: 'P1.1',
        role: '输入口：接 YK04 D1，检测【S 后退】指令',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getDriveDir(st) === -1
            ? { text: 'IN: S 后退', cssClass: 'st-sig' }
            : { text: 'LOW 空闲', cssClass: 'st-low' };
        }
      },
      {
        num: 3,
        name: 'P1.6',
        role: '输入口：接 YK04 D2，检测【A 左转】指令',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getSteerDir(st) === -1
            ? { text: 'IN: A 左转', cssClass: 'st-sig' }
            : { text: 'LOW 空闲', cssClass: 'st-low' };
        }
      },
      {
        num: 4,
        name: 'P1.7',
        role: '输入口：接 YK04 D3，检测【D 右转】指令',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getSteerDir(st) === 1
            ? { text: 'IN: D 右转', cssClass: 'st-sig' }
            : { text: 'LOW 空闲', cssClass: 'st-low' };
        }
      },
      {
        num: 5,
        name: 'P5.4 (RST)',
        role: '输入口：接 YK04 VT，判断遥控信号是否有效',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          const any = getDriveDir(st) !== 0 || getSteerDir(st) !== 0;
          return any
            ? { text: 'VT 有效', cssClass: 'st-sig' }
            : { text: 'LOW 待机', cssClass: 'st-low' };
        }
      },
      {
        num: 6,
        name: 'VCC',
        role: '芯片 +5V 工作电源（就近串联自 YK04 5V，并递给 L293D VCC1）',
        getLiveState: (st) => (st.powerOn ? { text: '+5.0V', cssClass: 'st-v5' } : OFF_STATE)
      },
      {
        num: 7,
        name: 'P5.5',
        role: '通用 I/O：驱动运行状态心跳指示灯',
        getLiveState: (st) => (st.powerOn ? { text: 'RUN 心跳', cssClass: 'st-sig' } : OFF_STATE)
      },
      {
        num: 8,
        name: 'GND',
        role: '芯片逻辑地（底盘下方就近连 YK04 GND 回 BAT-）',
        getLiveState: () => ({ text: '0V GND', cssClass: 'st-gnd' })
      },
      {
        num: 9,
        name: 'P3.0 (RXD)',
        role: '串口下载接收脚（给单片机写程序时使用）',
        getLiveState: (st) => (st.powerOn ? { text: '下载口空闲', cssClass: 'st-low' } : OFF_STATE)
      },
      {
        num: 10,
        name: 'P3.1 (TXD)',
        role: '串口下载发送脚（给单片机写程序时使用）',
        getLiveState: (st) => (st.powerOn ? { text: '下载口空闲', cssClass: 'st-low' } : OFF_STATE)
      },
      {
        num: 11,
        name: 'P3.2',
        role: '输出口 → L293D Pin2 (1A)：控制后轮前进正转',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getDriveDir(st) === 1
            ? { text: 'HIGH 5V', cssClass: 'st-high' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 12,
        name: 'P3.3',
        role: '输出口 → L293D Pin7 (2A)：控制后轮后退反转',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getDriveDir(st) === -1
            ? { text: 'HIGH 5V', cssClass: 'st-high' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 13,
        name: 'P3.4',
        role: '输出口 → L293D Pin10 (3A)：控制前轮左转',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getSteerDir(st) === -1
            ? { text: 'HIGH 5V', cssClass: 'st-high' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 14,
        name: 'P3.5 (CCP0)',
        role: '硬件 PWM 输出 → L293D Pin1 (1,2EN 驱动调速使能)',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getDriveDir(st) !== 0
            ? { text: 'PWM 85%', cssClass: 'st-pwm' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 15,
        name: 'P3.6 (CCP1)',
        role: '硬件 PWM 输出 → L293D Pin9 (3,4EN 转向限流使能 55%)',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getSteerDir(st) !== 0
            ? { text: 'PWM 55%', cssClass: 'st-pwm' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 16,
        name: 'P3.7 (CCP2)',
        role: '输出口 → L293D Pin15 (4A)：控制前轮右转',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getSteerDir(st) === 1
            ? { text: 'HIGH 5V', cssClass: 'st-high' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      }
    ]
  },

  driver: {
    id: 'driver',
    name: '双路电机驱动芯片（带续流保护）',
    shortLabel: 'L293D 电机驱动',
    model: 'TI L293D 双 H 桥驱动芯片（务必带 D）',
    packageName: 'DIP-16 (16-Pin 直插)',
    priceText: '约 ¥1.5 / 颗',
    searchKeyword: 'L293D DIP16 直插',
    plainRole: '功率放大与正反转切换（功率地与高压电均独立直连电池）',
    description: '自带内部续流二极管保护（D 后缀），用 5V 小信号控制 7.4V 大电流驱动双马达。其 VCC2 高压输入与 GND 功率地均独立直连电池轨，绝不与 5V 芯片共线，杜绝大电流干扰。',
    pins: [
      {
        num: 1,
        name: '1,2EN',
        role: '后轮驱动通道使能/PWM 调速（接单片机 P3.5）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getDriveDir(st) !== 0
            ? { text: 'PWM 使能', cssClass: 'st-pwm' }
            : { text: 'LOW 关闭', cssClass: 'st-low' };
        }
      },
      {
        num: 2,
        name: '1A',
        role: '后轮前进控制输入（接单片机 P3.2）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getDriveDir(st) === 1
            ? { text: 'HIGH 5V', cssClass: 'st-high' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 3,
        name: '1Y',
        role: '后轮驱动功率输出 1 → 后轮马达 M+',
        getLiveState: (st) => {
          const d = getDriveDir(st);
          if (!st.powerOn) return OFF_STATE;
          if (d === 1) return { text: '+7.4V 流出', cssClass: 'st-high' };
          if (d === -1) return { text: '0V 回流', cssClass: 'st-gnd' };
          return { text: '断开 Hi-Z', cssClass: 'st-low' };
        }
      },
      {
        num: 4,
        name: 'GND',
        role: '大电流功率地兼散热脚（底盘下方独立直回 BAT-，不经过稳压器）',
        getLiveState: () => ({ text: '0V 独立功率地', cssClass: 'st-gnd' })
      },
      {
        num: 5,
        name: 'GND',
        role: '公共地兼散热脚（内部与 Pin4 相连，实物焊接建议并锡散热）',
        getLiveState: () => ({ text: '0V GND', cssClass: 'st-gnd' })
      },
      {
        num: 6,
        name: '2Y',
        role: '后轮驱动功率输出 2 → 后轮马达 M-',
        getLiveState: (st) => {
          const d = getDriveDir(st);
          if (!st.powerOn) return OFF_STATE;
          if (d === -1) return { text: '+7.4V 流出', cssClass: 'st-pwr' };
          if (d === 1) return { text: '0V 回流', cssClass: 'st-gnd' };
          return { text: '断开 Hi-Z', cssClass: 'st-low' };
        }
      },
      {
        num: 7,
        name: '2A',
        role: '后轮后退控制输入（接单片机 P3.3）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getDriveDir(st) === -1
            ? { text: 'HIGH 5V', cssClass: 'st-high' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 8,
        name: 'VCC2',
        role: '电机高压电源（经 C5 1000µF 大电容缓冲后接入 7.4V 独立粗线）',
        getLiveState: (st) =>
          st.powerOn ? { text: '+7.4V 独立功率', cssClass: 'st-pwr' } : OFF_STATE
      },
      {
        num: 9,
        name: '3,4EN',
        role: '前轮转向通道使能/PWM（接单片机 P3.6）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getSteerDir(st) !== 0
            ? { text: 'PWM 55%', cssClass: 'st-pwm' }
            : { text: 'LOW 关闭', cssClass: 'st-low' };
        }
      },
      {
        num: 10,
        name: '3A',
        role: '前轮左转控制输入（接单片机 P3.4）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getSteerDir(st) === -1
            ? { text: 'HIGH 5V', cssClass: 'st-high' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 11,
        name: '3Y',
        role: '前轮转向功率输出 1 → 经限流电阻 R1 接转向马达 S+',
        getLiveState: (st) => {
          const s = getSteerDir(st);
          if (!st.powerOn) return OFF_STATE;
          if (s === -1) return { text: '+7.4V 流出', cssClass: 'st-sig' };
          if (s === 1) return { text: '0V 回流', cssClass: 'st-gnd' };
          return { text: '断开 Hi-Z', cssClass: 'st-low' };
        }
      },
      {
        num: 12,
        name: 'GND',
        role: '公共地兼散热脚（内部与 Pin4/5/13 相连）',
        getLiveState: () => ({ text: '0V GND', cssClass: 'st-gnd' })
      },
      {
        num: 13,
        name: 'GND',
        role: '公共地兼散热脚（内部与 Pin4/5/12 相连）',
        getLiveState: () => ({ text: '0V GND', cssClass: 'st-gnd' })
      },
      {
        num: 14,
        name: '4Y',
        role: '前轮转向功率输出 2 → 转向马达 S-',
        getLiveState: (st) => {
          const s = getSteerDir(st);
          if (!st.powerOn) return OFF_STATE;
          if (s === 1) return { text: '+7.4V 流出', cssClass: 'st-pwr' };
          if (s === -1) return { text: '0V 回流', cssClass: 'st-gnd' };
          return { text: '断开 Hi-Z', cssClass: 'st-low' };
        }
      },
      {
        num: 15,
        name: '4A',
        role: '前轮右转控制输入（接单片机 P3.7）',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          return getSteerDir(st) === 1
            ? { text: 'HIGH 5V', cssClass: 'st-high' }
            : { text: 'LOW 0V', cssClass: 'st-low' };
        }
      },
      {
        num: 16,
        name: 'VCC1',
        role: '芯片自身 5V 逻辑电源（小电流，就近接自单片机 VCC）',
        getLiveState: (st) =>
          st.powerOn ? { text: '+5.0V 逻辑', cssClass: 'st-v5' } : OFF_STATE
      }
    ]
  },

  capMotor: {
    id: 'capMotor',
    name: '电机驱动大缓冲电容 (C5)',
    shortLabel: 'C5 1000µF缓冲电容',
    model: '1000µF 16V 大容量径向电解电容',
    packageName: '2-Pin 极性直插 (长正短负)',
    priceText: '约 ¥0.4 / 颗',
    searchKeyword: '1000uF 16V 电解电容 直插',
    plainRole: '马达门口“独立大水缸”：顶住猛起步大电流，防掉压重启',
    description: '紧贴 L293D 的 #8 VCC2(7.4V) 与独立功率地并联。马达猛启动或急倒车瞬间电流飙升 3~5 倍时，C5 就近瞬间放电补水，稳住高压轨并吸收反灌电压尖峰。注意：只能接在正负极不变的电源脚上，绝不能直接跨接在会反转的马达两脚上！',
    pins: [
      {
        num: 1,
        name: '+ (正极)',
        role: '正极长脚：接 KCD1 开关 7.4V 独立粗线并就近短连 L293D VCC2(#8)',
        getLiveState: (st) => {
          if (!st.powerOn) return OFF_STATE;
          const load = getDriveDir(st) !== 0 || getSteerDir(st) !== 0;
          return { text: load ? '7.4V 瞬间补流' : '7.4V 满电储能', cssClass: 'st-pwr' };
        }
      },
      {
        num: 2,
        name: '- (负极)',
        role: '负极短脚（外壳白条侧）：底盘下方汇入 L293D 独立功率地直回 BAT-',
        getLiveState: () => ({ text: '0V 功率地', cssClass: 'st-gnd' })
      }
    ]
  },

  driveMotor: {
    id: 'driveMotor',
    name: '后轮驱动直流马达（玩具常用）',
    shortLabel: '280 驱动马达',
    model: '280 / 130 通用玩具直流马达 (3V-9V)',
    packageName: '2-Pin 铜焊片端子',
    priceText: '约 ¥2.5 / 个',
    searchKeyword: '280 直流电机 玩具车',
    plainRole: '带动后桥伞齿轮与后轮前进或倒车',
    description: '常见玩具直流马达，两个焊片之间并联了 C3 (104 瓷片电容) 吸收碳刷电火花干扰，避免影响 433MHz 无线接收距离。',
    pins: [
      {
        num: 1,
        name: 'M+ (正极)',
        role: '电机焊片 1（接 L293D Pin3 1Y 并并联 C3）',
        getLiveState: (st) => {
          const d = getDriveDir(st);
          if (!st.powerOn) return OFF_STATE;
          if (d === 1) return { text: '+7.4V 流入', cssClass: 'st-high' };
          if (d === -1) return { text: '0V 流出', cssClass: 'st-gnd' };
          return { text: '0V 静止', cssClass: 'st-low' };
        }
      },
      {
        num: 2,
        name: 'M- (负极)',
        role: '电机焊片 2（接 L293D Pin6 2Y 并并联 C3）',
        getLiveState: (st) => {
          const d = getDriveDir(st);
          if (!st.powerOn) return OFF_STATE;
          if (d === -1) return { text: '+7.4V 流入', cssClass: 'st-pwr' };
          if (d === 1) return { text: '0V 流出', cssClass: 'st-gnd' };
          return { text: '0V 静止', cssClass: 'st-low' };
        }
      }
    ]
  },

  capDrive: {
    id: 'capDrive',
    name: '驱动马达消火花电容 (C3)',
    shortLabel: 'C3 104抗干扰电容',
    model: '0.1µF (标号 104) 瓷片电容',
    packageName: '2-Pin 无极性直插',
    priceText: '约 ¥0.05 / 颗',
    searchKeyword: '104 瓷片电容 50V 直插',
    plainRole: '吸收后轮马达电刷火花，防止干扰无线遥控接收',
    description: '只要几分钱的橙黄色小圆片电容，不分正负极，直接跨接在 280 马达的 M+ 和 M- 焊片上，把碳刷换向产生的高频电磁噪声就地短路吸收。',
    pins: [
      {
        num: 1,
        name: 'LEG1 (无极性)',
        role: '就近短连驱动马达 M+ 焊片',
        getLiveState: (st) => (getDriveDir(st) !== 0 ? { text: '滤波吸收中', cssClass: 'st-sig' } : { text: '待机', cssClass: 'st-low' })
      },
      {
        num: 2,
        name: 'LEG2 (无极性)',
        role: '就近短连驱动马达 M- 焊片',
        getLiveState: (st) => (getDriveDir(st) !== 0 ? { text: '滤波吸收中', cssClass: 'st-sig' } : { text: '待机', cssClass: 'st-low' })
      }
    ]
  },

  steerRes: {
    id: 'steerRes',
    name: '转向堵转限流保护电阻 (R1)',
    shortLabel: 'R1 6.8Ω限流电阻',
    model: '6.8Ω 1W 金属膜色环电阻',
    packageName: '2-Pin 无极性轴向直插',
    priceText: '约 ¥0.15 / 颗',
    searchKeyword: '6.8欧 1W 金属膜电阻',
    plainRole: '防止一直按着 A/D 转向打死后把转向小马达烧坏',
    description: '串联在 L293D 3Y 与转向马达 S+ 之间。当前轮打死顶到限位块进入堵转状态时，R1 自动限制最大电流，保护 130 小马达和 L293D 不过热烧毁。',
    pins: [
      {
        num: 1,
        name: 'PIN1 (无极性)',
        role: '接 L293D Pin11 (3Y 转向输出)',
        getLiveState: (st) => {
          const s = getSteerDir(st);
          if (!st.powerOn) return OFF_STATE;
          return s !== 0 ? { text: '限流保护中', cssClass: 'st-sig' } : { text: '0V 待机', cssClass: 'st-low' };
        }
      },
      {
        num: 2,
        name: 'PIN2 (无极性)',
        role: '接转向马达 S+ 焊片',
        getLiveState: (st) => {
          const s = getSteerDir(st);
          if (!st.powerOn) return OFF_STATE;
          return s !== 0 ? { text: '安全电流输出', cssClass: 'st-sig' } : { text: '0V 待机', cssClass: 'st-low' };
        }
      }
    ]
  },

  steerMotor: {
    id: 'steerMotor',
    name: '前轮转向小马达（四驱车同款）',
    shortLabel: '130 转向马达',
    model: '130 玩具直流小马达 (3V-6V)',
    packageName: '2-Pin 铜焊片端子',
    priceText: '约 ¥1.5 / 个',
    searchKeyword: '130 直流小马达 玩具',
    plainRole: '拉动前轮转向齿条左右转弯（带 R1 限流 + C4 消火花）',
    description: '四驱车同款 130 扁圆小马达。配合串联的 R1 限流电阻防堵转烧毁，以及并联的 C4 (104 瓷片电容) 消除电刷干扰，长期按住转向也安全可靠。',
    pins: [
      {
        num: 1,
        name: 'S+ (正极)',
        role: '电机焊片 1（经 R1 限流电阻接 L293D 3Y，并并联 C4）',
        getLiveState: (st) => {
          const s = getSteerDir(st);
          if (!st.powerOn) return OFF_STATE;
          if (s === -1) return { text: '限流左转', cssClass: 'st-sig' };
          if (s === 1) return { text: '0V 回流', cssClass: 'st-gnd' };
          return { text: '0V 回中', cssClass: 'st-low' };
        }
      },
      {
        num: 2,
        name: 'S- (负极)',
        role: '电机焊片 2（接 L293D Pin14 4Y 并并联 C4）',
        getLiveState: (st) => {
          const s = getSteerDir(st);
          if (!st.powerOn) return OFF_STATE;
          if (s === 1) return { text: '限流右转', cssClass: 'st-pwr' };
          if (s === -1) return { text: '0V 回流', cssClass: 'st-gnd' };
          return { text: '0V 回中', cssClass: 'st-low' };
        }
      }
    ]
  },

  capSteer: {
    id: 'capSteer',
    name: '转向马达消火花电容 (C4)',
    shortLabel: 'C4 104抗干扰电容',
    model: '0.1µF (标号 104) 瓷片电容',
    packageName: '2-Pin 无极性直插',
    priceText: '约 ¥0.05 / 颗',
    searchKeyword: '104 瓷片电容 50V 直插',
    plainRole: '吸收前轮转向马达电刷火花，保护无线信号稳定',
    description: '直接就近跨接在 130 转向马达的 S+ 和 S- 焊片之间，不分正负极，消除转向瞬间的电磁脉冲干扰。',
    pins: [
      {
        num: 1,
        name: 'LEG1 (无极性)',
        role: '就近短连转向马达 S+ 焊片',
        getLiveState: (st) => (getSteerDir(st) !== 0 ? { text: '滤波吸收中', cssClass: 'st-sig' } : { text: '待机', cssClass: 'st-low' })
      },
      {
        num: 2,
        name: 'LEG2 (无极性)',
        role: '就近短连转向马达 S- 焊片',
        getLiveState: (st) => (getSteerDir(st) !== 0 ? { text: '滤波吸收中', cssClass: 'st-sig' } : { text: '待机', cssClass: 'st-low' })
      }
    ]
  },
  lampController: {
    id: 'lampController',
    name: '车灯控制模块',
    shortLabel: '车灯控制',
    model: '7.4V 输入 / 5V 三路车灯控制',
    packageName: '6-Pin 功能模块',
    priceText: '视选用模块而定',
    searchKeyword: '遥控车 2S 大灯 转向灯 控制 模块',
    plainRole: '给大灯和两路转向灯稳压供电，独立开关和闪烁',
    description: '模块接总开关后的电池电源，内部稳压至 5V，再由三路开关控制带限流的 LED 灯组。同侧前后转向灯并联，内部闪烁器同时驱动两灯。H/Q/E 在演示中直接向模块发出车灯指令。',
    pins: [
      { num: 1, name: 'VIN', role: '总开关后的 7.4V 输入', getLiveState: (state) => state.powerOn ? { text: '7.4V', cssClass: 'st-pwr' } : OFF_STATE },
      lampGroundPin(2, '接电池负极'),
      lampOutputPin(3, 'head', '接左右前大灯'),
      lampOutputPin(4, 'left', '接左前和左后转向灯'),
      lampOutputPin(5, 'right', '接右前和右后转向灯'),
      lampGroundPin(6, '灯组公共回流，在模块内与电源地相连')
    ]
  },
  frontLeftLamps: lampAssemblySpec(LAMP_ASSEMBLIES[0]),
  frontRightLamps: lampAssemblySpec(LAMP_ASSEMBLIES[1]),
  rearLeftLamps: lampAssemblySpec(LAMP_ASSEMBLIES[2]),
  rearRightLamps: lampAssemblySpec(LAMP_ASSEMBLIES[3])
};

/**
 * Engineered Flying Wire Routing:
 * - ALL GND wires fly cleanly UNDERNEATH the open chassis frame (plane: 'below', Y = 0.28 ~ 0.44):
 *     * Low-current logic/regulator GNDs daisy-chain locally to minimize wiring clutter.
 *     * High-current L293D motor GND runs independently straight to BAT- (Star Ground isolation!).
 * - Supply, control and output wires follow the top of the chassis:
 *     * 5V low-current logic rail (~30mA) daisy-chains cleanly: LM7805 OUT -> C2+ -> YK04 5V -> STC VCC -> L293D VCC1.
 *     * 7.4V high-current motor power splits at KCD1 switch: dedicated thick rail straight to L293D VCC2,
 *       separate branch to C1+ -> LM7805 IN.
 *     * Motor suppression caps C3/C4 connect ultra-short right at the motor terminals.
 */
export const WIRE_SPECS: WireSpec[] = [
  // ========= UNDERSIDE LAYER (plane: 'below'): ALL GND WIRES (Y = 0.22 - 0.44) =========
  // Pin coords reminder (bottomWorld):
  //   battery:2=(-1.03,-1.58), capOut:2=(-0.12,1.09)
  //   receiver:1=(0.36,0.74), mcu:8=(1.80,-0.05), driver:4=(2.76,0.56)
  // 1) Low-current logic daisy-chain (STC -> YK04 -> BAT-): exits cleanly away from pin rows
  {
    id: 'gnd-mcu-rf',
    label: '逻辑地(省线串联): STC8G1K08 GND(8) → YK04 GND(1)',
    from: { comp: 'mcu', pin: 8 },
    to: { comp: 'receiver', pin: 1 },
    category: 'gnd',
    kind: 'current',
    plane: 'below',
    color: 0x475569,
    pulseColor: 0x94a3b8,
    baseHeight: 0.44,
    routeXZ: [[0.36, -0.05]],
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 0.75 })
  },
  {
    id: 'gnd-rf-bat',
    label: '逻辑地总回流: YK04 GND(1) → 电池负极 BAT-',
    from: { comp: 'receiver', pin: 1 },
    to: { comp: 'battery', pin: 2 },
    category: 'gnd',
    kind: 'current',
    plane: 'below',
    color: 0x475569,
    pulseColor: 0x94a3b8,
    baseHeight: 0.44,
    routeXZ: [
      [-0.27, 0.74],
      [-0.27, -1.58]
    ],
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 0.85 })
  },
  // 2) Regulator + C1/C2 local ground daisy-chain -> BAT-
  {
    id: 'gnd-c2-reg',
    label: '滤波地(就近串联): C2负极 → LM7805 GND(2)',
    from: { comp: 'capOut', pin: 2 },
    to: { comp: 'regulator', pin: 2 },
    category: 'gnd',
    kind: 'current',
    plane: 'below',
    color: 0x475569,
    pulseColor: 0x94a3b8,
    baseHeight: 0.44,
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 0.65 })
  },
  {
    id: 'gnd-c1-reg',
    label: '滤波地(就近串联): C1负极 → LM7805 GND(2)',
    from: { comp: 'capIn', pin: 2 },
    to: { comp: 'regulator', pin: 2 },
    category: 'gnd',
    kind: 'current',
    plane: 'below',
    color: 0x475569,
    pulseColor: 0x94a3b8,
    baseHeight: 0.44,
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 0.65 })
  },
  {
    id: 'gnd-reg-bat',
    label: '稳压地回流: LM7805 GND(2) → 电池负极 BAT-',
    from: { comp: 'regulator', pin: 2 },
    to: { comp: 'battery', pin: 2 },
    category: 'gnd',
    kind: 'current',
    plane: 'below',
    color: 0x475569,
    pulseColor: 0x94a3b8,
    baseHeight: 0.34,
    routeXZ: [
      [POWER_FILTER.regulator.x, -1.58]
    ],
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 0.85 })
  },
  // 3) High-current Motor Driver Power GND + C5(1000uF) local return: STRICTLY INDEPENDENT star-ground to BAT-!
  {
    id: 'gnd-c5-drv',
    label: '功率缓冲地: C5(1000µF)负极 → L293D GND(4)',
    from: { comp: 'capMotor', pin: 2 },
    to: { comp: 'driver', pin: 4 },
    category: 'gnd',
    kind: 'current',
    plane: 'below',
    color: 0x64748b,
    pulseColor: 0xe2e8f0,
    baseHeight: 0.34,
    heavyGauge: true,
    getFlow: (st) => {
      if (!st.powerOn) return { direction: 0, speed: 0 };
      const active = getDriveDir(st) !== 0 || getSteerDir(st) !== 0;
      return { direction: 1, speed: active ? 2.0 : 0.45 };
    }
  },
  {
    id: 'gnd-drv-bat',
    label: '大电流功率地(独立直连): L293D GND(4) → 电池负极 BAT-',
    from: { comp: 'driver', pin: 4 },
    to: { comp: 'battery', pin: 2 },
    category: 'gnd',
    kind: 'current',
    plane: 'below',
    color: 0x64748b,
    pulseColor: 0xe2e8f0,
    baseHeight: 0.22,
    heavyGauge: true,
    routeXZ: [
      [2.76, -1.58]
    ],
    getFlow: (st) => {
      if (!st.powerOn) return { direction: 0, speed: 0 };
      const active = getDriveDir(st) !== 0 || getSteerDir(st) !== 0;
      return { direction: 1, speed: active ? 2.2 : 0.45 };
    }
  },

  // 7.4V BATTERY POWER (split at switch)
  // battery:1=(-1.03,-0.92), switch:1=(-2.29,1.06), switch:2=(-1.81,1.06)
  {
    id: 'vbat-bat-sw',
    label: '7.4V 总干线: BAT+ → KCD1 船型开关 IN',
    from: { comp: 'battery', pin: 1 },
    to: { comp: 'switch', pin: 1 },
    category: 'vbat',
    kind: 'current',
    plane: 'above',
    color: 0xdc2626,
    pulseColor: 0xff6b81,
    baseHeight: 1.84,
    heavyGauge: true,
    // Keep the main feed clear of the battery label and cross the motor pair squarely.
    routeXZ: [[-1.03, 0.65], [-2.29, 0.65]],
    getFlow: (st) => {
      if (!st.powerOn) return { direction: 0, speed: 0 };
      const load = getDriveDir(st) !== 0 || getSteerDir(st) !== 0;
      return { direction: 1, speed: load ? 2.2 : 0.85 };
    }
  },
  {
    id: 'vbat-sw-c1',
    label: '7.4V 稳压支路: KCD1 OUT → C1 输入滤波电容(+)',
    from: { comp: 'switch', pin: 2 },
    to: { comp: 'capIn', pin: 1 },
    category: 'vbat',
    kind: 'current',
    plane: 'above',
    color: 0xef4444,
    pulseColor: 0xff6b81,
    baseHeight: 1.72,
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 0.95 })
  },
  {
    id: 'vbat-c1-reg',
    label: '7.4V 滤波后接入: C1(+) → LM7805 IN(1)',
    from: { comp: 'capIn', pin: 1 },
    to: { comp: 'regulator', pin: 1 },
    category: 'vbat',
    kind: 'current',
    plane: 'above',
    color: 0xef4444,
    pulseColor: 0xff6b81,
    baseHeight: 1.72,
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 0.95 })
  },
  {
    id: 'vbat-sw-c5',
    label: '7.4V 电机独立大电流轨: KCD1 OUT → C5(1000µF)缓冲电容(+)',
    from: { comp: 'switch', pin: 2 },
    to: { comp: 'capMotor', pin: 1 },
    category: 'vbat',
    kind: 'current',
    plane: 'above',
    color: 0xb91c1c,
    pulseColor: 0xff5252,
    baseHeight: 1.94,
    heavyGauge: true,
    routeXZ: [
      [-1.81, 1.93],
      [MOTOR_BUFFER_X, 1.93]
    ],
    getFlow: (st) => {
      if (!st.powerOn) return { direction: 0, speed: 0 };
      const load = getDriveDir(st) !== 0 || getSteerDir(st) !== 0;
      return { direction: 1, speed: load ? 2.4 : 0.4 };
    }
  },
  {
    id: 'vbat-c5-drv',
    label: '7.4V 大电容缓冲后直供: C5(+) → L293D VCC2(8)',
    from: { comp: 'capMotor', pin: 1 },
    to: { comp: 'driver', pin: 8 },
    category: 'vbat',
    kind: 'current',
    plane: 'above',
    color: 0xb91c1c,
    pulseColor: 0xff5252,
    baseHeight: 1.72,
    heavyGauge: true,
    getFlow: (st) => {
      if (!st.powerOn) return { direction: 0, speed: 0 };
      const load = getDriveDir(st) !== 0 || getSteerDir(st) !== 0;
      return { direction: 1, speed: load ? 2.4 : 0.35 };
    }
  },

  // 5V LOGIC RAIL
  // capOut:1=(-0.12,0.81), receiver:2=(0.52,0.74)
  // mcu:6=(1.40,-0.05), driver:16=(2.16,-0.20)
  {
    id: 'v5-reg-c2',
    label: '5V 稳压输出: LM7805 OUT(3) → C2 滤波电容(+)',
    from: { comp: 'regulator', pin: 3 },
    to: { comp: 'capOut', pin: 1 },
    category: 'v5',
    kind: 'current',
    plane: 'above',
    color: 0xd97706,
    pulseColor: 0xfbbf24,
    baseHeight: 1.72,
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 1.0 })
  },
  {
    id: 'v5-c2-rf',
    label: '5V 逻辑链(省线串联): C2(+) → YK04 5V(2)',
    from: { comp: 'capOut', pin: 1 },
    to: { comp: 'receiver', pin: 2 },
    category: 'v5',
    kind: 'current',
    plane: 'above',
    color: 0xf59e0b,
    pulseColor: 0xfde047,
    baseHeight: 1.47,
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 1.0 })
  },
  // Run the supply around the receiver header to keep it out of the five signal branches.
  {
    id: 'v5-rf-mcu',
    label: '5V 逻辑链(省线串联): YK04 5V(2) → STC8G1K08 VCC(6)',
    from: { comp: 'receiver', pin: 2 },
    to: { comp: 'mcu', pin: 6 },
    category: 'v5',
    kind: 'current',
    plane: 'above',
    color: 0xf59e0b,
    pulseColor: 0xfde047,
    baseHeight: 1.52,
    routeXZ: [
      [0.52, 0.94],
      [1.53, 0.94],
      [1.53, -0.05]
    ],
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 0.95 })
  },
  // Take the shortest orthogonal run across the tops of the intervening pin positions.
  {
    id: 'v5-mcu-drv',
    label: '5V 逻辑链(省线串联): STC8G1K08 VCC(6) → L293D VCC1(16)',
    from: { comp: 'mcu', pin: 6 },
    to: { comp: 'driver', pin: 16 },
    category: 'v5',
    kind: 'current',
    plane: 'above',
    color: 0xf59e0b,
    pulseColor: 0xfde047,
    baseHeight: 1.40,
    getFlow: (st) => ({ direction: st.powerOn ? 1 : 0, speed: 0.9 })
  },

  // YK04 (#3~#7) → STC8G1K08 (#1~#5, +Z side)
  // Stagger the 90° offsets between the facing headers to keep the RF links parallel.
  {
    id: 'rf-d0-mcu',
    label: 'D0 前进信号: YK04(3) → STC8G1K08 P1.0(1)',
    from: { comp: 'receiver', pin: 3 },
    to: { comp: 'mcu', pin: 1 },
    category: 'rf',
    kind: 'signal',
    plane: 'above',
    color: 0x0891b2,
    pulseColor: 0xfde047,
    baseHeight: 1.44,
    routeXZ: [[0.68, 0.58], [0.40, 0.58]],
    getFlow: (st) => ({ direction: getDriveDir(st) === 1 ? 1 : 0, speed: 2.5 })
  },
  {
    id: 'rf-d1-mcu',
    label: 'D1 后退信号: YK04(4) → STC8G1K08 P1.1(2)',
    from: { comp: 'receiver', pin: 4 },
    to: { comp: 'mcu', pin: 2 },
    category: 'rf',
    kind: 'signal',
    plane: 'above',
    color: 0x0891b2,
    pulseColor: 0xfb7185,
    baseHeight: 1.44,
    routeXZ: [[0.84, 0.48], [0.60, 0.48]],
    getFlow: (st) => ({ direction: getDriveDir(st) === -1 ? 1 : 0, speed: 2.5 })
  },
  {
    id: 'rf-d2-mcu',
    label: 'D2 左转信号: YK04(5) → STC8G1K08 P1.6(3)',
    from: { comp: 'receiver', pin: 5 },
    to: { comp: 'mcu', pin: 3 },
    category: 'rf',
    kind: 'signal',
    plane: 'above',
    color: 0x06b6d4,
    pulseColor: 0x2dd4bf,
    baseHeight: 1.44,
    routeXZ: [[1.00, 0.38], [0.80, 0.38]],
    getFlow: (st) => ({ direction: getSteerDir(st) === -1 ? 1 : 0, speed: 2.5 })
  },
  {
    id: 'rf-d3-mcu',
    label: 'D3 右转信号: YK04(6) → STC8G1K08 P1.7(4)',
    from: { comp: 'receiver', pin: 6 },
    to: { comp: 'mcu', pin: 4 },
    category: 'rf',
    kind: 'signal',
    plane: 'above',
    color: 0x06b6d4,
    pulseColor: 0xf472b6,
    baseHeight: 1.44,
    routeXZ: [[1.16, 0.28], [1.00, 0.28]],
    getFlow: (st) => ({ direction: getSteerDir(st) === 1 ? 1 : 0, speed: 2.5 })
  },
  {
    id: 'rf-vt-mcu',
    label: 'VT 有效提示: YK04(7) → STC8G1K08 P5.4(5)',
    from: { comp: 'receiver', pin: 7 },
    to: { comp: 'mcu', pin: 5 },
    category: 'rf',
    kind: 'signal',
    plane: 'above',
    color: 0x0284c7,
    pulseColor: 0x38bdf8,
    baseHeight: 1.44,
    routeXZ: [[1.32, 0.18], [1.20, 0.18]],
    getFlow: (st) => {
      if (!st.powerOn) return { direction: 0, speed: 0 };
      const any = getDriveDir(st) !== 0 || getSteerDir(st) !== 0;
      return { direction: any ? 1 : 0, speed: 2.6 };
    }
  },

  // STC8G1K08 (#11~#16, -Z side) → L293D
  // Run the three rear-drive controls past the adjoining package ends.
  // The steering controls remain on the outer side of both DIP packages.
  {
    id: 'ctrl-en12',
    label: 'PWM 驱动使能: STC P3.5(14) → L293D 1,2EN(1)',
    from: { comp: 'mcu', pin: 14 },
    to: { comp: 'driver', pin: 1 },
    category: 'ctrl',
    kind: 'signal',
    plane: 'above',
    color: 0x9333ea,
    pulseColor: 0xe879f9,
    baseHeight: 1.52,
    routeXZ: [
      [0.80, -1.09],
      [1.86, -1.09],
      [1.86, 0.56]
    ],
    getFlow: (st) => ({ direction: getDriveDir(st) !== 0 ? 1 : 0, speed: 2.8 })
  },
  {
    id: 'ctrl-1a',
    label: '前进逻辑 1A: STC P3.2(11) → L293D 1A(2)',
    from: { comp: 'mcu', pin: 11 },
    to: { comp: 'driver', pin: 2 },
    category: 'ctrl',
    kind: 'signal',
    plane: 'above',
    color: 0xa855f7,
    pulseColor: 0xfde047,
    baseHeight: 1.66,
    routeXZ: [
      [1.40, -0.93],
      [1.99, -0.93],
      [1.99, 0.68],
      [2.36, 0.68]
    ],
    getFlow: (st) => ({ direction: getDriveDir(st) === 1 ? 1 : 0, speed: 2.4 })
  },
  {
    id: 'ctrl-2a',
    label: '后退逻辑 2A: STC P3.3(12) → L293D 2A(7)',
    from: { comp: 'mcu', pin: 12 },
    to: { comp: 'driver', pin: 7 },
    category: 'ctrl',
    kind: 'signal',
    plane: 'above',
    color: 0xa855f7,
    pulseColor: 0xfb7185,
    baseHeight: 1.78,
    routeXZ: [
      [1.20, -1.03],
      [2.12, -1.03],
      [2.12, 0.79],
      [3.36, 0.79]
    ],
    getFlow: (st) => ({ direction: getDriveDir(st) === -1 ? 1 : 0, speed: 2.4 })
  },
  {
    id: 'ctrl-en34',
    label: 'PWM 转向使能: STC P3.6(15) → L293D 3,4EN(9)',
    from: { comp: 'mcu', pin: 15 },
    to: { comp: 'driver', pin: 9 },
    category: 'ctrl',
    kind: 'signal',
    plane: 'above',
    color: 0x7c3aed,
    pulseColor: 0x38bdf8,
    baseHeight: 1.50,
    routeXZ: [
      [0.60, -1.21],
      [3.56, -1.21]
    ],
    getFlow: (st) => ({ direction: getSteerDir(st) !== 0 ? 1 : 0, speed: 2.8 })
  },
  {
    id: 'ctrl-3a',
    label: '左转逻辑 3A: STC P3.4(13) → L293D 3A(10)',
    from: { comp: 'mcu', pin: 13 },
    to: { comp: 'driver', pin: 10 },
    category: 'ctrl',
    kind: 'signal',
    plane: 'above',
    color: 0x8b5cf6,
    pulseColor: 0x2dd4bf,
    baseHeight: 1.61,
    routeXZ: [
      [1.00, -1.35],
      [3.36, -1.35]
    ],
    getFlow: (st) => ({ direction: getSteerDir(st) === -1 ? 1 : 0, speed: 2.4 })
  },
  {
    id: 'ctrl-4a',
    label: '右转逻辑 4A: STC P3.7(16) → L293D 4A(15)',
    from: { comp: 'mcu', pin: 16 },
    to: { comp: 'driver', pin: 15 },
    category: 'ctrl',
    kind: 'signal',
    plane: 'above',
    color: 0x8b5cf6,
    pulseColor: 0xf472b6,
    baseHeight: 1.38,
    routeXZ: [
      [0.40, -1.48],
      [2.36, -1.48]
    ],
    getFlow: (st) => ({ direction: getSteerDir(st) === 1 ? 1 : 0, speed: 2.4 })
  },

  // MOTOR OUTPUTS + PROTECTION R1 / C3 / C4
  // L293D +Z pins: 1Y(3)=(2.56,0.56), 2Y(6)=(3.16,0.56) -> exit +Z cleanly, never cross L293D -Z pins!
  {
    id: 'drv-m-plus',
    label: '后轮驱动正线: L293D 1Y(3) ↔ 280马达 M+',
    from: { comp: 'driver', pin: 3 },
    to: { comp: 'driveMotor', pin: 1 },
    category: 'drv',
    kind: 'current',
    plane: 'above',
    color: 0xeab308,
    pulseColor: 0xfef08a,
    baseHeight: 1.88,
    heavyGauge: true,
    routeXZ: [
      [2.56, 0.94],
      [-2.61, 0.94],
      [-2.61, -0.24]
    ],
    getFlow: (st) => {
      const d = getDriveDir(st);
      if (d === 1) return { direction: 1, speed: 2.8, overridePulseColor: 0xfef08a };
      if (d === -1) return { direction: -1, speed: 2.8, overridePulseColor: 0xfb7185 };
      return { direction: 0, speed: 0 };
    }
  },
  {
    id: 'drv-m-minus',
    label: '后轮驱动负线: L293D 2Y(6) ↔ 280马达 M-',
    from: { comp: 'driver', pin: 6 },
    to: { comp: 'driveMotor', pin: 2 },
    category: 'drv',
    kind: 'current',
    plane: 'above',
    color: 0xca8a04,
    pulseColor: 0xfde047,
    baseHeight: 2.00,
    heavyGauge: true,
    routeXZ: [
      [3.16, 1.09],
      [-2.48, 1.09],
      [-2.48, 0.24]
    ],
    getFlow: (st) => {
      const d = getDriveDir(st);
      if (d === 1) return { direction: -1, speed: 2.8, overridePulseColor: 0xfef08a };
      if (d === -1) return { direction: 1, speed: 2.8, overridePulseColor: 0xfb7185 };
      return { direction: 0, speed: 0 };
    }
  },
  // Ultra-short local EMI suppression links for C3 right next to driveMotor
  {
    id: 'emi-c3-plus',
    label: '消火花并联: C3(104) LEG1 ↔ 280马达 M+',
    from: { comp: 'capDrive', pin: 1 },
    to: { comp: 'driveMotor', pin: 1 },
    category: 'drv',
    kind: 'current',
    plane: 'above',
    color: 0xf59e0b,
    pulseColor: 0xfef08a,
    baseHeight: 1.74,
    getFlow: (st) => ({ direction: getDriveDir(st) !== 0 ? 1 : 0, speed: 1.2 })
  },
  {
    id: 'emi-c3-minus',
    label: '消火花并联: C3(104) LEG2 ↔ 280马达 M-',
    from: { comp: 'capDrive', pin: 2 },
    to: { comp: 'driveMotor', pin: 2 },
    category: 'drv',
    kind: 'current',
    plane: 'above',
    color: 0xf59e0b,
    pulseColor: 0xfef08a,
    baseHeight: 1.74,
    getFlow: (st) => ({ direction: getDriveDir(st) !== 0 ? -1 : 0, speed: 1.2 })
  },
  // L293D -Z pins: 3Y(11)=(3.16,-0.20) -> R1(1)=(3.22,-0.96), R1(2)=(3.90,-0.96) -> steerMotor:1=(3.97,-0.18)
  {
    id: 'str-3y-r1',
    label: '前轮转向正线(前半): L293D 3Y(11) ↔ R1 限流电阻(1)',
    from: { comp: 'driver', pin: 11 },
    to: { comp: 'steerRes', pin: 1 },
    category: 'str',
    kind: 'current',
    plane: 'above',
    color: 0x14b8a6,
    pulseColor: 0x5eead4,
    baseHeight: 1.46,
    heavyGauge: true,
    getFlow: (st) => {
      const s = getSteerDir(st);
      if (s === -1) return { direction: 1, speed: 2.4, overridePulseColor: 0x5eead4 };
      if (s === 1) return { direction: -1, speed: 2.4, overridePulseColor: 0xf472b6 };
      return { direction: 0, speed: 0 };
    }
  },
  {
    id: 'str-r1-splus',
    label: '前轮转向正线(限流后): R1 限流电阻(2) ↔ 130马达 S+',
    from: { comp: 'steerRes', pin: 2 },
    to: { comp: 'steerMotor', pin: 1 },
    category: 'str',
    kind: 'current',
    plane: 'above',
    color: 0x14b8a6,
    pulseColor: 0x5eead4,
    baseHeight: 2.37,
    heavyGauge: true,
    getFlow: (st) => {
      const s = getSteerDir(st);
      if (s === -1) return { direction: 1, speed: 2.4, overridePulseColor: 0x5eead4 };
      if (s === 1) return { direction: -1, speed: 2.4, overridePulseColor: 0xf472b6 };
      return { direction: 0, speed: 0 };
    }
  },
  // Bypass the DIP pins first, then enter the motor beside the suppression capacitor.
  {
    id: 'str-s-minus',
    label: '前轮转向负线: L293D 4Y(14) ↔ 130马达 S-',
    from: { comp: 'driver', pin: 14 },
    to: { comp: 'steerMotor', pin: 2 },
    category: 'str',
    kind: 'current',
    plane: 'above',
    color: 0x0d9488,
    pulseColor: 0x99f6e4,
    baseHeight: 2.40,
    heavyGauge: true,
    routeXZ: [
      [2.56, -0.47],
      [3.76, -0.47],
      [3.76, 0.18]
    ],
    getFlow: (st) => {
      const s = getSteerDir(st);
      if (s === -1) return { direction: -1, speed: 2.4, overridePulseColor: 0x5eead4 };
      if (s === 1) return { direction: 1, speed: 2.4, overridePulseColor: 0xf472b6 };
      return { direction: 0, speed: 0 };
    }
  },
  // Ultra-short local EMI suppression links for C4 right next to steerMotor
  {
    id: 'emi-c4-plus',
    label: '消火花并联: C4(104) LEG1 ↔ 130马达 S+',
    from: { comp: 'capSteer', pin: 1 },
    to: { comp: 'steerMotor', pin: 1 },
    category: 'str',
    kind: 'current',
    plane: 'above',
    color: 0x2dd4bf,
    pulseColor: 0x5eead4,
    baseHeight: 2.38,
    getFlow: (st) => ({ direction: getSteerDir(st) !== 0 ? 1 : 0, speed: 1.2 })
  },
  {
    id: 'emi-c4-minus',
    label: '消火花并联: C4(104) LEG2 ↔ 130马达 S-',
    from: { comp: 'capSteer', pin: 2 },
    to: { comp: 'steerMotor', pin: 2 },
    category: 'str',
    kind: 'current',
    plane: 'above',
    color: 0x2dd4bf,
    pulseColor: 0x5eead4,
    baseHeight: 2.38,
    getFlow: (st) => ({ direction: getSteerDir(st) !== 0 ? -1 : 0, speed: 1.2 })
  },
  ...buildLampHarness()
];

export function lampTerminalX(pin: number) {
  return LAMP_CONNECTOR.x + (pin - 3.5) * LAMP_CONNECTOR.spacing;
}

export function lampAssemblyTerminal(end: number, side: number, pin: number) {
  return { x: end * 5.02, z: side * (1.31 + (pin - 1) * 0.22) };
}

function buildLampHarness(): WireSpec[] {
  const controllerPin = (pin: number) => ({ comp: 'lampController' as const, pin });
  const feed: WireSpec = {
    id: 'light-feed',
    label: '开关后电源：C5 正极 → 车灯控制 VIN',
    from: { comp: 'capMotor', pin: 1 },
    to: controllerPin(1),
    category: 'light',
    kind: 'current',
    plane: 'above',
    color: 0xe75b60,
    pulseColor: 0xfda4af,
    baseHeight: 1.61,
    getFlow: (state) => ({ direction: state.powerOn ? 1 : 0, speed: 0.75 })
  };
  const ground: WireSpec = {
    ...feed,
    id: 'light-ground',
    label: '车灯控制 GND → 功率地',
    from: controllerPin(2),
    to: { comp: 'capMotor', pin: 2 },
    plane: 'below',
    color: 0x55728a,
    pulseColor: 0xa8c7df,
    baseHeight: 0.42,
  };

  const branches = LAMP_ASSEMBLIES.flatMap(({ id, label, end, side, turn }) => {
    const front = end === 1;
    const branch = (pin: number, channel?: LampChannel): WireSpec => {
      const driver = channel ? LAMP_CHANNELS[channel] : null;
      const modulePin = driver?.pin ?? 6;
      const { z } = lampAssemblyTerminal(end, side, pin);
      const lampPin = { comp: id, pin };
      const frontLamp = { comp: side < 0 ? 'frontLeftLamps' : 'frontRightLamps' } as const;
      let route: WireSpec['routeXZ'];
      if (driver && front && side < 0) {
        // Leave either side of the header before crossing in front of the steering axle.
        const terminalX = lampTerminalX(modulePin);
        route = channel === 'head'
          ? [[terminalX, 1.31], [4.77, 1.31], [4.77, z]]
          : [[terminalX, 1.72], [4.92, 1.72], [4.92, z]];
      } else if (channel === 'head') {
        route = [[lampTerminalX(modulePin), 1.84], [4.88, 1.84], [4.88, z]];
      } else if (driver && !front) {
        // Feed the rear turn lamp onward from the same-side front lamp's positive pin.
        const lane = side * 2.03;
        route = [[5.02, lane], [-5.02, lane]];
      } else if (!driver && front && side < 0) {
        route = [[lampTerminalX(modulePin), z]];
      } else if (!driver && !front) {
        const lane = side * 1.79;
        route = [[-5.02, lane], [5.02, lane]];
      }
      return {
        id: `light-${id}-${pin}`,
        label: driver ? `${front ? driver.name + '输出' : '同侧前灯转向焊点'} → ${label}` : `${label} → ${front ? '灯控公共回流' : '同侧前灯接地焊点'}`,
        from: driver ? (front ? controllerPin(modulePin) : { ...frontLamp, pin: 2 }) : lampPin,
        to: driver ? lampPin : (front ? controllerPin(modulePin) : { ...frontLamp, pin: 3 }),
        category: 'light',
        kind: 'current',
        plane: driver ? 'above' : 'below',
        color: driver?.color ?? 0x55728a,
        pulseColor: driver?.pulse ?? 0xa8c7df,
        baseHeight: driver ? (front ? 1.18 : 1.25) : 0.43,
        routeXZ: route,
        getFlow: (state) => {
          const on = channel ? isLampOn(state, channel) : isLampOn(state, turn) || (front && isLampOn(state, 'head'));
          return { direction: on ? 1 : 0, speed: 1.4 };
        }
      };
    };
    // Each circuit follows its own longitudinal lane, then turns in toward the controller.
    return front ? [branch(1, 'head'), branch(2, turn), branch(3)] : [branch(1, turn), branch(2)];
  });
  return [feed, ground, ...branches];
}
