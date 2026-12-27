import { ComponentId, ControlState, getDriveDir, getSteerDir, isLampOn, LAMP_ASSEMBLIES, LampChannel } from '../circuit/circuitData';

export interface SchematicController {
  isOpen: () => boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  updateLiveState: (state: ControlState) => void;
  updateLampState: (state: ControlState) => void;
}

function buildLightingSchematic(): string {
  const lamps = LAMP_ASSEMBLIES.map(({ id, label, end, turn }, index) => {
    const front = end === 1;
    const x = 376 + index * 193;
    const turnName = turn === 'left' ? 'LEFT' : 'RIGHT';
    return `
      <g transform="translate(${x}, 747)">
        ${front ? '<path data-lamp-net="head" class="sw sw-lamp-head" d="M 32 -17 V 0"/>' : ''}
        <path data-lamp-net="${turn}" class="sw sw-lamp-${turn}" d="M 112 -17 V 0"/>
        <path data-lamp-net="${id}" class="sw sw-gnd-pwr" d="M 81 83 V 68"/>
        ${front ? '<text x="32" y="-22" class="c-mini-b" fill="#93c5fd">HEAD</text>' : ''}
        <text x="112" y="-22" class="c-mini-b" fill="#fbbf24">${turnName}</text>
        <text x="81" y="96" class="c-mini-b">LED−</text>
        <g class="sch-comp" data-comp="${id}">
          <rect width="161" height="68" rx="8" class="comp-box comp-power"/>
          <text x="81" y="28" class="c-title">${label}</text>
          <text x="81" y="49" class="c-sub">${front ? '白光 / 琥珀 LED · 各自限流' : '琥珀 LED · 串联限流'}</text>
        </g>
      </g>`;
  }).join('');
  return `
    <rect x="20" y="680" width="1140" height="179" rx="12" class="zone-box zone-mcu"/>
    <text x="34" y="705" class="zone-title" fill="#93c5fd">⑤ 车灯 · H 大灯 / Q 左转向 / E 右转向</text>
    <text x="864" y="705" class="wire-note" fill="#a5bad2">同名端子相连 · 同侧转向灯并联</text>
    <path data-lamp-net="power" class="sw sw-vbat" d="M 111 765 H 132"/>
    <path data-lamp-net="power" class="sw sw-gnd-pwr" d="M 132 797 H 111"/>
    <text x="105" y="769" class="pin-r" fill="#fca5a5">SW OUT</text>
    <text x="105" y="801" class="pin-r">BAT−</text>
    <path data-lamp-net="head" class="sw sw-lamp-head" d="M 168 741 V 730"/>
    <path data-lamp-net="left" class="sw sw-lamp-left" d="M 234 741 V 730"/>
    <path data-lamp-net="right" class="sw sw-lamp-right" d="M 300 741 V 730"/>
    <path data-lamp-net="return" class="sw sw-gnd-pwr" d="M 234 830 V 818"/>
    <text x="168" y="726" class="c-mini-b" fill="#93c5fd">HEAD</text>
    <text x="234" y="726" class="c-mini-b" fill="#fbbf24">LEFT</text>
    <text x="300" y="726" class="c-mini-b" fill="#fdba74">RIGHT</text>
    <text x="234" y="845" class="c-mini-b">LED−</text>
    <g class="sch-comp" data-comp="lampController">
      <rect x="132" y="741" width="204" height="77" rx="8" class="comp-box comp-power"/>
      <text x="234" y="771" class="c-title">车灯控制模块</text>
      <text x="234" y="795" class="c-sub">7.4V → 5V · 三路开关 / 闪烁器</text>
    </g>
    ${lamps}`;
}

