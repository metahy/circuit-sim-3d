import type { McuPinModeCode, McuPowerState } from './types';

export type { McuPinModeCode, McuPowerState };

export const MCU_MAX_CODE_BYTES = 32_768;
export const MCU_MAX_OPS_PER_STEP = 2000;
export const MCU_MAX_YIELDS_PER_STEP = 48;
export const MCU_SERIAL_LOG_LIMIT = 80;

export const MCU_PIN_MODE = {
  INPUT: 0,
  INPUT_PULLUP: 1,
  OUTPUT: 2,
  OUTPUT_OD: 3
} as const satisfies Record<string, McuPinModeCode>;

/** Ordered logical GPIO table for the DIP-16 MCU (index 0..12 maps to physical DIP pin indices). */
export interface McuGpioSpec {
  gpioIndex: number;
  pinId: string;
  label: string;
  /** Physical pin index inside catalog item `pins[]` */
  physIndex: number;
  hasPwm?: boolean;
  hasAdc?: boolean;
}

export const MCU_DIP16_PHYS = {
  rst: 0,
  gnd: 7,
  vcc: 15
} as const;

export const MCU_DIP16_GPIOS: readonly McuGpioSpec[] = [
  { gpioIndex: 0, pinId: 'd0', label: 'D0', physIndex: 1 },
  { gpioIndex: 1, pinId: 'd1', label: 'D1', physIndex: 2 },
  { gpioIndex: 2, pinId: 'd2', label: 'D2', physIndex: 3, hasPwm: true },
  { gpioIndex: 3, pinId: 'd3', label: 'D3', physIndex: 4, hasPwm: true },
  { gpioIndex: 4, pinId: 'd4', label: 'D4', physIndex: 5 },
  { gpioIndex: 5, pinId: 'd5', label: 'D5', physIndex: 6, hasPwm: true },
  { gpioIndex: 6, pinId: 'd6', label: 'D6', physIndex: 8, hasPwm: true },
  { gpioIndex: 7, pinId: 'd7', label: 'D7', physIndex: 9 },
  { gpioIndex: 8, pinId: 'd8', label: 'D8', physIndex: 14 },
  { gpioIndex: 9, pinId: 'a0', label: 'A0', physIndex: 13, hasAdc: true },
  { gpioIndex: 10, pinId: 'a1', label: 'A1', physIndex: 12, hasAdc: true },
  { gpioIndex: 11, pinId: 'a2', label: 'A2', physIndex: 11, hasAdc: true },
  { gpioIndex: 12, pinId: 'a3', label: 'A3', physIndex: 10, hasAdc: true }
];

/** Derived DIP-16 silkscreen labels (8 bottom left->right, 8 top left->right) — single source of truth! */
const SILK_BY_PHYS = new Map<number, string>([
  [MCU_DIP16_PHYS.rst, 'RST'],
  [MCU_DIP16_PHYS.gnd, 'GND'],
  [MCU_DIP16_PHYS.vcc, 'VCC']
]);
for (const g of MCU_DIP16_GPIOS) SILK_BY_PHYS.set(g.physIndex, g.hasPwm ? `${g.label}~` : g.label);

export const MCU_DIP16_SILK_TOP: readonly string[] = [15, 14, 13, 12, 11, 10, 9, 8].map((p) => SILK_BY_PHYS.get(p) ?? '');
export const MCU_DIP16_SILK_BOT: readonly string[] = [0, 1, 2, 3, 4, 5, 6, 7].map((p) => SILK_BY_PHYS.get(p) ?? '');

const PIN_NAME_TO_GPIO = new Map<string, number>();
for (const g of MCU_DIP16_GPIOS) {
  PIN_NAME_TO_GPIO.set(g.pinId, g.gpioIndex);
  PIN_NAME_TO_GPIO.set(g.label, g.gpioIndex);
  PIN_NAME_TO_GPIO.set(g.label.toLowerCase(), g.gpioIndex);
}
PIN_NAME_TO_GPIO.set('LED_BUILTIN', 8);

export function resolveMcuGpioIndex(ref: unknown): number {
  if (typeof ref === 'number' && Number.isInteger(ref) && ref >= 0 && ref < MCU_DIP16_GPIOS.length) {
    return ref;
  }
  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    if (!trimmed) return -1;
    const mapped = PIN_NAME_TO_GPIO.get(trimmed) ?? PIN_NAME_TO_GPIO.get(trimmed.toUpperCase());
    if (mapped !== undefined) return mapped;
    const num = Number(trimmed);
    if (Number.isInteger(num) && num >= 0 && num < MCU_DIP16_GPIOS.length) return num;
  }
  return -1;
}

export function formatMcuPowerBadge(
  mcu?: { powerState: McuPowerState; supplyV: number; runtimeError?: string },
  simRunning = true
): { text: string; cls: string } {
  if (mcu?.powerState === 'burned') return { text: '💥 已烧毁', cls: 'err' };
  if (!simRunning) return { text: '⏸ 仿真已暂停', cls: 'off' };
  if (!mcu || mcu.powerState === 'off') return { text: '未供电 (<2.7V)', cls: 'off' };
  if (mcu.runtimeError) return { text: '⚠️ 运行异常', cls: 'err' };
  if (mcu.powerState === 'brownout') return { text: '⚡ 欠压复位 (BOR)', cls: 'warn' };
  if (mcu.powerState === 'reset_pin') return { text: '↻ 外部复位 (RST)', cls: 'warn' };
  return { text: `✓ 运行中 · ${mcu.supplyV.toFixed(2)}V`, cls: 'ok' };
}

export interface McuTemplate {
  id: string;
  name: string;
  summary: string;
  code: string;
}