function buildSchematicSVG(): string {
  return `
  <svg id="circuit-svg" class="schematic-svg" viewBox="0 0 1180 875" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="arr-yellow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#fde047"/>
      </marker>
      <marker id="arr-teal" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#5eead4"/>
      </marker>
      <marker id="arr-cyan" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8"/>
      </marker>
    </defs>

    <!-- ============ FUNCTIONAL ZONE FRAMES ============ -->
    <g class="sch-zones">
      <rect x="20" y="20" width="320" height="238" rx="12" class="zone-box zone-power"/>
      <text x="34" y="42" class="zone-title" fill="#fda4af">① 供电与防重启稳压区 (7.4V → 5V)</text>

      <rect x="20" y="276" width="235" height="310" rx="12" class="zone-box zone-rf"/>
      <text x="34" y="298" class="zone-title" fill="#67e8f9">② 433MHz 无线接收区</text>

      <rect x="276" y="276" width="286" height="310" rx="12" class="zone-box zone-mcu"/>
      <text x="290" y="298" class="zone-title" fill="#93c5fd">③ 单片机控制大脑 (51内核)</text>

      <rect x="584" y="20" width="576" height="566" rx="12" class="zone-box zone-drv"/>
      <text x="598" y="42" class="zone-title" fill="#fde047">④ 双 H 桥功放驱动与马达执行区（含消火花/限流保护）</text>
    </g>

    <!-- ============ WIRES LAYER ============ -->
    <g class="sch-wires">
      <!-- 7.4V Main Power: BAT+ -> KCD1 Switch -->
      <path data-net="vbat-main" class="sw sw-vbat sw-thick" d="M 102 108 H 146"/>
      <!-- KCD1 OUT -> Split Node (232,108) -> C1+ & LM7805 IN -->
      <path data-net="vbat-reg" class="sw sw-vbat" d="M 220 108 H 276"/>
      <path data-net="vbat-reg" class="sw sw-vbat" d="M 244 108 V 142"/>
      <!-- Dedicated High-Current 7.4V Rail: KCD1 OUT -> L293D VCC2(#8 at x=736) & C5(1000uF)+ -->
      <path data-net="vbat-drv" class="sw sw-vbat sw-thick" d="M 232 108 V 68 H 736 V 130"/>
      <path data-net="vbat-drv" class="sw sw-vbat sw-thick" d="M 736 68 H 842 V 92"/>
      <text x="415" y="61" class="wire-note" fill="#fca5a5">7.4V 独立大电流粗线直达 L293D #8 VCC2 (配 C5 1000µF 缓冲)</text>
      <circle cx="232" cy="108" r="3.5" fill="#ef4444"/>
      <text x="232" y="89" class="pin-r" fill="#fca5a5">SW OUT</text>
      <circle cx="244" cy="108" r="3.5" fill="#ef4444"/>
      <circle cx="736" cy="68" r="3.5" fill="#ef4444"/>
      <circle cx="736" cy="130" r="4" fill="#ef4444"/>

      <!-- 5V Regulated Logic Rail: LM7805 OUT(#3) -> C2+ -> YK04(#2) & STC(#6) & L293D(#16 VCC1 clearly from top!) -->
      <path data-net="v5-rail" class="sw sw-v5" d="M 326 108 H 650 V 130"/>
      <path data-net="v5-rail" class="sw sw-v5" d="M 380 108 V 142"/>
      <path data-net="v5-rail" class="sw sw-v5" d="M 430 108 V 252 H 212 V 352 H 196"/>
      <path data-net="v5-rail" class="sw sw-v5" d="M 430 252 V 308 H 370 V 334"/>
      <text x="444" y="101" class="wire-note" fill="#fcd34d">+5.0V 稳压逻辑电 → L293D #16 VCC1</text>
      <text x="275" y="245" class="wire-note" fill="#fcd34d">+5.0V → 接收器与单片机</text>
      <circle cx="380" cy="108" r="3.5" fill="#f59e0b"/>
      <circle cx="430" cy="108" r="3.5" fill="#f59e0b"/>
      <circle cx="430" cy="252" r="3.5" fill="#f59e0b"/>
      <circle cx="370" cy="334" r="4" fill="#f59e0b"/>
      <circle cx="650" cy="130" r="4" fill="#f59e0b"/>

      <!-- YK04 (#3~#7) -> STC8G1K08 (#1~#5) 4-Channel + VT Signals -->
      <path data-net="rf-d0" class="sw sw-rf" d="M 196 382 H 322"/>
      <path data-net="rf-d1" class="sw sw-rf" d="M 196 416 H 322"/>
      <path data-net="rf-d2" class="sw sw-rf" d="M 196 450 H 322"/>
      <path data-net="rf-d3" class="sw sw-rf" d="M 196 484 H 322"/>
      <path data-net="rf-vt" class="sw sw-rf" d="M 196 518 H 322"/>

      <!-- STC8G1K08 (#11~#16) -> L293D Control & PWM Bus -->
      <path data-net="ctrl-en12" class="sw sw-ctrl" d="M 508 360 H 566 V 184 H 614"/>
      <path data-net="ctrl-1a"   class="sw sw-ctrl" d="M 508 394 H 574 V 222 H 614"/>
      <path data-net="ctrl-2a"   class="sw sw-ctrl" d="M 508 428 H 582 V 260 H 614"/>
      <path data-net="ctrl-en34" class="sw sw-ctrl" d="M 508 462 H 590 V 350 H 614"/>
      <path data-net="ctrl-3a"   class="sw sw-ctrl" d="M 508 496 H 598 V 388 H 614"/>
      <path data-net="ctrl-4a"   class="sw sw-ctrl" d="M 508 530 H 606 V 426 H 614"/>

      <!-- L293D Drive Channel Outputs: 1Y(#3) & 2Y(#6) <-> 280 Drive Motor + C3(104) -->
      <path data-net="drv-plus"  class="sw sw-drv sw-thick" d="M 792 192 H 974"/>
      <path data-net="drv-minus" class="sw sw-drv sw-thick" d="M 792 262 H 974"/>
      <!-- C3 Parallel Branches -->
      <path data-net="drv-emi" class="sw sw-drv" d="M 886 192 V 212"/>
      <path data-net="drv-emi" class="sw sw-drv" d="M 886 244 V 262"/>
      <circle cx="886" cy="192" r="3.5" fill="#eab308"/>
      <circle cx="886" cy="262" r="3.5" fill="#eab308"/>

      <!-- L293D Steer Channel Outputs: 3Y(#11) -> R1(6.8Ω) -> 130 Steer Motor S+, 4Y(#14) <-> S- + C4(104) -->
      <path data-net="str-plus"  class="sw sw-str sw-thick" d="M 792 380 H 832"/>
      <path data-net="str-plus"  class="sw sw-str sw-thick" d="M 910 380 H 974"/>
      <path data-net="str-minus" class="sw sw-str sw-thick" d="M 792 456 H 974"/>
      <!-- C4 Parallel Branches -->
      <path data-net="str-emi" class="sw sw-str" d="M 942 380 V 402"/>
      <path data-net="str-emi" class="sw sw-str" d="M 942 434 V 456"/>
      <circle cx="942" cy="380" r="3.5" fill="#14b8a6"/>
      <circle cx="942" cy="456" r="3.5" fill="#14b8a6"/>

      <!-- ========= UNDERSIDE GND NETWORK (Logic/Regulator Daisy-Chain + Independent Star Power Ground!) ========= -->
      <!-- Main Vertical Return Trunk UP into BAT- at (70, 194) -->
      <path data-net="gnd-logic" class="sw sw-gnd" d="M 70 608 V 194"/>
      <!-- C1-, LM7805 GND(#2), C2- all flow DOWN into (301, 214) -> LEFT into BAT- trunk -->
      <path data-net="gnd-logic" class="sw sw-gnd" d="M 244 176 V 214 H 301"/>
      <path data-net="gnd-logic" class="sw sw-gnd" d="M 380 176 V 214 H 301"/>
      <path data-net="gnd-logic" class="sw sw-gnd" d="M 301 136 V 214"/>
      <path data-net="gnd-logic" class="sw sw-gnd" d="M 301 214 H 70"/>
      <circle cx="301" cy="214" r="3.5" fill="#94a3b8"/>
      <circle cx="70" cy="214" r="3.5" fill="#94a3b8"/>

      <!-- YK04 GND(#1) & STC8G1K08 GND(#8) logic daisy-chain -> LEFT into BAT- trunk -->
      <path data-net="gnd-logic" class="sw sw-gnd" d="M 196 324 H 214 V 608 H 70"/>
      <path data-net="gnd-logic" class="sw sw-gnd" d="M 415 554 V 608 H 214"/>
      <circle cx="214" cy="608" r="3.5" fill="#94a3b8"/>
      <text x="115" y="601" class="wire-note" fill="#94a3b8">小电流逻辑地线（底盘下方省线串联）</text>

      <!-- L293D & C5 Independent Star Power Ground -> Straight UP into BAT- trunk! -->
      <path data-net="gnd-power" class="sw sw-gnd-pwr sw-thick" d="M 842 132 V 146 H 1148 V 638 H 703"/>
      <path data-net="gnd-power" class="sw sw-gnd-pwr sw-thick" d="M 703 494 V 638 H 70 V 608"/>
      <circle cx="703" cy="638" r="3.5" fill="#cbd5e1"/>
      <circle cx="70" cy="608" r="5" fill="#e2e8f0" stroke="#0f172a" stroke-width="1.5"/>
      <text x="61" y="612" class="pin-r">BAT−</text>
      <text x="355" y="656" class="wire-note" fill="#cbd5e1">★ 大电流功率地（星型接地：L293D GND 独立直回电池负极 BAT-，不干扰 5V 稳压与芯片）</text>
    </g>

    <!-- ============ COMPONENTS LAYER (Clickable to locate in 3D!) ============ -->
    <g class="sch-components">
      <!-- 1. Battery Pack -->
      <g class="sch-comp" data-comp="battery" transform="translate(38, 80)">
        <rect width="64" height="114" rx="8" class="comp-box comp-power"/>
        <text x="32" y="24" class="c-title">18650×2</text>
        <text x="32" y="42" class="c-sub">7.4V 电池</text>
        <text x="32" y="58" class="c-mini">(带保护板)</text>
        <text x="56" y="32" class="pin-r" fill="#fca5a5">#1 +</text>
        <text x="32" y="106" class="c-pin" fill="#94a3b8">#2 BAT- (0V)</text>
      </g>

      <!-- 2. KCD1-101 Rocker Switch -->
      <g class="sch-comp" data-comp="switch" transform="translate(146, 82)">
        <rect width="74" height="52" rx="7" class="comp-box comp-power"/>
        <text x="37" y="18" class="c-title">KCD1 开关</text>
        <text id="sch-sw-state" x="37" y="34" class="c-sub" fill="#4ade80">6A · ON</text>
        <text x="6" y="47" class="pin-l">#1 IN</text>
        <text x="68" y="47" class="pin-r">#2 OUT</text>
      </g>

      <!-- 3. C1 Input Filter Cap -->
      <g class="sch-comp" data-comp="capIn" transform="translate(220, 142)">
        <rect width="48" height="34" rx="5" class="comp-box comp-cap"/>
        <text x="24" y="15" class="c-mini-b">C1</text>
        <text x="24" y="28" class="c-mini">100µF</text>
      </g>

      <!-- 4. LM7805 Regulator -->
      <g class="sch-comp" data-comp="regulator" transform="translate(276, 82)">
        <rect width="50" height="54" rx="6" class="comp-box comp-reg"/>
        <text x="25" y="19" class="c-title">7805</text>
        <text x="25" y="33" class="c-mini">5V稳压</text>
        <text x="4" y="48" class="pin-l">1</text>
        <text x="25" y="48" class="c-pin">2</text>
        <text x="46" y="48" class="pin-r">3</text>
      </g>

      <!-- 5. C2 Output Filter Cap -->
      <g class="sch-comp" data-comp="capOut" transform="translate(356, 142)">
        <rect width="48" height="34" rx="5" class="comp-box comp-cap"/>
        <text x="24" y="15" class="c-mini-b">C2</text>
        <text x="24" y="28" class="c-mini">100µF</text>
      </g>

      <!-- 6. YK04 433MHz Receiver (7-Pin) -->
      <g class="sch-comp" data-comp="receiver" transform="translate(46, 310)">
        <!-- Antenna symbol -->
        <path d="M 32 0 V -20 L 20 -32 M 32 -20 L 44 -32" stroke="#fbbf24" stroke-width="2" fill="none"/>
        <rect width="150" height="236" rx="9" class="comp-box comp-rf"/>
        <text x="64" y="28" class="c-title">YK04 接收器</text>
        <text x="64" y="45" class="c-sub">PT2272-M4</text>
        <text x="64" y="61" class="c-mini">433MHz · 7脚</text>
        <text x="142" y="18" class="pin-r">#1 GND</text>
        <text x="142" y="46" class="pin-r" fill="#fcd34d">#2 5V</text>
        <text x="142" y="76" class="pin-r" fill="#fde047">#3 D0 (W)</text>
        <text x="142" y="110" class="pin-r" fill="#fda4af">#4 D1 (S)</text>
        <text x="142" y="144" class="pin-r" fill="#5eead4">#5 D2 (A)</text>
        <text x="142" y="178" class="pin-r" fill="#f9a8d4">#6 D3 (D)</text>
        <text x="142" y="212" class="pin-r" fill="#7dd3fc">#7 VT</text>
      </g>

      <!-- 7. STC8G1K08 MCU (DIP-16) -->
      <g class="sch-comp" data-comp="mcu" transform="translate(322, 334)">
        <rect width="186" height="220" rx="9" class="comp-box comp-mcu"/>
        <text x="93" y="28" class="c-title">STC8G1K08</text>
        <text x="93" y="44" class="c-sub">国产 51 单片机</text>
        <text x="93" y="59" class="c-mini">DIP-16 直插</text>
        <!-- Power top/bottom pins -->
        <text x="48" y="14" class="c-pin" fill="#fcd34d">#6 VCC</text>
        <text x="93" y="212" class="c-pin" fill="#94a3b8">#8 GND</text>
        <!-- Left Input Pins -->
        <text x="8" y="52"  class="pin-l">#1 P1.0</text>
        <text x="8" y="86"  class="pin-l">#2 P1.1</text>
        <text x="8" y="120" class="pin-l">#3 P1.6</text>
        <text x="8" y="154" class="pin-l">#4 P1.7</text>
        <text x="8" y="188" class="pin-l">#5 P5.4</text>
        <!-- Right Output Pins -->
        <text x="178" y="30"  class="pin-r" fill="#e879f9">#14 P3.5 PWM</text>
        <text x="178" y="64"  class="pin-r">#11 P3.2</text>
        <text x="178" y="98"  class="pin-r">#12 P3.3</text>
        <text x="178" y="132" class="pin-r" fill="#7dd3fc">#15 P3.6 PWM</text>
        <text x="178" y="166" class="pin-r">#13 P3.4</text>
        <text x="178" y="200" class="pin-r">#16 P3.7</text>
      </g>

      <!-- 8. L293D Dual H-Bridge Driver (DIP-16) -->
      <g class="sch-comp" data-comp="driver" transform="translate(614, 130)">
        <rect width="178" height="364" rx="10" class="comp-box comp-drv"/>
        <text x="89" y="46" class="c-title">TI L293D</text>
        <text x="89" y="64" class="c-sub">双 H 桥驱动芯片</text>
        <text x="89" y="80" class="c-mini">DIP-16 · 带续流保护</text>
        <!-- Top Power Pins -->
        <text x="36" y="16" class="c-pin" fill="#fcd34d">#16 VCC1</text>
        <text x="122" y="16" class="c-pin" fill="#fca5a5">#8 VCC2</text>
        <!-- Bottom Power GND -->
        <text x="89" y="354" class="c-pin" fill="#cbd5e1">#4,5,12,13 GND (散热)</text>
        <!-- Left Control Inputs -->
        <text x="8" y="58"  class="pin-l">#1 1,2EN</text>
        <text x="8" y="96"  class="pin-l">#2 1A</text>
        <text x="8" y="134" class="pin-l">#7 2A</text>
        <line x1="12" y1="176" x2="166" y2="176" stroke="rgba(148,163,184,0.28)" stroke-dasharray="4 4"/>
        <text x="8" y="224" class="pin-l">#9 3,4EN</text>
        <text x="8" y="262" class="pin-l">#10 3A</text>
        <text x="8" y="300" class="pin-l">#15 4A</text>
        <!-- Right Power Outputs -->
        <text x="170" y="66"  class="pin-r" fill="#fde047">#3 1Y</text>
        <text x="170" y="136" class="pin-r" fill="#fde047">#6 2Y</text>
        <text x="170" y="254" class="pin-r" fill="#5eead4">#11 3Y</text>
        <text x="170" y="330" class="pin-r" fill="#5eead4">#14 4Y</text>
      </g>

      <!-- 8B. C5 Motor Driver Bulk Buffer Cap (1000uF 16V) -->
      <g class="sch-comp" data-comp="capMotor" transform="translate(808, 92)">
        <rect width="68" height="40" rx="6" class="comp-box comp-cap"/>
        <text x="34" y="16" class="c-mini-b">C5 1000µF</text>
        <text x="34" y="30" class="c-mini">驱动大水缸</text>
      </g>

      <!-- 9. C3 Drive Motor EMI Cap (104) -->
      <g class="sch-comp" data-comp="capDrive" transform="translate(862, 212)">
        <rect width="48" height="32" rx="5" class="comp-box comp-cap"/>
        <text x="24" y="14" class="c-mini-b">C3</text>
        <text x="24" y="26" class="c-mini">104</text>
      </g>

      <!-- 10. Rear Drive DC Motor (280) -->
      <g class="sch-comp" data-comp="driveMotor" transform="translate(974, 166)">
        <rect width="162" height="122" rx="12" class="comp-box comp-motor-drv"/>
        <text x="81" y="34" class="c-title">280 后轮驱动马达</text>
        <text x="81" y="54" class="c-sub">直流减速驱动后轮</text>
        <text id="sch-drv-status" x="81" y="84" class="c-live" fill="#94a3b8">待机静止</text>
        <text x="8" y="30"  class="pin-l" fill="#fde047">#1 M+</text>
        <text x="8" y="100" class="pin-l" fill="#fde047">#2 M-</text>
      </g>

      <!-- 11. R1 Steering Stall-Protection Resistor (6.8 Ohm 1W) -->
      <g class="sch-comp" data-comp="steerRes" transform="translate(832, 362)">
        <rect width="78" height="36" rx="6" class="comp-box comp-res"/>
        <text x="39" y="16" class="c-mini-b">R1 6.8Ω</text>
        <text x="39" y="29" class="c-mini">1W 限流防烧</text>
      </g>

      <!-- 12. C4 Steer Motor EMI Cap (104) -->
      <g class="sch-comp" data-comp="capSteer" transform="translate(918, 402)">
        <rect width="48" height="32" rx="5" class="comp-box comp-cap"/>
        <text x="24" y="14" class="c-mini-b">C4</text>
        <text x="24" y="26" class="c-mini">104</text>
      </g>

      <!-- 13. Front Steering DC Motor (130) -->
      <g class="sch-comp" data-comp="steerMotor" transform="translate(974, 356)">
        <rect width="162" height="124" rx="12" class="comp-box comp-motor-str"/>
        <text x="81" y="34" class="c-title">130 前轮转向马达</text>
        <text x="81" y="54" class="c-sub">带动齿条前轮转向</text>
        <text id="sch-str-status" x="81" y="84" class="c-live" fill="#94a3b8">弹簧回中 (0°)</text>
        <text x="8" y="28"  class="pin-l" fill="#5eead4">#1 S+</text>
        <text x="8" y="104" class="pin-l" fill="#5eead4">#2 S-</text>
      </g>
    </g>
    ${buildLightingSchematic()}
  </svg>
  `;
}

export function initSchematicModal(
  onSelectComponentIn3D: (compId: ComponentId) => void,
  onVisibilityChange?: (open: boolean) => void
): SchematicController {
  const modal = document.getElementById('schematic-modal')!;
  const container = document.getElementById('schematic-svg-container')!;
  const btnClose = document.getElementById('btn-schematic-close') as HTMLButtonElement;
  const liveBanner = document.getElementById('sch-live-banner')!;

  container.innerHTML = buildSchematicSVG();
  const lampNets = container.querySelectorAll<SVGPathElement>('[data-lamp-net]');
  const lampReturns = new Map<string, (typeof LAMP_ASSEMBLIES)[number]>(
    LAMP_ASSEMBLIES.map((lamp) => [lamp.id, lamp])
  );

  // Wire up clicking any component inside the 2D schematic -> jump & highlight in 3D!
  container.querySelectorAll<SVGGElement>('.sch-comp').forEach((node) => {
    node.addEventListener('click', () => {
      const compId = node.dataset.comp as ComponentId | undefined;
      if (!compId) return;
      setOpen(false);
      onSelectComponentIn3D(compId);
    });
  });

  let openState = false;
  let lastLiveState: ControlState | null = null;
  let lastLampState: ControlState | null = null;

  // Pre-index SVG net paths & status labels once instead of 26 DOM queries per input tick
  const netPaths = new Map<string, SVGPathElement[]>();
  container.querySelectorAll<SVGPathElement>('[data-net]').forEach((p) => {
    const name = p.dataset.net;
    if (!name) return;
    const list = netPaths.get(name);
    if (list) list.push(p);
    else netPaths.set(name, [p]);
  });
  const swText = container.querySelector<SVGTextElement>('#sch-sw-state');
  const drvText = container.querySelector<SVGTextElement>('#sch-drv-status');
  const strText = container.querySelector<SVGTextElement>('#sch-str-status');

  function setOpen(open: boolean) {
    openState = open;
    modal.classList.toggle('hidden', !open);
    if (open) {
      if (lastLiveState) applyLiveState(lastLiveState);
      if (lastLampState) applyLampState(lastLampState);
    }
    onVisibilityChange?.(open);
  }

  btnClose.addEventListener('click', () => setOpen(false));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) setOpen(false);
  });

  const setNetFlow = (netName: string, mode: 'off' | 'fwd' | 'rev') => {
    const paths = netPaths.get(netName);
    if (!paths) return;
    for (const p of paths) {
      p.classList.toggle('flow-fwd', mode === 'fwd');
      p.classList.toggle('flow-rev', mode === 'rev');
    }
  };

  function applyLampState(state: ControlState) {
    const head = isLampOn(state, 'head');
    const left = isLampOn(state, 'left');
    const right = isLampOn(state, 'right');
    for (const path of lampNets) {
      const net = path.dataset.lampNet!;
      const lamp = lampReturns.get(net);
      const active = lamp
        ? (lamp.end === 1 && head) || (lamp.turn === 'left' ? left : right)
        : net === 'power' ? state.powerOn
        : net === 'return' ? head || left || right
        : isLampOn(state, net as LampChannel);
      path.classList.toggle('flow-fwd', active);
    }
  }

  function updateLampState(state: ControlState) {
    lastLampState = state;
    if (!openState) return;
    applyLampState(state);
  }

  function applyLiveState(state: ControlState) {
    if (swText) {
      swText.textContent = state.powerOn ? '6A · ON' : '6A · OFF';
      swText.setAttribute('fill', state.powerOn ? '#4ade80' : '#fb7185');
    }

    const d = getDriveDir(state);
    const s = getSteerDir(state);
    const on = state.powerOn;

    // Power & ground rails
    setNetFlow('vbat-main', on ? 'fwd' : 'off');
    setNetFlow('vbat-reg', on ? 'fwd' : 'off');
    setNetFlow('vbat-drv', on && (d !== 0 || s !== 0) ? 'fwd' : 'off');
    setNetFlow('v5-rail', on ? 'fwd' : 'off');
    setNetFlow('gnd-logic', on ? 'fwd' : 'off');
    setNetFlow('gnd-power', on && (d !== 0 || s !== 0) ? 'fwd' : 'off');

    // RF signals
    setNetFlow('rf-d0', d === 1 ? 'fwd' : 'off');
    setNetFlow('rf-d1', d === -1 ? 'fwd' : 'off');
    setNetFlow('rf-d2', s === -1 ? 'fwd' : 'off');
    setNetFlow('rf-d3', s === 1 ? 'fwd' : 'off');
    setNetFlow('rf-vt', on && (d !== 0 || s !== 0) ? 'fwd' : 'off');

    // MCU -> L293D control
    setNetFlow('ctrl-en12', d !== 0 ? 'fwd' : 'off');
    setNetFlow('ctrl-1a', d === 1 ? 'fwd' : 'off');
    setNetFlow('ctrl-2a', d === -1 ? 'fwd' : 'off');
    setNetFlow('ctrl-en34', s !== 0 ? 'fwd' : 'off');
    setNetFlow('ctrl-3a', s === -1 ? 'fwd' : 'off');
    setNetFlow('ctrl-4a', s === 1 ? 'fwd' : 'off');

    // Bidirectional motor outputs
    setNetFlow('drv-plus', d === 1 ? 'fwd' : d === -1 ? 'rev' : 'off');
    setNetFlow('drv-minus', d === 1 ? 'rev' : d === -1 ? 'fwd' : 'off');
    setNetFlow('drv-emi', d !== 0 ? 'fwd' : 'off');

    setNetFlow('str-plus', s === -1 ? 'fwd' : s === 1 ? 'rev' : 'off');
    setNetFlow('str-minus', s === -1 ? 'rev' : s === 1 ? 'fwd' : 'off');
    setNetFlow('str-emi', s !== 0 ? 'fwd' : 'off');

    if (drvText) {
      if (!on) {
        drvText.textContent = '已断电';
        drvText.setAttribute('fill', '#f87171');
      } else if (d === 1) {
        drvText.textContent = '↻ 正转前进 (1Y→M+→M-→2Y)';
        drvText.setAttribute('fill', '#fde047');
      } else if (d === -1) {
        drvText.textContent = '↺ 反转倒车 (2Y→M-→M+→1Y)';
        drvText.setAttribute('fill', '#fda4af');
      } else {
        drvText.textContent = '待机静止';
        drvText.setAttribute('fill', '#94a3b8');
      }
    }

    if (strText) {
      if (!on) {
        strText.textContent = '已断电';
        strText.setAttribute('fill', '#f87171');
      } else if (s === -1) {
        strText.textContent = '↺ 左转偏转 (3Y→R1→S+→S-→4Y)';
        strText.setAttribute('fill', '#5eead4');
      } else if (s === 1) {
        strText.textContent = '↻ 右转偏转 (4Y→S-→S+→R1→3Y)';
        strText.setAttribute('fill', '#f9a8d4');
      } else {
        strText.textContent = '弹簧回中 (0°)';
        strText.setAttribute('fill', '#94a3b8');
      }
    }

    if (!on) {
      liveBanner.textContent = '⚡ 当前总开关 OFF（断电状态）— 按顶部电源按钮可恢复通电，观察原理图实时流动';
    } else if (d === 0 && s === 0) {
      liveBanner.textContent = '💡 提示：直接按键盘 W/A/S/D 可在电路图上实时看到信号与电流流向；点击任意元器件方块可跳转至 3D 模型高亮查看';
    } else {
      const parts: string[] = [];
      if (d === 1) parts.push('W 前进（D0 → P1.0 → 1,2EN+1A → 280马达正转）');
      if (d === -1) parts.push('S 后退（D1 → P1.1 → 1,2EN+2A → 280马达反转）');
      if (s === -1) parts.push('A 左转（D2 → P1.6 → 3,4EN+3A → R1限流 → 130马达左转）');
      if (s === 1) parts.push('D 右转（D3 → P1.7 → 3,4EN+4A → 130马达右转）');
      liveBanner.textContent = `🚀 实时触发中：${parts.join(' ｜ ')}`;
    }
  }

  function updateLiveState(state: ControlState) {
    lastLiveState = state;
    if (!openState) return;
    applyLiveState(state);
  }

  return {
    isOpen: () => openState,
    setOpen,
    toggle: () => setOpen(!openState),
    updateLiveState,
    updateLampState
  };
}