export const MCU_TEMPLATES: readonly McuTemplate[] = [
  {
    id: 'blink',
    name: '经典闪烁 (Blink)',
    summary: 'D2 每 400ms 翻转一次输出，接限流电阻与 LED 即可闪烁',
    code: `// 经典闪烁：D2 串联 220Ω 电阻与 LED 到 GND
function setup() {
  pinMode(D2, OUTPUT);
  Serial.println("MCU-16 启动完成");
}

function loop() {
  digitalWrite(D2, HIGH);
  delay(400);
  digitalWrite(D2, LOW);
  delay(400);
}
`
  },
  {
    id: 'pot-pwm',
    name: '电位器 PWM 调光/调速',
    summary: 'A0 读取电位器分压，实时映射为 D3 的 PWM 占空比',
    code: `// 电位器中脚接 A0，LED(串电阻) 或 MOSFET 栅极接 D3
let lastLog = 0;

function setup() {
  pinMode(A0, INPUT);
  pinMode(D3, OUTPUT);
  Serial.println("PWM 调光模式就绪");
}

function loop() {
  const adc = analogRead(A0);          // 0 ~ 1023
  const pwm = Math.round(adc / 4);     // 0 ~ 255
  analogWrite(D3, pwm);

  if (millis() - lastLog >= 500) {
    lastLog = millis();
    Serial.println("A0=" + adc + " -> PWM=" + pwm);
  }
  delay(20);
}
`
  },
  {
    id: 'button-toggle',
    name: '按键控灯 (内部上拉)',
    summary: 'D0 开启 INPUT_PULLUP 接轻触开关到 GND，按下翻转 D2 输出',
    code: `// 轻触开关接在 D0 与 GND 之间（无需外接上拉电阻）
let ledOn = false;
let prevPressed = false;

function setup() {
  pinMode(D0, INPUT_PULLUP);
  pinMode(D2, OUTPUT);
  Serial.println("按键控灯就绪");
}

function loop() {
  const pressed = digitalRead(D0) === LOW;
  if (pressed && !prevPressed) {
    ledOn = !ledOn;
    digitalWrite(D2, ledOn ? HIGH : LOW);
    Serial.println(ledOn ? "灯光已开启" : "灯光已关闭");
  }
  prevPressed = pressed;
  delay(20);
}
`
  },
  {
    id: 'piezo-melody',
    name: '蜂鸣器音阶 (tone)',
    summary: 'D4 接无源压电蜂鸣器（PT-1245P）到 GND，循环演奏音阶',
    code: `// 无源压电蜂鸣器接在 D4 与 GND 之间（点右上角开启声音）
const notes = [262, 294, 330, 349, 392, 440, 494, 523];
let idx = 0;

function setup() {
  pinMode(D4, OUTPUT);
  Serial.println("音阶演奏启动");
}

function loop() {
  const hz = notes[idx];
  tone(D4, hz);
  Serial.println("tone D4 = " + hz + " Hz");
  delay(260);
  noTone(D4);
  delay(60);
  idx = (idx + 1) % notes.length;
}
`
  },
  {
    id: 'motor-cycle',
    name: '双灯/驱动交替循环',
    summary: 'D2 与 D3 交替输出高电平，可接双色灯或 L293D 控制马达正反转',
    code: `// D2 / D3 接双 LED 或 L293D IN1/IN2 实现正反转演示
function setup() {
  pinMode(D2, OUTPUT);
  pinMode(D3, OUTPUT);
  Serial.println("双路交替驱动启动");
}

function loop() {
  digitalWrite(D2, HIGH);
  digitalWrite(D3, LOW);
  Serial.println("通道 A 激活");
  delay(600);

  digitalWrite(D2, LOW);
  digitalWrite(D3, HIGH);
  Serial.println("通道 B 激活");
  delay(600);
}
`
  }
];

export const DEFAULT_MCU_CODE = MCU_TEMPLATES[0].code;

export interface McuSerialEntry {
  timeMs: number;
  text: string;
}

export interface McuCompileSuccess {
  ok: true;
  factory: (api: McuSandboxApi) => {
    setup?: () => Generator<McuYieldSignal, void, void>;
    loop?: () => Generator<McuYieldSignal, void, void>;
  };
}

export interface McuCompileFailure {
  ok: false;
  error: string;
  line?: number;
}

export type McuCompileResult = McuCompileSuccess | McuCompileFailure;

export type McuYieldSignal = { type: 'wait'; ms: number };

export interface McuSandboxApi {
  __tick: () => void;
  __delay: (ms: number) => McuYieldSignal;
  pinMode: (pin: unknown, mode: unknown) => void;
  digitalWrite: (pin: unknown, val: unknown) => void;
  digitalRead: (pin: unknown) => 0 | 1;
  analogWrite: (pin: unknown, duty: unknown) => void;
  analogRead: (pin: unknown) => number;
  millis: () => number;
  micros: () => number;
  tone: (pin: unknown, freq: unknown, durationMs?: unknown) => void;
  noTone: (pin: unknown) => void;
  map: (x: number, inMin: number, inMax: number, outMin: number, outMax: number) => number;
  constrain: (x: number, a: number, b: number) => number;
  Serial: {
    print: (...args: unknown[]) => void;
    println: (...args: unknown[]) => void;
  };
}

const SHADOWED_GLOBALS = [
  'window', 'document', 'globalThis', 'self', 'top', 'parent', 'frames', 'global',
  'Function', 'Object', 'Proxy', 'Reflect', 'Symbol', 'Promise', 'WebAssembly',
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'require', 'process',
  'localStorage', 'sessionStorage', 'indexedDB', 'navigator', 'location', 'history',
  'alert', 'confirm', 'prompt', 'setTimeout', 'setInterval', 'queueMicrotask',
  'Worker', 'SharedWorker', 'SharedArrayBuffer', 'Atomics'
] as const;

const BANNED_IDENTIFIERS = new Set<string>([
  ...SHADOWED_GLOBALS,
  'eval',
  'arguments',
  'import',
  'constructor',
  '__proto__',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__'
]);

const RESERVED_INTERNAL_RE = /\b(__api|__tick|__delay)\b/;

interface SourceSpan {
  type: 'code' | 'string' | 'comment' | 'regex';
  start: number;
  end: number;
  startLine: number;
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'case', 'throw', 'typeof', 'void', 'delete', 'in', 'instanceof', 'of', 'new', 'yield', 'else', 'do'
]);

const PAREN_REGEX_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

/**
 * Tokenize JS source into code/string/comment/regex spans while descending into template literal `${...}`
 * expressions as `code` spans so no interpolation can bypass identifier checks or watchdog instrumentation.
 */
function tokenizeSpans(source: string): SourceSpan[] {
  const spans: SourceSpan[] = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  let codeStart = 0;
  let codeLine = 1;
  // Track brace nesting inside template `${...}` expressions so closing `}` resumes the outer template literal
  const templateBraceStack: number[] = [];

  const flushCode = (end: number) => {
    if (end > codeStart) {
      spans.push({ type: 'code', start: codeStart, end, startLine: codeLine });
    }
  };

  /** Walk backward skipping whitespace and already-emitted comment spans. */
  const prevSignificant = (pos: number): number => {
    let k = pos;
    let spIdx = spans.length - 1;
    while (k >= 0) {
      while (spIdx >= 0 && spans[spIdx].start > k) spIdx--;
      if (spIdx >= 0 && spans[spIdx].type === 'comment' && k >= spans[spIdx].start && k < spans[spIdx].end) {
        k = spans[spIdx].start - 1;
        continue;
      }
      if (/\s/.test(source[k])) {
        k--;
        continue;
      }
      return k;
    }
    return -1;
  };

  const canStartRegex = (pos: number): boolean => {
    const k = prevSignificant(pos - 1);
    if (k < 0) return true;
    const prev = source[k];
    if (prev === '.') return false;
    // Distinguish postfix `x++ / 2` (division) from binary `+` or prefix `++` (regex)
    if (prev === '+' || prev === '-') {
      if (k > 0 && source[k - 1] === prev) {
        const before = prevSignificant(k - 2);
        if (before >= 0 && /[A-Za-z0-9_$)\]]/.test(source[before])) return false;
      }
      return true;
    }
    if ('([{:;,=!?&|*%^~<>'.includes(prev)) return true;
    if (prev === '}') return true;
    if (prev === ')') {
      // Regex can follow `if (...) /re/`, `while (...) /re/`, `for (...) /re/`
      let depth = 0;
      let j = k;
      while (j >= 0) {
        if (source[j] === ')') depth++;
        else if (source[j] === '(') {
          depth--;
          if (depth === 0) {
            const kwEnd = prevSignificant(j - 1);
            if (kwEnd >= 0 && /[A-Za-z_$]/.test(source[kwEnd])) {
              let s = kwEnd;
              while (s > 0 && /[A-Za-z0-9_$]/.test(source[s - 1])) s--;
              return PAREN_REGEX_KEYWORDS.has(source.slice(s, kwEnd + 1));
            }
            return false;
          }
        }
        j--;
      }
      return false;
    }
    if (/[A-Za-z0-9_$]/.test(prev)) {
      let s = k;
      while (s > 0 && /[A-Za-z0-9_$]/.test(source[s - 1])) s--;
      const beforeWord = prevSignificant(s - 1);
      if (beforeWord >= 0 && source[beforeWord] === '.') return false;
      return REGEX_PRECEDING_KEYWORDS.has(source.slice(s, k + 1));
    }
    return false;
  };

  const scanTemplateChunk = (startIdx: number, startLn: number) => {
    let cur = startIdx;
    let ln = startLn;
    while (cur < n) {
      const c = source[cur];
      if (c === '\\') {
        if (source[cur + 1] === '\n') ln++;
        cur += 2;
        continue;
      }
      if (c === '\n') ln++;
      if (c === '$' && source[cur + 1] === '{') {
        spans.push({ type: 'string', start: startIdx, end: cur + 2, startLine: startLn });
        templateBraceStack.push(0);
        i = cur + 2;
        line = ln;
        codeStart = i;
        codeLine = line;
        return;
      }
      if (c === '`') {
        spans.push({ type: 'string', start: startIdx, end: cur + 1, startLine: startLn });
        i = cur + 1;
        line = ln;
        codeStart = i;
        codeLine = line;
        return;
      }
      cur++;
    }
    spans.push({ type: 'string', start: startIdx, end: n, startLine: startLn });
    i = n;
    line = ln;
    codeStart = n;
    codeLine = ln;
  };

  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : '';

    if (ch === '/' && next === '/') {
      flushCode(i);
      const start = i;
      const startLine = line;
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      spans.push({ type: 'comment', start, end: i, startLine });
      codeStart = i;
      codeLine = line;
      continue;
    }

    if (ch === '/' && next === '*') {
      flushCode(i);
      const start = i;
      const startLine = line;
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line++;
        i++;
      }
      if (i < n) i += 2;
      spans.push({ type: 'comment', start, end: i, startLine });
      codeStart = i;
      codeLine = line;
      continue;
    }

    if (ch === '/' && canStartRegex(i)) {
      flushCode(i);
      const start = i;
      const startLine = line;
      i++;
      let inClass = false;
      while (i < n && source[i] !== '\n') {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '[') inClass = true;
        else if (source[i] === ']') inClass = false;
        else if (source[i] === '/' && !inClass) {
          i++;
          while (i < n && /[a-z]/i.test(source[i])) i++;
          break;
        }
        i++;
      }
      spans.push({ type: 'regex', start, end: i, startLine });
      codeStart = i;
      codeLine = line;
      continue;
    }

    if (ch === '"' || ch === "'") {
      flushCode(i);
      const quote = ch;
      const start = i;
      const startLine = line;
      i++;
      while (i < n) {
        const c = source[i];
        if (c === '\\') {
          if (source[i + 1] === '\n') line++;
          i += 2;
          continue;
        }
        if (c === '\n') line++;
        if (c === quote) {
          i++;
          break;
        }
        i++;
      }
      spans.push({ type: 'string', start, end: i, startLine });
      codeStart = i;
      codeLine = line;
      continue;
    }

    if (ch === '`') {
      flushCode(i);
      scanTemplateChunk(i, line);
      continue;
    }

    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1]++;
      } else if (ch === '}') {
        if (templateBraceStack[templateBraceStack.length - 1] === 0) {
          flushCode(i);
          templateBraceStack.pop();
          scanTemplateChunk(i, line);
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1]--;
      }
    }

    if (ch === '\n') line++;
    i++;
  }

  flushCode(n);
  return spans;
}

function lineNumberAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) {
    if (source[i] === '\n') line++;
  }
  return line;
}

/**
 * Full-source span-aware validator & instrumenter:
 * - Rejects banned identifiers, unicode escapes in code, and literal/expression prototype escapes.
 * - Matches `for`/`while`/`do` parens ACROSS string/regex/comment spans so `while (s !== "(") {}` is ALWAYS guarded.
 * - Rewrites `function setup/loop` -> `function*` and `delay(...)` -> `yield __delay(...)`, reporting a clear
 *   compile error if `delay()` is called outside `setup()`/`loop()`.
 */
function validateAndInstrument(source: string): { ok: true; body: string } | McuCompileFailure {
  if (source.length > MCU_MAX_CODE_BYTES) {
    return { ok: false, error: `固件源码超过 ${MCU_MAX_CODE_BYTES / 1024}KB 上限` };
  }

  const spans = tokenizeSpans(source);
  const isCode = new Uint8Array(source.length);
  for (const sp of spans) {
    if (sp.type === 'code') isCode.fill(1, sp.start, sp.end);
  }

  const identRe = /\b[A-Za-z_$][A-Za-z0-9_$]*\b/g;
  for (const sp of spans) {
    const chunk = source.slice(sp.start, sp.end);
    if (sp.type === 'string') {
      if (/(constructor|__proto__|prototype)/.test(chunk)) {
        return { ok: false, error: '沙箱禁止访问原型链反射属性', line: sp.startLine };
      }
      continue;
    }
    if (sp.type !== 'code') continue;

    // Reject unicode escape sequences in code identifiers (`\u0063onstructor`)
    if (/\\u[0-9a-fA-F{]/.test(chunk)) {
      return { ok: false, error: '沙箱禁止在代码标识符中使用 Unicode 转义', line: sp.startLine };
    }
    if (RESERVED_INTERNAL_RE.test(chunk)) {
      return { ok: false, error: '禁止使用沙箱保留标识符 (__api/__tick/__delay)', line: sp.startLine };
    }
    if (/\bthis\s*\[/.test(chunk)) {
      return { ok: false, error: '沙箱禁止通过 this[...] 动态访问宿主属性', line: sp.startLine };
    }
    // Reject computed member access directly on literal primitives/objects like `""[...]` or `({})[...]`
    if (/\)\s*\[/.test(chunk)) {
      // Allow harmless numeric/identifier indexing while flagging string-concatenation bracket tricks
      if (/\)\s*\[[^\]]*[+'"`]/.test(chunk)) {
        return { ok: false, error: '沙箱禁止通过表达式拼接动态访问对象属性', line: sp.startLine };
      }
    }

    identRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = identRe.exec(chunk)) !== null) {
      if (BANNED_IDENTIFIERS.has(m[0])) {
        return {
          ok: false,
          error: `沙箱禁止访问标识符 "${m[0]}"`,
          line: lineNumberAt(source, sp.start + m.index)
        };
      }
    }
  }

  // Reject literal string/object bracket access like `""["con"+"structor"]` across string+code boundary
  for (let i = 0; i < spans.length - 1; i++) {
    if (spans[i].type === 'string' && spans[i + 1].type === 'code') {
      const nextChunk = source.slice(spans[i + 1].start, spans[i + 1].end).trimStart();
      if (nextChunk.startsWith('[')) {
        return { ok: false, error: '沙箱禁止通过字符串下标反射访问属性', line: spans[i].startLine };
      }
    }
  }

  // Pre-parse delimiter balance check for reliable line-numbered syntax errors across V8/Chromium
  const delimStack: { ch: string; pos: number }[] = [];
  const braceDepthAt = new Int32Array(source.length);
  let curBraceDepth = 0;
  for (let k = 0; k < source.length; k++) {
    braceDepthAt[k] = curBraceDepth;
    if (!isCode[k]) continue;
    const c = source[k];
    if (c === '{' || c === '(' || c === '[') {
      delimStack.push({ ch: c, pos: k });
      if (c === '{') curBraceDepth++;
    } else if (c === '}' || c === ')' || c === ']') {
      const expected = c === '}' ? '{' : c === ')' ? '(' : '[';
      const top = delimStack.pop();
      if (!top || top.ch !== expected) {
        return {
          ok: false,
          error: `语法错误：多余或不匹配的 "${c}"`,
          line: lineNumberAt(source, k)
        };
      }
      if (c === '}') {
        curBraceDepth--;
        braceDepthAt[k] = curBraceDepth;
      }
    }
  }
  if (delimStack.length > 0) {
    const unclosed = delimStack[delimStack.length - 1];
    return {
      ok: false,
      error: `语法错误："${unclosed.ch}" 未闭合`,
      line: lineNumberAt(source, unclosed.pos)
    };
  }

  // Collect exact source edits `[start, end, replacement]` so cross-span parsing stays 100% exact
  const edits: { start: number; end: number; rep: string }[] = [];

  const skipWsAndComments = (pos: number): number => {
    let k = pos;
    while (k < source.length) {
      if (isCode[k] && /\s/.test(source[k])) {
        k++;
      } else if (!isCode[k]) {
        const sp = spans.find((s) => k >= s.start && k < s.end);
        if (sp && sp.type === 'comment') k = sp.end;
        else break;
      } else {
        break;
      }
    }
    return k;
  };

  const prevNonWsComment = (pos: number): number => {
    let k = pos;
    while (k >= 0) {
      if (isCode[k] && /\s/.test(source[k])) {
        k--;
      } else if (!isCode[k]) {
        const sp = spans.find((s) => k >= s.start && k < s.end);
        if (sp && sp.type === 'comment') k = sp.start - 1;
        else break;
      } else {
        break;
      }
    }
    return k;
  };

  const findBalanced = (openIdx: number, openCh: string, closeCh: string): number => {
    let depth = 0;
    for (let k = openIdx; k < source.length; k++) {
      if (!isCode[k]) continue;
      if (source[k] === openCh) depth++;
      else if (source[k] === closeCh) {
        depth--;
        if (depth === 0) return k;
      }
    }
    return -1;
  };

  // Reject top-level `return` (would short-circuit epilogue) and arrow/const `setup`/`loop` declarations
  const topReturnRe = /\breturn\b/g;
  const badEntryRe = /\b(?:const|let|var)\s+(setup|loop)\s*=/g;
  for (const sp of spans) {
    if (sp.type !== 'code') continue;
    const chunk = source.slice(sp.start, sp.end);
    topReturnRe.lastIndex = 0;
    let rm: RegExpExecArray | null;
    while ((rm = topReturnRe.exec(chunk)) !== null) {
      const abs = sp.start + rm.index;
      if (braceDepthAt[abs] === 0) {
        return { ok: false, error: 'return 语句只能写在函数内部', line: lineNumberAt(source, abs) };
      }
    }
    badEntryRe.lastIndex = 0;
    let bm: RegExpExecArray | null;
    while ((bm = badEntryRe.exec(chunk)) !== null) {
      const abs = sp.start + bm.index;
      if (braceDepthAt[abs] === 0) {
        return {
          ok: false,
          error: `请使用 function ${bm[1]}() { ... } 声明入口函数`,
          line: lineNumberAt(source, abs)
        };
      }
    }
  }

  // 1. Convert top-level `function setup()` / `function loop()` -> `function*` and record nested function exclusions
  const genRanges: [number, number][] = [];
  const nestedFnRanges: [number, number][] = [];
  const fnKwRe = /\bfunction\b/g;
  for (const sp of spans) {
    if (sp.type !== 'code') continue;
    const chunk = source.slice(sp.start, sp.end);
    fnKwRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = fnKwRe.exec(chunk)) !== null) {
      const absStart = sp.start + m.index;
      const prev = prevNonWsComment(absStart - 1);
      if (prev >= 0 && source[prev] === '.') continue;
      let p = skipWsAndComments(absStart + 'function'.length);
      const alreadyStar = source[p] === '*';
      if (alreadyStar) p = skipWsAndComments(p + 1);
      let fnName = '';
      if (p < source.length && isCode[p] && /[A-Za-z_$]/.test(source[p])) {
        let e = p;
        while (e < source.length && isCode[e] && /[A-Za-z0-9_$]/.test(source[e])) e++;
        fnName = source.slice(p, e);
        p = skipWsAndComments(e);
      }
      if (source[p] !== '(') continue;
      const closeParen = findBalanced(p, '(', ')');
      if (closeParen === -1) continue;
      const bodyOpen = skipWsAndComments(closeParen + 1);
      if (source[bodyOpen] !== '{') continue;
      const bodyClose = findBalanced(bodyOpen, '{', '}');
      if (bodyClose === -1) continue;

      if (braceDepthAt[absStart] === 0 && (fnName === 'setup' || fnName === 'loop')) {
        if (!alreadyStar) {
          edits.push({ start: absStart, end: absStart + 'function'.length, rep: 'function*' });
        }
        genRanges.push([bodyOpen, bodyClose]);
      } else if (braceDepthAt[absStart] > 0) {
        nestedFnRanges.push([bodyOpen, bodyClose]);
      }
    }
  }

  // Also record arrow function bodies `=> { ... }` or `=> expr` inside genRanges as non-generator scopes
  const arrowRe = /=>/g;
  for (const sp of spans) {
    if (sp.type !== 'code') continue;
    const chunk = source.slice(sp.start, sp.end);
    arrowRe.lastIndex = 0;
    let am: RegExpExecArray | null;
    while ((am = arrowRe.exec(chunk)) !== null) {
      const absStart = sp.start + am.index;
      if (!genRanges.some(([s, e]) => absStart >= s && absStart <= e)) continue;
      const bodyStart = skipWsAndComments(absStart + 2);
      if (source[bodyStart] === '{') {
        const bodyClose = findBalanced(bodyStart, '{', '}');
        if (bodyClose !== -1) nestedFnRanges.push([bodyStart, bodyClose]);
      } else {
        // Concise arrow expression ends at matching delimiter or statement terminator
        let d = 0;
        let k = bodyStart;
        while (k < source.length) {
          if (isCode[k]) {
            const c = source[k];
            if (c === '(' || c === '[' || c === '{') d++;
            else if (c === ')' || c === ']' || c === '}') {
              if (d === 0) break;
              d--;
            } else if (d === 0 && (c === ';' || c === ',' || c === '\n')) {
              break;
            }
          }
          k++;
        }
        nestedFnRanges.push([bodyStart, k]);
      }
    }
  }

  // 2. Rewrite `delay(...)` -> `(yield __delay(...))` (only allowed directly inside top-level setup/loop bodies)
  const delayKwRe = /\bdelay\b/g;
  for (const sp of spans) {
    if (sp.type !== 'code') continue;
    const chunk = source.slice(sp.start, sp.end);
    delayKwRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = delayKwRe.exec(chunk)) !== null) {
      const absStart = sp.start + m.index;
      const prev = prevNonWsComment(absStart - 1);
      if (prev >= 0 && source[prev] === '.') continue;
      const openParen = skipWsAndComments(absStart + 'delay'.length);
      if (source[openParen] !== '(') continue;
      const closeParen = findBalanced(openParen, '(', ')');
      if (closeParen === -1) continue;
      // Skip object/class method shorthand `{ delay(ms) { ... } }`
      const afterCall = skipWsAndComments(closeParen + 1);
      if (source[afterCall] === '{') continue;

      const inGen = genRanges.some(([s, e]) => absStart >= s && absStart <= e) &&
        !nestedFnRanges.some(([s, e]) => absStart >= s && absStart <= e);
      if (!inGen) {
        return {
          ok: false,
          error: 'delay() 仅支持在 setup() 或 loop() 函数内直接调用',
          line: lineNumberAt(source, absStart)
        };
      }
      edits.push({ start: absStart, end: absStart, rep: '(yield __' });
      edits.push({ start: closeParen + 1, end: closeParen + 1, rep: ')' });
    }
  }

  // 3. Inject `__tick();` into every `do {`, `for (...) {`, and `while (...) {` across full token map
  const doTailWhilePos = new Set<number>();
  const doKwRe = /\bdo\b/g;
  for (const sp of spans) {
    if (sp.type !== 'code') continue;
    const chunk = source.slice(sp.start, sp.end);
    doKwRe.lastIndex = 0;
    let dm: RegExpExecArray | null;
    while ((dm = doKwRe.exec(chunk)) !== null) {
      const absStart = sp.start + dm.index;
      const prev = prevNonWsComment(absStart - 1);
      if (prev >= 0 && source[prev] === '.') continue;
      const braceOpen = skipWsAndComments(absStart + 2);
      if (source[braceOpen] !== '{') {
        return {
          ok: false,
          error: 'do 循环请使用花括号 { ... } 包裹循环体（沙箱安全要求）',
          line: lineNumberAt(source, absStart)
        };
      }
      const braceClose = findBalanced(braceOpen, '{', '}');
      if (braceClose !== -1) {
        doTailWhilePos.add(skipWsAndComments(braceClose + 1));
      }
      edits.push({ start: braceOpen + 1, end: braceOpen + 1, rep: ' __tick();' });
    }
  }

  const loopKwRe = /\b(for|while)\b/g;
  for (const sp of spans) {
    if (sp.type !== 'code') continue;
    const chunk = source.slice(sp.start, sp.end);
    loopKwRe.lastIndex = 0;
    let lm: RegExpExecArray | null;
    while ((lm = loopKwRe.exec(chunk)) !== null) {
      const absStart = sp.start + lm.index;
      const prev = prevNonWsComment(absStart - 1);
      if (prev >= 0 && source[prev] === '.') continue;
      const afterKw = skipWsAndComments(absStart + lm[1].length);
      if (lm[1] === 'for' && source.slice(afterKw, afterKw + 5) === 'await' && !/[A-Za-z0-9_$]/.test(source[afterKw + 5] ?? '')) {
        return { ok: false, error: '沙箱不支持 for await 循环', line: lineNumberAt(source, absStart) };
      }
      if (source[afterKw] !== '(') continue;
      const closeParen = findBalanced(afterKw, '(', ')');
      if (closeParen === -1) {
        return {
          ok: false,
          error: `${lm[1]} 循环条件括号未闭合`,
          line: lineNumberAt(source, absStart)
        };
      }
      // Only exempt the exact `while (...)` tail directly following a guarded `do { __tick(); ... }` block (supports ASI!)
      if (lm[1] === 'while' && doTailWhilePos.has(absStart)) {
        continue;
      }
      const after = skipWsAndComments(closeParen + 1);
      if (source[after] === '{') {
        edits.push({ start: after + 1, end: after + 1, rep: ' __tick();' });
      } else {
        return {
          ok: false,
          error: `${lm[1]} 循环请使用花括号 { ... } 包裹循环体（沙箱安全要求）`,
          line: lineNumberAt(source, absStart)
        };
      }
    }
  }

  // Apply edits from start to end (preserve insertion order for zero-length edits at identical offsets)
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let cursor = 0;
  for (const ed of edits) {
    if (ed.start < cursor) continue;
    out += source.slice(cursor, ed.start) + ed.rep;
    cursor = ed.end;
  }
  out += source.slice(cursor);
  return { ok: true, body: out };
}

const PIN_CONST_PREAMBLE = MCU_DIP16_GPIOS.map((g) => `${g.label} = ${g.gpioIndex}`).join(', ');

/** Compile user Arduino-style JS firmware into a sandboxed generator factory. */
export function compileMcuProgram(source: string): McuCompileResult {
  const prep = validateAndInstrument(source);
  if (!prep.ok) return prep;

  const preamble = `
"use strict";
const {
  __tick, __delay, pinMode, digitalWrite, digitalRead,
  analogWrite, analogRead, millis, micros, tone, noTone,
  map, constrain, Serial
} = __api;
const INPUT = ${MCU_PIN_MODE.INPUT};
const INPUT_PULLUP = ${MCU_PIN_MODE.INPUT_PULLUP};
const OUTPUT = ${MCU_PIN_MODE.OUTPUT};
const OUTPUT_OD = ${MCU_PIN_MODE.OUTPUT_OD};
const HIGH = 1;
const LOW = 0;
const ${PIN_CONST_PREAMBLE};
const LED_BUILTIN = 8;
`;
  const epilogue = `
return {
  setup: typeof setup === 'function' ? setup : undefined,
  loop: typeof loop === 'function' ? loop : undefined
};
`;
  const preambleLines = preamble.split('\n').length;

  try {
    // Shadow all host globals as undefined parameters for defense-in-depth
    // eslint-disable-next-line no-new-func
    const rawFactory = new Function(
      '__api',
      ...SHADOWED_GLOBALS,
      `${preamble}${prep.body}\n${epilogue}`
    ) as (api: McuSandboxApi) => ReturnType<McuCompileSuccess['factory']>;
    return { ok: true, factory: (api) => rawFactory(api) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    let line: number | undefined;
    const rawLineNum = (err as { lineNumber?: unknown })?.lineNumber;
    if (typeof rawLineNum === 'number' && Number.isFinite(rawLineNum)) {
      const adjusted = rawLineNum - (preambleLines - 1);
      if (adjusted >= 1) line = adjusted;
    } else if (err instanceof Error && err.stack) {
      const stackMatch = /<anonymous>:(\d+):/.exec(err.stack);
      if (stackMatch) {
        const adjusted = Number(stackMatch[1]) - (preambleLines + 1);
        if (adjusted >= 1) line = adjusted;
      }
    }
    return { ok: false, error: `语法错误：${msg}`, line };
  }
}

const WATCHDOG_ERROR_MSG = `看门狗超时：单步循环次数超过 ${MCU_MAX_OPS_PER_STEP} 次，疑似死循环（请检查 while/for 或添加 delay）`;

class McuWatchdogError extends Error {
  constructor() {
    super(WATCHDOG_ERROR_MSG);
  }
}

export type McuExecPhase = 'idle' | 'setup' | 'loop' | 'error';

/** Per-instance deterministic MCU firmware runtime driven by MNA virtual time. */
export class McuRuntime {
  readonly pinModes = new Uint8Array(MCU_DIP16_GPIOS.length);
  readonly pinLevels = new Uint8Array(MCU_DIP16_GPIOS.length);
  readonly pinPwm = new Float32Array(MCU_DIP16_GPIOS.length).fill(-1);
  readonly pinToneHz = new Float32Array(MCU_DIP16_GPIOS.length);
  readonly serialLog: McuSerialEntry[] = [];

  phase: McuExecPhase = 'idle';
  runtimeError?: string;
  resetCount = 0;
  brownoutCount = 0;
  serialSeq = 0;

  private factory: McuCompileSuccess['factory'] | null = null;
  private setupFn?: () => Generator<McuYieldSignal, void, void>;
  private loopFn?: () => Generator<McuYieldSignal, void, void>;
  private activeGen: Generator<McuYieldSignal, void, void> | null = null;
  private waitUntilMs = 0;
  private bootTimeMs = 0;
  private currentSimMs = 0;
  private opsThisStep = 0;
  private watchdogTripped = false;
  private pinToneStopMs = new Float64Array(MCU_DIP16_GPIOS.length);
  private currentPinVoltages = new Float64Array(MCU_DIP16_GPIOS.length);
  private currentSupplyV = 5;
  private currentGndV = 0;
  private pendingPrint = '';

  private readonly api: McuSandboxApi;

  constructor(initialCode = DEFAULT_MCU_CODE, precompiled?: McuCompileSuccess['factory']) {
    const serialApi = Object.freeze({
      print: (...args: unknown[]) => {
        const text = this.pendingPrint + args.map(formatSerialArg).join(' ');
        const parts = text.split('\n');
        for (let i = 0; i < parts.length - 1; i++) {
          this.pushSerialLine(parts[i]);
        }
        let rem = parts[parts.length - 1];
        while (rem.length > 240) {
          this.pushSerialLine(rem.slice(0, 240));
          rem = rem.slice(240);
        }
        this.pendingPrint = rem;
      },
      println: (...args: unknown[]) => {
        const text = this.pendingPrint + args.map(formatSerialArg).join(' ');
        this.pendingPrint = '';
        const parts = text.split('\n');
        for (const p of parts) {
          this.pushSerialLine(p);
        }
      }
    });

    this.api = Object.freeze<McuSandboxApi>({
      __tick: () => {
        if (++this.opsThisStep > MCU_MAX_OPS_PER_STEP) {
          this.watchdogTripped = true;
          throw new McuWatchdogError();
        }
      },
      __delay: (ms: number) => ({
        type: 'wait',
        ms: ms === Infinity ? Infinity : (Number.isFinite(ms) ? Math.max(0, ms) : 0)
      }),
      pinMode: (pin, mode) => {
        const g = resolveMcuGpioIndex(pin);
        if (g < 0) return;
        const m = typeof mode === 'number' && Number.isInteger(mode) && mode >= 0 && mode <= 3
          ? (mode as McuPinModeCode)
          : MCU_PIN_MODE.INPUT;
        this.pinModes[g] = m;
        if (m !== MCU_PIN_MODE.OUTPUT) {
          this.pinPwm[g] = -1;
          this.pinToneHz[g] = 0;
          this.pinToneStopMs[g] = 0;
        }
      },
      digitalWrite: (pin, val) => {
        const g = resolveMcuGpioIndex(pin);
        if (g < 0) return;
        this.pinLevels[g] = val ? 1 : 0;
        this.pinPwm[g] = -1;
        this.pinToneHz[g] = 0;
        this.pinToneStopMs[g] = 0;
      },
      digitalRead: (pin) => {
        const g = resolveMcuGpioIndex(pin);
        if (g < 0) return 0;
        const vRel = this.currentPinVoltages[g] - this.currentGndV;
        const vSup = Math.max(1.8, this.currentSupplyV);
        return vRel >= vSup * 0.5 ? 1 : 0;
      },
      analogWrite: (pin, duty) => {
        const g = resolveMcuGpioIndex(pin);
        if (g < 0) return;
        this.pinModes[g] = MCU_PIN_MODE.OUTPUT;
        this.pinToneHz[g] = 0;
        this.pinToneStopMs[g] = 0;
        const raw = typeof duty === 'number' && Number.isFinite(duty) ? duty : 0;
        const clamped = Math.max(0, Math.min(255, raw));
        // Hardware PWM is only available on `~` pins (D2, D3, D5, D6); other pins fall back to digital
        if (!MCU_DIP16_GPIOS[g].hasPwm) {
          this.pinPwm[g] = -1;
          this.pinLevels[g] = clamped >= 128 ? 1 : 0;
          return;
        }
        if (clamped <= 0) {
          this.pinPwm[g] = -1;
          this.pinLevels[g] = 0;
        } else if (clamped >= 255) {
          this.pinPwm[g] = -1;
          this.pinLevels[g] = 1;
        } else {
          this.pinPwm[g] = clamped / 255;
        }
      },
      analogRead: (pin) => {
        // Arduino convention: analogRead(0..3) maps to A0..A3 (gpioIndex 9..12)
        const g = typeof pin === 'number' && Number.isInteger(pin) && pin >= 0 && pin <= 3
          ? 9 + pin
          : resolveMcuGpioIndex(pin);
        if (g < 0 || !MCU_DIP16_GPIOS[g].hasAdc) return 0;
        const vRel = this.currentPinVoltages[g] - this.currentGndV;
        const vSup = Math.max(1.8, this.currentSupplyV);
        const frac = Math.max(0, Math.min(1, vRel / vSup));
        return Math.round(frac * 1023);
      },
      millis: () => Math.max(0, Math.floor(this.currentSimMs - this.bootTimeMs)),
      micros: () => Math.max(0, Math.floor((this.currentSimMs - this.bootTimeMs) * 1000)),
      tone: (pin, freq, durationMs) => {
        const g = resolveMcuGpioIndex(pin);
        if (g < 0) return;
        this.pinModes[g] = MCU_PIN_MODE.OUTPUT;
        this.pinPwm[g] = -1;
        if (typeof freq !== 'number' || !Number.isFinite(freq) || freq <= 0) {
          this.pinToneHz[g] = 0;
          this.pinToneStopMs[g] = 0;
          this.pinLevels[g] = 0;
          return;
        }
        this.pinToneHz[g] = Math.max(31, Math.min(8000, freq));
        this.pinToneStopMs[g] = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
          ? this.currentSimMs + durationMs
          : 0;
      },
      noTone: (pin) => {
        const g = resolveMcuGpioIndex(pin);
        if (g < 0) return;
        this.pinToneHz[g] = 0;
        this.pinToneStopMs[g] = 0;
        this.pinLevels[g] = 0;
      },
      map: (x, inMin, inMax, outMin, outMax) => {
        const span = inMax - inMin;
        if (Math.abs(span) < 1e-12) return outMin;
        return ((x - inMin) * (outMax - outMin)) / span + outMin;
      },
      constrain: (x, a, b) => Math.max(a, Math.min(b, x)),
      Serial: serialApi
    });

    const initRes = this.flash(initialCode, precompiled, false);
    if (!initRes.ok && !this.factory) {
      this.phase = 'error';
      this.runtimeError = initRes.error;
    }
  }

  private pushSerialLine(text: string): void {
    this.serialLog.push({
      timeMs: Math.max(0, Math.round(this.currentSimMs - this.bootTimeMs)),
      text: text.slice(0, 240)
    });
    if (this.serialLog.length > MCU_SERIAL_LOG_LIMIT) {
      this.serialLog.splice(0, this.serialLog.length - MCU_SERIAL_LOG_LIMIT);
    }
    this.serialSeq++;
  }

  /** Compile & write new firmware to Flash; on compile failure, preserves previously flashed program. */
  flash(source: string, precompiled?: McuCompileSuccess['factory'], countReset = true): McuCompileResult {
    if (precompiled) {
      this.factory = precompiled;
      this.hardReset(this.currentSimMs, false, countReset);
      return { ok: true, factory: precompiled };
    }
    const res = compileMcuProgram(source);
    if (!res.ok) return res;
    this.factory = res.factory;
    this.hardReset(this.currentSimMs, false, countReset);
    return res;
  }

  clearSerial(): void {
    this.serialLog.length = 0;
    this.pendingPrint = '';
    this.serialSeq++;
  }

  /** Reset all hardware registers and coroutine state (called on POR, BOR, RST pin, or Flash). */
  hardReset(simTimeMs: number, isBrownout = false, countReset = true): void {
    this.pinModes.fill(MCU_PIN_MODE.INPUT);
    this.pinLevels.fill(0);
    this.pinPwm.fill(-1);
    this.pinToneHz.fill(0);
    this.pinToneStopMs.fill(0);
    this.activeGen = null;
    this.setupFn = undefined;
    this.loopFn = undefined;
    this.waitUntilMs = 0;
    this.bootTimeMs = simTimeMs;
    this.currentSimMs = simTimeMs;
    this.watchdogTripped = false;
    this.runtimeError = undefined;
    this.pendingPrint = '';
    this.phase = this.factory ? 'setup' : 'idle';
    if (countReset) this.resetCount++;
    if (isBrownout) this.brownoutCount++;
  }

  /** Advance firmware execution deterministically up to `simTimeMs`. */
  step(simTimeMs: number, pinVoltages: ArrayLike<number>, supplyV: number, gndV: number): void {
    this.currentSimMs = simTimeMs;
    this.currentSupplyV = supplyV;
    this.currentGndV = gndV;
    for (let i = 0; i < MCU_DIP16_GPIOS.length; i++) {
      this.currentPinVoltages[i] = pinVoltages[i] ?? gndV;
      if (this.pinToneStopMs[i] > 0 && simTimeMs >= this.pinToneStopMs[i] - 1e-4) {
        this.pinToneHz[i] = 0;
        this.pinToneStopMs[i] = 0;
        this.pinLevels[i] = 0;
      }
    }

    if (!this.factory || this.phase === 'idle' || this.phase === 'error') return;
    if (simTimeMs < this.waitUntilMs - 1e-4) return;

    this.opsThisStep = 0;
    this.watchdogTripped = false;
    let yields = 0;

    try {
      if (this.phase === 'setup' && !this.setupFn && !this.loopFn) {
        const hooks = this.factory(this.api);
        this.setupFn = hooks?.setup;
        this.loopFn = hooks?.loop;
        if (this.setupFn) {
          const gen = this.setupFn();
          this.activeGen = gen && typeof gen.next === 'function' ? gen : null;
          if (!this.activeGen) {
            this.phase = this.loopFn ? 'loop' : 'idle';
          }
        } else if (this.loopFn) {
          this.phase = 'loop';
          const gen = this.loopFn();
          this.activeGen = gen && typeof gen.next === 'function' ? gen : null;
        } else {
          this.phase = 'idle';
          return;
        }
      }

      while (yields < MCU_MAX_YIELDS_PER_STEP) {
        if (!this.activeGen) {
          if (this.phase === 'loop' && this.loopFn) {
            const gen = this.loopFn();
            if (gen && typeof gen.next === 'function') {
              this.activeGen = gen;
            } else {
              break;
            }
          } else {
            break;
          }
        }
        const next = this.activeGen.next();
        yields++;

        // Prevent user `try { while (true) {} } catch {}` from swallowing watchdog termination
        if (this.watchdogTripped) {
          this.phase = 'error';
          this.activeGen = null;
          this.runtimeError = WATCHDOG_ERROR_MSG;
          break;
        }

        if (next.done) {
          this.activeGen = null;
          if (this.phase === 'setup') {
            if (this.loopFn) {
              this.phase = 'loop';
              const gen = this.loopFn();
              this.activeGen = gen && typeof gen.next === 'function' ? gen : null;
              continue;
            }
            this.phase = 'idle';
            break;
          }
          this.waitUntilMs = 0;
          break;
        }

        const sig = next.value;
        if (sig && sig.type === 'wait' && sig.ms > 0) {
          if (sig.ms === Infinity) {
            this.waitUntilMs = Infinity;
          } else {
            const baseMs = this.waitUntilMs > 0 && simTimeMs - this.waitUntilMs < 50 ? this.waitUntilMs : simTimeMs;
            this.waitUntilMs = baseMs + sig.ms;
          }
          break;
        }
      }
    } catch (err) {
      this.phase = 'error';
      this.activeGen = null;
      this.runtimeError = this.watchdogTripped
        ? WATCHDOG_ERROR_MSG
        : (err instanceof Error ? err.message : String(err));
    }
  }
}

function formatSerialArg(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'object') {
    try {
      return JSON.stringify(v) ?? 'undefined';
    } catch {
      return '[Object]';
    }
  }
  return String(v);
}
